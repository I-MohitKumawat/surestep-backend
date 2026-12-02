"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sanitizeNotificationPayload = sanitizeNotificationPayload;
exports.isWithinQuietHours = isWithinQuietHours;
exports.getOrCreateNotificationSettings = getOrCreateNotificationSettings;
exports.updateNotificationSettings = updateNotificationSettings;
exports.createInAppNotification = createInAppNotification;
exports.resolveNotificationsAccessForCaller = resolveNotificationsAccessForCaller;
exports.getUnreadNotificationCount = getUnreadNotificationCount;
exports.getNotificationHistoryPage = getNotificationHistoryPage;
exports.getNotificationDetailForUser = getNotificationDetailForUser;
exports.markNotificationReadForUser = markNotificationReadForUser;
exports.markAllNotificationsReadForUser = markAllNotificationsReadForUser;
exports.runDigestSweep = runDigestSweep;
const zod_1 = require("zod");
const config_1 = __importDefault(require("../../db/config"));
const AppError_1 = require("../../shared/errors/AppError");
const fcm_service_1 = require("./fcm.service");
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
function sanitizeNotificationPayload(raw) {
    let obj = {};
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                obj = parsed;
            }
        }
        catch {
            obj = {};
        }
    }
    else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        obj = raw;
    }
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
        if (SENSITIVE_COORD_KEYS.has(k.toLowerCase()))
            continue;
        if (v && typeof v === 'object' && !Array.isArray(v)) {
            out[k] = sanitizeNotificationPayload(v);
        }
        else {
            out[k] = v;
        }
    }
    return out;
}
/**
 * Checks if current time is within quiet hours.
 * Expects times in 'HH:MM:SS' format.
 */
function isWithinQuietHours(start, end) {
    if (!start || !end)
        return false;
    const now = new Date();
    // Get time string in HH:MM:SS format
    const timeStr = now.toTimeString().split(' ')[0];
    if (start <= end) {
        return timeStr >= start && timeStr <= end;
    }
    else {
        // Overlap midnight (e.g. 22:00:00 to 06:00:00)
        return timeStr >= start || timeStr <= end;
    }
}
/**
 * Get or create notification settings for a user.
 */
async function getOrCreateNotificationSettings(userId) {
    const { rows } = await config_1.default.query('SELECT * FROM notification_settings WHERE user_id = $1', [userId]);
    if (rows[0])
        return rows[0];
    // Fetch active role from users
    const roleRes = await config_1.default.query('SELECT role FROM users WHERE id = $1 LIMIT 1', [userId]);
    const role = roleRes.rows[0]?.role || 'PATIENT';
    let defaultDigestFreq = 'DAILY';
    let defaultCriticalPref = 'ALL';
    if (role === 'FAMILY') {
        const fpRes = await config_1.default.query(`SELECT notify_on_breach, notify_on_sos, notify_on_daily_digest, digest_frequency
       FROM family_profiles WHERE user_id = $1 LIMIT 1`, [userId]).catch(() => ({ rows: [] }));
        const fp = fpRes.rows[0];
        if (fp) {
            if (fp.notify_on_daily_digest === false) {
                defaultDigestFreq = 'NONE';
            }
            else if (fp.digest_frequency === 'DAILY' || fp.digest_frequency === 'WEEKLY') {
                defaultDigestFreq = fp.digest_frequency;
            }
            if (fp.notify_on_sos === false) {
                defaultCriticalPref = 'NONE';
            }
            else if (fp.notify_on_breach === false) {
                defaultCriticalPref = 'SOS_ONLY';
            }
        }
    }
    // Create default settings based on role
    const insertRes = await config_1.default.query(`INSERT INTO notification_settings (
      user_id, role,
      reminder_sounds, reminder_vibration, reminder_volume, reminder_frequency,
      alert_categories, quiet_hours_start, quiet_hours_end, escalation_pref,
      digest_frequency, critical_alert_pref
    ) VALUES (
      $1, $2,
      TRUE, TRUE, 1.0, 5,
      '["GEOFENCE", "SOS", "OFFLINE", "ROUTINE"]'::jsonb, NULL, NULL, 'IMMEDIATE',
      $3, $4
    ) RETURNING *`, [userId, role, defaultDigestFreq, defaultCriticalPref]);
    return insertRes.rows[0];
}
const NotificationSettingsPatchSchema = zod_1.z.object({
    reminder_sounds: zod_1.z.boolean().optional(),
    reminder_vibration: zod_1.z.boolean().optional(),
    alert_categories: zod_1.z.array(zod_1.z.enum(['GEOFENCE', 'SOS', 'OFFLINE', 'ROUTINE'])).optional(),
    digest_frequency: zod_1.z.enum(['NONE', 'DAILY', 'WEEKLY']).optional(),
    critical_alert_pref: zod_1.z.enum(['ALL', 'SOS_ONLY', 'NONE']).optional(),
    reminder_volume: zod_1.z.number().min(0).max(1).optional(),
    reminder_frequency: zod_1.z.number().int().min(1).max(60).optional(),
    quiet_hours_start: zod_1.z.string().nullable().optional(),
    quiet_hours_end: zod_1.z.string().nullable().optional(),
    escalation_pref: zod_1.z.string().optional(),
}).strict();
/**
 * Update notification settings with role-field enforcement and partial semantics.
 * Hidden legacy columns are never reset when omitted.
 */
