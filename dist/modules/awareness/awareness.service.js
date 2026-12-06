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
exports.evaluateAwareness = evaluateAwareness;
exports.updateEngagement = updateEngagement;
exports.getPatientState = getPatientState;
exports.getAllPatientStates = getAllPatientStates;
const config_1 = __importDefault(require("../../db/config"));
const location_service_1 = require("../location/location.service");
const AppError_1 = require("../../shared/errors/AppError");
const fcm_service_1 = require("../notifications/fcm.service");
const locationFreshness_1 = require("../../shared/utils/locationFreshness");
const safetyObservation_1 = require("../../shared/utils/safetyObservation");
// ─── Safety state human-readable labels (for FCM push bodies) ────────────────
const STATE_LABELS = {
    ZONE_EXIT: 'has left a safe zone',
    ZONE_ENTER: 'has returned to a safe zone',
    APPROACHING_BOUNDARY: 'is approaching the boundary of a safe zone',
    STATIONARY_UNKNOWN: 'has been stationary in an unknown location',
    SOS_TRIGGERED: 'has triggered an emergency SOS',
};
/**
 * Core Awareness Engine — evaluates all 4 state dimensions for a patient
 * on every location ping. Writes result to patient_states (upsert).
 *
 * Called asynchronously from location.controller.ping — never blocks HTTP.
 *
 * Changes from v1:
 *  - GPS confidence filter: skip alert creation for accuracy_m >= 50 (Low Confidence)
 *  - ZONE_ENTER alert created when patient returns inside a zone
 *  - APPROACHING_BOUNDARY alert created for approaching zones
 *  - FCM push sent to caregivers on BREACH / CRITICAL / APPROACHING / SOS
 *  - WebSocket state:change emitted to patient room after state upsert
 */
