/**
 * SureStep — FCM Push Notification Service
 *
 * Sends Firebase Cloud Messaging push notifications to users via their
 * registered device tokens in `device_registry`.
 *
 * Used by:
 *  - awareness.service.ts  — geofence breach, approaching, re-entry alerts
 *  - notifications.router.ts — SOS broadcasts
 *  - jobs/queues.ts         — no-signal escalation
 */

import admin from '../../config/firebase';
import pool from '../../db/config';
import {
  isExpoPushToken,
  sendExpoPushNotifications,
  type ExpoPushMessage,
} from './expoPush.service';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface FcmPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
}

// ─── Fetch device tokens for a user ──────────────────────────────────────────

async function getDeviceTokens(userId: string): Promise<string[]> {
  const result = await pool.query(
    `SELECT device_token FROM device_registry
     WHERE user_id = $1 AND device_token IS NOT NULL
     ORDER BY last_seen_at DESC NULLS LAST`,
    [userId],
  );
  return result.rows.map((r: any) => r.device_token).filter(Boolean);
}

// ─── Core send function ───────────────────────────────────────────────────────

const SENSITIVE_PUSH_KEYS = new Set([
  'lat',
  'lng',
  'latitude',
  'longitude',
  'trigger_lat',
  'trigger_lng',
  'last_known_lat',
  'last_known_lng',
  'coords',
]);

function sanitizePushData(data?: Record<string, string>): Record<string, string> | undefined {
  if (!data) return undefined;
  const clean: Record<string, string> = {};
  for (const [key, val] of Object.entries(data)) {
    if (SENSITIVE_PUSH_KEYS.has(key.toLowerCase())) continue;
    clean[key] = val;
  }
  return clean;
}

/**
 * Send a push notification to a single user (all their registered devices).
 * Silently ignores invalid / unregistered tokens.
 */
export async function sendToUser(userId: string, payload: FcmPayload): Promise<void> {
  const safeData = sanitizePushData(payload.data);
  const tokens = await getDeviceTokens(userId);
  if (!tokens.length) return;

  const expoTokens = tokens.filter(isExpoPushToken);
  const fcmTokens = tokens.filter((t) => !isExpoPushToken(t));

  // 1. Deliver to Expo devices via Expo Push Service
  if (expoTokens.length > 0) {
    const isCritical = safeData?.priority === 'HIGH' || safeData?.notification_type === 'SOS';
    const expoMessages: ExpoPushMessage[] = expoTokens.map((to) => ({
      to,
      title: payload.title,
      body: payload.body,
      data: safeData,
      sound: 'default',
      priority: isCritical ? 'high' : 'normal',
      channelId: isCritical ? 'alerts' : 'default',
    }));
    await sendExpoPushNotifications(expoMessages);
  }

  // 2. Deliver to native Firebase FCM devices
  if (fcmTokens.length > 0) {
    const invalidTokens: string[] = [];

    const messages = fcmTokens.map((token) => ({
      token,
      notification: {
        title: payload.title,
        body:  payload.body,
      },
      data: {
        ...safeData,
        click_action: 'FLUTTER_NOTIFICATION_CLICK',
      },
      android: {
        priority: 'high' as const,
        notification: {
          sound: 'default',
          priority: 'high' as const,
        },
      },
      apns: {
        payload: {
          aps: {
            sound: 'default',
            badge: 1,
          },
        },
      },
    }));

    try {
      const batchResponse = await admin.messaging().sendEach(messages);

      // Collect tokens that need to be cleaned up
      batchResponse.responses.forEach((response, idx) => {
        if (!response.success) {
          const errCode = (response.error as any)?.code ?? '';
          if (
            errCode === 'messaging/invalid-registration-token' ||
            errCode === 'messaging/registration-token-not-registered'
          ) {
            invalidTokens.push(fcmTokens[idx]!);
          }
        }
      });

      if (invalidTokens.length > 0) {
        await pool.query(
          `DELETE FROM device_registry WHERE device_token = ANY($1)`,
          [invalidTokens],
        );
      }
    } catch (err) {
      console.error('[FCM] sendToUser error:', err);
    }
  }
}

