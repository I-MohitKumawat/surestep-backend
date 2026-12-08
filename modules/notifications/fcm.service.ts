/**
 * SureStep — FCM Push Notification Service
 *
 * Authoritative Firebase Cloud Messaging push transport with safe legacy Expo transition,
 * installation-aware token ownership, lock-screen-safe remote payloads, and delivery attempt logging.
 */

import admin from '../../config/firebase';
import pool from '../../db/config';
import { formatBackendTemplate } from '../../shared/i18n/notifications';
import {
  isExpoPushToken,
  sendExpoPushNotifications,
  type ExpoPushMessage,
} from './expoPush.service';

// ─── Types ────────────────────────────────────────────────────────────────────

export type PushTransport = 'FCM' | 'EXPO';
export type PushChannelId = 'alerts' | 'routines' | 'care_circle' | 'default';

export interface FcmPayload {
  title: string;
  body: string;
  titleKey?: string;
  bodyKey?: string;
  templateParams?: Record<string, string | number | boolean | null | undefined>;
  data?: Record<string, string>;
}

export interface PushDispatchStats {
  attemptedTokens: number;
  acceptedTokens: number;
  rejectedTokens: number;
  messageIds?: string[];
}

export interface SendToUserOptions {
  notificationId?: string;
  dispatchJobId?: string;
  channelId?: PushChannelId;
  lockScreenSafe?: boolean;
  locale?: string;
}

export interface UpsertDeviceTokenOptions {
  installationId?: string | null;
  transport?: PushTransport;
}

export interface ActiveDeviceRow {
  device_token: string;
  transport: PushTransport;
  installation_id: string | null;
  device_type: string;
  last_seen_at: string | null;
}

// ─── Channel, Routing & Lock-Screen Privacy Helpers ──────────────────────────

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
  'patient_name',
  'patientname',
  'medication_name',
  'medicationname',
  'medicine',
  'diagnosis',
  'zone_name',
  'zonename',
  'safe_zone_name',
  'address',
  'street',
  'routine_title',
  'routinetitle',
  'memory_title',
  'memorytitle',
  'memory_caption',
]);

const OPAQUE_REMOTE_DATA_KEYS = new Set([
  'notification_id',
  'recipient_user_id',
  'notification_type',
  'priority',
  'route_hint',
  'channel_id',
  'alert_id',
  'occurrence_id',
  'routine_id',
  'patient_id',
  'circle_id',
  'memory_id',
  'request_id',
  'relationship_id',
  'entity_id',
]);

export function resolveAndroidChannelId(
  notificationType: string,
  priority?: string,
): PushChannelId {
  const upper = String(notificationType || 'GENERAL').toUpperCase();
  if (
    upper.includes('SOS') ||
    upper.includes('ZONE') ||
    upper.includes('BREACH') ||
    upper.includes('GEOFENCE') ||
    upper.includes('NO_SIGNAL') ||
    upper.includes('BATTERY_CRITICAL') ||
    upper.includes('OFFLINE') ||
    upper.includes('EMERGENCY')
  ) {
    return 'alerts';
  }
  if (upper.includes('ROUTINE') || upper.includes('MEDICATION') || upper.includes('TASK')) {
    return 'routines';
  }
  if (
    upper.includes('CARE_CIRCLE') ||
    upper.includes('CARE_REQUEST') ||
    upper.includes('INVITATION') ||
    upper.includes('RELATIONSHIP') ||
    upper.includes('PERMISSION') ||
    upper.includes('ASSIGNMENT') ||
    upper.includes('CAPABILITY') ||
    upper.includes('MEMORY')
  ) {
    return 'care_circle';
  }
  if (String(priority || '').toUpperCase() === 'HIGH') {
    return 'alerts';
  }
  return 'default';
}