async function evaluateAwareness(patientId, lat, lng, speed_kmh, accuracy_m, battery_pct, network_status, recorded_at) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        return;
    }
    // Respect current patient location sharing consent before mutating state or emitting coordinates
    const consentRes = await config_1.default.query(`SELECT location_sharing_enabled FROM patient_profiles WHERE user_id = $1 LIMIT 1`, [patientId]);
    if (consentRes.rows[0]?.location_sharing_enabled === false) {
        return;
    }
    const observationDate = recorded_at ? new Date(recorded_at) : new Date();
    const obsMs = Number.isNaN(observationDate.getTime()) ? Date.now() : observationDate.getTime();
    const obsIso = new Date(obsMs).toISOString();
    const obsFreshness = (0, locationFreshness_1.computeLocationFreshness)(obsIso, accuracy_m);
    // ─── GPS Confidence Filter (TDD §1.2) ──────────────────────────────────────
    // Low Confidence (> 50m accuracy) pings are recorded but must not trigger alerts or confirm Safe Zone entry
    const isLowConfidence = accuracy_m !== undefined && accuracy_m > 50;
    // ─── 1. Location State ────────────────────────────────────────────────────
    const { state: safetyEval, approachingZones, activeZone, monitoredZoneCount, confirmedInside, boundaryUncertain, } = await (0, location_service_1.evaluateGeofence)(patientId, lat, lng, accuracy_m);
    const recentPings = await config_1.default.query(`SELECT speed_kmh, recorded_at FROM location_pings
     WHERE patient_id = $1
     ORDER BY recorded_at DESC LIMIT 3`, [patientId]);
    const avgSpeed = recentPings.rows.reduce((sum, r) => sum + (r.speed_kmh || 0), 0)
        / Math.max(recentPings.rows.length, 1);
    const current = await config_1.default.query('SELECT * FROM patient_states WHERE patient_id = $1', [patientId]);
    const prev = current.rows[0];
    const prevPingMs = prev?.last_ping_at ? new Date(prev.last_ping_at).getTime() : NaN;
    if (Number.isFinite(prevPingMs) && obsMs < prevPingMs) {
        return;
    }
    const openAlertsRes = await config_1.default.query(`SELECT COUNT(*)::int AS count FROM safety_alerts WHERE patient_id = $1 AND status <> 'RESOLVED'`, [patientId]);
    const openAlertsCount = openAlertsRes.rows[0]?.count ?? 0;
    let location_state;
    let stationary_since = prev?.stationary_since ?? null;
    // Convert speed_kmh to m/s for comparison
    const speedMs = avgSpeed / 3.6;
    if (obsFreshness.freshness_tier === 'UNAVAILABLE') {
        location_state = 'NO_SIGNAL';
    }
    else if (obsFreshness.freshness_tier !== 'CURRENT' || isLowConfidence) {
        location_state = 'STATIONARY_UNKNOWN';
    }
    else if (speedMs > 0.5) {
        location_state = 'MOVING';
        stationary_since = null;
    }
    else if (confirmedInside && activeZone !== null && !isLowConfidence) {
        location_state = 'STATIONARY_KNOWN';
        stationary_since = stationary_since ?? new Date().toISOString();
    }
    else {
        location_state = 'STATIONARY_UNKNOWN';
        stationary_since = stationary_since ?? new Date().toISOString();
    }
    // ─── 2. Safety State ─────────────────────────────────────────────────────
    let safety_state;
    if (prev?.sos_active) {
        safety_state = 'CRITICAL';
    }
    else if (obsFreshness.freshness_tier !== 'CURRENT' || isLowConfidence || monitoredZoneCount === 0) {
        // Stale, inaccurate, or unmonitored pings must never promote BREACH/CRITICAL to SAFE
        safety_state =
            prev?.safety_state === 'CRITICAL' || prev?.safety_state === 'BREACH'
                ? prev.safety_state
                : 'SAFE';
    }
    else {
        safety_state = safetyEval;
    }
    // Escalate to CRITICAL if breach + stationary unknown for > 10 min with no engagement
    if (obsFreshness.freshness_tier === 'CURRENT' &&
        !isLowConfidence &&
        safetyEval === 'BREACH' &&
        location_state === 'STATIONARY_UNKNOWN' &&
        prev?.engagement_state === 'NO_INTERACTION') {
        const stationaryMs = stationary_since
            ? Date.now() - new Date(stationary_since).getTime()
            : 0;
        if (stationaryMs > 10 * 60 * 1000) {
            safety_state = 'CRITICAL';
        }
    }
    // ─── 3. Routine State ─────────────────────────────────────────────────────
    // Canonical routine occurrences are the only routine-tracking source.
    // Materialize today's horizon and advance Scheduled/Ongoing/Overdue before
    // deriving the state summary.
    try {
        const { authoritativeRoutinesService } = await Promise.resolve().then(() => __importStar(require('../routines/authoritative-routines.service')));
        await authoritativeRoutinesService.materializePatient(patientId);
        await authoritativeRoutinesService.sweepOccurrenceStates(patientId);
    }
    catch (err) {
        console.warn('[awareness] routine materialization failed:', err);
    }
    const occurrences = await config_1.default.query(`SELECT ro.status, rd.category, rd.is_optional, ro.scheduled_time
     FROM routine_occurrences ro
     JOIN routine_definitions rd ON ro.routine_id = rd.id
     WHERE ro.patient_id = $1
       AND ro.status <> 'CANCELLED'
       AND ro.scheduled_date = (NOW() AT TIME ZONE COALESCE(NULLIF(rd.schedule_timezone, ''), 'Asia/Kolkata'))::date`, [patientId]);
    // Required routines & activities (!is_optional) drive completion progress (`ALL_DONE`/`BEHIND`).
    // Optional routines/activities never reduce required completion progress or mark the day behind.
    // Missed non-medication activities never produce `MISSED_CRITICAL` or safety incidents.
    const requiredOccurrences = occurrences.rows.filter((o) => !o.is_optional);
    let routine_state = 'ON_TRACK';
    if (requiredOccurrences.length > 0 &&
        requiredOccurrences.every((o) => o.status === 'COMPLETED')) {
        routine_state = 'ALL_DONE';
    }
    else if (requiredOccurrences.length > 0) {
        const missedCritical = requiredOccurrences.some((o) => o.status === 'OVERDUE' && o.category === 'MEDICATION');
        const anyBehind = requiredOccurrences.some((o) => o.status === 'ONGOING' || o.status === 'OVERDUE');
        if (missedCritical)
            routine_state = 'MISSED_CRITICAL';
        else if (anyBehind)
            routine_state = 'BEHIND';
    }
    // ─── 4. Engagement State ──────────────────────────────────────────────────
    const engagement_state = prev?.engagement_state ?? 'NO_INTERACTION';
    const last_known_zone_id = !isLowConfidence && activeZone ? activeZone.id : null;
    const current_zone_name = !isLowConfidence && activeZone ? activeZone.label : null;
    // ─── 5. Upsert patient_states ─────────────────────────────────────────────
    await config_1.default.query(`INSERT INTO patient_states
       (patient_id, location_state, safety_state, routine_state, engagement_state,
        last_known_lat, last_known_lng, last_known_zone_id, last_ping_at, stationary_since,
        computed_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$10,$9,NOW())
     ON CONFLICT (patient_id) DO UPDATE SET
       location_state   = EXCLUDED.location_state,
       safety_state     = EXCLUDED.safety_state,
       routine_state    = EXCLUDED.routine_state,
       last_known_lat   = EXCLUDED.last_known_lat,
       last_known_lng   = EXCLUDED.last_known_lng,
       last_known_zone_id = EXCLUDED.last_known_zone_id,
       last_ping_at     = EXCLUDED.last_ping_at,
       stationary_since = EXCLUDED.stationary_since,
       computed_at      = NOW()`, [
        patientId, location_state, safety_state, routine_state, engagement_state,
        lat, lng, last_known_zone_id, stationary_since, obsIso,
    ]);
    // ─── 6. Fetch patient name for notification copy ──────────────────────────
    const patientRow = await config_1.default.query('SELECT name FROM users WHERE id = $1', [patientId]);
    const patientName = patientRow.rows[0]?.name ?? 'Your patient';
    const prevSafetyState = prev?.safety_state;
    // ─── 7. Non-critical push notifications ────────────────────────────────────
    // Canonical safety alerts (SOS + ZONE_BREACH) are created exclusively by
    // AuthoritativeSafetyService. Awareness never writes a second alert model.
    // It may still send informational push messages for approaching boundaries,
    // safe returns, and prolonged stationary states.
    if (!isLowConfidence && obsFreshness.freshness_tier === 'CURRENT') {
        // 7a. ZONE_ENTER — patient returned inside a zone (was previously in BREACH)
        if (safetyEval === 'SAFE' && prevSafetyState && ['BREACH', 'CRITICAL'].includes(prevSafetyState)) {
            // Find the zone the patient is now inside
            const zones = await config_1.default.query(`SELECT sz.id, sz.name AS label, sz.center_lat, sz.center_lng, sz.radius_meters AS radius_m
         FROM safe_zones sz
         JOIN safe_zone_monitors szm ON sz.id = szm.safe_zone_id
         JOIN care_circles c ON sz.circle_id = c.id
         WHERE szm.patient_id = $1 AND sz.is_active = TRUE AND c.terminated_at IS NULL`, [patientId]);
            const { haversineMetres } = await Promise.resolve().then(() => __importStar(require('../../shared/utils/helpers')));
            for (const zone of zones.rows) {
                const dist = haversineMetres(lat, lng, zone.center_lat, zone.center_lng);
                if (dist <= zone.radius_m) {
                    await (0, fcm_service_1.sendToCareCircle)(patientId, {
                        title: '✅ Patient Returned Safely',
                        body: `${patientName} ${STATE_LABELS.ZONE_ENTER} (${zone.label}).`,
                        data: {
                            type: 'ZONE_ENTER',
                            patientId,
                            zoneId: zone.id,
                        },
                    }, 'GENERAL');
                    break; // Only notify for the first matching zone
                }
            }
        }
        // 7b. APPROACHING_BOUNDARY — patient nearing edge of a zone
        for (const zone of approachingZones) {
            await (0, fcm_service_1.sendToCareCircle)(patientId, {
                title: '📍 Approaching Zone Boundary',
                body: `${patientName} ${STATE_LABELS.APPROACHING_BOUNDARY} (${zone.label}).`,
                data: {
                    type: 'APPROACHING_BOUNDARY',
                    patientId,
                    zoneId: zone.id,
                },
            }, 'APPROACHING_BOUNDARY');
        }
        // 7c. STATIONARY_UNKNOWN — escalate notification if > 10 min stationary outside
        if (safety_state === 'CRITICAL' && prevSafetyState !== 'CRITICAL') {
            await (0, fcm_service_1.sendToCareCircle)(patientId, {
                title: '🚨 Emergency: Patient Stationary Outside Safe Zone',
                body: `${patientName} has been stationary outside a safe zone for over 10 minutes. Immediate attention required.`,
                data: { type: 'STATIONARY_UNKNOWN', patientId },
            }, 'ZONE_EXIT');
        }
    }
    const latestBattery = battery_pct !== undefined ? battery_pct : (prev?.battery_pct ?? null);
    const latestNetwork = network_status !== undefined ? network_status : (prev?.network_status ?? null);
    const derived = (0, safetyObservation_1.deriveSafetyObservation)({
        locationSharingEnabled: true,
        lastPingAt: obsIso,
        accuracyM: accuracy_m,
        monitoredZoneCount,
        rawSafetyState: safety_state,
        locationState: location_state,
        sosActive: Boolean(prev?.sos_active),
        openAlertsCount,
        confirmedInside,
        boundaryUncertain,
        geofenceState: obsFreshness.freshness_tier === 'CURRENT' && !isLowConfidence ? safetyEval : null,
    });
    // ─── 8. WebSocket state:change broadcast ─────────────────────────────────
    // Emit updated state to all caregivers/family watching this patient
    const nowIso = new Date().toISOString();
    const freshness = (0, locationFreshness_1.computeLocationFreshness)(obsIso, accuracy_m);
    try {
        const latestConsent = await config_1.default.query(`SELECT location_sharing_enabled FROM patient_profiles WHERE user_id = $1 LIMIT 1`, [patientId]);
        if (latestConsent.rows[0]?.location_sharing_enabled === false) {
            return;
        }
        const { io } = await Promise.resolve().then(() => __importStar(require('../../server')));
        io.to(`patient:${patientId}`).emit('state:change', {
            patient_id: patientId,
            location_state,
            safety_state: derived.safety_state,
            safety_verified: derived.safety_verified,
            safety_observation_status: derived.safety_observation_status,
            incident_status: derived.incident_status,
            open_incidents_count: derived.open_incidents_count,
            routine_state,
            engagement_state,
            last_known_lat: lat,
            last_known_lng: lng,
            last_known_zone_id,
            current_zone_name: freshness.freshness_tier === 'CURRENT' && !isLowConfidence ? current_zone_name : null,
            last_ping_at: obsIso,
            location_freshness: derived.location_freshness,
            is_low_confidence: freshness.is_low_confidence,
            is_boundary_uncertain: boundaryUncertain,
            monitored_zone_count: monitoredZoneCount,
            has_active_safe_zone: monitoredZoneCount > 0,
            computed_at: nowIso,
            speed: speed_kmh,
            speed_kmh: speed_kmh,
            accuracy: accuracy_m,
            accuracy_m: accuracy_m,
            coords: { latitude: lat, longitude: lng },
            battery_pct: latestBattery,
            network_status: latestNetwork,
        });
    }
    catch (_) {
        // WebSocket unavailable — not fatal
    }
}
// ─── Engagement update (called by patient app interactions) ──────────────────
async function updateEngagement(patientId, state) {
    await config_1.default.query(`UPDATE patient_states SET engagement_state = $1, computed_at = NOW() WHERE patient_id = $2`, [state, patientId]);
    try {
        const { io } = await Promise.resolve().then(() => __importStar(require('../../server')));
        io.to(`patient:${patientId}`).emit('state:change', {
            patient_id: patientId,
            engagement_state: state,
            computed_at: new Date().toISOString(),
        });
    }
    catch (_) { }
}
// ─── State queries ────────────────────────────────────────────────────────────
function enrichStateRow(row, isPatientSelf = false) {
    const sharingEnabled = row.location_sharing_enabled !== false;
    const hideCoords = !sharingEnabled && !isPatientSelf;
    const monitoredZoneCount = Number(row.monitored_zone_count ?? 0);
    const derived = (0, safetyObservation_1.deriveSafetyObservation)({
        locationSharingEnabled: sharingEnabled,
        lastPingAt: row.last_ping_at,
        accuracyM: row.accuracy_m,
        monitoredZoneCount,
        rawSafetyState: row.safety_state,
        locationState: row.location_state,
        sosActive: row.sos_active,
        openAlertsCount: row.open_alerts_count,
        isPatientSelf,
    });
    const zoneName = !hideCoords && derived.has_active_safe_zone ? (row.current_zone_name ?? null) : null;
    return {
        ...row,
        last_known_lat: hideCoords ? null : row.last_known_lat,
        last_known_lng: hideCoords ? null : row.last_known_lng,
        last_known_zone_id: hideCoords ? null : row.last_known_zone_id,
        safety_state: derived.safety_state,
        safety_verified: derived.safety_verified,
        safety_observation_status: derived.safety_observation_status,
        incident_status: derived.incident_status,
        open_incidents_count: derived.open_incidents_count,
        has_open_incident: derived.has_open_incident,
        location_sharing_enabled: sharingEnabled,
        location_access_allowed: derived.location_access_allowed,
        location_freshness: derived.location_freshness,
        freshness_tier: derived.freshness_tier,
        is_low_confidence: derived.is_low_confidence,
        monitored_zone_count: monitoredZoneCount,
        has_active_safe_zone: derived.has_active_safe_zone,
        last_known_zone_name: zoneName,
        current_zone_name: derived.freshness_tier === 'CURRENT' && !derived.is_low_confidence ? zoneName : null,
    };
}
async function getPatientState(patientId, actor) {
    const result = await config_1.default.query(`SELECT ps.*, u.photo_url, u.name, sz.name AS current_zone_name, lp.accuracy_m,
            COALESCE(pp.location_sharing_enabled, TRUE) AS location_sharing_enabled,
            (
              SELECT COUNT(*)::int
              FROM safe_zone_monitors szm
              JOIN safe_zones sz2 ON sz2.id = szm.safe_zone_id
              JOIN care_circles c2 ON sz2.circle_id = c2.id
              WHERE szm.patient_id = ps.patient_id
                AND sz2.is_active = TRUE
                AND c2.terminated_at IS NULL
            ) AS monitored_zone_count,
            (
              SELECT COUNT(*)::int
              FROM safety_alerts open_al
              WHERE open_al.patient_id = ps.patient_id AND open_al.status <> 'RESOLVED'
            ) AS open_alerts_count
     FROM patient_states ps
     JOIN users u ON u.id = ps.patient_id
     LEFT JOIN patient_profiles pp ON pp.user_id = ps.patient_id
     LEFT JOIN safe_zones sz ON sz.id = ps.last_known_zone_id
     LEFT JOIN LATERAL (
       SELECT accuracy_m FROM location_pings
       WHERE patient_id = ps.patient_id
       ORDER BY recorded_at DESC LIMIT 1
     ) lp ON TRUE
     WHERE ps.patient_id = $1`, [patientId]);
    if (!result.rows[0])
        throw new AppError_1.AppError('NOT_FOUND', 'Patient state not found', 404);
    return enrichStateRow(result.rows[0], actor?.id === patientId);
}
async function getAllPatientStates(caregiverId) {
    const result = await config_1.default.query(`SELECT ps.*, u.name, u.photo_url, sz.name AS current_zone_name, lp.accuracy_m,
            COALESCE(pp.location_sharing_enabled, TRUE) AS location_sharing_enabled,
            (
              SELECT COUNT(*)::int
              FROM safe_zone_monitors szm
              JOIN safe_zones sz2 ON sz2.id = szm.safe_zone_id
              JOIN care_circles c2 ON sz2.circle_id = c2.id
              WHERE szm.patient_id = ps.patient_id
                AND sz2.is_active = TRUE
                AND c2.terminated_at IS NULL
            ) AS monitored_zone_count,
            (
              SELECT COUNT(*)::int
              FROM safety_alerts open_al
              WHERE open_al.patient_id = ps.patient_id AND open_al.status <> 'RESOLVED'
            ) AS open_alerts_count
     FROM patient_states ps
     JOIN users u ON u.id = ps.patient_id
     LEFT JOIN patient_profiles pp ON pp.user_id = ps.patient_id
     LEFT JOIN safe_zones sz ON sz.id = ps.last_known_zone_id
     LEFT JOIN LATERAL (
       SELECT accuracy_m FROM location_pings
       WHERE patient_id = ps.patient_id
       ORDER BY recorded_at DESC LIMIT 1
     ) lp ON TRUE
     WHERE ps.patient_id IN (
       SELECT pa.patient_id FROM patient_assignments pa
       JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
       JOIN care_circles c ON cr.circle_id = c.id
       WHERE cr.caregiver_id = $1
         AND pa.is_active = TRUE
         AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
         AND c.terminated_at IS NULL
     )
     ORDER BY
       ps.sos_active DESC NULLS LAST,
       CASE ps.safety_state WHEN 'CRITICAL' THEN 0 WHEN 'BREACH' THEN 1 WHEN 'APPROACHING' THEN 2 ELSE 3 END,
       ps.computed_at DESC`, [caregiverId]);
    return result.rows.map((row) => enrichStateRow(row, false));
}
//# sourceMappingURL=awareness.service.js.map