async function updateNotificationSettings(userId, rawData, options = {}) {
    const current = await getOrCreateNotificationSettings(userId);
    const parsed = NotificationSettingsPatchSchema.safeParse(rawData ?? {});
    if (!parsed.success) {
        throw new AppError_1.AppError('VALIDATION_ERROR', parsed.error.issues.map((e) => e.message).join(', ') || 'Invalid notification preference fields', 400);
    }
    const data = parsed.data;
    const role = (current.role || 'PATIENT').toUpperCase();
    // Role-field authorization (preferences never grant cross-role patient/circle authority)
    if (role === 'PATIENT') {
        if (data.digest_frequency !== undefined ||
            data.critical_alert_pref !== undefined ||
            data.alert_categories !== undefined ||
            data.escalation_pref !== undefined) {
            throw new AppError_1.AppError('FORBIDDEN', 'Patients can only update patient sound and vibration preferences', 403);
        }
    }
    else if (role === 'FAMILY') {
        if (data.alert_categories !== undefined ||
            data.reminder_sounds !== undefined ||
            data.reminder_vibration !== undefined ||
            data.escalation_pref !== undefined) {
            throw new AppError_1.AppError('FORBIDDEN', 'Family members can only update digest and urgent notification preferences', 403);
        }
    }
    else if (role === 'CAREGIVER') {
        if (data.digest_frequency !== undefined ||
            data.critical_alert_pref !== undefined ||
            data.escalation_pref !== undefined) {
            throw new AppError_1.AppError('FORBIDDEN', 'Caregivers can only update supported alert category preferences', 403);
        }
    }
    const allowed = [
        'reminder_sounds', 'reminder_vibration', 'reminder_volume', 'reminder_frequency',
        'alert_categories', 'quiet_hours_start', 'quiet_hours_end', 'escalation_pref',
        'digest_frequency', 'critical_alert_pref'
    ];
    const fields = [];
    const values = [];
    let i = 1;
    for (const key of allowed) {
        if (data[key] !== undefined) {
            fields.push(`${key} = $${i++}`);
            values.push(key === 'alert_categories' ? JSON.stringify([...new Set(data[key])]) : data[key]);
        }
    }
    if (fields.length === 0)
        return current;
    values.push(userId);
    const { rows } = await config_1.default.query(`UPDATE notification_settings SET ${fields.join(', ')}, updated_at = NOW() WHERE user_id = $${i} RETURNING *`, values);
    const updated = rows[0] || current;
    if (!options.skipFamilyMirror && updated?.role === 'FAMILY') {
        const mirrorDigestEnabled = updated.digest_frequency !== 'NONE';
        const mirrorDigestFreq = updated.digest_frequency === 'WEEKLY' ? 'WEEKLY' : 'DAILY';
        const mirrorSos = updated.critical_alert_pref !== 'NONE';
        const mirrorBreach = updated.critical_alert_pref === 'ALL';
        await config_1.default.query(`UPDATE family_profiles
       SET notify_on_daily_digest = $2,
           digest_frequency = $3,
           notify_on_sos = $4,
           notify_on_breach = $5,
           updated_at = NOW()
       WHERE user_id = $1`, [userId, mirrorDigestEnabled, mirrorDigestFreq, mirrorSos, mirrorBreach]).catch(() => undefined);
    }
    return updated;
}
/**
 * Creates a notification log, emits a real-time WebSocket event,
 * and sends an FCM push notification to the user's devices if permitted by settings.
 */
