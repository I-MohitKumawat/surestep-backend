"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Batch 07 — Safety & Location End-to-End Authorization, Freshness & Coordinate Redaction Suite
 * Classification: Express HTTP + Service integration suite with Mocked PostgreSQL pool.
 */
process.env.NODE_ENV = 'test';
process.env.ALLOW_DEV_AUTH_BYPASS = 'true';
const strict_1 = __importDefault(require("node:assert/strict"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const express_1 = __importDefault(require("express"));
const config_1 = __importDefault(require("../db/config"));
const notifications_router_1 = __importDefault(require("../modules/notifications/notifications.router"));
const care_circles_router_1 = __importDefault(require("../modules/care-circles/care-circles.router"));
const location_router_1 = __importDefault(require("../modules/location/location.router"));
const response_1 = require("../shared/utils/response");
const authoritative_safe_zones_service_1 = require("../modules/location/authoritative-safe-zones.service");
const UUIDS = {
    owner: '70000000-0000-4000-8000-000000000001',
    famMember: '70000000-0000-4000-8000-000000000002',
    outsider: '70000000-0000-4000-8000-000000000003',
    patientAssisted: '70000000-0000-4000-8000-000000000004',
    patientIndep: '70000000-0000-4000-8000-000000000005',
    patientNoPing: '70000000-0000-4000-8000-000000000006',
    cgAssigned: '70000000-0000-4000-8000-000000000007',
    cgUnassigned: '70000000-0000-4000-8000-000000000008',
    circleMain: '71000000-0000-4000-8000-000000000001',
    relAssigned: '72000000-0000-4000-8000-000000000001',
    relUnassigned: '72000000-0000-4000-8000-000000000002',
    legacyZone: '73000000-0000-4000-8000-000000000001',
};
const store = {
    users: new Map([
        [UUIDS.owner, { id: UUIDS.owner, role: 'FAMILY', name: 'Owner', is_active: true, photo_url: null }],
        [UUIDS.famMember, { id: UUIDS.famMember, role: 'FAMILY', name: 'Member', is_active: true, photo_url: null }],
        [UUIDS.outsider, { id: UUIDS.outsider, role: 'FAMILY', name: 'Outsider', is_active: true, photo_url: null }],
        [UUIDS.patientAssisted, { id: UUIDS.patientAssisted, role: 'PATIENT', name: 'Assisted Patient', is_active: true, photo_url: null }],
        [UUIDS.patientIndep, { id: UUIDS.patientIndep, role: 'PATIENT', name: 'Independent Patient', is_active: true, photo_url: null }],
        [UUIDS.patientNoPing, { id: UUIDS.patientNoPing, role: 'PATIENT', name: 'No Ping Patient', is_active: true, photo_url: null }],
        [UUIDS.cgAssigned, { id: UUIDS.cgAssigned, role: 'CAREGIVER', name: 'Assigned CG', is_active: true, photo_url: null }],
        [UUIDS.cgUnassigned, { id: UUIDS.cgUnassigned, role: 'CAREGIVER', name: 'Unassigned CG', is_active: true, photo_url: null }],
    ]),
    patientProfiles: new Map([
        [UUIDS.patientAssisted, { user_id: UUIDS.patientAssisted, location_sharing_enabled: true }],
        [UUIDS.patientIndep, { user_id: UUIDS.patientIndep, location_sharing_enabled: true }],
        [UUIDS.patientNoPing, { user_id: UUIDS.patientNoPing, location_sharing_enabled: true }],
    ]),
    circles: new Map([
        [UUIDS.circleMain, { id: UUIDS.circleMain, name: 'Safety Circle', owner_id: UUIDS.owner, terminated_at: null }],
    ]),
    members: [
        { id: 'm1', circle_id: UUIDS.circleMain, user_id: UUIDS.owner, role_in_circle: 'OWNER' },
        { id: 'm2', circle_id: UUIDS.circleMain, user_id: UUIDS.famMember, role_in_circle: 'MEMBER' },
        { id: 'm3', circle_id: UUIDS.circleMain, user_id: UUIDS.cgAssigned, role_in_circle: 'CAREGIVER' },
        { id: 'm4', circle_id: UUIDS.circleMain, user_id: UUIDS.cgUnassigned, role_in_circle: 'CAREGIVER' },
    ],
    pca: [
        { id: 'p1', circle_id: UUIDS.circleMain, patient_id: UUIDS.patientAssisted },
        { id: 'p2', circle_id: UUIDS.circleMain, patient_id: UUIDS.patientNoPing },
    ],
    relationships: [
        { id: UUIDS.relAssigned, circle_id: UUIDS.circleMain, caregiver_id: UUIDS.cgAssigned, status: 'ACTIVE' },
        { id: UUIDS.relUnassigned, circle_id: UUIDS.circleMain, caregiver_id: UUIDS.cgUnassigned, status: 'ACTIVE' },
    ],
    assignments: [
        { id: 'a1', relationship_id: UUIDS.relAssigned, patient_id: UUIDS.patientAssisted, is_active: true, assigned_at: '2026-11-01T00:00:00Z' },
    ],
    safeZones: [
        {
            id: UUIDS.legacyZone,
            circle_id: UUIDS.circleMain,
            name: 'Legacy Town Zone',
            center_lat: 12.9716,
            center_lng: 77.5946,
            radius_meters: 15000, // legacy out-of-range > 10000
            is_active: true,
            created_by: UUIDS.owner,
            created_at: '2026-11-01T00:00:00Z',
        },
    ],
    monitors: [
        { id: 'szm1', safe_zone_id: UUIDS.legacyZone, patient_id: UUIDS.patientAssisted },
    ],
    patientStates: new Map([
        [UUIDS.patientAssisted, {
                patient_id: UUIDS.patientAssisted,
                safety_state: 'SAFE',
                sos_active: false,
                last_known_lat: 12.9716,
                last_known_lng: 77.5946,
                last_ping_at: new Date().toISOString(),
            }],
    ]),
    observations: [],
    alerts: [],
    responses: [],
};
function installMockPool() {
    const exec = async (rawSql, params = []) => {
        const sql = rawSql.replace(/\s+/g, ' ').trim();
        const low = sql.toLowerCase();
        if (low === 'begin' || low === 'commit' || low === 'rollback')
            return { rows: [], rowCount: 0 };
        // authenticate middleware
        if (low.includes('from users where firebase_uid = $1') || low.includes('from users where id = $1')) {
            const u = store.users.get(params[0]);
            return { rows: u ? [u] : [], rowCount: u ? 1 : 0 };
        }
        if (low.startsWith('select name from users where id = $1')) {
            const u = store.users.get(params[0]);
            return { rows: u ? [{ name: u.name }] : [], rowCount: u ? 1 : 0 };
        }
        // location_sharing_enabled
        if (low.includes('select location_sharing_enabled from patient_profiles where user_id = $1')) {
            const pp = store.patientProfiles.get(params[0]);
            return { rows: pp ? [{ location_sharing_enabled: pp.location_sharing_enabled }] : [], rowCount: pp ? 1 : 0 };
        }
        // care circle membership guards
        if (low.includes('from care_circles where id = $1')) {
            const c = store.circles.get(params[0]);
            return { rows: c ? [c] : [], rowCount: c ? 1 : 0 };
        }
        if (low.includes('select owner_id, terminated_at from care_circles where id = $1')) {
            const c = store.circles.get(params[0]);
            return { rows: c ? [c] : [], rowCount: c ? 1 : 0 };
        }
        if (low.includes('from care_circles c') && low.includes('care_circle_members')) {
            const circleId = params[0];
            const userId = params[params.length - 1];
            const c = store.circles.get(circleId);
            if (!c || c.terminated_at)
                return { rows: [], rowCount: 0 };
            if (c.owner_id === userId)
                return { rows: [{ role_in_circle: 'OWNER', ok: 1 }], rowCount: 1 };
            const m = store.members.find((x) => x.circle_id === circleId && x.user_id === userId);
            return { rows: m ? [{ role_in_circle: m.role_in_circle, ok: 1 }] : [], rowCount: m ? 1 : 0 };
        }
        // patient_assignments checks (caregiver authorization)
        if (low.includes('from patient_assignments pa') && low.includes('cr.caregiver_id = $1') && !low.includes('sa.circle_id')) {
            const cgId = params[0];
            if (params.length === 1) {
                const rows = store.assignments
                    .filter((a) => {
                    if (!a.is_active)
                        return false;
                    const rel = store.relationships.find((r) => r.id === a.relationship_id);
                    const c = rel ? store.circles.get(rel.circle_id) : null;
                    return rel && rel.caregiver_id === cgId && ['ACTIVE', 'NOTICE_PERIOD'].includes(rel.status) && c && !c.terminated_at;
                })
                    .map((a) => ({ patient_id: a.patient_id }));
                return { rows, rowCount: rows.length };
            }
            const patientId = params[1];
            const circleId = params[2] ?? null;
            const found = store.assignments.find((a) => {
                if (!a.is_active || a.patient_id !== patientId)
                    return false;
                const rel = store.relationships.find((r) => r.id === a.relationship_id);
                const c = rel ? store.circles.get(rel.circle_id) : null;
                return rel && rel.caregiver_id === cgId && (!circleId || rel.circle_id === circleId) && ['ACTIVE', 'NOTICE_PERIOD'].includes(rel.status) && c && !c.terminated_at;
            });
            return { rows: found ? [{ id: found.id }] : [], rowCount: found ? 1 : 0 };
        }
        // patient_circle_associations checks
        if (low.includes('from patient_circle_associations pca') && low.includes('join care_circles c on pca.circle_id = c.id')) {
            if (low.includes('pca.circle_id') && low.includes('limit 1')) {
                const isCircleFirst = low.includes('where pca.patient_id = $1 and c.terminated_at is null limit 1');
                if (isCircleFirst) {
                    const pca = store.pca.find((p) => {
                        const c = store.circles.get(p.circle_id);
                        return p.patient_id === params[0] && c && !c.terminated_at;
                    });
                    return { rows: pca ? [{ circle_id: pca.circle_id }] : [], rowCount: pca ? 1 : 0 };
                }
                const isCircleParamFirst = low.includes('where c.id = $1 and pca.patient_id = $2');
                const patientId = isCircleParamFirst ? params[1] : params[0];
                const circleOrUser = isCircleParamFirst ? params[0] : params[1];
                const maybeUser = params[2];
                if (params.length === 3) {
                    const cid = circleOrUser;
                    const uid = maybeUser;
                    const pca = store.pca.find((p) => {
                        const c = store.circles.get(p.circle_id);
                        if (!c || c.terminated_at)
                            return false;
                        if (p.patient_id !== patientId)
                            return false;
                        if (cid && p.circle_id !== cid)
                            return false;
                        const isMember = c.owner_id === uid || store.members.some((m) => m.circle_id === c.id && m.user_id === uid);
                        return isMember;
                    });
                    return { rows: pca ? [{ ok: 1 }] : [], rowCount: pca ? 1 : 0 };
                }
                const pca = store.pca.find((p) => {
                    const c = store.circles.get(p.circle_id);
                    if (!c || c.terminated_at || p.patient_id !== patientId)
                        return false;
                    return c.owner_id === circleOrUser || store.members.some((m) => m.circle_id === c.id && m.user_id === circleOrUser);
                });
                const c = pca ? store.circles.get(pca.circle_id) : null;
                return { rows: pca ? [{ owner_id: c.owner_id, role_in_circle: c.owner_id === circleOrUser ? 'OWNER' : 'MEMBER' }] : [], rowCount: pca ? 1 : 0 };
            }
        }
        if (low.includes('select 1 from patient_circle_associations where circle_id = $1 and patient_id = $2')) {
            const ok = store.pca.some((p) => p.circle_id === params[0] && p.patient_id === params[1]);
            return { rows: ok ? [{ ok: 1 }] : [], rowCount: ok ? 1 : 0 };
        }
        if (low.includes('select id from care_circles where owner_id = $1')) {
            return { rows: [], rowCount: 0 };
        }
        // safe zones CRUD
        if (low.startsWith('insert into safe_zones')) {
            const zone = {
                id: node_crypto_1.default.randomUUID(),
                circle_id: params[0],
                name: params[1],
                center_lat: params[2],
                center_lng: params[3],
                radius_meters: params[4],
                is_active: true,
                created_by: params[5],
                created_at: new Date().toISOString(),
            };
            store.safeZones.push(zone);
            return { rows: [zone], rowCount: 1 };
        }
        if (low.includes('select * from safe_zones where id = $1 and circle_id = $2')) {
            const z = store.safeZones.find((s) => s.id === params[0] && s.circle_id === params[1]);
            return { rows: z ? [z] : [], rowCount: z ? 1 : 0 };
        }
        if (low.startsWith('select id from safe_zones where id = $1 and circle_id = $2')) {
            const z = store.safeZones.find((s) => s.id === params[0] && s.circle_id === params[1]);
            return { rows: z ? [{ id: z.id }] : [], rowCount: z ? 1 : 0 };
        }
        if (low.startsWith('update safe_zones set name = $1')) {
            const z = store.safeZones.find((s) => s.id === params[5] && s.circle_id === params[6]);
            if (!z)
                return { rows: [], rowCount: 0 };
            z.name = params[0];
            z.center_lat = params[1];
            z.center_lng = params[2];
            z.radius_meters = params[3];
            z.is_active = params[4];
            return { rows: [z], rowCount: 1 };
        }
        if (low.startsWith('update safe_zones set is_active = false')) {
            const z = store.safeZones.find((s) => s.id === params[0] && s.circle_id === params[1]);
            if (!z)
                return { rows: [], rowCount: 0 };
            z.is_active = false;
            return { rows: [{ id: z.id, name: z.name, is_active: false }], rowCount: 1 };
        }
        if (low.includes('insert into safe_zone_monitors')) {
            const exists = store.monitors.some((m) => m.safe_zone_id === params[0] && m.patient_id === params[1]);
            if (!exists) {
                const row = { id: node_crypto_1.default.randomUUID(), safe_zone_id: params[0], patient_id: params[1] };
                store.monitors.push(row);
                return { rows: [row], rowCount: 1 };
            }
            return { rows: [], rowCount: 0 };
        }
        if (low.startsWith('delete from safe_zone_monitors')) {
            const before = store.monitors.length;
            store.monitors = store.monitors.filter((m) => !(m.safe_zone_id === params[0] && m.patient_id === params[1]));
            return { rows: before > store.monitors.length ? [{ id: 'deleted' }] : [], rowCount: before - store.monitors.length };
        }
        if (low.includes('from safe_zones sz') && low.includes('safe_zone_monitors szm') && low.includes('szm.patient_id = $1')) {
            const rows = store.safeZones.filter((z) => {
                const c = store.circles.get(z.circle_id);
                return z.is_active && c && !c.terminated_at && store.monitors.some((m) => m.safe_zone_id === z.id && m.patient_id === params[0]);
            });
            return { rows, rowCount: rows.length };
        }
        if (low.includes('from safe_zones sz') && low.includes('where sz.circle_id = $1')) {
            const rows = store.safeZones
                .filter((z) => z.circle_id === params[0])
                .map((z) => ({
                ...z,
                monitored_patients: store.monitors
                    .filter((m) => m.safe_zone_id === z.id)
                    .map((m) => ({ patient_id: m.patient_id, patient_name: store.users.get(m.patient_id)?.name ?? 'Patient' })),
            }));
            return { rows, rowCount: rows.length };
        }
        // location observations & patient_states
        if (low.startsWith('insert into location_observations')) {
            const obs = {
                id: node_crypto_1.default.randomUUID(),
                patient_id: params[0],
                lat: params[1],
                lng: params[2],
                accuracy_meters: params[3],
                recorded_at: params[7],
            };
            store.observations.push(obs);
            return { rows: [obs], rowCount: 1 };
        }
        if (low.includes('select ps.last_known_lat, ps.last_known_lng, pp.location_sharing_enabled from patient_states ps')) {
            const st = store.patientStates.get(params[0]);
            const pp = store.patientProfiles.get(params[0]);
            if (!st && !pp)
                return { rows: [], rowCount: 0 };
            return {
                rows: [{
                        last_known_lat: st?.last_known_lat ?? null,
                        last_known_lng: st?.last_known_lng ?? null,
                        location_sharing_enabled: pp?.location_sharing_enabled ?? true,
                    }],
                rowCount: 1,
            };
        }
        if (low.includes('select last_ping_at from patient_states where patient_id = $1')) {
            const st = store.patientStates.get(params[0]);
            return { rows: st ? [{ last_ping_at: st.last_ping_at }] : [], rowCount: st ? 1 : 0 };
        }
        if (low.startsWith('insert into patient_states') && low.includes('sos_active, safety_state')) {
            const prev = store.patientStates.get(params[0]) || { patient_id: params[0] };
            store.patientStates.set(params[0], { ...prev, sos_active: true, safety_state: 'CRITICAL' });
            return { rows: [], rowCount: 1 };
        }
        if (low.startsWith('update patient_states set safety_state = \'safe\', sos_active = false')) {
            const prev = store.patientStates.get(params[0]);
            if (prev) {
                prev.safety_state = 'SAFE';
                prev.sos_active = false;
            }
            return { rows: [], rowCount: 1 };
        }
        // safety alerts
        if (low.startsWith('insert into safety_alerts')) {
            const isSos = low.includes("'sos_manual'");
            const dedupKey = isSos ? params[4] : params[5];
            const existing = store.alerts.find((a) => a.dedup_key === dedupKey);
            if (existing) {
                if (!isSos)
                    return { rows: [], rowCount: 0 };
                existing.trigger_lat = params[2] ?? existing.trigger_lat;
                existing.trigger_lng = params[3] ?? existing.trigger_lng;
                return { rows: [existing], rowCount: 1 };
            }
            const row = isSos
                ? {
                    id: node_crypto_1.default.randomUUID(),
                    circle_id: params[0],
                    patient_id: params[1],
                    alert_type: 'SOS_MANUAL',
                    status: 'TRIGGERED',
                    trigger_lat: params[2],
                    trigger_lng: params[3],
                    safe_zone_id: null,
                    dedup_key: params[4],
                    triggered_at: new Date().toISOString(),
                    resolved_at: null,
                    resolved_by: null,
                }
                : {
                    id: node_crypto_1.default.randomUUID(),
                    circle_id: params[0],
                    patient_id: params[1],
                    alert_type: 'ZONE_BREACH',
                    status: 'TRIGGERED',
                    trigger_lat: params[2],
                    trigger_lng: params[3],
                    safe_zone_id: params[4],
                    dedup_key: params[5],
                    triggered_at: params[6],
                    resolved_at: null,
                    resolved_by: null,
                };
            store.alerts.push(row);
            return { rows: [row], rowCount: 1 };
        }
        if (low.includes('select sa.*, c.owner_id from safety_alerts sa join care_circles c')) {
            const a = store.alerts.find((x) => x.id === params[0]);
            if (!a)
                return { rows: [], rowCount: 0 };
            const c = store.circles.get(a.circle_id);
            return { rows: [{ ...a, owner_id: c?.owner_id }], rowCount: 1 };
        }
        if (low.startsWith('update safety_alerts set status = \'active\'')) {
            const a = store.alerts.find((x) => x.id === params[0]);
            if (a)
                a.status = 'ACTIVE';
            return { rows: [], rowCount: 1 };
        }
        if (low.startsWith('update safety_alerts set status = \'resolved\'')) {
            const a = store.alerts.find((x) => x.id === params[1]);
            if (!a)
                return { rows: [], rowCount: 0 };
            a.status = 'RESOLVED';
            a.resolved_by = params[0];
            a.resolved_at = new Date().toISOString();
            return { rows: [a], rowCount: 1 };
        }
        if (low.startsWith('select count(*)::int as count from safety_alerts where patient_id = $1')) {
            const count = store.alerts.filter((a) => a.patient_id === params[0] && a.status !== 'RESOLVED').length;
            return { rows: [{ count }], rowCount: 1 };
        }
        if (low.includes("from safety_alert_responses where alert_id = $1 and responder_id = $2 and action = 'im_responding'")) {
            const r = store.responses.find((x) => x.alert_id === params[0] && x.responder_id === params[1] && x.action === 'IM_RESPONDING');
            return { rows: r ? [r] : [], rowCount: r ? 1 : 0 };
        }
        if (low.startsWith('insert into safety_alert_responses')) {
            const row = {
                id: node_crypto_1.default.randomUUID(),
                alert_id: params[0],
                responder_id: params[1],
                action: low.includes("'resolved'") ? 'RESOLVED' : 'IM_RESPONDING',
                notes: params[2] ?? null,
                created_at: new Date().toISOString(),
            };
            store.responses.push(row);
            return { rows: [row], rowCount: 1 };
        }
        // alert listings / detail
        const mapAlertRow = (a) => ({
            ...a,
            patient_name: store.users.get(a.patient_id)?.name ?? 'Patient',
            patient_photo: null,
            zone_name: store.safeZones.find((z) => z.id === a.safe_zone_id)?.name ?? null,
            safe_zone_name: store.safeZones.find((z) => z.id === a.safe_zone_id)?.name ?? null,
            resolved_by_name: a.resolved_by ? store.users.get(a.resolved_by)?.name ?? null : null,
            responses: store.responses
                .filter((r) => r.alert_id === a.id)
                .map((r) => ({
                id: r.id,
                response_id: r.id,
                responder_id: r.responder_id,
                responder_name: store.users.get(r.responder_id)?.name ?? 'Responder',
                responder_role: store.users.get(r.responder_id)?.role ?? 'FAMILY',
                action: r.action,
                notes: r.notes,
                created_at: r.created_at,
            })),
        });
        if (low.includes('from safety_alerts sa') && low.includes('where sa.circle_id = $1')) {
            const circleId = params[0];
            let rows = store.alerts.filter((a) => a.circle_id === circleId);
            if (low.includes('sa.status = $2')) {
                rows = rows.filter((a) => a.status === params[1]);
            }
            if (low.includes('sa.patient_id = $')) {
                const pid = params[params.length - 1];
                rows = rows.filter((a) => a.patient_id === pid);
            }
            else if (low.includes('cr.caregiver_id = $')) {
                const cgId = params[params.length - 1];
                rows = rows.filter((a) => store.assignments.some((asgn) => {
                    if (!asgn.is_active || asgn.patient_id !== a.patient_id)
                        return false;
                    const rel = store.relationships.find((r) => r.id === asgn.relationship_id);
                    const c = rel ? store.circles.get(rel.circle_id) : null;
                    return rel && rel.caregiver_id === cgId && rel.circle_id === a.circle_id && ['ACTIVE', 'NOTICE_PERIOD'].includes(rel.status) && c && !c.terminated_at;
                }));
            }
            return { rows: rows.map(mapAlertRow), rowCount: rows.length };
        }
        if (low.includes('from safety_alerts sa') && low.includes('where sa.id = $1')) {
            const a = store.alerts.find((x) => x.id === params[0]);
            return { rows: a ? [mapAlertRow(a)] : [], rowCount: a ? 1 : 0 };
        }
        if (low.includes('from safety_alerts sa') && low.includes('where sa.patient_id = $1')) {
            const rows = store.alerts.filter((a) => a.patient_id === params[0]).map(mapAlertRow);
            return { rows, rowCount: rows.length };
        }
        if (low.includes('from safety_alerts sa') && low.includes('where sa.patient_id in (')) {
            const ids = new Set(params.slice(0, params.length - 1));
            const rows = store.alerts.filter((a) => ids.has(a.patient_id)).map(mapAlertRow);
            return { rows, rowCount: rows.length };
        }
        // FCM / other queries benign fallback
        return { rows: [], rowCount: 0 };
    };
    config_1.default.query = exec;
    config_1.default.connect = async () => ({ query: exec, release: () => { } });
}
async function reqJson(baseUrl, method, path, uid, body) {
    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            authorization: `Bearer mock-dev-${uid}-token`,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
}
async function main() {
    console.log('======================================================================');
    console.log('BATCH 07 — SAFETY & LOCATION BACKEND E2E SUITE (MOCKED PG)');
    console.log('======================================================================\n');
    installMockPool();
    const app = (0, express_1.default)();
    app.use(express_1.default.json());
    app.use('/api/v1/alerts', notifications_router_1.default);
    app.use('/api/v1/care-circles', care_circles_router_1.default);
    app.use('/api/v1/location', location_router_1.default);
    app.use(response_1.errorHandler);
    const server = app.listen(0);
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/v1`;
    try {
        // 1. Independent vs Assisted SOS & no (0, 0) fallback
        const sosIndep = await reqJson(base, 'POST', `/alerts/sos/patient/${UUIDS.patientIndep}`, UUIDS.patientIndep);
        strict_1.default.strictEqual(sosIndep.status, 400);
        strict_1.default.strictEqual(sosIndep.json?.error?.code, 'NO_ACTIVE_CIRCLE');
        const sosNoPing = await reqJson(base, 'POST', `/alerts/sos/patient/${UUIDS.patientNoPing}`, UUIDS.patientNoPing);
        strict_1.default.strictEqual(sosNoPing.status, 200);
        strict_1.default.strictEqual(sosNoPing.json?.data?.alert?.trigger_lat, null, 'SOS without ping must never default trigger_lat to 0');
        strict_1.default.strictEqual(sosNoPing.json?.data?.alert?.trigger_lng, null, 'SOS without ping must never default trigger_lng to 0');
        const sosAssisted = await reqJson(base, 'POST', `/alerts/sos/patient/${UUIDS.patientAssisted}`, UUIDS.patientAssisted);
        strict_1.default.strictEqual(sosAssisted.status, 200);
        const sosAlertId = sosAssisted.json?.data?.alert?.id;
        strict_1.default.strictEqual(sosAssisted.json?.data?.alert?.trigger_lat, 12.9716);
        console.log('  ✓ [PASS] 1. Independent NO_ACTIVE_CIRCLE + Assisted SOS without (0,0) fallback verified');
        // 2. Owner-only Safe Zone CRUD & legacy out-of-range radius preservation & incident history retention
        const nonOwnerCreate = await reqJson(base, 'POST', `/care-circles/${UUIDS.circleMain}/safe-zones`, UUIDS.famMember, {
            name: 'Park', centerLat: 12.97, centerLng: 77.59, radiusMeters: 200,
        });
        strict_1.default.strictEqual(nonOwnerCreate.status, 403);
        // Edit legacy 15,000m zone name without clamping radius
        const legacyPatch = await reqJson(base, 'PATCH', `/care-circles/${UUIDS.circleMain}/safe-zones/${UUIDS.legacyZone}`, UUIDS.owner, {
            name: 'Legacy Town Updated',
            centerLat: 12.9716,
            centerLng: 77.5946,
            radiusMeters: 15000,
        });
        strict_1.default.strictEqual(legacyPatch.status, 200);
        strict_1.default.strictEqual(legacyPatch.json?.data?.radius_meters, 15000);
        // NaN validation
        const nanZone = await reqJson(base, 'POST', `/care-circles/${UUIDS.circleMain}/safe-zones`, UUIDS.owner, {
            name: 'Bad', centerLat: 'NaN', centerLng: 77.5, radiusMeters: 200,
        });
        strict_1.default.strictEqual(nanZone.status, 400);
        const createdZone = await reqJson(base, 'POST', `/care-circles/${UUIDS.circleMain}/safe-zones`, UUIDS.owner, {
            name: 'Home Zone', centerLat: 12.9716, centerLng: 77.5946, radiusMeters: 200, monitoredPatientIds: [UUIDS.patientAssisted],
        });
        strict_1.default.strictEqual(createdZone.status, 201);
        const homeZoneId = createdZone.json?.data?.id;
        console.log('  ✓ [PASS] 2. Owner-only Safe Zones, NaN validation & legacy radius edit verified');
        // 3. Stale, low-confidence, future, out-of-order protection vs current breach creation
        const staleObs = await authoritative_safe_zones_service_1.authoritativeSafeZonesService.ingestLocationObservation(UUIDS.patientAssisted, {
            lat: 13.05, lng: 77.65, accuracyMeters: 10,
            recordedAt: new Date(Date.now() - 30 * 60000).toISOString(),
        });
        strict_1.default.strictEqual(staleObs.breachAlertGenerated, false);
        const futureObs = await authoritative_safe_zones_service_1.authoritativeSafeZonesService.ingestLocationObservation(UUIDS.patientAssisted, {
            lat: 13.05, lng: 77.65, accuracyMeters: 10,
            recordedAt: new Date(Date.now() + 5 * 60000).toISOString(),
        });
        strict_1.default.strictEqual(futureObs.breachAlertGenerated, false);
        // Out-of-order observation older than last_ping_at
        const outOfOrderObs = await authoritative_safe_zones_service_1.authoritativeSafeZonesService.ingestLocationObservation(UUIDS.patientAssisted, {
            lat: 13.05, lng: 77.65, accuracyMeters: 10,
            recordedAt: new Date(Date.now() - 60000).toISOString(),
        });
        strict_1.default.strictEqual(outOfOrderObs.breachAlertGenerated, false);
        // Fresh outside telemetry > 1.5 * accuracy outside Home Zone
        store.patientStates.get(UUIDS.patientAssisted).last_ping_at = new Date(Date.now() - 10000).toISOString();
        const breachObs = await authoritative_safe_zones_service_1.authoritativeSafeZonesService.ingestLocationObservation(UUIDS.patientAssisted, {
            lat: 13.05, lng: 77.65, accuracyMeters: 12,
            recordedAt: new Date().toISOString(),
        });
        strict_1.default.strictEqual(breachObs.breachAlertGenerated, true);
        const breachAlertId = breachObs.triggeredAlerts?.[0]?.id;
        strict_1.default.ok(breachAlertId);
        // Delete Safe Zone -> historical alert preserved
        const delZone = await reqJson(base, 'DELETE', `/care-circles/${UUIDS.circleMain}/safe-zones/${homeZoneId}`, UUIDS.owner);
        strict_1.default.strictEqual(delZone.status, 200);
        const detailAfterDelete = await reqJson(base, 'GET', `/alerts/${breachAlertId}`, UUIDS.owner);
        strict_1.default.strictEqual(detailAfterDelete.status, 200);
        strict_1.default.strictEqual(detailAfterDelete.json?.data?.alert?.id, breachAlertId);
        console.log('  ✓ [PASS] 3. Stale/future/out-of-order protection & alert history retention after zone delete verified');
        // 4. Responder idempotence, unassigned rejection & owner-only resolution
        const unassignedRespond = await reqJson(base, 'POST', `/alerts/${sosAlertId}/respond`, UUIDS.cgUnassigned, {});
        strict_1.default.strictEqual(unassignedRespond.status, 403);
        const resp1 = await reqJson(base, 'POST', `/alerts/${sosAlertId}/respond`, UUIDS.cgAssigned, { notes: 'On my way' });
        strict_1.default.strictEqual(resp1.status, 200);
        const resp2 = await reqJson(base, 'POST', `/alerts/${sosAlertId}/respond`, UUIDS.cgAssigned, { notes: 'Retry' });
        strict_1.default.strictEqual(resp2.status, 200);
        strict_1.default.strictEqual(resp2.json?.data?.already_responded, true);
        strict_1.default.strictEqual(store.responses.filter((r) => r.alert_id === sosAlertId && r.responder_id === UUIDS.cgAssigned).length, 1, 'Duplicate response from same responder must be prevented');
        const cgResolve = await reqJson(base, 'POST', `/alerts/${sosAlertId}/resolve`, UUIDS.cgAssigned, {});
        strict_1.default.strictEqual(cgResolve.status, 403);
        const memberResolve = await reqJson(base, 'POST', `/alerts/${sosAlertId}/resolve`, UUIDS.famMember, {});
        strict_1.default.strictEqual(memberResolve.status, 403);
        console.log('  ✓ [PASS] 4. Responder idempotency, unassigned caregiver 403 & owner-only resolve verified');
        // 5. Server-authorized location_access_allowed & coordinate stripping
        const ownerAlerts = await reqJson(base, 'GET', `/care-circles/${UUIDS.circleMain}/alerts`, UUIDS.owner);
        strict_1.default.strictEqual(ownerAlerts.status, 200);
        const ownerSos = ownerAlerts.json?.data?.find((a) => a.id === sosAlertId);
        strict_1.default.strictEqual(ownerSos.location_access_allowed, true);
        strict_1.default.strictEqual(ownerSos.trigger_lat, 12.9716);
        // Turn patient location sharing OFF -> coordinates removed & location_access_allowed = false everywhere
        store.patientProfiles.get(UUIDS.patientAssisted).location_sharing_enabled = false;
        const ownerAlertsAfterRevoke = await reqJson(base, 'GET', `/care-circles/${UUIDS.circleMain}/alerts`, UUIDS.owner);
        const ownerSosRevoked = ownerAlertsAfterRevoke.json?.data?.find((a) => a.id === sosAlertId);
        strict_1.default.strictEqual(ownerSosRevoked.location_access_allowed, false);
        strict_1.default.strictEqual(ownerSosRevoked.trigger_lat, null);
        strict_1.default.strictEqual(ownerSosRevoked.trigger_lng, null);
        const feedRevoked = await reqJson(base, 'GET', `/alerts/caregiver/feed`, UUIDS.cgAssigned);
        const cgSosRevoked = feedRevoked.json?.data?.alerts?.find((a) => a.id === sosAlertId);
        strict_1.default.strictEqual(cgSosRevoked.location_access_allowed, false);
        strict_1.default.strictEqual(cgSosRevoked.trigger_lat, null);
        strict_1.default.strictEqual(cgSosRevoked.trigger_lng, null);
        // Circle member / outsider blocked when association/membership removed
        store.patientProfiles.get(UUIDS.patientAssisted).location_sharing_enabled = true;
        const outsiderAlertDetail = await reqJson(base, 'GET', `/alerts/${sosAlertId}`, UUIDS.outsider);
        strict_1.default.strictEqual(outsiderAlertDetail.status, 403);
        // Owner resolves SOS
        const ownerResolve = await reqJson(base, 'POST', `/alerts/${sosAlertId}/resolve`, UUIDS.owner, { notes: 'Safe home' });
        strict_1.default.strictEqual(ownerResolve.status, 200);
        strict_1.default.strictEqual(ownerResolve.json?.data?.alert?.status, 'RESOLVED');
        console.log('  ✓ [PASS] 5. Server location_access_allowed gating & coordinate redaction verified');
        console.log('\n======================================================================');
        console.log('BATCH 07 BACKEND E2E SUITE PASSED: 5 / 5 suites');
        console.log('======================================================================');
    }
    finally {
        server.close();
    }
}
main().catch((err) => {
    console.error('❌ BATCH 07 SUITE FAILED:', err);
    process.exit(1);
});
//# sourceMappingURL=test_batch07_safety_location.js.map