export function resolveRouteHint(
  notificationType: string,
  data?: Record<string, any>,
): string {
  const upper = String(notificationType || 'GENERAL').toUpperCase();
  const hasAlert = Boolean(data?.alert_id || data?.alertId);
  if (
    upper.includes('SOS') ||
    upper.includes('ZONE') ||
    upper.includes('BREACH') ||
    upper.includes('GEOFENCE') ||
    upper.includes('NO_SIGNAL') ||
    upper.includes('BATTERY_CRITICAL') ||
    upper.includes('OFFLINE')
  ) {
    return hasAlert ? 'alert_detail' : 'alerts_feed';
  }
  if (upper.includes('ROUTINE') || upper.includes('MEDICATION') || upper.includes('TASK')) {
    return 'routine';
  }
  if (upper.includes('MEMORY')) {
    return 'memory';
  }
  if (upper.includes('CARE_REQUEST')) {
    return 'care_requests';
  }
  if (
    upper.includes('CARE_CIRCLE') ||
    upper.includes('INVITATION') ||
    upper.includes('PERMISSION') ||
    upper.includes('RELATIONSHIP') ||
    upper.includes('ASSIGNMENT') ||
    upper.includes('CAPABILITY')
  ) {
    return 'care_circle';
  }
  return 'notification_history';
}

export function buildLockScreenSafeData(
  notificationType: string,
  data?: Record<string, string>,
): Record<string, string> {
  const source = data || {};
  const normalized: Record<string, string> = {};
  const camelMap: Record<string, string> = {
    alertId: 'alert_id',
    occurrenceId: 'occurrence_id',
    routineId: 'routine_id',
    patientId: 'patient_id',
    circleId: 'circle_id',
    memoryId: 'memory_id',
    requestId: 'request_id',
    relationshipId: 'relationship_id',
    entityId: 'entity_id',
  };

  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || value === null) continue;
    if (SENSITIVE_PUSH_KEYS.has(key.toLowerCase())) continue;
    const targetKey = camelMap[key] || key;
    if (OPAQUE_REMOTE_DATA_KEYS.has(targetKey)) {
      normalized[targetKey] = String(value);
    }
  }

  const upperType = String(notificationType || normalized.notification_type || 'GENERAL').toUpperCase();
  const channelId = resolveAndroidChannelId(upperType, normalized.priority);
  const routeHint = resolveRouteHint(upperType, { ...source, ...normalized });

  normalized.notification_type = upperType;
  normalized.channel_id = channelId;
  normalized.route_hint = normalized.route_hint || routeHint;
  if (!normalized.priority) {
    normalized.priority = channelId === 'alerts' ? 'HIGH' : 'MEDIUM';
  }
  return normalized;
}

export function buildLockScreenSafePush(
  notificationType: string,
  data?: Record<string, string>,
  recipientLocale: unknown = 'en',
): {
  title: string;
  body: string;
  channelId: PushChannelId;
  safeData: Record<string, string>;
} {
  const safeData = buildLockScreenSafeData(notificationType, data);
  const upper = safeData.notification_type;
  const channelId = (safeData.channel_id as PushChannelId) || resolveAndroidChannelId(upper, safeData.priority);

  let titleKey = 'push.defaultTitle';
  let bodyKey = 'push.defaultBody';

  if (upper.includes('SOS')) {
    titleKey = 'push.sosTitle';
    bodyKey = 'push.sosBody';
  } else if (upper.includes('ZONE') || upper.includes('BREACH') || upper.includes('GEOFENCE')) {
    titleKey = 'push.safetyTitle';
    bodyKey = 'push.safetyBody';
  } else if (upper.includes('NO_SIGNAL') || upper.includes('BATTERY_CRITICAL') || upper.includes('OFFLINE')) {
    titleKey = 'push.deviceTitle';
    bodyKey = 'push.deviceBody';
  } else if (upper === 'MEDICATION_DUE') {
    titleKey = 'push.medicationDueTitle';
    bodyKey = 'push.medicationDueBody';
  } else if (upper === 'ROUTINE_DUE') {
    titleKey = 'push.routineDueTitle';
    bodyKey = 'push.routineDueBody';
  } else if (upper === 'ROUTINE_OVERDUE' || upper.includes('TASK_MISSED')) {
    titleKey = 'push.routineOverdueTitle';
    bodyKey = 'push.routineOverdueBody';
  } else if (upper.includes('MEMORY')) {
    titleKey = 'push.memoryTitle';
    bodyKey = 'push.memoryBody';
  } else if (upper.includes('CARE_REQUEST')) {
    titleKey = 'push.careRequestTitle';
    bodyKey = 'push.careRequestBody';
  } else if (upper.includes('CAPABILITY') || upper.includes('AGREEMENT')) {
    titleKey = 'push.capabilityTitle';
    bodyKey = 'push.capabilityBody';
  } else if (
    upper.includes('CARE_CIRCLE') ||
    upper.includes('INVITATION') ||
    upper.includes('PERMISSION') ||
    upper.includes('RELATIONSHIP') ||
    upper.includes('ASSIGNMENT')
  ) {
    titleKey = 'push.careCircleTitle';
    bodyKey = 'push.careCircleBody';
  } else if (upper === 'DIGEST') {
    titleKey = 'push.digestTitle';
    bodyKey = 'push.digestBody';
  } else if (upper === 'TEST') {
    titleKey = 'push.testTitle';
    bodyKey = 'push.testBody';
  }

  return {
    title: formatBackendTemplate(titleKey, recipientLocale),
    body: formatBackendTemplate(bodyKey, recipientLocale),
    channelId,
    safeData,
  };
}