async function createInAppNotification(input) {
    const { userId, recipientRole = null, patientId = null, notificationType = 'GENERAL', priority = 'MEDIUM', actionLink = null, title, body, payload = {}, alertId = null, isTest = false, } = input;
    const cleanPayload = sanitizeNotificationPayload(payload);
    const resolvedPatientId = patientId ??
        (typeof cleanPayload.patientId === 'string' && VALID_UUID_RE.test(cleanPayload.patientId)
            ? cleanPayload.patientId
            : typeof cleanPayload.patient_id === 'string' && VALID_UUID_RE.test(cleanPayload.patient_id)
                ? cleanPayload.patient_id
                : null);
    const resolvedAlertId = alertId ??
        (typeof cleanPayload.alertId === 'string' && VALID_UUID_RE.test(cleanPayload.alertId)
            ? cleanPayload.alertId
            : typeof cleanPayload.alert_id === 'string' && VALID_UUID_RE.test(cleanPayload.alert_id)
                ? cleanPayload.alert_id
                : null);
    try {
        // 1. Fetch user's settings to check eligibility
        const settings = await getOrCreateNotificationSettings(userId);
        let shouldSendPush = true;
        const upperType = String(notificationType || 'GENERAL').toUpperCase();
        const isSos = upperType.includes('SOS');
        const isGeofence = upperType.includes('ZONE') || upperType.includes('BREACH') || upperType.includes('GEOFENCE');
        const isOffline = upperType.includes('OFFLINE') || upperType.includes('NO_SIGNAL') || upperType.includes('BATTERY');
        const isRoutine = upperType.includes('ROUTINE') || upperType.includes('TASK');
        const isCriticalEvent = isSos || isGeofence || priority === 'HIGH';
        // Apply settings-based push delivery policy
        if (settings.role === 'CAREGIVER') {
            const categories = Array.isArray(settings.alert_categories)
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
            if (mappedCategory && !categories.includes(mappedCategory)) {
                shouldSendPush = false;
            }
            if (shouldSendPush && !isSos && priority !== 'HIGH') {
                if (isWithinQuietHours(settings.quiet_hours_start, settings.quiet_hours_end)) {
                    shouldSendPush = false;
                }
            }
        }
        else if (settings.role === 'FAMILY') {
            if (upperType === 'DIGEST') {
                shouldSendPush = settings.digest_frequency !== 'NONE';
            }
            else if (isCriticalEvent) {
                if (settings.critical_alert_pref === 'NONE') {
                    shouldSendPush = false;
                }
                else if (settings.critical_alert_pref === 'SOS_ONLY' && !isSos) {
                    shouldSendPush = false;
                }
            }
        }
        // 2. Insert into notification_logs database table
        const effectiveRole = recipientRole || settings.role;
        const result = await config_1.default.query(`INSERT INTO notification_logs (
        user_id, alert_id, channel, title, body, payload, delivered, delivered_at,
        recipient_role, patient_id, notification_type, priority, action_link, is_test
      ) VALUES ($1, $2, 'WEBSOCKET', $3, $4, $5, TRUE, NOW(), $6, $7, $8, $9, $10, $11)
      RETURNING *`, [
            userId,
            resolvedAlertId,
            title,
            body,
            JSON.stringify(cleanPayload),
            effectiveRole,
            resolvedPatientId,
            notificationType,
            priority,
            actionLink,
            Boolean(isTest),
        ]);
        const rawNotification = result.rows[0];
        const [notification] = await resolveNotificationsAccessForCaller([rawNotification], { id: userId, role: effectiveRole });
        // 3. Broadcast sanitized, server-authorized payload via WebSocket to the user's personal room
        try {
            const { io } = await Promise.resolve().then(() => __importStar(require('../../server')));
            if (io) {
                io.to(`user:${userId}`).emit('notification:new', notification);
                console.log(`[WebSocket] Dispatched notification:new to user:${userId}`);
            }
        }
        catch (wsErr) {
            console.warn('[NotificationService] WebSocket broadcast failed:', wsErr);
        }
        // 4. Send FCM Push Notification if permitted (never leak coordinates in push payloads)
        if (shouldSendPush) {
            try {
                const dataPayload = {
                    notification_id: String(notification.id),
                    recipient_user_id: String(userId),
                    notification_type: notificationType,
                    priority,
                };
                if (notification.content_access_allowed && actionLink) {
                    dataPayload.action_link = actionLink;
                }
                if (notification.content_access_allowed) {
                    Object.entries(cleanPayload).forEach(([key, val]) => {
                        if (SENSITIVE_COORD_KEYS.has(key.toLowerCase()))
                            return;
                        dataPayload[key] = typeof val === 'object' ? JSON.stringify(val) : String(val);
                    });
                }
                await (0, fcm_service_1.sendToUser)(userId, {
                    title: notification.content_access_allowed ? title : 'SureStep Update',
                    body: notification.content_access_allowed ? body : 'Open SureStep to review your notification.',
                    data: dataPayload,
                });
            }
            catch (fcmErr) {
                console.warn('[NotificationService] FCM push notification dispatch failed:', fcmErr);
            }
        }
        else {
            console.log(`[NotificationService] FCM push skipped for user ${userId} per notification settings`);
        }
        return notification;
    }
    catch (err) {
        console.error('[NotificationService] Failed to create notification:', err);
        throw err;
    }
}
async function checkPatientAccessForUser(caller, patientId, circleId, nType) {
    if (!VALID_UUID_RE.test(patientId))
        return false;
    if (caller.id === patientId)
        return true;
    if (caller.role === 'CAREGIVER') {
        const assignRes = await config_1.default.query(`SELECT 1
       FROM patient_assignments pa
       JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
       JOIN care_circles c ON cr.circle_id = c.id
       WHERE cr.caregiver_id = $1
         AND pa.patient_id = $2
         AND ($3::uuid IS NULL OR cr.circle_id = $3)
         AND pa.is_active = TRUE
         AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
         AND c.terminated_at IS NULL
       LIMIT 1`, [caller.id, patientId, circleId && VALID_UUID_RE.test(circleId) ? circleId : null]);
        if (assignRes.rows.length > 0)
            return true;
        // Pending/active care-request notification scoped specifically to this caregiver & patient
        if (nType && nType.includes('REQUEST')) {
            const reqRes = await config_1.default.query(`SELECT 1 FROM care_requests
         WHERE caregiver_id = $1 AND patient_id = $2 AND status IN ('PENDING', 'ACCEPTED')
         LIMIT 1`, [caller.id, patientId]).catch(() => ({ rows: [] }));
            return reqRes.rows.length > 0;
        }
        return false;
    }
    const circleRes = await config_1.default.query(`SELECT 1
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
     LIMIT 1`, [patientId, circleId && VALID_UUID_RE.test(circleId) ? circleId : null, caller.id]);
    return circleRes.rows.length > 0;
}
async function checkCircleAccessForUser(caller, circleId) {
    if (!VALID_UUID_RE.test(circleId))
        return false;
    const res = await config_1.default.query(`SELECT 1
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
     LIMIT 1`, [circleId, caller.id]);
    return res.rows.length > 0;
}
/**
 * Evaluates current server-side authorization for each notification log row
 * and redacts protected title, body, payload, and references when denied.
 */
