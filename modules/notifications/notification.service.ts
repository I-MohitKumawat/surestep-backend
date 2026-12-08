import { z } from 'zod';
import pool from '../../db/config';
import { AppError } from '../../shared/errors/AppError';
import { formatBackendTemplate, type TemplateParams } from '../../shared/i18n/notifications';
import { resolveAppLocale } from '../../shared/constants/languages';
import { sendToUser } from './fcm.service';

export interface CreateNotificationInput {
  userId: string;
  recipientRole?: string;
  patientId?: string;
  notificationType?: string;
  priority?: string;
  actionLink?: string;
  title: string;
  body: string;
  titleKey?: string;
  bodyKey?: string;
  templateParams?: TemplateParams;
  payload?: Record<string, any>;
  alertId?: string;
  isTest?: boolean;
}

const VALID_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENSITIVE_COORD_KEYS = new Set([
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

export function sanitizeNotificationPayload(raw: any): Record<string, any> {
  let obj: Record<string, any> = {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed;
      }
    } catch {
      obj = {};
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw;
  }

  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE_COORD_KEYS.has(k.toLowerCase())) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = sanitizeNotificationPayload(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Checks if current time is within quiet hours.
 * Expects times in 'HH:MM:SS' format.
 */
export function isWithinQuietHours(start: string | null, end: string | null): boolean {
  if (!start || !end) return false;
  const now = new Date();
  // Get time string in HH:MM:SS format
  const timeStr = now.toTimeString().split(' ')[0];
  if (start <= end) {
    return timeStr >= start && timeStr <= end;
  } else {
    // Overlap midnight (e.g. 22:00:00 to 06:00:00)
    return timeStr >= start || timeStr <= end;
  }
}

/**
 * Get or create notification settings for a user.
 */
export async function getOrCreateNotificationSettings(userId: string): Promise<any> {
  const { rows } = await pool.query(
    'SELECT * FROM notification_settings WHERE user_id = $1',
    [userId]
  );

  if (rows[0]) return rows[0];

  // Fetch active role from users
  const roleRes = await pool.query(
    'SELECT role FROM users WHERE id = $1 LIMIT 1',
    [userId]
  );
  const role = roleRes.rows[0]?.role || 'PATIENT';

  let defaultDigestFreq = 'DAILY';
  let defaultCriticalPref = 'ALL';
  if (role === 'FAMILY') {
    const fpRes = await pool.query(
      `SELECT notify_on_breach, notify_on_sos, notify_on_daily_digest, digest_frequency
       FROM family_profiles WHERE user_id = $1 LIMIT 1`,
      [userId],
    ).catch(() => ({ rows: [] as any[] }));
    const fp = fpRes.rows[0];
    if (fp) {
      if (fp.notify_on_daily_digest === false) {
        defaultDigestFreq = 'NONE';
      } else if (fp.digest_frequency === 'DAILY' || fp.digest_frequency === 'WEEKLY') {
        defaultDigestFreq = fp.digest_frequency;
      }
      if (fp.notify_on_sos === false) {
        defaultCriticalPref = 'NONE';
      } else if (fp.notify_on_breach === false) {
        defaultCriticalPref = 'SOS_ONLY';
      }
    }
  }

  // Create default settings based on role
  const safetyDefault = role === 'FAMILY' ? defaultCriticalPref !== 'NONE' : true;
  const insertRes = await pool.query(
    `INSERT INTO notification_settings (
      user_id, role,
      reminder_sounds, reminder_vibration, reminder_volume, reminder_frequency,
      alert_categories, quiet_hours_start, quiet_hours_end, escalation_pref,
      digest_frequency, critical_alert_pref,
      safety_alerts_enabled, routine_reminders_enabled, care_circle_updates_enabled, general_updates_enabled
    ) VALUES (
      $1, $2,
      TRUE, TRUE, 1.0, 5,
      '["GEOFENCE", "SOS", "OFFLINE", "ROUTINE", "CARE_CIRCLE", "GENERAL"]'::jsonb, NULL, NULL, 'IMMEDIATE',
      $3, $4,
      $5, TRUE, TRUE, TRUE
    ) RETURNING *`,
    [userId, role, defaultDigestFreq, defaultCriticalPref, safetyDefault]
  );

  return insertRes.rows[0];
}

const NotificationSettingsPatchSchema = z.object({
  reminder_sounds: z.boolean().optional(),
  reminder_vibration: z.boolean().optional(),
  alert_categories: z.array(z.enum(['GEOFENCE', 'SOS', 'OFFLINE', 'ROUTINE', 'CARE_CIRCLE', 'GENERAL'])).optional(),
  digest_frequency: z.enum(['NONE', 'DAILY', 'WEEKLY']).optional(),
  critical_alert_pref: z.enum(['ALL', 'SOS_ONLY', 'NONE']).optional(),
  reminder_volume: z.number().min(0).max(1).optional(),
  reminder_frequency: z.number().int().min(1).max(60).optional(),
  quiet_hours_start: z.string().nullable().optional(),
  quiet_hours_end: z.string().nullable().optional(),
  escalation_pref: z.string().optional(),
  safety_alerts_enabled: z.boolean().optional(),
  routine_reminders_enabled: z.boolean().optional(),
  care_circle_updates_enabled: z.boolean().optional(),
  general_updates_enabled: z.boolean().optional(),
}).strict();

/**
 * Update notification settings with role-field enforcement and partial semantics.
 * Hidden legacy columns are never reset when omitted.
 */
export async function updateNotificationSettings(
  userId: string,
  rawData: any,
  options: { skipFamilyMirror?: boolean } = {},
): Promise<any> {
  const current = await getOrCreateNotificationSettings(userId);

  const parsed = NotificationSettingsPatchSchema.safeParse(rawData ?? {});
  if (!parsed.success) {
    throw new AppError(
      'VALIDATION_ERROR',
      parsed.error.issues.map((e: any) => e.message).join(', ') || 'Invalid notification preference fields',
      400,
    );
  }
  const data = parsed.data;
  const role = (current.role || 'PATIENT').toUpperCase();

  // Role-field authorization (preferences never grant cross-role patient/circle authority)
  if (role === 'PATIENT') {
    if (
      data.digest_frequency !== undefined ||
      data.critical_alert_pref !== undefined ||
      data.alert_categories !== undefined ||
      data.escalation_pref !== undefined
    ) {
      throw new AppError('FORBIDDEN', 'Patients can only update patient sound and vibration preferences', 403);
    }
  } else if (role === 'FAMILY') {
    if (
      data.alert_categories !== undefined ||
      data.reminder_sounds !== undefined ||
      data.reminder_vibration !== undefined ||
      data.escalation_pref !== undefined
    ) {
      throw new AppError('FORBIDDEN', 'Family members can only update digest and urgent notification preferences', 403);
    }
  } else if (role === 'CAREGIVER') {
    if (
      data.digest_frequency !== undefined ||
      data.critical_alert_pref !== undefined ||
      data.escalation_pref !== undefined
    ) {
      throw new AppError('FORBIDDEN', 'Caregivers can only update supported alert category preferences', 403);
    }
  }

  const allowed = [
    'reminder_sounds', 'reminder_vibration', 'reminder_volume', 'reminder_frequency',
    'alert_categories', 'quiet_hours_start', 'quiet_hours_end', 'escalation_pref',
    'digest_frequency', 'critical_alert_pref',
    'safety_alerts_enabled', 'routine_reminders_enabled', 'care_circle_updates_enabled', 'general_updates_enabled'
  ] as const;

  const fields: string[] = [];
  const values: any[] = [];
  let i = 1;

  for (const key of allowed) {
    if ((data as any)[key] !== undefined) {
      fields.push(`${key} = $${i++}`);
      values.push(key === 'alert_categories' ? JSON.stringify([...new Set((data as any)[key])]) : (data as any)[key]);
    }
  }

  if (fields.length === 0) return current;

  values.push(userId);
  const { rows } = await pool.query(
    `UPDATE notification_settings SET ${fields.join(', ')}, updated_at = NOW() WHERE user_id = $${i} RETURNING *`,
    values
  );

  const updated = rows[0] || current;

  if (!options.skipFamilyMirror && updated?.role === 'FAMILY') {
    const mirrorDigestEnabled = updated.digest_frequency !== 'NONE';
    const mirrorDigestFreq = updated.digest_frequency === 'WEEKLY' ? 'WEEKLY' : 'DAILY';
    const safetyAllowed = updated.safety_alerts_enabled !== false;
    const mirrorSos = safetyAllowed && updated.critical_alert_pref !== 'NONE';
    const mirrorBreach = safetyAllowed && updated.critical_alert_pref === 'ALL';
    await pool.query(
      `UPDATE family_profiles
       SET notify_on_daily_digest = $2,
           digest_frequency = $3,
           notify_on_sos = $4,
           notify_on_breach = $5,
           updated_at = NOW()
       WHERE user_id = $1`,
      [userId, mirrorDigestEnabled, mirrorDigestFreq, mirrorSos, mirrorBreach],
    ).catch(() => undefined);
  }

  return updated;
}

export function shouldDeliverRemotePush(
  settings: any,
  notificationType: string,
  priority: string = 'MEDIUM',
  isTest: boolean = false,
): boolean {
  if (!settings) return true;
  if (isTest) return true;

  const upperType = String(notificationType || 'GENERAL').toUpperCase();
  const isSos = upperType.includes('SOS');
  const isGeofence = upperType.includes('ZONE') || upperType.includes('BREACH') || upperType.includes('GEOFENCE');
  const isOffline = upperType.includes('OFFLINE') || upperType.includes('NO_SIGNAL') || upperType.includes('BATTERY');
  const isSafety = isSos || isGeofence || isOffline;
  const isRoutine = upperType.includes('ROUTINE') || upperType.includes('MEDICATION') || upperType.includes('TASK');
  const isCareCircle =
    upperType.includes('CARE_CIRCLE') ||
    upperType.includes('CARE_REQUEST') ||
    upperType.includes('INVITATION') ||
    upperType.includes('RELATIONSHIP') ||
    upperType.includes('PERMISSION') ||
    upperType.includes('ASSIGNMENT') ||
    upperType.includes('CAPABILITY') ||
    upperType.includes('MEMORY');
  const isCriticalEvent = isSos || isGeofence || priority === 'HIGH';

  if (isSafety && settings.safety_alerts_enabled === false) return false;
  if (isRoutine && settings.routine_reminders_enabled === false) return false;
  if (isCareCircle && settings.care_circle_updates_enabled === false) return false;
  if (!isSafety && !isRoutine && !isCareCircle && upperType !== 'DIGEST' && settings.general_updates_enabled === false) {
    return false;
  }

  if (settings.role === 'CAREGIVER') {
    const categories: string[] = Array.isArray(settings.alert_categories)
      ? settings.alert_categories
      : [];
    const mappedCategory = isSos
      ? 'SOS'
      : isGeofence
        ? 'GEOFENCE'
        : isOffline
          ? 'OFFLINE'
          : isRoutine
            ? 'ROUTINE'
            : null;

    if (mappedCategory && categories.length > 0 && !categories.includes(mappedCategory)) {
      return false;
    }

    if (!isSos && priority !== 'HIGH') {
      if (isWithinQuietHours(settings.quiet_hours_start, settings.quiet_hours_end)) {
        return false;
      }
    }
  } else if (settings.role === 'FAMILY') {
    if (upperType === 'DIGEST') {
      return settings.digest_frequency !== 'NONE';
    }
    if (isCriticalEvent) {
      if (settings.critical_alert_pref === 'NONE') return false;
      if (settings.critical_alert_pref === 'SOS_ONLY' && !isSos) return false;
    }
    if (!isSos && priority !== 'HIGH') {
      if (isWithinQuietHours(settings.quiet_hours_start, settings.quiet_hours_end)) {
        return false;
      }
    }
  } else if (settings.role === 'PATIENT') {
    if (!isSos && priority !== 'HIGH') {
      if (isWithinQuietHours(settings.quiet_hours_start, settings.quiet_hours_end)) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Creates a notification log, emits a real-time WebSocket event,
 * and sends an FCM push notification to the user's devices if permitted by settings.
 */
export async function createInAppNotification(input: CreateNotificationInput): Promise<any> {
  const {
    userId,
    recipientRole = null,
    patientId = null,
    notificationType = 'GENERAL',
    priority = 'MEDIUM',
    actionLink = null,
    title,
    body,
    titleKey = null,
    bodyKey = null,
    templateParams = {},
    payload = {},
    alertId = null,
    isTest = false,
  } = input;

  const cleanPayload = sanitizeNotificationPayload(payload);
  const cleanTemplateParams = sanitizeNotificationPayload(templateParams);
  const resolvedPatientId =
    patientId ??
    (typeof cleanPayload.patientId === 'string' && VALID_UUID_RE.test(cleanPayload.patientId)
      ? cleanPayload.patientId
      : typeof cleanPayload.patient_id === 'string' && VALID_UUID_RE.test(cleanPayload.patient_id)
        ? cleanPayload.patient_id
        : null);
  const resolvedAlertId =
    alertId ??
    (typeof cleanPayload.alertId === 'string' && VALID_UUID_RE.test(cleanPayload.alertId)
      ? cleanPayload.alertId
      : typeof cleanPayload.alert_id === 'string' && VALID_UUID_RE.test(cleanPayload.alert_id)
        ? cleanPayload.alert_id
        : null);

  try {
    // 1. Fetch user's settings and app_locale
    const [settings, localeRes] = await Promise.all([
      getOrCreateNotificationSettings(userId),
      pool.query(`SELECT app_locale FROM users WHERE id = $1 LIMIT 1`, [userId]).catch(() => ({ rows: [] as any[] })),
    ]);
    const recipientLocale = resolveAppLocale(localeRes.rows[0]?.app_locale);
    const shouldSendPush = shouldDeliverRemotePush(settings, notificationType, priority, Boolean(isTest));

    const renderedTitle = titleKey
      ? formatBackendTemplate(titleKey, recipientLocale, cleanTemplateParams, title)
      : title;
    const renderedBody = bodyKey
      ? formatBackendTemplate(bodyKey, recipientLocale, cleanTemplateParams, body)
      : body;

    // 2. Insert into notification_logs database table
    const effectiveRole = recipientRole || settings.role;
    const result = await pool.query(
      `INSERT INTO notification_logs (
        user_id, alert_id, channel, title, body, title_key, body_key, template_params,
        payload, delivered, delivered_at, recipient_role, patient_id, notification_type, priority, action_link, is_test
      ) VALUES ($1, $2, 'WEBSOCKET', $3, $4, $5, $6, $7, $8, TRUE, NOW(), $9, $10, $11, $12, $13, $14)
      RETURNING *`,
      [
        userId,
        resolvedAlertId,
        renderedTitle,
        renderedBody,
        titleKey,
        bodyKey,
        JSON.stringify(cleanTemplateParams),
        JSON.stringify(cleanPayload),
        effectiveRole,
        resolvedPatientId,
        notificationType,
        priority,
        actionLink,
        Boolean(isTest),
      ]
    );
    const rawNotification = result.rows[0];
    const [notification] = await resolveNotificationsAccessForCaller(
      [rawNotification],
      { id: userId, role: effectiveRole },
    );

    // 3. Broadcast sanitized, server-authorized payload via WebSocket to the user's personal room
    try {
      const { io } = await import('../../server');
      if (io) {
        io.to(`user:${userId}`).emit('notification:new', notification);
        console.log(`[WebSocket] Dispatched notification:new to user:${userId}`);
      }
    } catch (wsErr) {
      console.warn('[NotificationService] WebSocket broadcast failed:', wsErr);
    }

    // 4. Send lock-screen-safe FCM Push Notification if permitted
    let deliveryStats: { attemptedTokens: number; acceptedTokens: number; rejectedTokens: number; messageIds?: string[] } = {
      attemptedTokens: 0,
      acceptedTokens: 0,
      rejectedTokens: 0,
    };
    if (shouldSendPush) {
      try {
        const dataPayload: Record<string, string> = {
          notification_id: String(notification.id),
          recipient_user_id: String(userId),
          notification_type: notificationType,
          priority,
        };
        if (notification.content_access_allowed && actionLink) {
          dataPayload.action_link = actionLink;
        }
        if (resolvedAlertId) dataPayload.alert_id = String(resolvedAlertId);
        if (resolvedPatientId) dataPayload.patient_id = String(resolvedPatientId);

        if (notification.content_access_allowed) {
          Object.entries(cleanPayload).forEach(([key, val]) => {
            if (SENSITIVE_COORD_KEYS.has(key.toLowerCase())) return;
            dataPayload[key] = typeof val === 'object' ? JSON.stringify(val) : String(val);
          });
        }

        deliveryStats = await sendToUser(
          userId,
          {
            title: notification.content_access_allowed
              ? renderedTitle
              : formatBackendTemplate('push.defaultTitle', recipientLocale),
            body: notification.content_access_allowed
              ? renderedBody
              : formatBackendTemplate('push.defaultBody', recipientLocale),
            data: dataPayload,
          },
          {
            notificationId: String(notification.id),
            lockScreenSafe: true,
            locale: recipientLocale,
          },
        );

        if (deliveryStats.attemptedTokens > 0 || deliveryStats.acceptedTokens > 0) {
          await pool.query(
            `UPDATE notification_logs
             SET push_dispatched_at = COALESCE(push_dispatched_at, NOW()),
                 push_accepted_count = COALESCE(push_accepted_count, 0) + $2
             WHERE id = $1`,
            [notification.id, Number(deliveryStats.acceptedTokens || 0)],
          ).catch(() => {});
        }
      } catch (fcmErr) {
        console.warn('[NotificationService] FCM push notification dispatch failed:', fcmErr);
      }
    } else {
      console.log(`[NotificationService] FCM push skipped for user ${userId} per notification settings`);
    }

    return {
      ...notification,
      delivery_stats: deliveryStats,
    };
  } catch (err) {
    console.error('[NotificationService] Failed to create notification:', err);
    throw err;
  }
}

async function checkPatientAccessForUser(
  caller: { id: string; role: string },
  patientId: string,
  circleId?: string | null,
  nType?: string,
): Promise<boolean> {
  if (!VALID_UUID_RE.test(patientId)) return false;
  if (caller.id === patientId) return true;

  if (caller.role === 'CAREGIVER') {
    const assignRes = await pool.query(
      `SELECT 1
       FROM patient_assignments pa
       JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
       JOIN care_circles c ON cr.circle_id = c.id
       WHERE cr.caregiver_id = $1
         AND pa.patient_id = $2
         AND ($3::uuid IS NULL OR cr.circle_id = $3)
         AND pa.is_active = TRUE
         AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
         AND c.terminated_at IS NULL
       LIMIT 1`,
      [caller.id, patientId, circleId && VALID_UUID_RE.test(circleId) ? circleId : null],
    );
    if (assignRes.rows.length > 0) return true;

    // Pending/active care-request notification scoped specifically to this caregiver & patient
    if (nType && nType.includes('REQUEST')) {
      const reqRes = await pool.query(
        `SELECT 1 FROM care_requests
         WHERE caregiver_id = $1 AND patient_id = $2 AND status IN ('PENDING', 'ACCEPTED')
         LIMIT 1`,
        [caller.id, patientId],
      ).catch(() => ({ rows: [] as any[] }));
      return reqRes.rows.length > 0;
    }
    return false;
  }

  const circleRes = await pool.query(
    `SELECT 1
     FROM patient_circle_associations pca
     JOIN care_circles c ON pca.circle_id = c.id
     WHERE pca.patient_id = $1
       AND ($2::uuid IS NULL OR c.id = $2)
       AND c.terminated_at IS NULL
       AND (
         c.owner_id = $3
         OR EXISTS (
           SELECT 1 FROM care_circle_members m
           WHERE m.circle_id = c.id AND m.user_id = $3
         )
       )
     LIMIT 1`,
    [patientId, circleId && VALID_UUID_RE.test(circleId) ? circleId : null, caller.id],
  );
  return circleRes.rows.length > 0;
}

async function checkCircleAccessForUser(
  caller: { id: string; role: string },
  circleId: string,
): Promise<boolean> {
  if (!VALID_UUID_RE.test(circleId)) return false;
  const res = await pool.query(
    `SELECT 1
     FROM care_circles c
     WHERE c.id = $1
       AND c.terminated_at IS NULL
       AND (
         c.owner_id = $2
         OR EXISTS (
           SELECT 1 FROM care_circle_members m
           WHERE m.circle_id = c.id AND m.user_id = $2
         )
         OR EXISTS (
           SELECT 1 FROM patient_circle_associations pca
           WHERE pca.circle_id = c.id AND pca.patient_id = $2
         )
       )
     LIMIT 1`,
    [circleId, caller.id],
  );
  return res.rows.length > 0;
}

/**
 * Evaluates current server-side authorization for each notification log row
 * and redacts protected title, body, payload, and references when denied.
 */
export async function resolveNotificationsAccessForCaller(
  rows: any[],
  caller: { id: string; role: string },
): Promise<any[]> {
  const patientCache = new Map<string, boolean>();
  const circleCache = new Map<string, boolean>();
  const alertMetaCache = new Map<string, { patient_id: string | null; circle_id: string | null }>();

  const out: any[] = [];
  for (const row of rows) {
    if (!row || row.user_id !== caller.id) continue;

    const cleanPayload = sanitizeNotificationPayload(row.payload);
    const nType = String(row.notification_type || 'GENERAL').toUpperCase();

    let patientId: string | null =
      (typeof row.patient_id === 'string' && VALID_UUID_RE.test(row.patient_id) && row.patient_id) ||
      (typeof cleanPayload.patientId === 'string' && VALID_UUID_RE.test(cleanPayload.patientId) && cleanPayload.patientId) ||
      (typeof cleanPayload.patient_id === 'string' && VALID_UUID_RE.test(cleanPayload.patient_id) && cleanPayload.patient_id) ||
      null;

    let circleId: string | null =
      (typeof cleanPayload.circleId === 'string' && VALID_UUID_RE.test(cleanPayload.circleId) && cleanPayload.circleId) ||
      (typeof cleanPayload.circle_id === 'string' && VALID_UUID_RE.test(cleanPayload.circle_id) && cleanPayload.circle_id) ||
      (typeof cleanPayload.params?.circleId === 'string' && VALID_UUID_RE.test(cleanPayload.params.circleId) && cleanPayload.params.circleId) ||
      null;

    const alertId: string | null =
      (typeof row.alert_id === 'string' && VALID_UUID_RE.test(row.alert_id) && row.alert_id) ||
      (typeof cleanPayload.alertId === 'string' && VALID_UUID_RE.test(cleanPayload.alertId) && cleanPayload.alertId) ||
      (typeof cleanPayload.alert_id === 'string' && VALID_UUID_RE.test(cleanPayload.alert_id) && cleanPayload.alert_id) ||
      null;

    // Resolve authoritative alert owner/patient scope if alertId is present
    if (alertId && (!patientId || !circleId)) {
      let meta = alertMetaCache.get(alertId);
      if (!meta) {
        const alertRes = await pool.query(
          `SELECT patient_id, circle_id FROM safety_alerts WHERE id = $1 LIMIT 1`,
          [alertId],
        );
        meta = {
          patient_id: alertRes.rows[0]?.patient_id ?? null,
          circle_id: alertRes.rows[0]?.circle_id ?? null,
        };
        alertMetaCache.set(alertId, meta);
      }
      patientId = patientId ?? meta.patient_id;
      circleId = circleId ?? meta.circle_id;
    }

    let allowed = false;
    if (patientId) {
      const cacheKey = `${patientId}:${circleId ?? ''}:${nType}`;
      let cached = patientCache.get(cacheKey);
      if (cached === undefined) {
        cached = await checkPatientAccessForUser(caller, patientId, circleId, nType);
        patientCache.set(cacheKey, cached);
      }
      allowed = cached;
    } else if (circleId) {
      if (cleanPayload.decision === 'REJECTED') {
        allowed = true;
      } else {
        let cached = circleCache.get(circleId);
        if (cached === undefined) {
          cached = await checkCircleAccessForUser(caller, circleId);
          circleCache.set(circleId, cached);
        }
        allowed = cached;
      }
    } else {
      // Account-only notification (e.g. TEST_NOTIFICATION) with no protected patient or circle reference
      allowed = true;
    }

    if (!allowed) {
      out.push({
        id: row.id,
        user_id: row.user_id,
        alert_id: null,
        patient_id: null,
        channel: row.channel,
        recipient_role: row.recipient_role ?? null,
        notification_type: null,
        priority: null,
        action_link: null,
        title: 'Content unavailable',
        body: 'Current access to this notification is no longer active.',
        title_key: 'notifications.redactedTitle',
        body_key: 'notifications.redactedBody',
        template_params: {},
        payload: { redacted: true },
        delivered: Boolean(row.delivered),
        is_read: Boolean(row.is_read),
        read_at: row.read_at ?? null,
        is_test: Boolean(row.is_test),
        created_at: row.created_at,
        content_access_allowed: false,
      });
    } else {
      const cleanParams = sanitizeNotificationPayload(row.template_params);
      out.push({
        ...row,
        patient_id: patientId ?? row.patient_id ?? null,
        alert_id: alertId ?? row.alert_id ?? null,
        title_key: row.title_key ?? null,
        body_key: row.body_key ?? null,
        template_params: cleanParams,
        payload: cleanPayload,
        content_access_allowed: true,
      });
    }
  }

  return out;
}

export async function getUnreadNotificationCount(userId: string): Promise<number> {
  const res = await pool.query(
    `SELECT COUNT(*)::int AS unread_count
     FROM notification_logs
     WHERE user_id = $1 AND is_read = FALSE`,
    [userId],
  );
  return Number(res.rows[0]?.unread_count ?? 0);
}

export async function getNotificationHistoryPage(
  userId: string,
  role: string,
  params: { limit?: number; cursor?: string } = {},
) {
  const limit = Math.min(Math.max(Number(params.limit) || 30, 1), 100);
  const queryParams: any[] = [userId];
  let whereClause = `user_id = $1`;

  if (params.cursor) {
    const parts = String(params.cursor).split('|');
    const cursorDate = new Date(parts[0]);
    if (Number.isNaN(cursorDate.getTime())) {
      throw new AppError('VALIDATION_ERROR', 'Invalid notification history cursor', 400);
    }
    const cursorIso = cursorDate.toISOString();
    const cursorId = parts[1];
    if (cursorId && VALID_UUID_RE.test(cursorId)) {
      queryParams.push(cursorIso, cursorId);
      whereClause += ` AND (created_at, id) < ($2::timestamptz, $3::uuid)`;
    } else {
      queryParams.push(cursorIso);
      whereClause += ` AND created_at < $2::timestamptz`;
    }
  }

  queryParams.push(limit + 1);
  const limitIdx = queryParams.length;

  const [historyRes, unread_count] = await Promise.all([
    pool.query(
      `SELECT * FROM notification_logs
       WHERE ${whereClause}
       ORDER BY created_at DESC, id DESC
       LIMIT $${limitIdx}`,
      queryParams,
    ),
    getUnreadNotificationCount(userId),
  ]);

  const has_more = historyRes.rows.length > limit;
  const rawSlice = has_more ? historyRes.rows.slice(0, limit) : historyRes.rows;
  const notifications = await resolveNotificationsAccessForCaller(rawSlice, { id: userId, role });
  const last = rawSlice[rawSlice.length - 1];
  const next_cursor = has_more && last ? `${new Date(last.created_at).toISOString()}|${last.id}` : null;

  return { notifications, unread_count, has_more, next_cursor };
}

export async function getNotificationDetailForUser(
  notificationId: string,
  caller: { id: string; role: string },
) {
  if (!VALID_UUID_RE.test(notificationId)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid notification ID', 400);
  }
  const res = await pool.query(
    `SELECT * FROM notification_logs WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [notificationId, caller.id],
  );
  if (!res.rows[0]) {
    throw new AppError('NOT_FOUND', 'Notification not found', 404);
  }
  const [notification] = await resolveNotificationsAccessForCaller([res.rows[0]], caller);
  return notification;
}

export async function markNotificationReadForUser(
  notificationId: string,
  caller: { id: string; role: string },
) {
  if (!VALID_UUID_RE.test(notificationId)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid notification ID', 400);
  }
  const res = await pool.query(
    `UPDATE notification_logs
     SET is_read = TRUE, read_at = COALESCE(read_at, NOW()), opened = TRUE, opened_at = COALESCE(opened_at, NOW())
     WHERE id = $1 AND user_id = $2
     RETURNING *`,
    [notificationId, caller.id],
  );
  if (!res.rows[0]) {
    throw new AppError('NOT_FOUND', 'Notification not found', 404);
  }

  const [[notification], unread_count] = await Promise.all([
    resolveNotificationsAccessForCaller([res.rows[0]], caller),
    getUnreadNotificationCount(caller.id),
  ]);

  try {
    const { io } = await import('../../server');
    io?.to(`user:${caller.id}`).emit('notification:read', {
      notificationId,
      unread_count,
    });
  } catch (_) {}

  return { notification, unread_count };
}

export async function markAllNotificationsReadForUser(userId: string) {
  const res = await pool.query(
    `UPDATE notification_logs
     SET is_read = TRUE, read_at = NOW(), opened = TRUE, opened_at = COALESCE(opened_at, NOW())
     WHERE user_id = $1 AND is_read = FALSE
     RETURNING id`,
    [userId],
  );
  const unread_count = await getUnreadNotificationCount(userId);

  try {
    const { io } = await import('../../server');
    io?.to(`user:${userId}`).emit('notification:read', {
      all: true,
      unread_count,
    });
  } catch (_) {}

  return { marked_count: res.rows.length, unread_count };
}

/**
 * Generates and dispatches scheduled Daily/Weekly family digest summaries.
 * Respects digest_frequency ('DAILY' | 'WEEKLY' | 'NONE'), excludes clinical
 * assessments and GPS coordinates, and deduplicates per user/period.
 */
export async function runDigestSweep(frequency: 'DAILY' | 'WEEKLY'): Promise<{ sentCount: number }> {
  const days = frequency === 'WEEKLY' ? 7 : 1;
  const dateKey = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.APP_TIMEZONE || 'Asia/Kolkata' }).format(new Date());

  const recipientsRes = await pool.query(
    `SELECT DISTINCT u.id AS user_id, u.app_locale, c.id AS circle_id, c.name AS circle_name, pca.patient_id, pu.name AS patient_name
     FROM users u
     LEFT JOIN notification_settings ns ON ns.user_id = u.id
     LEFT JOIN family_profiles fp ON fp.user_id = u.id
     JOIN care_circles c ON c.terminated_at IS NULL
       AND (
         c.owner_id = u.id
         OR EXISTS (SELECT 1 FROM care_circle_members m WHERE m.circle_id = c.id AND m.user_id = u.id)
       )
     JOIN patient_circle_associations pca ON pca.circle_id = c.id
     JOIN users pu ON pu.id = pca.patient_id
     WHERE u.role = 'FAMILY'
       AND u.is_active = TRUE
       AND COALESCE(ns.digest_frequency, fp.digest_frequency, 'DAILY') = $1
       AND COALESCE(fp.notify_on_daily_digest, TRUE) = TRUE`,
    [frequency],
  );

  let sentCount = 0;
  for (const row of recipientsRes.rows) {
    const dedupTag = `${frequency}_${dateKey}_${row.circle_id}_${row.patient_id}`;
    const existsRes = await pool.query(
      `SELECT 1 FROM notification_logs
       WHERE user_id = $1 AND notification_type = 'DIGEST'
         AND payload->>'digest_key' = $2
       LIMIT 1`,
      [row.user_id, dedupTag],
    );
    if (existsRes.rows.length > 0) continue;

    const statsRes = await pool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM routine_occurrences
          WHERE patient_id = $1 AND status = 'COMPLETED'
            AND completed_at >= NOW() - ($2::text || ' days')::interval) AS completed_routines,
         (SELECT COUNT(*)::int FROM safety_alerts
          WHERE patient_id = $1 AND circle_id = $3 AND status <> 'RESOLVED') AS open_incidents`,
      [row.patient_id, String(days), row.circle_id],
    );

    const completedRoutines = Number(statsRes.rows[0]?.completed_routines ?? 0);
    const openIncidents = Number(statsRes.rows[0]?.open_incidents ?? 0);
    const periodKey = days === 1 ? 'notifications.period24Hours' : 'notifications.period7Days';
    const periodLabel = formatBackendTemplate(periodKey, row.app_locale);
    const titleKey = frequency === 'WEEKLY' ? 'notifications.digestWeeklyTitle' : 'notifications.digestDailyTitle';
    const bodyKey = 'notifications.digestBody';
    const templateParams = {
      patientName: row.patient_name,
      completedCount: completedRoutines,
      incidentCount: openIncidents,
      periodLabel,
      periodKey,
    };

    await createInAppNotification({
      userId: row.user_id,
      recipientRole: 'FAMILY',
      patientId: row.patient_id,
      notificationType: 'DIGEST',
      priority: 'LOW',
      titleKey,
      bodyKey,
      templateParams,
      title: `${frequency === 'WEEKLY' ? 'Weekly' : 'Daily'} Summary · ${row.patient_name}`,
      body: `${completedRoutines} completed routines in the last ${days === 1 ? '24 hours' : '7 days'}; ${openIncidents} open safety incidents.`,
      payload: {
        digest_key: dedupTag,
        circleId: row.circle_id,
        patientId: row.patient_id,
        frequency,
      },
    });
    sentCount++;
  }

  return { sentCount };
}

/**
 * Record an authenticated, idempotent client receipt or open acknowledgment for a notification.
 * Only client-submitted RECEIVED/OPENED events advance delivery beyond provider acceptance.
 */
export async function recordNotificationAck(
  notificationId: string,
  caller: { id: string; role: string },
  ackType: 'RECEIVED' | 'OPENED',
  installationId?: string,
) {
  if (!VALID_UUID_RE.test(notificationId)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid notification ID', 400);
  }

  const instKey = installationId && String(installationId).trim()
    ? String(installationId).trim().slice(0, 128)
    : 'unknown';

  const existing = await pool.query(
    `SELECT * FROM notification_logs WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [notificationId, caller.id],
  );
  if (!existing.rows[0]) {
    throw new AppError('NOT_FOUND', 'Notification not found', 404);
  }

  await pool.query(
    `INSERT INTO notification_receipt_acks (notification_id, user_id, installation_id, ack_type, acknowledged_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT ON CONSTRAINT uq_receipt_ack
       DO UPDATE SET acknowledged_at = NOW()`,
    [notificationId, caller.id, instKey, ackType],
  ).catch(() => {});

  const updateRes = ackType === 'OPENED'
    ? await pool.query(
        `UPDATE notification_logs
         SET received_at = COALESCE(received_at, NOW()),
             opened = TRUE,
             opened_at = COALESCE(opened_at, NOW()),
             is_read = TRUE,
             read_at = COALESCE(read_at, NOW())
         WHERE id = $1 AND user_id = $2
         RETURNING *`,
        [notificationId, caller.id],
      )
    : await pool.query(
        `UPDATE notification_logs
         SET received_at = COALESCE(received_at, NOW())
         WHERE id = $1 AND user_id = $2
         RETURNING *`,
        [notificationId, caller.id],
      );

  const row = updateRes.rows[0] || existing.rows[0];
  const [[notification], unread_count] = await Promise.all([
    resolveNotificationsAccessForCaller([row], caller),
    getUnreadNotificationCount(caller.id),
  ]);

  if (ackType === 'OPENED') {
    try {
      const { io } = await import('../../server');
      io?.to(`user:${caller.id}`).emit('notification:read', {
        notificationId,
        unread_count,
      });
    } catch (_) {}
  }

  return {
    notification,
    ack_type: ackType,
    unread_count,
  };
}

/**
 * Aggregate the full SOS / safety alert delivery lifecycle across:
 *   incident_created -> in_app_notifications_created -> push_dispatch_attempted ->
 *   push_provider_accepted -> client_receipt_acknowledged -> opened
 */
export async function getAlertDeliveryStatus(
  alertId: string,
  caller: { id: string; role: string },
) {
  const { authoritativeSafetyService } = await import('../alerts/authoritative-safety.service');
  const alert = await authoritativeSafetyService.getAlertDetail(alertId, caller);

  const logsRes = await pool.query(
    `SELECT
       COUNT(*)::int AS in_app_notifications_created,
       COUNT(*) FILTER (WHERE push_dispatched_at IS NOT NULL)::int AS push_dispatched_count,
       COALESCE(SUM(push_accepted_count), 0)::int AS push_provider_accepted_count,
       COUNT(*) FILTER (WHERE received_at IS NOT NULL)::int AS client_receipt_acknowledged_count,
       COUNT(*) FILTER (WHERE opened = TRUE)::int AS opened_count
     FROM notification_logs
     WHERE alert_id = $1`,
    [alertId],
  );

  const attemptsRes = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE nda.status IN ('ACCEPTED', 'REJECTED'))::int AS push_tokens_attempted,
       COUNT(*) FILTER (WHERE nda.status = 'ACCEPTED')::int AS accepted_attempts,
       COUNT(*) FILTER (WHERE nda.status = 'REJECTED')::int AS rejected_attempts
     FROM notification_delivery_attempts nda
     JOIN notification_logs nl ON nl.id = nda.notification_id
     WHERE nl.alert_id = $1`,
    [alertId],
  ).catch(() => ({ rows: [] as any[] }));

  const summary = logsRes.rows[0] || {};
  const attempts = attemptsRes.rows[0] || {};

  const inAppCreated = Number(summary.in_app_notifications_created ?? 0);
  const pushDispatchedCount = Number(summary.push_dispatched_count ?? 0);
  const pushTokensAttempted = Number(attempts.push_tokens_attempted ?? pushDispatchedCount);
  const pushProviderAcceptedCount = Number(
    attempts.accepted_attempts ?? summary.push_provider_accepted_count ?? 0,
  );
  const pushProviderAccepted = pushProviderAcceptedCount > 0;
  const clientReceiptAcknowledgedCount = Number(summary.client_receipt_acknowledged_count ?? 0);
  const clientReceiptAcknowledged = clientReceiptAcknowledgedCount > 0;
  const openedCount = Number(summary.opened_count ?? 0);
  const confirmedDelivery = clientReceiptAcknowledged || openedCount > 0;

  let delivery_status: string = 'incident_created_only';
  if (openedCount > 0) delivery_status = 'opened';
  else if (clientReceiptAcknowledged) delivery_status = 'client_receipt_acknowledged';
  else if (pushProviderAccepted) delivery_status = 'push_provider_accepted';
  else if (pushTokensAttempted > 0 || pushDispatchedCount > 0) delivery_status = 'push_dispatch_attempted';
  else if (inAppCreated > 0) delivery_status = 'in_app_created_only';

  return {
    alert_id: alert.id,
    patient_id: alert.patient_id,
    alert_type: alert.alert_type,
    alert_status: alert.status,
    triggered_at: alert.triggered_at,
    incident_created: true,
    in_app_notifications_created: inAppCreated,
    push_dispatch_attempted: pushTokensAttempted > 0 || pushDispatchedCount > 0,
    push_tokens_attempted: pushTokensAttempted,
    push_provider_accepted_count: pushProviderAcceptedCount,
    push_provider_accepted: pushProviderAccepted,
    client_receipt_acknowledged_count: clientReceiptAcknowledgedCount,
    client_receipt_acknowledged: clientReceiptAcknowledged,
    opened_count: openedCount,
    confirmed_delivery: confirmedDelivery,
    delivery_status,
  };
}