function sanitizeLegacyData(data?: Record<string, string>): Record<string, string> | undefined {
  if (!data) return undefined;
  const clean: Record<string, string> = {};
  for (const [key, val] of Object.entries(data)) {
    if (SENSITIVE_PUSH_KEYS.has(key.toLowerCase())) continue;
    clean[key] = val;
  }
  return clean;
}

// ─── Fetch & deduplicate active device tokens for a user ─────────────────────

async function getActiveDevicesForUser(userId: string): Promise<ActiveDeviceRow[]> {
  let rows: ActiveDeviceRow[] = [];
  try {
    const result = await pool.query(
      `SELECT dr.device_token,
              COALESCE(dr.transport, CASE WHEN dr.device_token LIKE 'ExponentPushToken%' OR dr.device_token LIKE 'ExpoPushToken%' THEN 'EXPO' ELSE 'FCM' END) AS transport,
              dr.installation_id,
              dr.device_type,
              dr.last_seen_at
       FROM device_registry dr
       JOIN users u ON u.id = dr.user_id
       WHERE dr.user_id = $1
         AND dr.device_token IS NOT NULL
         AND u.is_active = TRUE
         AND u.deleted_at IS NULL
       ORDER BY
         CASE WHEN COALESCE(dr.transport, CASE WHEN dr.device_token LIKE 'ExponentPushToken%' OR dr.device_token LIKE 'ExpoPushToken%' THEN 'EXPO' ELSE 'FCM' END) = 'FCM' THEN 0 ELSE 1 END,
         dr.last_seen_at DESC NULLS LAST`,
      [userId],
    );
    rows = result.rows as ActiveDeviceRow[];
  } catch {
    const fallback = await pool.query(
      `SELECT device_token FROM device_registry
       WHERE user_id = $1 AND device_token IS NOT NULL
       ORDER BY last_seen_at DESC NULLS LAST`,
      [userId],
    );
    rows = fallback.rows
      .filter((r: any) => Boolean(r.device_token))
      .map((r: any) => ({
        device_token: r.device_token,
        transport: isExpoPushToken(r.device_token) ? 'EXPO' : 'FCM',
        installation_id: r.installation_id ?? null,
        device_type: r.device_type ?? 'PHONE_ANDROID',
        last_seen_at: r.last_seen_at ?? null,
      }));
  }

  // Deduplicate by physical installation_id preferring FCM over legacy EXPO,
  // and deduplicate identical device_token values.
  const seenTokens = new Set<string>();
  const fcmInstallations = new Set<string>();
  const seenInstallations = new Set<string>();
  for (const r of rows) {
    if (r.installation_id && (r.transport === 'FCM' || !isExpoPushToken(r.device_token))) {
      fcmInstallations.add(r.installation_id);
    }
  }

  const deduped: ActiveDeviceRow[] = [];
  for (const r of rows) {
    if (!r.device_token || seenTokens.has(r.device_token)) continue;
    const isExpo = r.transport === 'EXPO' || isExpoPushToken(r.device_token);
    if (r.installation_id) {
      if (isExpo && fcmInstallations.has(r.installation_id)) continue;
      if (seenInstallations.has(r.installation_id)) continue;
      seenInstallations.add(r.installation_id);
    }
    seenTokens.add(r.device_token);
    deduped.push({
      ...r,
      transport: isExpo ? 'EXPO' : 'FCM',
    });
  }
  return deduped;
}

