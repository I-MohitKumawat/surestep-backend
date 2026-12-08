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

import { Router, Request, Response, NextFunction } from 'express';
import { authenticate, requireRoles } from '../../shared/middleware/authenticate';
import { requireRelationship } from '../../shared/middleware/requireRelationship';
import { asyncHandler, ok, created } from '../../shared/utils/response';
import { AppError } from '../../shared/errors/AppError';
import pool from '../../db/config';
import { upsertDeviceToken, unregisterCurrentDevice } from './fcm.service';
import { getSchedulerHealth } from './routine-reminder.scheduler';
import { z } from 'zod';

const router = Router();
router.use(authenticate);

// ─── FCM Device Token Registration & Unregistration ──────────────────────────

const DeviceSchema = z.object({
  device_token: z.string().min(10),
  device_type:  z.enum(['PHONE_IOS', 'PHONE_ANDROID']),
  device_name:  z.string().optional(),
  app_version:  z.string().optional(),
  installation_id: z.string().min(4).max(128).optional(),
  transport: z.enum(['FCM', 'EXPO']).optional(),
});

const UnregisterDeviceSchema = z.object({
  installation_id: z.string().min(4).max(128).optional(),
  device_token: z.string().min(10).optional(),
}).refine((val) => Boolean(val.installation_id || val.device_token), {
  message: 'Either installation_id or device_token is required',
});

router.post('/devices/register',
  asyncHandler(async (req: Request, res: Response) => {
    const { device_token, device_type, device_name, app_version, installation_id, transport } = DeviceSchema.parse(req.body);
    await upsertDeviceToken(req.user!.id, device_token, device_type, device_name, app_version, {
      installationId: installation_id,
      transport,
    });
    created(res, {
      registered: true,
      transport: transport ?? (device_token.startsWith('ExponentPushToken[') || device_token.startsWith('ExpoPushToken[') ? 'EXPO' : 'FCM'),
      installation_id: installation_id ?? null,
    });
  }),
);

router.post('/devices/unregister',
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = UnregisterDeviceSchema.parse(req.body ?? {});
    const result = await unregisterCurrentDevice(req.user!.id, {
      installationId: parsed.installation_id,
      deviceToken: parsed.device_token,
    });
    ok(res, { unregistered: true, deleted_count: result.deletedCount });
  }),
);

router.delete('/devices/current',
  asyncHandler(async (req: Request, res: Response) => {
    const rawInst = typeof req.query.installation_id === 'string'
      ? req.query.installation_id
      : typeof req.body?.installation_id === 'string'
        ? req.body.installation_id
        : undefined;
    const rawToken = typeof req.query.device_token === 'string'
      ? req.query.device_token
      : typeof req.body?.device_token === 'string'
        ? req.body.device_token
        : undefined;
    const parsed = UnregisterDeviceSchema.parse({
      installation_id: rawInst,
      device_token: rawToken,
    });
    const result = await unregisterCurrentDevice(req.user!.id, {
      installationId: parsed.installation_id,
      deviceToken: parsed.device_token,
    });
    ok(res, { unregistered: true, deleted_count: result.deletedCount });
  }),
);

router.post('/sos/patient/:patientId',
  requireRoles('PATIENT'),
  asyncHandler(async (req: Request, res: Response) => {
    const { patientId } = req.params;

    // Ensure the patient is the requesting user
    if (req.user!.id !== patientId) {
      throw new AppError('ROLE_NOT_PERMITTED', 'Patients can only trigger SOS for themselves', 403);
    }

    const state = await pool.query(
      `SELECT ps.last_known_lat, ps.last_known_lng, pp.location_sharing_enabled
       FROM patient_states ps
       LEFT JOIN patient_profiles pp ON pp.user_id = ps.patient_id
       WHERE ps.patient_id = $1`,
      [patientId]
    );
    const sharingEnabled = state.rows[0]?.location_sharing_enabled !== false;
    const rawLat = state.rows[0]?.last_known_lat;
    const rawLng = state.rows[0]?.last_known_lng;
    const lat = sharingEnabled && rawLat != null && Number.isFinite(Number(rawLat)) ? Number(rawLat) : undefined;
    const lng = sharingEnabled && rawLng != null && Number.isFinite(Number(rawLng)) ? Number(rawLng) : undefined;

    const { authoritativeSafetyService } = await import('../alerts/authoritative-safety.service');
    const { alert, delivery } = await authoritativeSafetyService.triggerSOSWithDelivery(patientId, lat, lng);

    ok(res, {
      message: delivery.push_provider_accepted
        ? 'SOS incident recorded and push notification accepted by push provider (end-device receipt unconfirmed)'
        : delivery.in_app_notifications_created > 0
          ? 'SOS incident recorded and in-app Care Circle alert created (push device delivery not confirmed)'
          : 'SOS incident recorded, but no external Care Circle emergency notification was created or delivered',
      alert,
      delivery,
    });
  }),
);

// ─── Alert List for a Patient (Canonical safety_alerts) ───────────────────────

