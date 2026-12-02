"use strict";
/**
 * SureStep — modules/alerts/authoritative-safety.service.ts
 *
 * Authoritative Safety Alerts Lifecycle and Decoupled Responder Service.
 * Baselines:
 *   - docs/architecture/TARGET_ARCHITECTURE.md (Sections 3.6, 4.3, 5.3)
 *   - docs/workflows/07-SAFETY.md
 *
 * Invariants:
 *   - SOS and Safe Zone breaches stored in safety_alerts.
 *   - Status: TRIGGERED -> ACTIVE -> VIEWED -> RESOLVED.
 *   - Responder actions recorded in safety_alert_responses (action: IM_RESPONDING).
 *   - Multiple responders permitted; does NOT mutate alert status away from active visibility.
 *   - Alert resolution is STRICTLY Circle Owner only in V1. Non-Owners receive 403 Forbidden.
 *   - No FALSE_ALARM status in V1.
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
exports.authoritativeSafetyService = exports.AuthoritativeSafetyService = void 0;
exports.sanitizeAlertRow = sanitizeAlertRow;
const config_1 = __importDefault(require("../../db/config"));
const AppError_1 = require("../../shared/errors/AppError");
const safetyObservation_1 = require("../../shared/utils/safetyObservation");
const locationFreshness_1 = require("../../shared/utils/locationFreshness");
function isValidCoordinatePair(lat, lng) {
    const latNum = lat != null ? Number(lat) : NaN;
    const lngNum = lng != null ? Number(lng) : NaN;
    return (Number.isFinite(latNum) &&
        Math.abs(latNum) <= 90 &&
        Number.isFinite(lngNum) &&
        Math.abs(lngNum) <= 180);
}
function sanitizeAlertRow(row, locationAccessAllowed) {
    const rawLat = row.trigger_lat ?? row.lat ?? null;
    const rawLng = row.trigger_lng ?? row.lng ?? null;
    const hasValidCoords = locationAccessAllowed && isValidCoordinatePair(rawLat, rawLng);
    const latNum = hasValidCoords ? Number(rawLat) : null;
    const lngNum = hasValidCoords ? Number(rawLng) : null;
    return {
        ...row,
        location_access_allowed: Boolean(locationAccessAllowed),
        trigger_lat: latNum,
        trigger_lng: lngNum,
        ...(Object.prototype.hasOwnProperty.call(row, 'lat') ? { lat: latNum } : {}),
        ...(Object.prototype.hasOwnProperty.call(row, 'lng') ? { lng: lngNum } : {}),
    };
}
class AuthoritativeSafetyService {
    async getPatientSharingEnabled(patientId) {
        const res = await config_1.default.query(`SELECT location_sharing_enabled FROM patient_profiles WHERE user_id = $1 LIMIT 1`, [patientId]);
        const val = res.rows[0]?.location_sharing_enabled;
        return val === undefined || val === null ? true : Boolean(val);
    }
    async canAccessPatientLocation(actor, patientId, circleId) {
        if (!actor || !patientId)
            return false;
        if (actor.id === patientId)
            return true;
        const sharingEnabled = await this.getPatientSharingEnabled(patientId);
        if (!sharingEnabled)
            return false;
        if (actor.role === 'CAREGIVER') {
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
         LIMIT 1`, [actor.id, patientId, circleId ?? null]);
            return assignRes.rows.length > 0;
        }
        const memberRes = await config_1.default.query(`SELECT 1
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
       LIMIT 1`, [patientId, circleId ?? null, actor.id]);
        return memberRes.rows.length > 0;
    }
    async sanitizeAlertsForActor(rows, actor) {
        const cache = new Map();
        const sanitized = [];
        for (const row of rows) {
            const key = `${row.patient_id}:${row.circle_id ?? ''}`;
            let allowed = cache.get(key);
            if (allowed === undefined) {
                allowed = await this.canAccessPatientLocation(actor, row.patient_id, row.circle_id ?? null);
                cache.set(key, allowed);
            }
            sanitized.push(sanitizeAlertRow(row, allowed));
        }
        return sanitized;
    }
    /**
     * 1. Trigger SOS Alert (Patient-initiated)
     */
    async triggerSOSWithDelivery(patientId, lat, lng) {
        // 1. Resolve patient's active Care Circle
        const circleRes = await config_1.default.query(`SELECT pca.circle_id
       FROM patient_circle_associations pca
       JOIN care_circles c ON pca.circle_id = c.id
       WHERE pca.patient_id = $1 AND c.terminated_at IS NULL
       LIMIT 1`, [patientId]);
        let circleId = circleRes.rows[0]?.circle_id;
        if (!circleId) {
            // Check if user owns a circle or fallback
            const ownCircle = await config_1.default.query(`SELECT id FROM care_circles WHERE owner_id = $1 AND terminated_at IS NULL LIMIT 1`, [patientId]);
            circleId = ownCircle.rows[0]?.id;
        }
        if (!circleId) {
            throw new AppError_1.AppError('NO_ACTIVE_CIRCLE', 'Patient must belong to an active Care Circle to dispatch safety alerts', 400);
        }
        const sharingEnabled = await this.getPatientSharingEnabled(patientId);
        const hasCoords = isValidCoordinatePair(lat, lng);
        const storedLat = sharingEnabled && hasCoords ? Number(lat) : null;
        const storedLng = sharingEnabled && hasCoords ? Number(lng) : null;
        const bucket = Math.floor(Date.now() / 60000);
        const dedupKey = `SOS_${patientId}_${bucket}`;
        const insertSql = `INSERT INTO safety_alerts (
         circle_id, patient_id, alert_type, status, trigger_lat, trigger_lng, dedup_key
       ) VALUES ($1, $2, 'SOS_MANUAL', 'TRIGGERED', $3, $4, $5)
       ON CONFLICT (dedup_key)
       DO UPDATE SET trigger_lat = COALESCE(EXCLUDED.trigger_lat, safety_alerts.trigger_lat),
                     trigger_lng = COALESCE(EXCLUDED.trigger_lng, safety_alerts.trigger_lng)
       RETURNING *`;
        let alertRes = await config_1.default.query(insertSql, [circleId, patientId, storedLat, storedLng, dedupKey]);
        let alert = alertRes.rows[0];
        // If a prior SOS in the same 60-second bucket was already RESOLVED, never return
        // the closed incident — open a fresh SOS alert with a unique occurrence key.
        if (alert?.status === 'RESOLVED') {
            const freshDedupKey = `SOS_${patientId}_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
            alertRes = await config_1.default.query(insertSql, [circleId, patientId, storedLat, storedLng, freshDedupKey]);
            alert = alertRes.rows[0];
        }
        const patientRoomAlert = sanitizeAlertRow(alert, Boolean(sharingEnabled && storedLat !== null));
        const circleRoomAlert = sanitizeAlertRow(alert, false);
        // Reflect the SOS incident in the patient's derived state.
        await config_1.default.query(`INSERT INTO patient_states (patient_id, sos_active, safety_state, computed_at)
       VALUES ($1, TRUE, 'CRITICAL', NOW())
       ON CONFLICT (patient_id) DO UPDATE SET
         sos_active = TRUE,
         safety_state = 'CRITICAL',
         computed_at = NOW()`, [patientId]);
        // Push notification to authorized external Care Circle recipients (best effort).
        let externalRecipientCount = 0;
        let notificationsSent = 0;
        try {
            const patientRow = await config_1.default.query('SELECT name FROM users WHERE id = $1', [patientId]);
            const patientName = patientRow.rows[0]?.name ?? 'Your patient';
            const { sendToCareCircle } = await Promise.resolve().then(() => __importStar(require('../notifications/fcm.service')));
            const dispatch = await sendToCareCircle(patientId, {
                title: '🆘 SOS — Immediate Response Required',
                body: `${patientName} has triggered an emergency SOS alert.`,
                data: { type: 'SOS_MANUAL', patientId, alertId: alert.id },
            }, 'SOS_TRIGGERED');
            externalRecipientCount = dispatch.recipientCount;
            notificationsSent = dispatch.notificationsCreated;
        }
        catch (err) {
            console.warn('[AuthoritativeSafetyService] SOS push failed:', err);
        }
        // Dispatch socket broadcast (strip unauthorized/unconsented coordinates)
        try {
            const { io } = await Promise.resolve().then(() => __importStar(require('../../server')));
            io.to(`patient:${patientId}`).emit('sos:triggered', {
                alertId: alert.id,
                patientId,
                alertType: 'SOS_MANUAL',
                lat: patientRoomAlert.trigger_lat,
                lng: patientRoomAlert.trigger_lng,
                location_access_allowed: patientRoomAlert.location_access_allowed,
                triggeredAt: alert.triggered_at,
            });
            io.to(`circle:${circleId}`).emit('sos:triggered', {
                alertId: alert.id,
                patientId,
                alertType: 'SOS_MANUAL',
                lat: null,
                lng: null,
                location_access_allowed: false,
                triggeredAt: alert.triggered_at,
            });
            io.to(`patient:${patientId}`).emit('alert:new', { alert: patientRoomAlert });
            io.to(`patient:${patientId}`).emit('alert:updated', { alert: patientRoomAlert });
            io.to(`circle:${circleId}`).emit('alert:new', { alert: circleRoomAlert });
        }
        catch (_) { }
        return {
            alert: patientRoomAlert,
            delivery: {
                circle_id: circleId,
                external_recipient_count: externalRecipientCount,
                notifications_sent: notificationsSent,
                emergency_notified: notificationsSent > 0,
            },
        };
    }
    async triggerSOS(patientId, lat, lng) {
        const res = await this.triggerSOSWithDelivery(patientId, lat, lng);
        return res.alert;
    }
    /**
     * 1b. Create a Safe Zone breach alert (canonical ZONE_BREACH model).
     *
     * Deduplicated per zone/patient/window so repeated telemetry cannot flood the
     * alert ledger. Returns null when the slot was already recorded.
     */
    async createZoneBreachAlert(params) {
        const { patientId, circleId, zoneId, zoneName, lat, lng } = params;
        const recordedAt = params.recordedAt ? new Date(params.recordedAt) : new Date();
        const windowMinutes = params.dedupWindowMinutes ?? 10;
        const bucket = Math.floor(recordedAt.getTime() / (windowMinutes * 60 * 1000));
        const dedupKey = `ZONE_BREACH:${zoneId}:${patientId}:${bucket}`;
        const sharingEnabled = await this.getPatientSharingEnabled(patientId);
        const hasCoords = isValidCoordinatePair(lat, lng);
        const storedLat = sharingEnabled && hasCoords ? Number(lat) : null;
        const storedLng = sharingEnabled && hasCoords ? Number(lng) : null;
        const alertRes = await config_1.default.query(`INSERT INTO safety_alerts (
         circle_id, patient_id, alert_type, status,
         trigger_lat, trigger_lng, safe_zone_id, dedup_key, triggered_at
       ) VALUES ($1, $2, 'ZONE_BREACH', 'TRIGGERED', $3, $4, $5, $6, $7)
       ON CONFLICT (dedup_key) DO NOTHING
       RETURNING *`, [circleId, patientId, storedLat, storedLng, zoneId, dedupKey, recordedAt.toISOString()]);
        const alert = alertRes.rows[0];
        if (!alert)
            return null;
        const patientRoomAlert = sanitizeAlertRow(alert, Boolean(sharingEnabled && storedLat !== null));
        const circleRoomAlert = sanitizeAlertRow(alert, false);
        try {
            const patientRow = await config_1.default.query('SELECT name FROM users WHERE id = $1', [patientId]);
            const patientName = patientRow.rows[0]?.name ?? 'Your patient';
            const { sendToCareCircle } = await Promise.resolve().then(() => __importStar(require('../notifications/fcm.service')));
            await sendToCareCircle(patientId, {
                title: '⚠️ Safe Zone Breach',
                body: `${patientName} has left a safe zone${zoneName ? ` (${zoneName})` : ''}.`,
                data: { type: 'ZONE_BREACH', patientId, zoneId, alertId: alert.id },
            }, 'ZONE_EXIT');
        }
        catch (err) {
            console.warn('[AuthoritativeSafetyService] Zone breach push failed:', err);
        }
        try {
            const { io } = await Promise.resolve().then(() => __importStar(require('../../server')));
            io.to(`patient:${patientId}`).emit('alert:new', { alert: patientRoomAlert });
            io.to(`patient:${patientId}`).emit('alert:updated', { alert: patientRoomAlert });
            io.to(`circle:${circleId}`).emit('alert:new', { alert: circleRoomAlert });
        }
        catch (_) { }
        return patientRoomAlert;
    }
    /**
     * 2. Record "I'm Responding" Action
     * Decoupled responder ledger: records action without granting exclusive ownership or resolving alert.
     */
    async respondToAlert(alertId, responderUser, notes) {
        const client = await config_1.default.connect();
        try {
            await client.query('BEGIN');
            const alertRes = await client.query(`SELECT sa.*, c.owner_id
         FROM safety_alerts sa
         JOIN care_circles c ON sa.circle_id = c.id
         WHERE sa.id = $1
         FOR UPDATE`, [alertId]);
            const alert = alertRes.rows[0];
            if (!alert) {
                throw new AppError_1.AppError('NOT_FOUND', 'Safety alert not found', 404);
            }
            if (alert.status === 'RESOLVED') {
                throw new AppError_1.AppError('ALREADY_RESOLVED', 'Cannot respond to an already resolved alert', 400);
            }
            // Check responder authorization
            await this.assertAuthorizedRecipient(alert.circle_id, alert.patient_id, responderUser);
            // Transition TRIGGERED -> ACTIVE if not already active
            let updatedStatus = alert.status;
            if (alert.status === 'TRIGGERED') {
                await client.query(`UPDATE safety_alerts SET status = 'ACTIVE' WHERE id = $1`, [alertId]);
                updatedStatus = 'ACTIVE';
            }
            // Idempotent responder check inside the FOR UPDATE alert lock
            const existingResp = await client.query(`SELECT * FROM safety_alert_responses
         WHERE alert_id = $1 AND responder_id = $2 AND action = 'IM_RESPONDING'
         ORDER BY created_at DESC
         LIMIT 1`, [alertId, responderUser.id]);
            let responseRow = existingResp.rows[0];
            const isNewResponse = !responseRow;
            if (!responseRow) {
                const respRes = await client.query(`INSERT INTO safety_alert_responses (alert_id, responder_id, action, notes)
           VALUES ($1, $2, 'IM_RESPONDING', $3)
           RETURNING *`, [alertId, responderUser.id, notes || null]);
                responseRow = respRes.rows[0];
            }
            await client.query('COMMIT');
            // Socket broadcast only on new response or status transition
            if (isNewResponse) {
                try {
                    const { io } = await Promise.resolve().then(() => __importStar(require('../../server')));
                    io.to(`patient:${alert.patient_id}`).emit('alert:response', {
                        alertId,
                        responderId: responderUser.id,
                        responderName: responderUser.name,
                        action: 'IM_RESPONDING',
                        respondedAt: responseRow.created_at,
                    });
                    io.to(`circle:${alert.circle_id}`).emit('alert:response', {
                        alertId,
                        responderId: responderUser.id,
                        responderName: responderUser.name,
                        action: 'IM_RESPONDING',
                        respondedAt: responseRow.created_at,
                    });
                }
                catch (_) { }
            }
            const locAllowed = await this.canAccessPatientLocation({ id: responderUser.id, role: responderUser.role }, alert.patient_id, alert.circle_id);
            return {
                alert: sanitizeAlertRow({ ...alert, status: updatedStatus }, locAllowed),
                response: responseRow,
                already_responded: !isNewResponse,
            };
        }
        catch (err) {
            await client.query('ROLLBACK');
            throw err;
        }
        finally {
            client.release();
        }
    }
    /**
     * 3. Resolve Safety Alert
     * INVARIANT: Resolving an alert is strictly Circle Owner only in V1 (TARGET_ARCHITECTURE.md §3.6, §4.3, §5.3).
     * Responding does NOT grant resolution authority.
     * Circle members and caregivers receive 403 Forbidden.
     */
    async resolveAlert(alertId, resolverUser, notes) {
        const client = await config_1.default.connect();
        try {
            await client.query('BEGIN');
            const alertRes = await client.query(`SELECT sa.*, c.owner_id
         FROM safety_alerts sa
         JOIN care_circles c ON sa.circle_id = c.id
         WHERE sa.id = $1
         FOR UPDATE`, [alertId]);
            const alert = alertRes.rows[0];
            if (!alert) {
                throw new AppError_1.AppError('NOT_FOUND', 'Safety alert not found', 404);
            }
            if (alert.status === 'RESOLVED') {
                throw new AppError_1.AppError('ALREADY_RESOLVED', 'Safety alert is already resolved', 400);
            }
            // INVARIANT: Strictly Circle Owner only
            if (alert.owner_id !== resolverUser.id) {
                throw new AppError_1.AppError('OWNER_ONLY', 'Resolving a safety alert is strictly Circle Owner only in V1. Responders and non-Owner members cannot resolve alerts.', 403);
            }
            // Update alert to RESOLVED
            const updateRes = await client.query(`UPDATE safety_alerts
         SET status = 'RESOLVED', resolved_at = NOW(), resolved_by = $1
         WHERE id = $2
         RETURNING *`, [resolverUser.id, alertId]);
            // Record RESOLVED in response ledger
            const respRes = await client.query(`INSERT INTO safety_alert_responses (alert_id, responder_id, action, notes)
         VALUES ($1, $2, 'RESOLVED', $3)
         RETURNING *`, [alertId, resolverUser.id, notes || null]);
            await client.query('COMMIT');
            // Recompute incident vs current location/safety observation state after resolution.
            // INVARIANT: Resolving the last open incident closes the incident, NOT
            // automatic confirmation that the patient is SAFE.
            let remainingOpenAlerts = 0;
            let remainingOpenSos = 0;
            let remainingOpenBreach = 0;
            let derivedState = null;
            try {
                const openRes = await config_1.default.query(`SELECT
             COUNT(*)::int AS total_open,
             COUNT(*) FILTER (WHERE alert_type = 'SOS_MANUAL')::int AS sos_open,
             COUNT(*) FILTER (WHERE alert_type = 'ZONE_BREACH')::int AS breach_open
           FROM safety_alerts
           WHERE patient_id = $1 AND status <> 'RESOLVED'`, [alert.patient_id]);
                remainingOpenAlerts = openRes.rows[0]?.total_open ?? 0;
                remainingOpenSos = openRes.rows[0]?.sos_open ?? 0;
                remainingOpenBreach = openRes.rows[0]?.breach_open ?? 0;
                const [sharingEnabled, stateRowRes, pingRes, zoneCountRes] = await Promise.all([
                    this.getPatientSharingEnabled(alert.patient_id),
                    config_1.default.query('SELECT * FROM patient_states WHERE patient_id = $1 LIMIT 1', [alert.patient_id]),
                    config_1.default.query(`SELECT lat, lng, accuracy_m, recorded_at
             FROM location_pings
             WHERE patient_id = $1
             ORDER BY recorded_at DESC
             LIMIT 1`, [alert.patient_id]),
                    config_1.default.query(`SELECT COUNT(*)::int AS count
             FROM safe_zone_monitors szm
             JOIN safe_zones sz ON sz.id = szm.safe_zone_id
             JOIN care_circles c ON sz.circle_id = c.id
             WHERE szm.patient_id = $1
               AND sz.is_active = TRUE
               AND c.terminated_at IS NULL`, [alert.patient_id]),
                ]);
                const prevState = stateRowRes.rows[0] ?? null;
                const latestPing = pingRes.rows[0] ?? null;
                const effectiveLat = latestPing?.lat ?? prevState?.last_known_lat ?? null;
                const effectiveLng = latestPing?.lng ?? prevState?.last_known_lng ?? null;
                const effectivePingAt = latestPing?.recorded_at ?? prevState?.last_ping_at ?? null;
                const effectiveAccuracy = latestPing?.accuracy_m ?? null;
                const monitoredZoneCount = zoneCountRes.rows[0]?.count ?? 0;
                const freshness = (0, locationFreshness_1.computeLocationFreshness)(effectivePingAt, effectiveAccuracy);
                let geofenceEval = null;
                if (sharingEnabled &&
                    freshness.freshness_tier === 'CURRENT' &&
                    !freshness.is_low_confidence &&
                    effectiveLat != null &&
                    effectiveLng != null &&
                    monitoredZoneCount > 0) {
                    const { evaluateGeofence } = await Promise.resolve().then(() => __importStar(require('../location/location.service')));
                    geofenceEval = await evaluateGeofence(alert.patient_id, Number(effectiveLat), Number(effectiveLng), effectiveAccuracy);
                }
                const effectiveRawSafety = remainingOpenSos > 0
                    ? 'CRITICAL'
                    : geofenceEval
                        ? geofenceEval.state
                        : remainingOpenBreach > 0
                            ? 'BREACH'
                            : prevState?.safety_state === 'CRITICAL'
                                ? null
                                : (prevState?.safety_state ?? null);
                derivedState = (0, safetyObservation_1.deriveSafetyObservation)({
                    locationSharingEnabled: sharingEnabled,
                    lastPingAt: effectivePingAt,
                    accuracyM: effectiveAccuracy,
                    monitoredZoneCount,
                    rawSafetyState: effectiveRawSafety,
                    locationState: !sharingEnabled || freshness.freshness_tier === 'UNAVAILABLE'
                        ? 'NO_SIGNAL'
                        : latestPing
                            ? (prevState?.location_state === 'MOVING' ? 'MOVING' : 'STATIONARY_KNOWN')
                            : (prevState?.location_state ?? null),
                    sosActive: remainingOpenSos > 0,
                    openAlertsCount: remainingOpenAlerts,
                    confirmedInside: geofenceEval?.confirmedInside,
                    boundaryUncertain: geofenceEval?.boundaryUncertain,
                    geofenceState: geofenceEval?.state ?? null,
                });
                const dbSafetyState = remainingOpenSos > 0
                    ? 'CRITICAL'
                    : derivedState.safety_state === 'BREACH' || remainingOpenBreach > 0
                        ? 'BREACH'
                        : derivedState.safety_state === 'APPROACHING'
                            ? 'APPROACHING'
                            : 'SAFE';
                const dbLocationState = !sharingEnabled || derivedState.freshness_tier === 'UNAVAILABLE'
                    ? 'NO_SIGNAL'
                    : derivedState.safety_verified
                        ? (prevState?.location_state === 'MOVING' ? 'MOVING' : 'STATIONARY_KNOWN')
                        : 'STATIONARY_UNKNOWN';
                const dbZoneId = derivedState.safety_verified && geofenceEval?.activeZone?.id
                    ? geofenceEval.activeZone.id
                    : null;
                await config_1.default.query(`UPDATE patient_states
           SET sos_active = $2,
               safety_state = $3,
               location_state = $4,
               last_known_zone_id = $5,
               computed_at = NOW()
           WHERE patient_id = $1`, [alert.patient_id, remainingOpenSos > 0, dbSafetyState, dbLocationState, dbZoneId]);
            }
            catch (err) {
                console.warn('[AuthoritativeSafetyService] state recomputation after resolution failed:', err);
            }
            // Notify the Care Circle that the incident was resolved.
            try {
                const patientRow = await config_1.default.query('SELECT name FROM users WHERE id = $1', [alert.patient_id]);
                const patientName = patientRow.rows[0]?.name ?? 'Patient';
                const { sendToCareCircle } = await Promise.resolve().then(() => __importStar(require('../notifications/fcm.service')));
                await sendToCareCircle(alert.patient_id, {
                    title: 'Alert Resolved',
                    body: `${resolverUser.name || 'The Circle Owner'} resolved the alert for ${patientName}.`,
                    data: { type: 'ALERT_RESOLVED', patientId: alert.patient_id, alertId },
                }, 'GENERAL');
            }
            catch (err) {
                console.warn('[AuthoritativeSafetyService] resolution push failed:', err);
            }
            // Socket broadcast (distinguish incident status from current safety observation)
            try {
                const { io } = await Promise.resolve().then(() => __importStar(require('../../server')));
                io.to(`patient:${alert.patient_id}`).emit('alert:resolved', {
                    alertId,
                    resolvedBy: resolverUser.id,
                    resolvedAt: updateRes.rows[0].resolved_at,
                    remainingOpenAlerts,
                });
                io.to(`circle:${alert.circle_id}`).emit('alert:resolved', {
                    alertId,
                    resolvedBy: resolverUser.id,
                    resolvedAt: updateRes.rows[0].resolved_at,
                    remainingOpenAlerts,
                });
                if (derivedState) {
                    io.to(`patient:${alert.patient_id}`).emit('state:change', {
                        patient_id: alert.patient_id,
                        safety_state: derivedState.safety_state,
                        safety_verified: derivedState.safety_verified,
                        safety_observation_status: derivedState.safety_observation_status,
                        incident_status: derivedState.incident_status,
                        open_incidents_count: derivedState.open_incidents_count,
                        location_freshness: derivedState.location_freshness,
                        sos_active: remainingOpenSos > 0,
                        computed_at: new Date().toISOString(),
                    });
                }
            }
            catch (_) { }
            const locAllowed = await this.canAccessPatientLocation({ id: resolverUser.id, role: resolverUser.role }, alert.patient_id, alert.circle_id);
            return {
                alert: sanitizeAlertRow(updateRes.rows[0], locAllowed),
                response: respRes.rows[0],
                patient_safety_observation: derivedState,
            };
        }
        catch (err) {
            await client.query('ROLLBACK');
            throw err;
        }
        finally {
            client.release();
        }
    }
    /**
     * 4. List Alerts for a Care Circle
     * Strictly scoped by caller role:
     *   - PATIENT: only alerts where patient_id === actor.id
     *   - CAREGIVER: only alerts for patients with an active assignment and ACTIVE/NOTICE_PERIOD relationship
     *   - FAMILY / Circle member: all alerts within the active Circle
     */
    async listCircleAlerts(circleId, status, actor) {
        let sql = `
      SELECT sa.*, u.name as patient_name, u.photo_url as patient_photo,
             sz.name as zone_name,
             res_u.name as resolved_by_name,
             COALESCE(
               json_agg(
                 json_build_object(
                   'response_id', sar.id,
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
      JOIN users u ON sa.patient_id = u.id
      LEFT JOIN safe_zones sz ON sa.safe_zone_id = sz.id
      LEFT JOIN users res_u ON sa.resolved_by = res_u.id
      LEFT JOIN safety_alert_responses sar ON sa.id = sar.alert_id
      LEFT JOIN users ru ON sar.responder_id = ru.id
      WHERE sa.circle_id = $1`;
        const params = [circleId];
        if (status) {
            params.push(status);
            sql += ` AND sa.status = $${params.length}`;
        }
        if (actor?.role === 'PATIENT') {
            params.push(actor.id);
            sql += ` AND sa.patient_id = $${params.length}`;
        }
        else if (actor?.role === 'CAREGIVER') {
            params.push(actor.id);
            sql += ` AND EXISTS (
        SELECT 1
        FROM patient_assignments pa
        JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
        JOIN care_circles c ON cr.circle_id = c.id
        WHERE cr.caregiver_id = $${params.length}
          AND cr.circle_id = sa.circle_id
          AND pa.patient_id = sa.patient_id
          AND pa.is_active = TRUE
          AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
          AND c.terminated_at IS NULL
      )`;
        }
        sql += ` GROUP BY sa.id, u.id, res_u.id, sz.id ORDER BY sa.triggered_at DESC`;
        const res = await config_1.default.query(sql, params);
        return this.sanitizeAlertsForActor(res.rows, actor);
    }
    /**
     * 4b. Get single Safety Alert Detail (strictly authorized recipient only)
     */
    async getAlertDetail(alertId, actor) {
        const res = await config_1.default.query(`SELECT sa.*, u.name as patient_name, u.photo_url as patient_photo,
              sz.name as zone_name,
              res_u.name as resolved_by_name,
              COALESCE(
                json_agg(
                  json_build_object(
                    'response_id', sar.id,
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
       JOIN users u ON sa.patient_id = u.id
       LEFT JOIN safe_zones sz ON sa.safe_zone_id = sz.id
       LEFT JOIN users res_u ON sa.resolved_by = res_u.id
       LEFT JOIN safety_alert_responses sar ON sa.id = sar.alert_id
       LEFT JOIN users ru ON sar.responder_id = ru.id
       WHERE sa.id = $1
       GROUP BY sa.id, u.id, res_u.id, sz.id`, [alertId]);
        const alert = res.rows[0];
        if (!alert) {
            throw new AppError_1.AppError('NOT_FOUND', 'Safety alert not found', 404);
        }
        await this.assertAuthorizedRecipient(alert.circle_id, alert.patient_id, {
            id: actor.id,
            role: actor.role,
        });
        const [sanitized] = await this.sanitizeAlertsForActor([alert], actor);
        return sanitized;
    }
    /**
     * 5. List Alerts for a Patient
     */
    async listPatientAlerts(patientId, status, actor) {
        let sql = `
      SELECT sa.*, u.name as patient_name,
             COALESCE(
               json_agg(
                 json_build_object(
                   'response_id', sar.id,
                   'responder_id', sar.responder_id,
                   'responder_name', ru.name,
                   'action', sar.action,
                   'created_at', sar.created_at
                 )
               ) FILTER (WHERE sar.id IS NOT NULL),
               '[]'::json
             ) as responses
      FROM safety_alerts sa
      JOIN users u ON sa.patient_id = u.id
      LEFT JOIN safety_alert_responses sar ON sa.id = sar.alert_id
      LEFT JOIN users ru ON sar.responder_id = ru.id
      WHERE sa.patient_id = $1`;
        const params = [patientId];
        if (status) {
            params.push(status);
            sql += ` AND sa.status = $2`;
        }
        sql += ` GROUP BY sa.id, u.id ORDER BY sa.triggered_at DESC`;
        const res = await config_1.default.query(sql, params);
        return this.sanitizeAlertsForActor(res.rows, actor);
    }
    /**
     * Helper: Assert actor is authorized to receive and respond to alerts for the patient.
     */
    async assertAuthorizedRecipient(circleId, patientId, user) {
        if (user.id === patientId)
            return;
        if (user.role === 'CAREGIVER') {
            const assignCheck = await config_1.default.query(`SELECT pa.id
         FROM patient_assignments pa
         JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
         JOIN care_circles c ON cr.circle_id = c.id
         WHERE cr.caregiver_id = $1
           AND pa.patient_id = $2
           AND cr.circle_id = $3
           AND pa.is_active = TRUE
           AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
           AND c.terminated_at IS NULL`, [user.id, patientId, circleId]);
            if (assignCheck.rows.length === 0) {
                throw new AppError_1.AppError('CAREGIVER_NOT_ASSIGNED', 'Caregiver is not assigned to this patient', 403);
            }
            return;
        }
        // Family or other member in active Circle coordinating this patient
        const memberCheck = await config_1.default.query(`SELECT 1
       FROM patient_circle_associations pca
       JOIN care_circles c ON pca.circle_id = c.id
       WHERE c.id = $1
         AND pca.patient_id = $2
         AND c.terminated_at IS NULL
         AND (
           c.owner_id = $3
           OR EXISTS (
             SELECT 1 FROM care_circle_members m
             WHERE m.circle_id = c.id AND m.user_id = $3
           )
         )
       LIMIT 1`, [circleId, patientId, user.id]);
        if (memberCheck.rows.length > 0)
            return;
        throw new AppError_1.AppError('FORBIDDEN', 'User is not an authorized recipient for this safety alert', 403);
    }
}
exports.AuthoritativeSafetyService = AuthoritativeSafetyService;
exports.authoritativeSafetyService = new AuthoritativeSafetyService();
//# sourceMappingURL=authoritative-safety.service.js.map