/**
 * Send a push notification to the full Care Circle for a patient.
 * Routing is preference-aware per event type:
 *   SOS_TRIGGERED        → ALL confirmed relationships
 *   ZONE_EXIT / BREACH   → CAREGIVER, GUARDIAN, FAMILY_CLOSE (if notify_on_breach)
 *   TASK_MISSED_CRITICAL → CAREGIVER, GUARDIAN, FAMILY_CLOSE (if notify_on_missed_critical)
 *   FAMILY_EXTENDED      → digest-only, never real-time push
 */
export type CareCircleEventType =
  | 'SOS_TRIGGERED'
  | 'ZONE_EXIT'
  | 'APPROACHING_BOUNDARY'
  | 'TASK_MISSED_CRITICAL'
  | 'NO_SIGNAL'
  | 'BATTERY_CRITICAL'
  | 'GENERAL';

export interface CareCircleDispatchResult {
  recipientCount: number;
  notificationsCreated: number;
}

export async function sendToCareCircle(
  patientId: string,
  payload: FcmPayload,
  eventType: CareCircleEventType = 'GENERAL',
): Promise<CareCircleDispatchResult> {
  // Fetch Care Circle Owner, active members, and assigned caregivers with notification preferences
  // Never include the patient themselves as an external Care Circle emergency recipient.
  const result = await pool.query(
    `SELECT c.owner_id as related_user_id, 'OWNER' as role_in_circle,
            fp.notify_on_breach, fp.notify_on_missed_critical, fp.notify_on_sos,
            ns.critical_alert_pref
     FROM patient_circle_associations pca
     JOIN care_circles c ON pca.circle_id = c.id
     JOIN users u_own ON u_own.id = c.owner_id AND u_own.is_active = TRUE AND u_own.deleted_at IS NULL
     LEFT JOIN family_profiles fp ON fp.user_id = c.owner_id
     LEFT JOIN notification_settings ns ON ns.user_id = c.owner_id
     WHERE pca.patient_id = $1 AND c.terminated_at IS NULL AND c.owner_id <> $1 AND u_own.role = 'FAMILY'
     UNION
     SELECT ccm.user_id as related_user_id, ccm.role_in_circle,
            fp.notify_on_breach, fp.notify_on_missed_critical, fp.notify_on_sos,
            ns.critical_alert_pref
     FROM patient_circle_associations pca
     JOIN care_circles c ON pca.circle_id = c.id
     JOIN care_circle_members ccm ON ccm.circle_id = c.id
     JOIN users u_ccm ON u_ccm.id = ccm.user_id AND u_ccm.is_active = TRUE AND u_ccm.deleted_at IS NULL
     LEFT JOIN family_profiles fp ON fp.user_id = ccm.user_id
     LEFT JOIN notification_settings ns ON ns.user_id = ccm.user_id
     WHERE pca.patient_id = $1
       AND c.terminated_at IS NULL
       AND ccm.user_id <> $1
       AND ccm.role_in_circle <> 'CAREGIVER'
       AND u_ccm.role = 'FAMILY'
     UNION
     SELECT cr.caregiver_id as related_user_id, 'CAREGIVER' as role_in_circle,
            TRUE as notify_on_breach, TRUE as notify_on_missed_critical, TRUE as notify_on_sos,
            'ALL' as critical_alert_pref
     FROM patient_assignments pa
     JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
     JOIN care_circles c ON cr.circle_id = c.id
     JOIN users u_cg ON u_cg.id = cr.caregiver_id AND u_cg.is_active = TRUE AND u_cg.deleted_at IS NULL
     WHERE pa.patient_id = $1 AND pa.is_active = TRUE AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD') AND c.terminated_at IS NULL AND cr.caregiver_id <> $1`,
    [patientId],
  );

  if (!result.rows.length) return { recipientCount: 0, notificationsCreated: 0 };

  const recipientsSet = new Set<string>();

  for (const row of result.rows) {
    const role = row.role_in_circle as string;

    if (role === 'CAREGIVER') {
      recipientsSet.add(row.related_user_id);
      continue;
    }

    const critPref = row.critical_alert_pref as string | undefined;
    const allowSos = critPref ? critPref !== 'NONE' : row.notify_on_sos !== false;
    const allowBreach = critPref ? critPref === 'ALL' : row.notify_on_breach !== false;

    switch (eventType) {
      case 'SOS_TRIGGERED':
        if (allowSos) recipientsSet.add(row.related_user_id);
        break;
      case 'ZONE_EXIT':
      case 'APPROACHING_BOUNDARY':
        if (allowBreach) recipientsSet.add(row.related_user_id);
        break;
      case 'TASK_MISSED_CRITICAL':
        if (row.notify_on_missed_critical !== false) recipientsSet.add(row.related_user_id);
        break;
      case 'NO_SIGNAL':
      case 'BATTERY_CRITICAL':
      case 'GENERAL':
      default:
        recipientsSet.add(row.related_user_id);
        break;
    }
  }

  const recipients = Array.from(recipientsSet);
  if (!recipients.length) return { recipientCount: 0, notificationsCreated: 0 };

  const { createInAppNotification } = await import('./notification.service');
  const data = payload.data || {};
  const notificationType = eventType === 'SOS_TRIGGERED'
    ? 'SOS'
    : eventType === 'ZONE_EXIT'
      ? 'ZONE_BREACH'
      : eventType;
  const priority = eventType === 'SOS_TRIGGERED' || eventType === 'ZONE_EXIT' ? 'HIGH' : 'MEDIUM';
  const settled = await Promise.allSettled(
    recipients.map((userId) =>
      createInAppNotification({
        userId,
        patientId,
        alertId: data.alertId || undefined,
        notificationType,
        priority,
        title: payload.title,
        body: payload.body,
        payload: data,
      })
    )
  );
  const notificationsCreated = settled.filter((r) => r.status === 'fulfilled').length;
  return { recipientCount: recipients.length, notificationsCreated };
}

