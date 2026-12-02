"use strict";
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
exports.sendToUser = sendToUser;
exports.sendToCareCircle = sendToCareCircle;
exports.sendToPatientCaregivers = sendToPatientCaregivers;
exports.sendSilentLocationRequest = sendSilentLocationRequest;
exports.upsertDeviceToken = upsertDeviceToken;
const firebase_1 = __importDefault(require("../../config/firebase"));
const config_1 = __importDefault(require("../../db/config"));
const expoPush_service_1 = require("./expoPush.service");
// ─── Fetch device tokens for a user ──────────────────────────────────────────
async function getDeviceTokens(userId) {
    const result = await config_1.default.query(`SELECT device_token FROM device_registry
     WHERE user_id = $1 AND device_token IS NOT NULL
     ORDER BY last_seen_at DESC NULLS LAST`, [userId]);
    return result.rows.map((r) => r.device_token).filter(Boolean);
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
function sanitizePushData(data) {
    if (!data)
        return undefined;
    const clean = {};
    for (const [key, val] of Object.entries(data)) {
        if (SENSITIVE_PUSH_KEYS.has(key.toLowerCase()))
            continue;
        clean[key] = val;
    }
    return clean;
}
/**
 * Send a push notification to a single user (all their registered devices).
 * Silently ignores invalid / unregistered tokens.
 */
async function sendToUser(userId, payload) {
    const safeData = sanitizePushData(payload.data);
    const tokens = await getDeviceTokens(userId);
    if (!tokens.length)
        return;
    const expoTokens = tokens.filter(expoPush_service_1.isExpoPushToken);
    const fcmTokens = tokens.filter((t) => !(0, expoPush_service_1.isExpoPushToken)(t));
    // 1. Deliver to Expo devices via Expo Push Service
    if (expoTokens.length > 0) {
        const isCritical = safeData?.priority === 'HIGH' || safeData?.notification_type === 'SOS';
        const expoMessages = expoTokens.map((to) => ({
            to,
            title: payload.title,
            body: payload.body,
            data: safeData,
            sound: 'default',
            priority: isCritical ? 'high' : 'normal',
            channelId: isCritical ? 'alerts' : 'default',
        }));
        await (0, expoPush_service_1.sendExpoPushNotifications)(expoMessages);
    }
    // 2. Deliver to native Firebase FCM devices
    if (fcmTokens.length > 0) {
        const invalidTokens = [];
        const messages = fcmTokens.map((token) => ({
            token,
            notification: {
                title: payload.title,
                body: payload.body,
            },
            data: {
                ...safeData,
                click_action: 'FLUTTER_NOTIFICATION_CLICK',
            },
            android: {
                priority: 'high',
                notification: {
                    sound: 'default',
                    priority: 'high',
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
            const batchResponse = await firebase_1.default.messaging().sendEach(messages);
            // Collect tokens that need to be cleaned up
            batchResponse.responses.forEach((response, idx) => {
                if (!response.success) {
                    const errCode = response.error?.code ?? '';
                    if (errCode === 'messaging/invalid-registration-token' ||
                        errCode === 'messaging/registration-token-not-registered') {
                        invalidTokens.push(fcmTokens[idx]);
                    }
                }
            });
            if (invalidTokens.length > 0) {
                await config_1.default.query(`DELETE FROM device_registry WHERE device_token = ANY($1)`, [invalidTokens]);
            }
        }
        catch (err) {
            console.error('[FCM] sendToUser error:', err);
        }
    }
}
async function sendToCareCircle(patientId, payload, eventType = 'GENERAL') {
    // Fetch Care Circle Owner, active members, and assigned caregivers with notification preferences
    // Never include the patient themselves as an external Care Circle emergency recipient.
    const result = await config_1.default.query(`SELECT c.owner_id as related_user_id, 'OWNER' as role_in_circle,
            fp.notify_on_breach, fp.notify_on_missed_critical, fp.notify_on_sos,
            ns.critical_alert_pref
     FROM patient_circle_associations pca
     JOIN care_circles c ON pca.circle_id = c.id
     LEFT JOIN family_profiles fp ON fp.user_id = c.owner_id
     LEFT JOIN notification_settings ns ON ns.user_id = c.owner_id
     WHERE pca.patient_id = $1 AND c.terminated_at IS NULL AND c.owner_id <> $1
     UNION
     SELECT ccm.user_id as related_user_id, ccm.role_in_circle,
            fp.notify_on_breach, fp.notify_on_missed_critical, fp.notify_on_sos,
            ns.critical_alert_pref
     FROM patient_circle_associations pca
     JOIN care_circles c ON pca.circle_id = c.id
     JOIN care_circle_members ccm ON ccm.circle_id = c.id
     LEFT JOIN family_profiles fp ON fp.user_id = ccm.user_id
     LEFT JOIN notification_settings ns ON ns.user_id = ccm.user_id
     WHERE pca.patient_id = $1 AND c.terminated_at IS NULL AND ccm.user_id <> $1
     UNION
     SELECT cr.caregiver_id as related_user_id, 'CAREGIVER' as role_in_circle,
            TRUE as notify_on_breach, TRUE as notify_on_missed_critical, TRUE as notify_on_sos,
            'ALL' as critical_alert_pref
     FROM patient_assignments pa
     JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
     JOIN care_circles c ON cr.circle_id = c.id
     WHERE pa.patient_id = $1 AND pa.is_active = TRUE AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD') AND c.terminated_at IS NULL AND cr.caregiver_id <> $1`, [patientId]);
    if (!result.rows.length)
        return { recipientCount: 0, notificationsCreated: 0 };
    const recipientsSet = new Set();
    for (const row of result.rows) {
        const role = row.role_in_circle;
        if (role === 'CAREGIVER') {
            recipientsSet.add(row.related_user_id);
            continue;
        }
        const critPref = row.critical_alert_pref;
        const allowSos = critPref ? critPref !== 'NONE' : row.notify_on_sos !== false;
        const allowBreach = critPref ? critPref === 'ALL' : row.notify_on_breach !== false;
        switch (eventType) {
            case 'SOS_TRIGGERED':
                if (allowSos)
                    recipientsSet.add(row.related_user_id);
                break;
            case 'ZONE_EXIT':
            case 'APPROACHING_BOUNDARY':
                if (allowBreach)
                    recipientsSet.add(row.related_user_id);
                break;
            case 'TASK_MISSED_CRITICAL':
                if (row.notify_on_missed_critical !== false)
                    recipientsSet.add(row.related_user_id);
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
    if (!recipients.length)
        return { recipientCount: 0, notificationsCreated: 0 };
    const { createInAppNotification } = await Promise.resolve().then(() => __importStar(require('./notification.service')));
    const data = payload.data || {};
    const notificationType = eventType === 'SOS_TRIGGERED'
        ? 'SOS'
        : eventType === 'ZONE_EXIT'
            ? 'ZONE_BREACH'
            : eventType;
    const priority = eventType === 'SOS_TRIGGERED' || eventType === 'ZONE_EXIT' ? 'HIGH' : 'MEDIUM';
    const settled = await Promise.allSettled(recipients.map((userId) => createInAppNotification({
        userId,
        patientId,
        alertId: data.alertId || undefined,
        notificationType,
        priority,
        title: payload.title,
        body: payload.body,
        payload: data,
    })));
    const notificationsCreated = settled.filter((r) => r.status === 'fulfilled').length;
    return { recipientCount: recipients.length, notificationsCreated };
}
/**
 * @deprecated Use sendToCareCircle instead.
 * Kept for backward compatibility during migration.
 */
async function sendToPatientCaregivers(patientId, payload) {
    await sendToCareCircle(patientId, payload, 'GENERAL');
}
/**
 * Send a silent (data-only) push notification to the patient device.
 * Used to trigger background location updates on demand.
 */
async function sendSilentLocationRequest(patientId) {
    const tokens = await getDeviceTokens(patientId);
    if (!tokens.length) {
        console.log('[FCM] No registered device tokens for silent location request');
        return;
    }
    const expoTokens = tokens.filter(expoPush_service_1.isExpoPushToken);
    const fcmTokens = tokens.filter((t) => !(0, expoPush_service_1.isExpoPushToken)(t));
    if (expoTokens.length > 0) {
        const expoMessages = expoTokens.map((to) => ({
            to,
            data: {
                type: 'LOCATION_REQUEST',
                patientId,
            },
            priority: 'high',
            channelId: 'default',
        }));
        await (0, expoPush_service_1.sendExpoPushNotifications)(expoMessages);
    }
    if (fcmTokens.length > 0) {
        const messages = fcmTokens.map((token) => ({
            token,
            data: {
                type: 'LOCATION_REQUEST',
                patientId,
            },
            android: {
                priority: 'high',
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
            const batchResponse = await firebase_1.default.messaging().sendEach(messages);
            console.log(`[FCM] Silent location request dispatched to ${messages.length} device(s)`);
        }
        catch (err) {
            console.error('[FCM] sendSilentLocationRequest failed:', err);
        }
    }
}
/**
 * Register or update a device token for a user.
 * Called by the frontend when the app boots or FCM token refreshes.
 */
async function upsertDeviceToken(userId, deviceToken, deviceType, deviceName, appVersion) {
    await config_1.default.query(`INSERT INTO device_registry
       (user_id, device_type, device_token, device_name, app_version, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (user_id, device_token)
       DO UPDATE SET last_seen_at = NOW(), app_version = EXCLUDED.app_version`, [userId, deviceType, deviceToken, deviceName ?? null, appVersion ?? null]);
}
//# sourceMappingURL=fcm.service.js.map