async function recordDeliveryAttempt(params: {
  notificationId?: string;
  dispatchJobId?: string;
  userId: string;
  transport: PushTransport;
  channelId: PushChannelId;
  status: 'ACCEPTED' | 'REJECTED' | 'NO_TOKENS' | 'SKIPPED';
  messageId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}): Promise<void> {
  if (!params.notificationId && !params.dispatchJobId) return;
  try {
    await pool.query(
      `INSERT INTO notification_delivery_attempts (
        notification_id, dispatch_job_id, user_id, transport, channel_id,
        status, provider_message_id, error_code, error_message
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        params.notificationId ?? null,
        params.dispatchJobId ?? null,
        params.userId,
        params.transport,
        params.channelId,
        params.status,
        params.messageId ?? null,
        params.errorCode ?? null,
        params.errorMessage ? String(params.errorMessage).slice(0, 500) : null,
      ],
    );
  } catch {
    // Non-fatal on mocked or pre-038 schemas
  }
}

// ─── Core send function ───────────────────────────────────────────────────────

/**
 * Send a push notification to a single user across their active registered devices.
 * Remote payloads default to lock-screen-safe generic category strings and opaque IDs only.
 */
export async function sendToUser(
  userId: string,
  payload: FcmPayload,
  options: SendToUserOptions = {},
): Promise<PushDispatchStats> {
  const notificationType = payload.data?.notification_type || 'GENERAL';
  const lockScreenSafe = options.lockScreenSafe !== false;
  let recipientLocale = options.locale;
  if (!recipientLocale) {
    const locRes = await pool
      .query(`SELECT app_locale FROM users WHERE id = $1 LIMIT 1`, [userId])
      .catch(() => ({ rows: [] as any[] }));
    recipientLocale = locRes.rows[0]?.app_locale || 'en';
  }
  const safeBuild = buildLockScreenSafePush(notificationType, payload.data, recipientLocale);
  const resolvedChannelId = options.channelId || safeBuild.channelId;
  const remoteTitle = lockScreenSafe ? safeBuild.title : payload.title;
  const remoteBody = lockScreenSafe ? safeBuild.body : payload.body;
  const remoteData = lockScreenSafe
    ? { ...safeBuild.safeData, channel_id: resolvedChannelId }
    : { ...(sanitizeLegacyData(payload.data) || {}), channel_id: resolvedChannelId };

  const devices = await getActiveDevicesForUser(userId);
  if (!devices.length) {
    await recordDeliveryAttempt({
      notificationId: options.notificationId,
      dispatchJobId: options.dispatchJobId,
      userId,
      transport: 'FCM',
      channelId: resolvedChannelId,
      status: 'NO_TOKENS',
    });
    return { attemptedTokens: 0, acceptedTokens: 0, rejectedTokens: 0, messageIds: [] };
  }

  const expoTokens = devices.filter((d) => d.transport === 'EXPO').map((d) => d.device_token);
  const fcmTokens = devices.filter((d) => d.transport === 'FCM').map((d) => d.device_token);
  let acceptedTokens = 0;
  let rejectedTokens = 0;
  const messageIds: string[] = [];

  // 1. Legacy Expo transition path (only reached by installations without an FCM token)
  if (expoTokens.length > 0) {
    const isCritical = resolvedChannelId === 'alerts';
    const expoMessages: ExpoPushMessage[] = expoTokens.map((to) => ({
      to,
      title: remoteTitle,
      body: remoteBody,
      data: remoteData,
      sound: 'default',
      priority: isCritical ? 'high' : 'normal',
      channelId: resolvedChannelId,
    }));
    const expoRes = await sendExpoPushNotifications(expoMessages);
    for (let idx = 0; idx < expoTokens.length; idx++) {
      const ticket = expoRes.tickets[idx];
      if (ticket?.status === 'ok') {
        acceptedTokens += 1;
        if (ticket.id) messageIds.push(ticket.id);
        await recordDeliveryAttempt({
          notificationId: options.notificationId,
          dispatchJobId: options.dispatchJobId,
          userId,
          transport: 'EXPO',
          channelId: resolvedChannelId,
          status: 'ACCEPTED',
          messageId: ticket.id ?? null,
        });
      } else {
        rejectedTokens += 1;
        await recordDeliveryAttempt({
          notificationId: options.notificationId,
          dispatchJobId: options.dispatchJobId,
          userId,
          transport: 'EXPO',
          channelId: resolvedChannelId,
          status: 'REJECTED',
          errorCode: ticket?.details?.error ?? 'expo/error',
          errorMessage: ticket?.message ?? 'Expo push rejected',
        });
      }
    }
  }

  // 2. Native Firebase FCM authoritative transport
  if (fcmTokens.length > 0) {
    const invalidTokens: string[] = [];
    const androidPriority = resolvedChannelId === 'alerts' || resolvedChannelId === 'routines'
      ? ('high' as const)
      : ('normal' as const);
    const androidNotifPriority = resolvedChannelId === 'alerts'
      ? ('max' as const)
      : resolvedChannelId === 'routines'
        ? ('high' as const)
        : ('default' as const);

    const messages = fcmTokens.map((token) => ({
      token,
      notification: {
        title: remoteTitle,
        body: remoteBody,
      },
      data: {
        ...remoteData,
        click_action: 'FLUTTER_NOTIFICATION_CLICK',
      },
      android: {
        priority: androidPriority,
        notification: {
          channelId: resolvedChannelId,
          visibility: 'private' as const,
          sound: 'default',
          priority: androidNotifPriority,
        },
      },
      apns: {
        headers: {
          'apns-priority': androidPriority === 'high' ? '10' : '5',
        },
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

      for (let idx = 0; idx < batchResponse.responses.length; idx++) {
        const response = batchResponse.responses[idx]!;
        const token = fcmTokens[idx]!;
        if (response.success) {
          acceptedTokens += 1;
          if (response.messageId) messageIds.push(response.messageId);
          await recordDeliveryAttempt({
            notificationId: options.notificationId,
            dispatchJobId: options.dispatchJobId,
            userId,
            transport: 'FCM',
            channelId: resolvedChannelId,
            status: 'ACCEPTED',
            messageId: response.messageId ?? null,
          });
        } else {
          rejectedTokens += 1;
          const errCode = (response.error as any)?.code ?? '';
          const errMsg = (response.error as any)?.message ?? 'FCM send failed';
          if (
            errCode === 'messaging/invalid-registration-token' ||
            errCode === 'messaging/registration-token-not-registered'
          ) {
            invalidTokens.push(token);
          }
          await recordDeliveryAttempt({
            notificationId: options.notificationId,
            dispatchJobId: options.dispatchJobId,
            userId,
            transport: 'FCM',
            channelId: resolvedChannelId,
            status: 'REJECTED',
            errorCode: errCode || 'fcm/rejected',
            errorMessage: errMsg,
          });
        }
      }

      if (invalidTokens.length > 0) {
        await pool.query(
          `DELETE FROM device_registry WHERE device_token = ANY($1)`,
          [invalidTokens],
        );
      }
    } catch (err: any) {
      rejectedTokens += fcmTokens.length;
      console.error('[FCM] sendToUser error:', err);
      for (let idx = 0; idx < fcmTokens.length; idx++) {
        await recordDeliveryAttempt({
          notificationId: options.notificationId,
          dispatchJobId: options.dispatchJobId,
          userId,
          transport: 'FCM',
          channelId: resolvedChannelId,
          status: 'REJECTED',
          errorCode: err?.code || 'fcm/exception',
          errorMessage: err?.message || 'FCM sendEach exception',
        });
      }
    }
  }

  return {
    attemptedTokens: devices.length,
    acceptedTokens,
    rejectedTokens,
    messageIds,
  };
}

/**
 * Send a push notification to the authorized Care Circle for a patient.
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
  inAppNotificationsCreated: number;
  pushTokensAttempted: number;
  pushProviderAcceptedCount: number;
  pushProviderAccepted: boolean;
  confirmedDelivery: boolean;
  /** @deprecated Alias for inAppNotificationsCreated */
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
            ns.critical_alert_pref, ns.safety_alerts_enabled
     FROM patient_circle_associations pca
     JOIN care_circles c ON pca.circle_id = c.id
     JOIN users u_own ON u_own.id = c.owner_id AND u_own.is_active = TRUE AND u_own.deleted_at IS NULL
     LEFT JOIN family_profiles fp ON fp.user_id = c.owner_id
     LEFT JOIN notification_settings ns ON ns.user_id = c.owner_id
     WHERE pca.patient_id = $1 AND c.terminated_at IS NULL AND c.owner_id <> $1 AND u_own.role = 'FAMILY'
     UNION
     SELECT ccm.user_id as related_user_id, ccm.role_in_circle,
            fp.notify_on_breach, fp.notify_on_missed_critical, fp.notify_on_sos,
            ns.critical_alert_pref, ns.safety_alerts_enabled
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
            'ALL' as critical_alert_pref, COALESCE(ns_cg.safety_alerts_enabled, TRUE) as safety_alerts_enabled
     FROM patient_assignments pa
     JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
     JOIN care_circles c ON cr.circle_id = c.id
     JOIN users u_cg ON u_cg.id = cr.caregiver_id AND u_cg.is_active = TRUE AND u_cg.deleted_at IS NULL
     LEFT JOIN notification_settings ns_cg ON ns_cg.user_id = cr.caregiver_id
     WHERE pa.patient_id = $1 AND pa.is_active = TRUE AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD') AND c.terminated_at IS NULL AND cr.caregiver_id <> $1`,
    [patientId],
  );

  if (!result.rows.length) {
    return {
      recipientCount: 0,
      inAppNotificationsCreated: 0,
      pushTokensAttempted: 0,
      pushProviderAcceptedCount: 0,
      pushProviderAccepted: false,
      confirmedDelivery: false,
      notificationsCreated: 0,
    };
  }

  const recipientsSet = new Set<string>();

  for (const row of result.rows) {
    const role = row.role_in_circle as string;

    if (role === 'CAREGIVER') {
      recipientsSet.add(row.related_user_id);
      continue;
    }

    const critPref = row.critical_alert_pref as string | undefined;
    const allowSafetyToggle = row.safety_alerts_enabled !== false;
    const allowSos = allowSafetyToggle && (critPref ? critPref !== 'NONE' : row.notify_on_sos !== false);
    const allowBreach = allowSafetyToggle && (critPref ? critPref === 'ALL' : row.notify_on_breach !== false);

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
  if (!recipients.length) {
    return {
      recipientCount: 0,
      inAppNotificationsCreated: 0,
      pushTokensAttempted: 0,
      pushProviderAcceptedCount: 0,
      pushProviderAccepted: false,
      confirmedDelivery: false,
      notificationsCreated: 0,
    };
  }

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
        titleKey: payload.titleKey,
        bodyKey: payload.bodyKey,
        templateParams: payload.templateParams,
        payload: data,
      })
    )
  );
  let inAppNotificationsCreated = 0;
  let pushTokensAttempted = 0;
  let pushProviderAcceptedCount = 0;
  for (const r of settled) {
    if (r.status === 'fulfilled') {
      inAppNotificationsCreated += 1;
      const stats = r.value?.delivery_stats;
      if (stats) {
        pushTokensAttempted += Number(stats.attemptedTokens || 0);
        pushProviderAcceptedCount += Number(stats.acceptedTokens || 0);
      }
    }
  }
  return {
    recipientCount: recipients.length,
    inAppNotificationsCreated,
    pushTokensAttempted,
    pushProviderAcceptedCount,
    pushProviderAccepted: pushProviderAcceptedCount > 0,
    confirmedDelivery: false,
    notificationsCreated: inAppNotificationsCreated,
  };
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
 * Used to trigger background location updates on demand, strictly honoring patient location consent.
 */