async function resolveNotificationsAccessForCaller(rows, caller) {
    const patientCache = new Map();
    const circleCache = new Map();
    const alertMetaCache = new Map();
    const out = [];
    for (const row of rows) {
        if (!row || row.user_id !== caller.id)
            continue;
        const cleanPayload = sanitizeNotificationPayload(row.payload);
        const nType = String(row.notification_type || 'GENERAL').toUpperCase();
        let patientId = (typeof row.patient_id === 'string' && VALID_UUID_RE.test(row.patient_id) && row.patient_id) ||
            (typeof cleanPayload.patientId === 'string' && VALID_UUID_RE.test(cleanPayload.patientId) && cleanPayload.patientId) ||
            (typeof cleanPayload.patient_id === 'string' && VALID_UUID_RE.test(cleanPayload.patient_id) && cleanPayload.patient_id) ||
            null;
        let circleId = (typeof cleanPayload.circleId === 'string' && VALID_UUID_RE.test(cleanPayload.circleId) && cleanPayload.circleId) ||
            (typeof cleanPayload.circle_id === 'string' && VALID_UUID_RE.test(cleanPayload.circle_id) && cleanPayload.circle_id) ||
            (typeof cleanPayload.params?.circleId === 'string' && VALID_UUID_RE.test(cleanPayload.params.circleId) && cleanPayload.params.circleId) ||
            null;
        const alertId = (typeof row.alert_id === 'string' && VALID_UUID_RE.test(row.alert_id) && row.alert_id) ||
            (typeof cleanPayload.alertId === 'string' && VALID_UUID_RE.test(cleanPayload.alertId) && cleanPayload.alertId) ||
            (typeof cleanPayload.alert_id === 'string' && VALID_UUID_RE.test(cleanPayload.alert_id) && cleanPayload.alert_id) ||
            null;
        // Resolve authoritative alert owner/patient scope if alertId is present
        if (alertId && (!patientId || !circleId)) {
            let meta = alertMetaCache.get(alertId);
            if (!meta) {
                const alertRes = await config_1.default.query(`SELECT patient_id, circle_id FROM safety_alerts WHERE id = $1 LIMIT 1`, [alertId]);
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
        }
        else if (circleId) {
            if (cleanPayload.decision === 'REJECTED') {
                allowed = true;
            }
            else {
                let cached = circleCache.get(circleId);
                if (cached === undefined) {
                    cached = await checkCircleAccessForUser(caller, circleId);
                    circleCache.set(circleId, cached);
                }
                allowed = cached;
            }
        }
        else {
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
                payload: { redacted: true },
                delivered: Boolean(row.delivered),
                is_read: Boolean(row.is_read),
                read_at: row.read_at ?? null,
                is_test: Boolean(row.is_test),
                created_at: row.created_at,
                content_access_allowed: false,
            });
        }
        else {
            out.push({
                ...row,
                patient_id: patientId ?? row.patient_id ?? null,
                alert_id: alertId ?? row.alert_id ?? null,
                payload: cleanPayload,
                content_access_allowed: true,
            });
        }
    }
    return out;
}
async function getUnreadNotificationCount(userId) {
    const res = await config_1.default.query(`SELECT COUNT(*)::int AS unread_count
     FROM notification_logs
     WHERE user_id = $1 AND is_read = FALSE`, [userId]);
    return Number(res.rows[0]?.unread_count ?? 0);
}
async function getNotificationHistoryPage(userId, role, params = {}) {
    const limit = Math.min(Math.max(Number(params.limit) || 30, 1), 100);
    const queryParams = [userId];
    let whereClause = `user_id = $1`;
    if (params.cursor) {
        const parts = String(params.cursor).split('|');
        const cursorDate = new Date(parts[0]);
        if (Number.isNaN(cursorDate.getTime())) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'Invalid notification history cursor', 400);
        }
        const cursorIso = cursorDate.toISOString();
        const cursorId = parts[1];
        if (cursorId && VALID_UUID_RE.test(cursorId)) {
            queryParams.push(cursorIso, cursorId);
            whereClause += ` AND (created_at, id) < ($2::timestamptz, $3::uuid)`;
        }
        else {
            queryParams.push(cursorIso);
            whereClause += ` AND created_at < $2::timestamptz`;
        }
    }
    queryParams.push(limit + 1);
    const limitIdx = queryParams.length;
    const [historyRes, unread_count] = await Promise.all([
        config_1.default.query(`SELECT * FROM notification_logs
       WHERE ${whereClause}
       ORDER BY created_at DESC, id DESC
       LIMIT $${limitIdx}`, queryParams),
        getUnreadNotificationCount(userId),
    ]);
    const has_more = historyRes.rows.length > limit;
    const rawSlice = has_more ? historyRes.rows.slice(0, limit) : historyRes.rows;
    const notifications = await resolveNotificationsAccessForCaller(rawSlice, { id: userId, role });
    const last = rawSlice[rawSlice.length - 1];
    const next_cursor = has_more && last ? `${new Date(last.created_at).toISOString()}|${last.id}` : null;
    return { notifications, unread_count, has_more, next_cursor };
}
async function getNotificationDetailForUser(notificationId, caller) {
    if (!VALID_UUID_RE.test(notificationId)) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'Invalid notification ID', 400);
    }
    const res = await config_1.default.query(`SELECT * FROM notification_logs WHERE id = $1 AND user_id = $2 LIMIT 1`, [notificationId, caller.id]);
    if (!res.rows[0]) {
        throw new AppError_1.AppError('NOT_FOUND', 'Notification not found', 404);
    }
    const [notification] = await resolveNotificationsAccessForCaller([res.rows[0]], caller);
    return notification;
}
async function markNotificationReadForUser(notificationId, caller) {
    if (!VALID_UUID_RE.test(notificationId)) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'Invalid notification ID', 400);
    }
    const res = await config_1.default.query(`UPDATE notification_logs
     SET is_read = TRUE, read_at = COALESCE(read_at, NOW()), opened = TRUE, opened_at = COALESCE(opened_at, NOW())
     WHERE id = $1 AND user_id = $2
     RETURNING *`, [notificationId, caller.id]);
    if (!res.rows[0]) {
        throw new AppError_1.AppError('NOT_FOUND', 'Notification not found', 404);
    }
    const [[notification], unread_count] = await Promise.all([
        resolveNotificationsAccessForCaller([res.rows[0]], caller),
        getUnreadNotificationCount(caller.id),
    ]);
    try {
        const { io } = await Promise.resolve().then(() => __importStar(require('../../server')));
        io?.to(`user:${caller.id}`).emit('notification:read', {
            notificationId,
            unread_count,
        });
    }
    catch (_) { }
    return { notification, unread_count };
}
async function markAllNotificationsReadForUser(userId) {
    const res = await config_1.default.query(`UPDATE notification_logs
     SET is_read = TRUE, read_at = NOW(), opened = TRUE, opened_at = COALESCE(opened_at, NOW())
     WHERE user_id = $1 AND is_read = FALSE
     RETURNING id`, [userId]);
    const unread_count = await getUnreadNotificationCount(userId);
    try {
        const { io } = await Promise.resolve().then(() => __importStar(require('../../server')));
        io?.to(`user:${userId}`).emit('notification:read', {
            all: true,
            unread_count,
        });
    }
    catch (_) { }
    return { marked_count: res.rows.length, unread_count };
}
/**
 * Generates and dispatches scheduled Daily/Weekly family digest summaries.
 * Respects digest_frequency ('DAILY' | 'WEEKLY' | 'NONE'), excludes clinical
 * assessments and GPS coordinates, and deduplicates per user/period.
 */
