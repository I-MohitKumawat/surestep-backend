"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.activityService = exports.ActivityService = void 0;
const config_1 = __importDefault(require("../../db/config"));
const AppError_1 = require("../../shared/errors/AppError");
const VALID_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parseCursor(cursor) {
    if (!cursor)
        return null;
    const parts = cursor.split('|');
    const d = new Date(parts[0]);
    if (Number.isNaN(d.getTime())) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'Invalid activity cursor', 400);
    }
    return { ts: d.toISOString(), id: parts[1] ?? null };
}
class ActivityService {
    /**
     * Resolves currently authorized active patient IDs and active circle IDs
     * for the authenticated actor. Never exposes historical revoked patients
     * or immutable backend audit logs.
     */
    async getAuthorizedScope(actor, filterPatientId) {
        let patientIds = [];
        let circleIds = [];
        if (actor.role === 'PATIENT') {
            if (filterPatientId && filterPatientId !== actor.id) {
                throw new AppError_1.AppError('NOT_AUTHORIZED_FOR_PATIENT', 'You are not authorized to access this patient activity', 403);
            }
            patientIds = [actor.id];
            const cRes = await config_1.default.query(`SELECT pca.circle_id
         FROM patient_circle_associations pca
         JOIN care_circles c ON pca.circle_id = c.id
         WHERE pca.patient_id = $1 AND c.terminated_at IS NULL`, [actor.id]);
            circleIds = cRes.rows.map((r) => r.circle_id);
        }
        else if (actor.role === 'CAREGIVER') {
            const assignRes = await config_1.default.query(`SELECT DISTINCT pa.patient_id, c.id AS circle_id
         FROM patient_assignments pa
         JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
         JOIN care_circles c ON cr.circle_id = c.id
         WHERE cr.caregiver_id = $1
           AND pa.is_active = TRUE
           AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
           AND c.terminated_at IS NULL`, [actor.id]);
            patientIds = [...new Set(assignRes.rows.map((r) => r.patient_id))];
            circleIds = [...new Set(assignRes.rows.map((r) => r.circle_id))];
            if (filterPatientId && !patientIds.includes(filterPatientId)) {
                throw new AppError_1.AppError('NOT_AUTHORIZED_FOR_PATIENT', 'Caregiver is not assigned to this patient', 403);
            }
            if (filterPatientId) {
                patientIds = [filterPatientId];
            }
        }
        else {
            // FAMILY / Circle member
            const scopeRes = await config_1.default.query(`SELECT DISTINCT c.id AS circle_id, pca.patient_id
         FROM care_circles c
         LEFT JOIN patient_circle_associations pca ON pca.circle_id = c.id
         WHERE c.terminated_at IS NULL
           AND (
             c.owner_id = $1
             OR EXISTS (
               SELECT 1 FROM care_circle_members m
               WHERE m.circle_id = c.id AND m.user_id = $1
             )
           )`, [actor.id]);
            circleIds = [...new Set(scopeRes.rows.map((r) => r.circle_id).filter(Boolean))];
            patientIds = [...new Set(scopeRes.rows.map((r) => r.patient_id).filter(Boolean))];
            if (filterPatientId && !patientIds.includes(filterPatientId)) {
                throw new AppError_1.AppError('NOT_AUTHORIZED_FOR_PATIENT', 'You are not authorized to access this patient activity', 403);
            }
            if (filterPatientId) {
                patientIds = [filterPatientId];
            }
        }
        return { patientIds, circleIds };
    }
    /**
     * Read-only permission-scoped chronological user-facing Activity feed.
     * Synthesized strictly from domain workflows (safety incidents, routine completions,
     * circle membership, and caregiver relationship lifecycle). Never queries audit logs,
     * notification delivery logs, or location pings.
     */
    async getActivityFeed(actor, query = {}) {
        if (query.patientId && !VALID_UUID_RE.test(query.patientId)) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'Invalid patientId filter', 400);
        }
        const limit = Math.min(Math.max(Number(query.limit) || 25, 1), 50);
        const cursor = parseCursor(query.cursor);
        const { patientIds, circleIds } = await this.getAuthorizedScope(actor, query.patientId);
        const items = [];
        const want = (cat) => !query.category || query.category === cat;
        // 1. Safety Incidents (no GPS coordinates exposed in Activity)
        if (want('SAFETY') && patientIds.length > 0) {
            const safetyRes = await config_1.default.query(`SELECT sa.id, sa.circle_id, sa.patient_id, sa.alert_type, sa.status,
                sa.triggered_at, sa.resolved_at, u.name AS patient_name,
                sz.name AS zone_name
         FROM safety_alerts sa
         JOIN users u ON u.id = sa.patient_id
         JOIN care_circles c ON c.id = sa.circle_id AND c.terminated_at IS NULL
         LEFT JOIN safe_zones sz ON sz.id = sa.safe_zone_id
         WHERE sa.patient_id = ANY($1::uuid[])
         ORDER BY sa.triggered_at DESC
         LIMIT $2`, [patientIds, limit * 2]);
            for (const r of safetyRes.rows) {
                if (!r.triggered_at)
                    continue;
                const isSos = r.alert_type === 'SOS_MANUAL';
                const isResolved = r.status === 'RESOLVED';
                const occurredAt = isResolved && r.resolved_at ? r.resolved_at : r.triggered_at;
                items.push({
                    id: `safety:${r.id}`,
                    category: 'SAFETY',
                    event_type: isResolved ? 'ALERT_RESOLVED' : isSos ? 'SOS_TRIGGERED' : 'ZONE_BREACH',
                    title: isResolved
                        ? `${isSos ? 'SOS alert' : 'Safe Zone alert'} resolved`
                        : isSos
                            ? 'Emergency SOS alert triggered'
                            : 'Safe Zone boundary exit reported',
                    subtitle: [r.patient_name, r.zone_name].filter(Boolean).join(' · ') || null,
                    occurred_at: new Date(occurredAt).toISOString(),
                    patient_id: r.patient_id,
                    patient_name: r.patient_name ?? null,
                    circle_id: r.circle_id ?? null,
                    entity_type: 'safety_alert',
                    entity_id: r.id,
                    content_access_allowed: true,
                    destination: {
                        screen: actor.role === 'FAMILY'
                            ? 'AlertDetailScreen'
                            : actor.role === 'CAREGIVER'
                                ? 'CaregiverAlertFeedScreen'
                                : null,
                        params: actor.role === 'FAMILY'
                            ? { alertId: r.id, circleId: r.circle_id, patientId: r.patient_id }
                            : {},
                    },
                });
            }
        }
        // 2. Completed Routines (non-clinical completion progress)
        if (want('ROUTINE') && patientIds.length > 0) {
            const routineRes = await config_1.default.query(`SELECT ro.id, ro.patient_id, rd.title, ro.scheduled_date, ro.scheduled_time,
                ro.completed_at, u.name AS patient_name
         FROM routine_occurrences ro
         JOIN routine_definitions rd ON rd.id = ro.routine_id
         JOIN users u ON u.id = ro.patient_id
         WHERE ro.patient_id = ANY($1::uuid[])
           AND ro.status = 'COMPLETED'
           AND ro.completed_at IS NOT NULL
         ORDER BY ro.completed_at DESC
         LIMIT $2`, [patientIds, limit * 2]);
            for (const r of routineRes.rows) {
                items.push({
                    id: `routine:${r.id}`,
                    category: 'ROUTINE',
                    event_type: 'ROUTINE_COMPLETED',
                    title: `Routine completed: ${r.title}`,
                    subtitle: [r.patient_name, r.scheduled_time].filter(Boolean).join(' · ') || null,
                    occurred_at: new Date(r.completed_at).toISOString(),
                    patient_id: r.patient_id,
                    patient_name: r.patient_name ?? null,
                    circle_id: null,
                    entity_type: 'routine_occurrence',
                    entity_id: r.id,
                    content_access_allowed: true,
                    destination: {
                        screen: actor.role === 'PATIENT' ? 'PatientHomeScreen' : 'PatientOverviewScreen',
                        params: actor.role === 'PATIENT' ? {} : { patientId: r.patient_id },
                    },
                });
            }
        }
        // 3. Care Circle Membership Events (when not filtering out circle-wide view or matching active circle)
        if (want('CIRCLE') && circleIds.length > 0 && !query.patientId) {
            const circleRes = await config_1.default.query(`SELECT m.id, m.circle_id, m.user_id, m.role_in_circle, m.joined_at,
                u.name AS member_name, c.name AS circle_name
         FROM care_circle_members m
         JOIN care_circles c ON c.id = m.circle_id AND c.terminated_at IS NULL
         JOIN users u ON u.id = m.user_id
         WHERE m.circle_id = ANY($1::uuid[])
         ORDER BY m.joined_at DESC
         LIMIT $2`, [circleIds, limit * 2]);
            for (const r of circleRes.rows) {
                items.push({
                    id: `circle_member:${r.id}`,
                    category: 'CIRCLE',
                    event_type: 'CIRCLE_MEMBER_JOINED',
                    title: `${r.member_name} joined ${r.circle_name}`,
                    subtitle: `Role: ${r.role_in_circle}`,
                    occurred_at: new Date(r.joined_at).toISOString(),
                    patient_id: null,
                    patient_name: null,
                    circle_id: r.circle_id,
                    entity_type: 'care_circle',
                    entity_id: r.circle_id,
                    content_access_allowed: true,
                    destination: {
                        screen: actor.role === 'FAMILY' ? 'CareCircleManageScreen' : null,
                        params: actor.role === 'FAMILY' ? { circleId: r.circle_id } : {},
                    },
                });
            }
        }
        // 4. Caregiver Relationships & Assignments (strictly active/notice/own lifecycle)
        if (want('RELATIONSHIP') && (circleIds.length > 0 || actor.role === 'CAREGIVER')) {
            const relSql = actor.role === 'CAREGIVER'
                ? `SELECT cr.id, cr.circle_id, cr.caregiver_id, cr.status, cr.created_at,
                    u.name AS caregiver_name, c.name AS circle_name,
                    pa.patient_id, pu.name AS patient_name
             FROM caregiver_relationships cr
             JOIN care_circles c ON c.id = cr.circle_id AND c.terminated_at IS NULL
             JOIN users u ON u.id = cr.caregiver_id
             LEFT JOIN patient_assignments pa ON pa.relationship_id = cr.id AND pa.is_active = TRUE
             LEFT JOIN users pu ON pu.id = pa.patient_id
             WHERE cr.caregiver_id = $1
             ORDER BY cr.created_at DESC
             LIMIT $2`
                : `SELECT cr.id, cr.circle_id, cr.caregiver_id, cr.status, cr.created_at,
                    u.name AS caregiver_name, c.name AS circle_name,
                    pa.patient_id, pu.name AS patient_name
             FROM caregiver_relationships cr
             JOIN care_circles c ON c.id = cr.circle_id AND c.terminated_at IS NULL
             JOIN users u ON u.id = cr.caregiver_id
             LEFT JOIN patient_assignments pa ON pa.relationship_id = cr.id AND pa.is_active = TRUE
             LEFT JOIN users pu ON pu.id = pa.patient_id
             WHERE cr.circle_id = ANY($1::uuid[])
             ORDER BY cr.created_at DESC
             LIMIT $2`;
            const relParams = actor.role === 'CAREGIVER' ? [actor.id, limit * 2] : [circleIds, limit * 2];
            const relRes = await config_1.default.query(relSql, relParams);
            for (const r of relRes.rows) {
                if (query.patientId && r.patient_id !== query.patientId)
                    continue;
                items.push({
                    id: `rel:${r.id}`,
                    category: 'RELATIONSHIP',
                    event_type: r.status === 'ACTIVE'
                        ? 'CAREGIVER_CONNECTED'
                        : r.status === 'NOTICE_PERIOD'
                            ? 'CAREGIVER_NOTICE_PERIOD'
                            : 'CAREGIVER_ENDED',
                    title: `${r.caregiver_name} care relationship (${r.status.toLowerCase().replace('_', ' ')})`,
                    subtitle: [r.patient_name, r.circle_name].filter(Boolean).join(' · ') || null,
                    occurred_at: new Date(r.created_at).toISOString(),
                    patient_id: r.patient_id ?? null,
                    patient_name: r.patient_name ?? null,
                    circle_id: r.circle_id,
                    entity_type: 'caregiver_relationship',
                    entity_id: r.id,
                    content_access_allowed: true,
                    destination: {
                        screen: actor.role === 'FAMILY' ? 'FamilyCareScreen' : null,
                        params: {},
                    },
                });
            }
        }
        // Apply cursor filter + deterministic chronological descending sort
        const filtered = items
            .filter((item) => {
            if (!cursor)
                return true;
            if (item.occurred_at < cursor.ts)
                return true;
            if (item.occurred_at === cursor.ts && cursor.id && item.id < cursor.id)
                return true;
            return false;
        })
            .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.id.localeCompare(a.id));
        const has_more = filtered.length > limit;
        const activities = has_more ? filtered.slice(0, limit) : filtered;
        const last = activities[activities.length - 1];
        const next_cursor = has_more && last ? `${last.occurred_at}|${last.id}` : null;
        return { activities, has_more, next_cursor };
    }
}
exports.ActivityService = ActivityService;
exports.activityService = new ActivityService();
//# sourceMappingURL=activity.service.js.map