/**
 * @deprecated Use sendToCareCircle instead.
 * Kept for backward compatibility during migration.
 */
export async function sendToPatientCaregivers(
  patientId: string,
  payload: FcmPayload,
): Promise<void> {
  await sendToCareCircle(patientId, payload, 'GENERAL');
}


/**
 * Send a silent (data-only) push notification to the patient device.
 * Used to trigger background location updates on demand.
 */
export async function sendSilentLocationRequest(patientId: string): Promise<void> {
  const tokens = await getDeviceTokens(patientId);
  if (!tokens.length) {
    console.log('[FCM] No registered device tokens for silent location request');
    return;
  }

  const expoTokens = tokens.filter(isExpoPushToken);
  const fcmTokens = tokens.filter((t) => !isExpoPushToken(t));

  if (expoTokens.length > 0) {
    const expoMessages: ExpoPushMessage[] = expoTokens.map((to) => ({
      to,
      data: {
        type: 'LOCATION_REQUEST',
        patientId,
      },
      priority: 'high',
      channelId: 'default',
    }));
    await sendExpoPushNotifications(expoMessages);
  }

  if (fcmTokens.length > 0) {
    const messages = fcmTokens.map((token) => ({
      token,
      data: {
        type: 'LOCATION_REQUEST',
        patientId,
      },
      android: {
        priority: 'high' as const,
      },
      apns: {
        payload: {
          aps: {
            'content-available': 1,
          },
        },
      },
    }));

    try {
      const batchResponse = await admin.messaging().sendEach(messages);
      console.log(`[FCM] Silent location request dispatched to ${messages.length} device(s)`);
    } catch (err) {
      console.error('[FCM] sendSilentLocationRequest failed:', err);
    }
  }
}

/**
 * Register or update a device token for a user.
 * Called by the frontend when the app boots or FCM token refreshes.
 */
export async function upsertDeviceToken(
  userId: string,
  deviceToken: string,
  deviceType: 'PHONE_IOS' | 'PHONE_ANDROID',
  deviceName?: string,
  appVersion?: string,
): Promise<void> {
  await pool.query(
    `INSERT INTO device_registry
       (user_id, device_type, device_token, device_name, app_version, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (user_id, device_token)
       DO UPDATE SET last_seen_at = NOW(), app_version = EXCLUDED.app_version`,
    [userId, deviceType, deviceToken, deviceName ?? null, appVersion ?? null],
  );
}