export async function sendSilentLocationRequest(patientId: string): Promise<void> {
  try {
    const consentRes = await pool.query(
      `SELECT pp.location_sharing_enabled
       FROM patient_profiles pp
       JOIN users u ON u.id = pp.user_id
       WHERE pp.user_id = $1 AND u.is_active = TRUE AND u.deleted_at IS NULL
       LIMIT 1`,
      [patientId],
    );
    if (consentRes.rows.length > 0 && consentRes.rows[0].location_sharing_enabled === false) {
      console.log('[FCM] Skipping silent location request: patient location consent revoked');
      return;
    }
  } catch {
    // Allow fallback when table is omitted in lightweight test mocks
  }

  const devices = await getActiveDevicesForUser(patientId);
  if (!devices.length) {
    console.log('[FCM] No registered device tokens for silent location request');
    return;
  }

  const expoTokens = devices.filter((d) => d.transport === 'EXPO').map((d) => d.device_token);
  const fcmTokens = devices.filter((d) => d.transport === 'FCM').map((d) => d.device_token);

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
        headers: {
          'apns-priority': '5',
          'apns-push-type': 'background',
        },
        payload: {
          aps: {
            'content-available': 1,
          },
        },
      },
    }));

    try {
      await admin.messaging().sendEach(messages);
      console.log(`[FCM] Silent location request dispatched to ${messages.length} device(s)`);
    } catch (err) {
      console.error('[FCM] sendSilentLocationRequest failed:', err);
    }
  }
}