async function runDigestSweep(frequency) {
    const days = frequency === 'WEEKLY' ? 7 : 1;
    const dateKey = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.APP_TIMEZONE || 'Asia/Kolkata' }).format(new Date());
    const recipientsRes = await config_1.default.query(`SELECT DISTINCT u.id AS user_id, c.id AS circle_id, c.name AS circle_name, pca.patient_id, pu.name AS patient_name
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
       AND COALESCE(fp.notify_on_daily_digest, TRUE) = TRUE`, [frequency]);
    let sentCount = 0;
    for (const row of recipientsRes.rows) {
        const dedupTag = `${frequency}_${dateKey}_${row.circle_id}_${row.patient_id}`;
        const existsRes = await config_1.default.query(`SELECT 1 FROM notification_logs
       WHERE user_id = $1 AND notification_type = 'DIGEST'
         AND payload->>'digest_key' = $2
       LIMIT 1`, [row.user_id, dedupTag]);
        if (existsRes.rows.length > 0)
            continue;
        const statsRes = await config_1.default.query(`SELECT
         (SELECT COUNT(*)::int FROM routine_occurrences
          WHERE patient_id = $1 AND status = 'COMPLETED'
            AND completed_at >= NOW() - ($2::text || ' days')::interval) AS completed_routines,
         (SELECT COUNT(*)::int FROM safety_alerts
          WHERE patient_id = $1 AND circle_id = $3 AND status <> 'RESOLVED') AS open_incidents`, [row.patient_id, String(days), row.circle_id]);
        const completedRoutines = Number(statsRes.rows[0]?.completed_routines ?? 0);
        const openIncidents = Number(statsRes.rows[0]?.open_incidents ?? 0);
        await createInAppNotification({
            userId: row.user_id,
            recipientRole: 'FAMILY',
            patientId: row.patient_id,
            notificationType: 'DIGEST',
            priority: 'LOW',
            title: `${frequency === 'WEEKLY' ? 'Weekly' : 'Daily'} Summary · ${row.patient_name}`,
            body: `${completedRoutines} completed routine${completedRoutines === 1 ? '' : 's'} in the past ${days === 1 ? '24 hours' : '7 days'}; ${openIncidents} open safety incident${openIncidents === 1 ? '' : 's'}.`,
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
//# sourceMappingURL=notification.service.js.map