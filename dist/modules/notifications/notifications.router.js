"use strict";
/**
 * Notifications / Alerts Router
 * Handles: geofence alert queries, alert acknowledgement, SOS trigger,
 * and the cross-patient caregiver alert feed.
 *
 * POST /api/v1/alerts/sos/patient/:patientId   — PATIENT
 * GET  /api/v1/alerts/patient/:id              — CAREGIVER, FAMILY
 * POST /api/v1/alerts/:id/acknowledge          — CAREGIVER, FAMILY
 * POST /api/v1/alerts/:id/respond              — CAREGIVER, FAMILY
 * GET  /api/v1/alerts/caregiver/feed           — CAREGIVER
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
const express_1 = require("express");
const authenticate_1 = require("../../shared/middleware/authenticate");
const requireRelationship_1 = require("../../shared/middleware/requireRelationship");
const response_1 = require("../../shared/utils/response");
const AppError_1 = require("../../shared/errors/AppError");
const config_1 = __importDefault(require("../../db/config"));
const fcm_service_1 = require("./fcm.service");
const zod_1 = require("zod");
const router = (0, express_1.Router)();
router.use(authenticate_1.authenticate);
// ─── FCM Device Token Registration ───────────────────────────────────────────
const DeviceSchema = zod_1.z.object({
    device_token: zod_1.z.string().min(10),
    device_type: zod_1.z.enum(['PHONE_IOS', 'PHONE_ANDROID']),
    device_name: zod_1.z.string().optional(),
    app_version: zod_1.z.string().optional(),
});
router.post('/devices/register', (0, response_1.asyncHandler)(async (req, res) => {
    const { device_token, device_type, device_name, app_version } = DeviceSchema.parse(req.body);
    await (0, fcm_service_1.upsertDeviceToken)(req.user.id, device_token, device_type, device_name, app_version);
    (0, response_1.created)(res, { registered: true });
}));
router.post('/sos/patient/:patientId', (0, authenticate_1.requireRoles)('PATIENT'), (0, response_1.asyncHandler)(async (req, res) => {
    const { patientId } = req.params;
    // Ensure the patient is the requesting user
    if (req.user.id !== patientId) {
        throw new AppError_1.AppError('ROLE_NOT_PERMITTED', 'Patients can only trigger SOS for themselves', 403);
    }
    const state = await config_1.default.query(`SELECT ps.last_known_lat, ps.last_known_lng, pp.location_sharing_enabled
       FROM patient_states ps
       LEFT JOIN patient_profiles pp ON pp.user_id = ps.patient_id
       WHERE ps.patient_id = $1`, [patientId]);
    const sharingEnabled = state.rows[0]?.location_sharing_enabled !== false;
    const rawLat = state.rows[0]?.last_known_lat;
    const rawLng = state.rows[0]?.last_known_lng;
    const lat = sharingEnabled && rawLat != null && Number.isFinite(Number(rawLat)) ? Number(rawLat) : undefined;
    const lng = sharingEnabled && rawLng != null && Number.isFinite(Number(rawLng)) ? Number(rawLng) : undefined;
    const { authoritativeSafetyService } = await Promise.resolve().then(() => __importStar(require('../alerts/authoritative-safety.service')));
    const { alert, delivery } = await authoritativeSafetyService.triggerSOSWithDelivery(patientId, lat, lng);
    (0, response_1.ok)(res, {
        message: delivery.emergency_notified
            ? 'SOS triggered'
            : 'SOS recorded, but no external Care Circle emergency notification was delivered',
        alert,
        delivery,
    });
}));
// ─── Alert List for a Patient (Canonical safety_alerts) ───────────────────────
router.get('/patient/:patientId', (0, requireRelationship_1.requireRelationship)('patientId'), (0, response_1.asyncHandler)(async (req, res) => {
    const { patientId } = req.params;
    const { status, limit = '20', cursor } = req.query;
    let query = `
      SELECT sa.*, 
             u.name AS patient_name,
             c.name AS circle_name,
             sz.name AS safe_zone_name,
             sz.name AS zone_name,
             u_res.name AS resolved_by_name
      FROM safety_alerts sa
      JOIN users u ON u.id = sa.patient_id
      JOIN care_circles c ON c.id = sa.circle_id
      LEFT JOIN safe_zones sz ON sz.id = sa.safe_zone_id
      LEFT JOIN users u_res ON u_res.id = sa.resolved_by
      WHERE sa.patient_id = $1
    `;
    const params = [patientId];
    let i = 2;
    if (status) {
        query += ` AND sa.status = $${i++}`;
        params.push(status);
    }
    if (cursor) {
        query += ` AND sa.triggered_at < $${i++}`;
        params.push(cursor);
    }
    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    query += ` ORDER BY sa.triggered_at DESC LIMIT $${i}`;
    params.push(parsedLimit + 1);
    const result = await config_1.default.query(query, params);
    const has_more = result.rows.length > parsedLimit;
    const rawAlerts = has_more ? result.rows.slice(0, parsedLimit) : result.rows;
    const { authoritativeSafetyService } = await Promise.resolve().then(() => __importStar(require('../alerts/authoritative-safety.service')));
    const alerts = await authoritativeSafetyService.sanitizeAlertsForActor(rawAlerts, {
        id: req.user.id,
        role: req.user.role,
    });
    (0, response_1.ok)(res, { alerts, has_more, next_cursor: has_more ? alerts[alerts.length - 1].triggered_at : null });
}));
// ─── Acknowledge Alert (Authoritative) ────────────────────────────────────────
router.post('/:alertId/acknowledge', (0, response_1.asyncHandler)(async (req, res) => {
    const { authoritativeSafetyService } = await Promise.resolve().then(() => __importStar(require('../alerts/authoritative-safety.service')));
    const result = await authoritativeSafetyService.respondToAlert(req.params.alertId, req.user, 'Acknowledged');
    (0, response_1.ok)(res, result);
}));
// ─── Respond Alert (Authoritative) ────────────────────────────────────────────
router.post('/:alertId/respond', (0, response_1.asyncHandler)(async (req, res) => {
    const { authoritativeSafetyService } = await Promise.resolve().then(() => __importStar(require('../alerts/authoritative-safety.service')));
    const result = await authoritativeSafetyService.respondToAlert(req.params.alertId, req.user, req.body?.notes);
    (0, response_1.ok)(res, result);
}));
// ─── Resolve Single Alert (Authoritative) ────────────────────────────────────
router.post('/:alertId/resolve', (0, response_1.asyncHandler)(async (req, res) => {
    const { authoritativeSafetyService } = await Promise.resolve().then(() => __importStar(require('../alerts/authoritative-safety.service')));
    const result = await authoritativeSafetyService.resolveAlert(req.params.alertId, req.user, req.body?.notes);
    (0, response_1.ok)(res, result);
}));
// ─── Caregiver Cross-Patient Feed ─────────────────────────────────────────────
router.get('/caregiver/feed', (0, authenticate_1.requireRoles)('CAREGIVER'), (0, response_1.asyncHandler)(async (req, res) => {
    const { limit = '30', cursor } = req.query;
    // Get all assigned patient IDs for this caregiver from canonical tables
    const patientIds = await config_1.default.query(`SELECT pa.patient_id
       FROM patient_assignments pa
       JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
       JOIN care_circles c ON cr.circle_id = c.id
       WHERE cr.caregiver_id = $1
         AND pa.is_active = TRUE
         AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
         AND c.terminated_at IS NULL`, [req.user.id]);
    if (!patientIds.rows.length) {
        return (0, response_1.ok)(res, { alerts: [], has_more: false });
    }
    const ids = patientIds.rows.map((r) => r.patient_id);
    const placeholders = ids.map((_, i) => `$${i + 1}`).join(',');
    let query = `
      SELECT sa.*, 
             u.name as patient_name,
             u_res.name AS resolved_by_name,
             COALESCE(
               json_agg(
                 json_build_object(
                   'id', sar.id,
                   'responder_id', sar.responder_id,
                   'responder_name', ru.name,
                   'responder_role', ru.role,
                   'action', sar.action,
                   'notes', sar.notes,
                   'created_at', sar.created_at
                 )
               ) FILTER (WHERE sar.id IS NOT NULL),
               '[]'::json
             ) as responses
      FROM safety_alerts sa
      JOIN users u ON u.id = sa.patient_id
      LEFT JOIN users u_res ON u_res.id = sa.resolved_by
      LEFT JOIN safety_alert_responses sar ON sar.alert_id = sa.id
      LEFT JOIN users ru ON ru.id = sar.responder_id
      WHERE sa.patient_id IN (${placeholders})
    `;
    const params = [...ids];
    if (cursor) {
        query += ` AND sa.triggered_at < $${params.length + 1}`;
        params.push(cursor);
    }
    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 30, 1), 100);
    query += ` GROUP BY sa.id, u.name, u_res.name
               ORDER BY sa.triggered_at DESC LIMIT $${params.length + 1}`;
    params.push(parsedLimit + 1);
    const result = await config_1.default.query(query, params);
    const has_more = result.rows.length > parsedLimit;
    const rawAlerts = has_more ? result.rows.slice(0, parsedLimit) : result.rows;
    const { authoritativeSafetyService } = await Promise.resolve().then(() => __importStar(require('../alerts/authoritative-safety.service')));
    const alerts = await authoritativeSafetyService.sanitizeAlertsForActor(rawAlerts, {
        id: req.user.id,
        role: req.user.role,
    });
    (0, response_1.ok)(res, { alerts, has_more, next_cursor: has_more ? alerts[alerts.length - 1].triggered_at : null });
}));
// ─── Notification Settings Imports ─────────────────────────────────────────────
const notification_service_1 = require("./notification.service");
// ─── Notification Settings Endpoints ──────────────────────────────────────────
router.get('/settings', (0, response_1.asyncHandler)(async (req, res) => {
    const userId = req.user.id;
    const settings = await (0, notification_service_1.getOrCreateNotificationSettings)(userId);
    (0, response_1.ok)(res, { settings });
}));
router.put('/settings', (0, response_1.asyncHandler)(async (req, res) => {
    const userId = req.user.id;
    const updated = await (0, notification_service_1.updateNotificationSettings)(userId, req.body);
    (0, response_1.ok)(res, { settings: updated });
}));
// ─── Patient Reminders Endpoints (Decommissioned) ─────────────────────────────
const deprecatedRemindersHandler = (_req, _res, next) => {
    next(new AppError_1.AppError('DEPRECATED_ENDPOINT', 'Legacy reminder endpoints are deprecated (410 GONE). Use authoritative routine occurrence endpoints for care routine tracking at /api/v1/patients/:patientId/routines/occurrences.', 410));
};
router.all('/reminders', deprecatedRemindersHandler);
router.all('/reminders/*', deprecatedRemindersHandler);
// ─── Permission-Scoped User-Facing Activity Alias ─────────────────────────────
router.get('/activity', (0, response_1.asyncHandler)(async (req, res) => {
    const { activityService } = await Promise.resolve().then(() => __importStar(require('../activity/activity.service')));
    const patientId = typeof req.query.patientId === 'string' ? req.query.patientId : undefined;
    const rawCat = typeof req.query.category === 'string' ? req.query.category.toUpperCase() : undefined;
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : undefined;
    const validCategories = new Set(['SAFETY', 'ROUTINE', 'CIRCLE', 'RELATIONSHIP']);
    if (rawCat && !validCategories.has(rawCat)) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'Invalid activity category', 400);
    }
    const result = await activityService.getActivityFeed({ id: req.user.id, role: req.user.role }, { patientId, category: rawCat, cursor, limit });
    (0, response_1.ok)(res, result);
}));
// ─── Notification History & Authoritative Read-State Endpoints ────────────────
router.get('/unread-count', (0, response_1.asyncHandler)(async (req, res) => {
    const unread_count = await (0, notification_service_1.getUnreadNotificationCount)(req.user.id);
    (0, response_1.ok)(res, { unread_count });
}));
router.get('/history', (0, response_1.asyncHandler)(async (req, res) => {
    const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : undefined;
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const page = await (0, notification_service_1.getNotificationHistoryPage)(req.user.id, req.user.role, { limit, cursor });
    (0, response_1.ok)(res, page);
}));
router.get('/notifications/:id', (0, response_1.asyncHandler)(async (req, res) => {
    const notification = await (0, notification_service_1.getNotificationDetailForUser)(req.params.id, {
        id: req.user.id,
        role: req.user.role,
    });
    (0, response_1.ok)(res, { notification });
}));
router.post('/:id/read', (0, response_1.asyncHandler)(async (req, res) => {
    const result = await (0, notification_service_1.markNotificationReadForUser)(req.params.id, {
        id: req.user.id,
        role: req.user.role,
    });
    (0, response_1.ok)(res, result);
}));
router.post('/read-all', (0, response_1.asyncHandler)(async (req, res) => {
    const result = await (0, notification_service_1.markAllNotificationsReadForUser)(req.user.id);
    (0, response_1.ok)(res, { success: true, ...result });
}));
// ─── Test / Validation Endpoints (Non-Production Only) ────────────────────────
/** POST /alerts/test/notification — create a test notification for the caller in dev/test only. */
router.post('/test/notification', (0, response_1.asyncHandler)(async (req, res) => {
    if (process.env.NODE_ENV === 'production') {
        throw new AppError_1.AppError('FORBIDDEN', 'Notification test endpoint is disabled in production', 403);
    }
    const notification = await (0, notification_service_1.createInAppNotification)({
        userId: req.user.id,
        notificationType: 'TEST_NOTIFICATION',
        priority: 'MEDIUM',
        title: '🔔 Test Notification',
        body: `This is a test notification triggered at ${new Date().toLocaleTimeString()}.`,
        payload: { isTest: true, triggeredAt: new Date().toISOString() },
        isTest: true,
    });
    (0, response_1.created)(res, { notification });
}));
router.get('/:alertId', (0, response_1.asyncHandler)(async (req, res) => {
    const { authoritativeSafetyService } = await Promise.resolve().then(() => __importStar(require('../alerts/authoritative-safety.service')));
    const alert = await authoritativeSafetyService.getAlertDetail(req.params.alertId, {
        id: req.user.id,
        role: req.user.role,
    });
    (0, response_1.ok)(res, { alert });
}));
exports.default = router;
//# sourceMappingURL=notifications.router.js.map