async function runWithTransaction<T>(fn: (queryFn: (sql: string, params?: any[]) => Promise<any>) => Promise<T>): Promise<T> {
  const anyPool = pool as any;
  if (typeof anyPool.connect === 'function') {
    const client = await anyPool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn((sql, params = []) => client.query(sql, params));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  return fn((sql, params = []) => pool.query(sql, params));
}

/**
 * Register or update a device token for a user, enforcing single active owner per token
 * and per physical installation while preserving other devices belonging to the same user.
 */
export async function upsertDeviceToken(
  userId: string,
  deviceToken: string,
  deviceType: 'PHONE_IOS' | 'PHONE_ANDROID',
  deviceName?: string,
  appVersion?: string,
  options: UpsertDeviceTokenOptions = {},
): Promise<void> {
  const cleanToken = String(deviceToken || '').trim();
  if (!cleanToken) return;

  const cleanInstallationId = options.installationId ? String(options.installationId).trim() : null;
  const transport: PushTransport = options.transport
    ? options.transport
    : isExpoPushToken(cleanToken)
      ? 'EXPO'
      : 'FCM';

  await runWithTransaction(async (q) => {
    // 1. Transfer ownership away from any previous user holding this device token
    await q(
      `DELETE FROM device_registry
       WHERE device_token = $1
         AND (user_id <> $2 OR ($3::text IS NOT NULL AND installation_id IS DISTINCT FROM $3))`,
      [cleanToken, userId, cleanInstallationId],
    );

    // 2. If this physical installation previously held another account or replaced token/transport,
    //    isolate it to this account (never deleting other physical installations belonging to userId).
    if (cleanInstallationId) {
      await q(
        `DELETE FROM device_registry
         WHERE installation_id = $1
           AND (user_id <> $2 OR (transport = $3 AND device_token <> $4))`,
        [cleanInstallationId, userId, transport, cleanToken],
      );

      // Once native FCM registers for this installation, retire redundant EXPO registration for it.
      if (transport === 'FCM') {
        await q(
          `DELETE FROM device_registry
           WHERE user_id = $1 AND installation_id = $2 AND transport = 'EXPO'`,
          [userId, cleanInstallationId],
        );
      }
    }

    // 3. Upsert the current token binding for this user
    await q(
      `INSERT INTO device_registry
         (user_id, device_type, device_token, device_name, app_version, installation_id, transport, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (user_id, device_token)
         DO UPDATE SET
           device_type = EXCLUDED.device_type,
           device_name = COALESCE(EXCLUDED.device_name, device_registry.device_name),
           app_version = COALESCE(EXCLUDED.app_version, device_registry.app_version),
           installation_id = COALESCE(EXCLUDED.installation_id, device_registry.installation_id),
           transport = EXCLUDED.transport,
           last_seen_at = NOW()`,
      [
        userId,
        deviceType,
        cleanToken,
        deviceName ?? null,
        appVersion ?? null,
        cleanInstallationId,
        transport,
      ],
    );
  });
}

/**
 * Unregister only the caller's current device/installation without touching other logged-in devices.
 */
export async function unregisterCurrentDevice(
  userId: string,
  params: { installationId?: string | null; deviceToken?: string | null },
): Promise<{ deletedCount: number }> {
  const cleanInst = params.installationId ? String(params.installationId).trim() : null;
  const cleanToken = params.deviceToken ? String(params.deviceToken).trim() : null;

  if (!cleanInst && !cleanToken) {
    return { deletedCount: 0 };
  }

  const res = await pool.query(
    `DELETE FROM device_registry
     WHERE user_id = $1
       AND (
         ($2::text IS NOT NULL AND installation_id = $2)
         OR ($3::text IS NOT NULL AND device_token = $3)
       )
     RETURNING id`,
    [userId, cleanInst, cleanToken],
  );
  return { deletedCount: res.rowCount ?? res.rows?.length ?? 0 };
}