router.get('/patient/:patientId',
  requireRelationship('patientId'),
  asyncHandler(async (req: Request, res: Response) => {
    const { patientId } = req.params;
    const { status, limit = '20', cursor } = req.query as any;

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
    const params: any[] = [patientId];
    let i = 2;

    if (status) { query += ` AND sa.status = $${i++}`; params.push(status); }
    if (cursor) { query += ` AND sa.triggered_at < $${i++}`; params.push(cursor); }

    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    query += ` ORDER BY sa.triggered_at DESC LIMIT $${i}`;
    params.push(parsedLimit + 1);

    const result = await pool.query(query, params);
    const has_more = result.rows.length > parsedLimit;
    const rawAlerts = has_more ? result.rows.slice(0, parsedLimit) : result.rows;
    const { authoritativeSafetyService } = await import('../alerts/authoritative-safety.service');
    const alerts = await authoritativeSafetyService.sanitizeAlertsForActor(rawAlerts, {
      id: req.user!.id,
      role: req.user!.role,
    });

    ok(res, { alerts, has_more, next_cursor: has_more ? alerts[alerts.length - 1].triggered_at : null });
  }),
);

// ─── Acknowledge Alert (Authoritative) ────────────────────────────────────────

router.post('/:alertId/acknowledge',
  asyncHandler(async (req: Request, res: Response) => {
    const { authoritativeSafetyService } = await import('../alerts/authoritative-safety.service');
    const result = await authoritativeSafetyService.respondToAlert(req.params.alertId, req.user!, 'Acknowledged');
    ok(res, result);
  }),
);

// ─── Respond Alert (Authoritative) ────────────────────────────────────────────

router.post('/:alertId/respond',
  asyncHandler(async (req: Request, res: Response) => {
    const { authoritativeSafetyService } = await import('../alerts/authoritative-safety.service');
    const result = await authoritativeSafetyService.respondToAlert(req.params.alertId, req.user!, req.body?.notes);
    ok(res, result);
  }),
);

// ─── Resolve Single Alert (Authoritative) ────────────────────────────────────

router.post('/:alertId/resolve',
  asyncHandler(async (req: Request, res: Response) => {
    const { authoritativeSafetyService } = await import('../alerts/authoritative-safety.service');
    const result = await authoritativeSafetyService.resolveAlert(req.params.alertId, req.user!, req.body?.notes);
    ok(res, result);
  }),
);

// ─── Caregiver Cross-Patient Feed ─────────────────────────────────────────────

router.get('/caregiver/feed',
  requireRoles('CAREGIVER'),
  asyncHandler(async (req: Request, res: Response) => {
    const { limit = '30', cursor } = req.query as any;

    // Get all assigned patient IDs for this caregiver from canonical tables
    const patientIds = await pool.query(
      `SELECT pa.patient_id
       FROM patient_assignments pa
       JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
       JOIN care_circles c ON cr.circle_id = c.id
       WHERE cr.caregiver_id = $1
         AND pa.is_active = TRUE
         AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
         AND c.terminated_at IS NULL`,
      [req.user!.id],
    );

    if (!patientIds.rows.length) {
      return ok(res, { alerts: [], has_more: false });
    }

    const ids = patientIds.rows.map((r: any) => r.patient_id);
    const placeholders = ids.map((_: any, i: number) => `$${i + 1}`).join(',');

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
    const params: any[] = [...ids];

    if (cursor) {
      query += ` AND sa.triggered_at < $${params.length + 1}`;
      params.push(cursor);
    }

    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 30, 1), 100);
    query += ` GROUP BY sa.id, u.name, u_res.name
               ORDER BY sa.triggered_at DESC LIMIT $${params.length + 1}`;
    params.push(parsedLimit + 1);

    const result = await pool.query(query, params);
    const has_more = result.rows.length > parsedLimit;
    const rawAlerts = has_more ? result.rows.slice(0, parsedLimit) : result.rows;
    const { authoritativeSafetyService } = await import('../alerts/authoritative-safety.service');
    const alerts = await authoritativeSafetyService.sanitizeAlertsForActor(rawAlerts, {
      id: req.user!.id,
      role: req.user!.role,
    });

    ok(res, { alerts, has_more, next_cursor: has_more ? alerts[alerts.length - 1].triggered_at : null });
  }),
);

// ─── Notification Settings Imports ─────────────────────────────────────────────
import {
  createInAppNotification,
  getAlertDeliveryStatus,
  getNotificationDetailForUser,
  getNotificationHistoryPage,
  getOrCreateNotificationSettings,
  getUnreadNotificationCount,
  markAllNotificationsReadForUser,
  markNotificationReadForUser,
  recordNotificationAck,
  updateNotificationSettings,
} from './notification.service';

// ─── Notification Settings Endpoints ──────────────────────────────────────────

router.get('/settings',
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const settings = await getOrCreateNotificationSettings(userId);
    ok(res, { settings });
  })
);

router.put('/settings',
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const updated = await updateNotificationSettings(userId, req.body);
    ok(res, { settings: updated });
  })
);

// ─── Patient Reminders Endpoints (Decommissioned) ─────────────────────────────
const deprecatedRemindersHandler = (_req: any, _res: any, next: any) => {
  next(new AppError('DEPRECATED_ENDPOINT', 'Legacy reminder endpoints are deprecated (410 GONE). Use authoritative routine occurrence endpoints for care routine tracking at /api/v1/patients/:patientId/routines/occurrences.', 410));
};

router.all('/reminders', deprecatedRemindersHandler);
router.all('/reminders/*', deprecatedRemindersHandler);

// ─── Permission-Scoped User-Facing Activity Alias ─────────────────────────────

router.get('/activity',
  asyncHandler(async (req: Request, res: Response) => {
    const { activityService } = await import('../activity/activity.service');
    const patientId = typeof req.query.patientId === 'string' ? req.query.patientId : undefined;
    const rawCat = typeof req.query.category === 'string' ? req.query.category.toUpperCase() : undefined;
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : undefined;
    const validCategories = new Set(['SAFETY', 'ROUTINE', 'CIRCLE', 'RELATIONSHIP']);
    if (rawCat && !validCategories.has(rawCat)) {
      throw new AppError('VALIDATION_ERROR', 'Invalid activity category', 400);
    }
    const result = await activityService.getActivityFeed(
      { id: req.user!.id, role: req.user!.role },
      { patientId, category: rawCat as any, cursor, limit },
    );
    ok(res, result);
  }),
);

// ─── Notification History & Authoritative Read-State Endpoints ────────────────

router.get('/unread-count',
  asyncHandler(async (req: Request, res: Response) => {
    const unread_count = await getUnreadNotificationCount(req.user!.id);
    ok(res, { unread_count });
  }),
);

router.get('/history',
  asyncHandler(async (req: Request, res: Response) => {
    const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : undefined;
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const page = await getNotificationHistoryPage(req.user!.id, req.user!.role, { limit, cursor });
    ok(res, page);
  }),
);

router.get('/notifications/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const notification = await getNotificationDetailForUser(req.params.id, {
      id: req.user!.id,
      role: req.user!.role,
    });
    ok(res, { notification });
  }),
);

const AckReceiptSchema = z.object({
  ack_type: z.enum(['RECEIVED', 'OPENED']).default('RECEIVED'),
  installation_id: z.string().min(1).max(128).optional(),
});

router.post('/:id/ack-receipt',
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = AckReceiptSchema.parse(req.body ?? {});
    const result = await recordNotificationAck(
      req.params.id,
      { id: req.user!.id, role: req.user!.role },
      parsed.ack_type,
      parsed.installation_id,
    );
    ok(res, result);
  }),
);

router.post('/:id/read',
  asyncHandler(async (req: Request, res: Response) => {
    const result = await markNotificationReadForUser(req.params.id, {
      id: req.user!.id,
      role: req.user!.role,
    });
    ok(res, result);
  }),
);

router.post('/read-all',
  asyncHandler(async (req: Request, res: Response) => {
    const result = await markAllNotificationsReadForUser(req.user!.id);
    ok(res, { success: true, ...result });
  }),
);

router.get('/scheduler/health',
  asyncHandler(async (_req: Request, res: Response) => {
    const health = await getSchedulerHealth({
      redisBullEnabled: process.env.SURESTEP_REDIS_BULL_ACTIVE === 'true',
    });
    ok(res, { scheduler: health });
  }),
);

// ─── Test / Validation Endpoints (Non-Production Only) ────────────────────────

/** POST /alerts/test/notification — create a test notification for the caller in dev/test only. */
router.post('/test/notification',
  asyncHandler(async (req: Request, res: Response) => {
    if (process.env.NODE_ENV === 'production') {
      throw new AppError('FORBIDDEN', 'Notification test endpoint is disabled in production', 403);
    }
    const timeLabel = new Date().toLocaleTimeString();
    const notification = await createInAppNotification({
      userId:           req.user!.id,
      notificationType: 'TEST_NOTIFICATION',
      priority:         'MEDIUM',
      titleKey:         'notifications.testTitle',
      bodyKey:          'notifications.testBody',
      templateParams:   { timeLabel },
      title:            'Test Notification',
      body:             `This is a test notification triggered at ${timeLabel}.`,
      payload:          { isTest: true, triggeredAt: new Date().toISOString() },
      isTest:           true,
    });
    created(res, { notification });
  }),
);

router.get('/:alertId/delivery-status',
  asyncHandler(async (req: Request, res: Response) => {
    const delivery = await getAlertDeliveryStatus(req.params.alertId, {
      id: req.user!.id,
      role: req.user!.role,
    });
    ok(res, { delivery });
  }),
);

router.get('/:alertId',
  asyncHandler(async (req: Request, res: Response) => {
    const { authoritativeSafetyService } = await import('../alerts/authoritative-safety.service');
    const alert = await authoritativeSafetyService.getAlertDetail(req.params.alertId, {
      id: req.user!.id,
      role: req.user!.role,
    });
    ok(res, { alert });
  }),
);

export default router;

