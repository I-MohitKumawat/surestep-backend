"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Batch 08 — Notifications, Preferences, Digests & Permission-Scoped Activity E2E Suite
 * Classification: Express HTTP + Service integration suite with Mocked PostgreSQL pool.
 */
process.env.NODE_ENV = 'test';
process.env.ALLOW_DEV_AUTH_BYPASS = 'true';
const strict_1 = __importDefault(require("node:assert/strict"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const express_1 = __importDefault(require("express"));
const config_1 = __importDefault(require("../db/config"));
const notifications_router_1 = __importDefault(require("../modules/notifications/notifications.router"));
const activity_router_1 = __importDefault(require("../modules/activity/activity.router"));
const response_1 = require("../shared/utils/response");
const notification_service_1 = require("../modules/notifications/notification.service");
const UUIDS = {
    owner: '80000000-0000-4000-8000-000000000001',
    member: '80000000-0000-4000-8000-000000000002',
    outsider: '80000000-0000-4000-8000-000000000003',
    patient: '80000000-0000-4000-8000-000000000004',
    cgAssigned: '80000000-0000-4000-8000-000000000005',
    cgUnassigned: '80000000-0000-4000-8000-000000000006',
    circle: '81000000-0000-4000-8000-000000000001',
    relAssigned: '82000000-0000-4000-8000-000000000001',
    alert1: '83000000-0000-4000-8000-000000000001',
    routineOcc1: '84000000-0000-4000-8000-000000000001',
};
const store = {
    users: new Map([
        [UUIDS.owner, { id: UUIDS.owner, role: 'FAMILY', name: 'Owner', is_active: true }],
        [UUIDS.member, { id: UUIDS.member, role: 'FAMILY', name: 'Member', is_active: true }],
        [UUIDS.outsider, { id: UUIDS.outsider, role: 'FAMILY', name: 'Outsider', is_active: true }],
        [UUIDS.patient, { id: UUIDS.patient, role: 'PATIENT', name: 'Patient P', is_active: true }],
        [UUIDS.cgAssigned, { id: UUIDS.cgAssigned, role: 'CAREGIVER', name: 'Assigned CG', is_active: true }],
        [UUIDS.cgUnassigned, { id: UUIDS.cgUnassigned, role: 'CAREGIVER', name: 'Unassigned CG', is_active: true }],
    ]),
    circles: new Map([
        [UUIDS.circle, { id: UUIDS.circle, name: 'Care Circle', owner_id: UUIDS.owner, terminated_at: null }],
    ]),
    members: [
        { id: 'cm1', circle_id: UUIDS.circle, user_id: UUIDS.owner, role_in_circle: 'OWNER', joined_at: '2026-11-01T10:00:00Z' },
        { id: 'cm2', circle_id: UUIDS.circle, user_id: UUIDS.member, role_in_circle: 'MEMBER', joined_at: '2026-11-02T10:00:00Z' },
    ],
    pca: [
        { id: 'pca1', circle_id: UUIDS.circle, patient_id: UUIDS.patient },
    ],
    relationships: [
        { id: UUIDS.relAssigned, circle_id: UUIDS.circle, caregiver_id: UUIDS.cgAssigned, status: 'ACTIVE', created_at: '2026-11-03T10:00:00Z' },
    ],
    assignments: [
        { id: 'asgn1', relationship_id: UUIDS.relAssigned, patient_id: UUIDS.patient, is_active: true },
    ],
    alerts: [
        {
            id: UUIDS.alert1,
            circle_id: UUIDS.circle,
            patient_id: UUIDS.patient,
            alert_type: 'SOS_MANUAL',
            status: 'TRIGGERED',
            safe_zone_id: null,
            triggered_at: '2026-12-01T08:00:00Z',
            resolved_at: null,
        },
    ],
    routines: [
        {
            id: UUIDS.routineOcc1,
            patient_id: UUIDS.patient,
            title: 'Morning Medication',
            scheduled_date: '2026-12-02',
            scheduled_time: '08:00',
            status: 'COMPLETED',
            completed_at: new Date().toISOString(),
        },
    ],
    settings: new Map(),
    familyProfiles: new Map([
        [UUIDS.owner, { user_id: UUIDS.owner, notify_on_breach: true, notify_on_sos: true, notify_on_daily_digest: true, digest_frequency: 'DAILY' }],
        [UUIDS.member, { user_id: UUIDS.member, notify_on_breach: true, notify_on_sos: true, notify_on_daily_digest: true, digest_frequency: 'DAILY' }],
    ]),
    logs: [],
};
function installMockPool() {
    const exec = async (rawSql, params = []) => {
        const sql = rawSql.replace(/\s+/g, ' ').trim();
        const low = sql.toLowerCase();
        if (low === 'begin' || low === 'commit' || low === 'rollback')
            return { rows: [], rowCount: 0 };
        if (low.includes('from users where firebase_uid = $1') || low.includes('from users where id = $1')) {
            const u = store.users.get(params[0]);
            return { rows: u ? [u] : [], rowCount: u ? 1 : 0 };
        }
        if (low.startsWith('select role from users where id = $1')) {
            const u = store.users.get(params[0]);
            return { rows: u ? [{ role: u.role }] : [], rowCount: u ? 1 : 0 };
        }
        // notification_settings
        if (low.startsWith('select * from notification_settings where user_id = $1')) {
            const s = store.settings.get(params[0]);
            return { rows: s ? [s] : [], rowCount: s ? 1 : 0 };
        }
        if (low.startsWith('insert into notification_settings')) {
            const s = {
                user_id: params[0],
                role: params[1],
                reminder_sounds: true,
                reminder_vibration: true,
                reminder_volume: 1.0,
                reminder_frequency: 5,
                alert_categories: ['GEOFENCE', 'SOS', 'OFFLINE', 'ROUTINE'],
                quiet_hours_start: null,
                quiet_hours_end: null,
                escalation_pref: 'IMMEDIATE',
                digest_frequency: params[2],
                critical_alert_pref: params[3],
            };
            store.settings.set(params[0], s);
            return { rows: [s], rowCount: 1 };
        }
        if (low.startsWith('update notification_settings set')) {
            const uid = params[params.length - 1];
            const cur = { ...(store.settings.get(uid) || {}) };
            const setChunk = sql.slice('UPDATE notification_settings SET '.length, sql.indexOf(', updated_at'));
            const assigns = setChunk.split(',').map((s) => s.trim());
            assigns.forEach((a, idx) => {
                const col = a.split('=')[0].trim();
                let val = params[idx];
                if (col === 'alert_categories' && typeof val === 'string')
                    val = JSON.parse(val);
                cur[col] = val;
            });
            store.settings.set(uid, cur);
            return { rows: [cur], rowCount: 1 };
        }
        if (low.includes('from family_profiles where user_id = $1')) {
            const fp = store.familyProfiles.get(params[0]);
            return { rows: fp ? [fp] : [], rowCount: fp ? 1 : 0 };
        }
        if (low.startsWith('update family_profiles set notify_on_daily_digest')) {
            const fp = store.familyProfiles.get(params[0]) || { user_id: params[0] };
            fp.notify_on_daily_digest = params[1];
            fp.digest_frequency = params[2];
            fp.notify_on_sos = params[3];
            fp.notify_on_breach = params[4];
            store.familyProfiles.set(params[0], fp);
            return { rows: [fp], rowCount: 1 };
        }
        // notification_logs
        if (low.startsWith('insert into notification_logs')) {
            const row = {
                id: node_crypto_1.default.randomUUID(),
                user_id: params[0],
                alert_id: params[1],
                channel: 'WEBSOCKET',
                title: params[2],
                body: params[3],
                payload: typeof params[4] === 'string' ? JSON.parse(params[4]) : params[4],
                delivered: true,
                delivered_at: new Date().toISOString(),
                recipient_role: params[5],
                patient_id: params[6],
                notification_type: params[7],
                priority: params[8],
                action_link: params[9],
                is_test: Boolean(params[10]),
                is_read: false,
                read_at: null,
                opened: false,
                opened_at: null,
                created_at: new Date(Date.now() + store.logs.length * 1000).toISOString(),
            };
            store.logs.push(row);
            return { rows: [row], rowCount: 1 };
        }
        if (low.includes('select count(*)::int as unread_count from notification_logs where user_id = $1 and is_read = false')) {
            const cnt = store.logs.filter((l) => l.user_id === params[0] && !l.is_read).length;
            return { rows: [{ unread_count: cnt }], rowCount: 1 };
        }
        if (low.includes('select * from notification_logs where id = $1 and user_id = $2')) {
            const row = store.logs.find((l) => l.id === params[0] && l.user_id === params[1]);
            return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
        }
        if (low.includes('from notification_logs where user_id = $1') && low.includes('order by created_at desc')) {
            let rows = store.logs.filter((l) => l.user_id === params[0]);
            if (low.includes('(created_at, id) <')) {
                const ts = params[1];
                const cid = params[2];
                rows = rows.filter((l) => l.created_at < ts || (l.created_at === ts && l.id < cid));
            }
            else if (low.includes('created_at <')) {
                const ts = params[1];
                rows = rows.filter((l) => l.created_at < ts);
            }
            rows = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
            const limit = Number(params[params.length - 1]);
            return { rows: rows.slice(0, limit), rowCount: Math.min(rows.length, limit) };
        }
        if (low.includes("and notification_type = 'digest'") && low.includes("payload->>'digest_key'")) {
            const found = store.logs.find((l) => l.user_id === params[0] && l.notification_type === 'DIGEST' && l.payload?.digest_key === params[1]);
            return { rows: found ? [{ ok: 1 }] : [], rowCount: found ? 1 : 0 };
        }
        if (low.startsWith('update notification_logs set is_read = true') && low.includes('where id = $1 and user_id = $2')) {
            const row = store.logs.find((l) => l.id === params[0] && l.user_id === params[1]);
            if (!row)
                return { rows: [], rowCount: 0 };
            row.is_read = true;
            row.read_at = row.read_at || new Date().toISOString();
            row.opened = true;
            return { rows: [row], rowCount: 1 };
        }
        if (low.startsWith('update notification_logs set is_read = true') && low.includes('where user_id = $1 and is_read = false')) {
            const updated = [];
            for (const l of store.logs) {
                if (l.user_id === params[0] && !l.is_read) {
                    l.is_read = true;
                    l.read_at = new Date().toISOString();
                    updated.push({ id: l.id });
                }
            }
            return { rows: updated, rowCount: updated.length };
        }
        // alert meta lookup
        if (low.startsWith('select patient_id, circle_id from safety_alerts where id = $1')) {
            const a = store.alerts.find((x) => x.id === params[0]);
            return { rows: a ? [{ patient_id: a.patient_id, circle_id: a.circle_id }] : [], rowCount: a ? 1 : 0 };
        }
        // authorization checks for notifications & activity
        if (low.includes('from patient_assignments pa') && low.includes('where cr.caregiver_id = $1')) {
            if (params.length === 1) {
                const rows = store.assignments
                    .filter((a) => {
                    const rel = store.relationships.find((r) => r.id === a.relationship_id);
                    const c = rel ? store.circles.get(rel.circle_id) : null;
                    return a.is_active && rel && rel.caregiver_id === params[0] && ['ACTIVE', 'NOTICE_PERIOD'].includes(rel.status) && c && !c.terminated_at;
                })
                    .map((a) => ({ patient_id: a.patient_id, circle_id: UUIDS.circle }));
                return { rows, rowCount: rows.length };
            }
            const cgId = params[0];
            const patId = params[1];
            const cirId = params[2];
            const ok = store.assignments.some((a) => {
                const rel = store.relationships.find((r) => r.id === a.relationship_id);
                const c = rel ? store.circles.get(rel.circle_id) : null;
                return a.is_active && a.patient_id === patId && rel && rel.caregiver_id === cgId && (!cirId || rel.circle_id === cirId) && ['ACTIVE', 'NOTICE_PERIOD'].includes(rel.status) && c && !c.terminated_at;
            });
            return { rows: ok ? [{ ok: 1 }] : [], rowCount: ok ? 1 : 0 };
        }
        if (low.includes('from patient_circle_associations pca') && low.includes('where pca.patient_id = $1')) {
            const patId = params[0];
            if (params.length === 1) {
                const rows = store.pca.filter((p) => p.patient_id === patId && !store.circles.get(p.circle_id)?.terminated_at).map((p) => ({ circle_id: p.circle_id }));
                return { rows, rowCount: rows.length };
            }
            const cirId = params[1];
            const uid = params[2];
            const ok = store.pca.some((p) => {
                const c = store.circles.get(p.circle_id);
                if (!c || c.terminated_at || p.patient_id !== patId)
                    return false;
                if (cirId && c.id !== cirId)
                    return false;
                return c.owner_id === uid || store.members.some((m) => m.circle_id === c.id && m.user_id === uid);
            });
            return { rows: ok ? [{ ok: 1 }] : [], rowCount: ok ? 1 : 0 };
        }
        if (low.includes('from care_circles c') && low.includes('left join patient_circle_associations')) {
            const uid = params[0];
            const rows = [];
            for (const c of store.circles.values()) {
                if (c.terminated_at)
                    continue;
                const isMember = c.owner_id === uid || store.members.some((m) => m.circle_id === c.id && m.user_id === uid);
                if (!isMember)
                    continue;
                for (const p of store.pca.filter((x) => x.circle_id === c.id)) {
                    rows.push({ circle_id: c.id, patient_id: p.patient_id });
                }
            }
            return { rows, rowCount: rows.length };
        }
        if (low.includes('from care_circles c') && low.includes('where c.id = $1')) {
            const c = store.circles.get(params[0]);
            if (!c || c.terminated_at)
                return { rows: [], rowCount: 0 };
            const uid = params[1];
            const ok = c.owner_id === uid ||
                store.members.some((m) => m.circle_id === c.id && m.user_id === uid) ||
                store.pca.some((p) => p.circle_id === c.id && p.patient_id === uid);
            return { rows: ok ? [{ ok: 1 }] : [], rowCount: ok ? 1 : 0 };
        }
        // digest queries
        if (low.includes('from users u') && low.includes('join patient_circle_associations pca') && low.includes('digest_frequency')) {
            const freq = params[0];
            const rows = [];
            for (const u of store.users.values()) {
                if (u.role !== 'FAMILY' || !u.is_active)
                    continue;
                const s = store.settings.get(u.id);
                const fp = store.familyProfiles.get(u.id);
                const effective = s?.digest_frequency ?? fp?.digest_frequency ?? 'DAILY';
                if (effective !== freq)
                    continue;
                if (fp?.notify_on_daily_digest === false)
                    continue;
                for (const c of store.circles.values()) {
                    if (c.terminated_at)
                        continue;
                    const inCircle = c.owner_id === u.id || store.members.some((m) => m.circle_id === c.id && m.user_id === u.id);
                    if (!inCircle)
                        continue;
                    for (const p of store.pca.filter((x) => x.circle_id === c.id)) {
                        rows.push({
                            user_id: u.id,
                            circle_id: c.id,
                            circle_name: c.name,
                            patient_id: p.patient_id,
                            patient_name: store.users.get(p.patient_id)?.name ?? 'Patient',
                        });
                    }
                }
            }
            return { rows, rowCount: rows.length };
        }
        if (low.includes('completed_routines') && low.includes('open_incidents')) {
            const pid = params[0];
            const cid = params[2];
            return {
                rows: [{
                        completed_routines: store.routines.filter((r) => r.patient_id === pid && r.status === 'COMPLETED').length,
                        open_incidents: store.alerts.filter((a) => a.patient_id === pid && a.circle_id === cid && a.status !== 'RESOLVED').length,
                    }],
                rowCount: 1,
            };
        }
        // activity sources
        if (low.includes('from safety_alerts sa') && low.includes('sa.patient_id = any($1::uuid[])')) {
            const pidSet = new Set(params[0]);
            const rows = store.alerts
                .filter((a) => pidSet.has(a.patient_id) && !store.circles.get(a.circle_id)?.terminated_at)
                .map((a) => ({ ...a, patient_name: store.users.get(a.patient_id)?.name, zone_name: null }));
            return { rows, rowCount: rows.length };
        }
        if (low.includes('from routine_occurrences ro') && low.includes("ro.status = 'completed'")) {
            const pidSet = new Set(params[0]);
            const rows = store.routines
                .filter((r) => pidSet.has(r.patient_id) && r.status === 'COMPLETED' && r.completed_at)
                .map((r) => ({ ...r, patient_name: store.users.get(r.patient_id)?.name }));
            return { rows, rowCount: rows.length };
        }
        if (low.includes('from care_circle_members m') && low.includes('m.circle_id = any($1::uuid[])')) {
            const cidSet = new Set(params[0]);
            const rows = store.members
                .filter((m) => cidSet.has(m.circle_id) && !store.circles.get(m.circle_id)?.terminated_at)
                .map((m) => ({
                ...m,
                member_name: store.users.get(m.user_id)?.name,
                circle_name: store.circles.get(m.circle_id)?.name,
            }));
            return { rows, rowCount: rows.length };
        }
        if (low.includes('from caregiver_relationships cr')) {
            const rows = store.relationships
                .filter((r) => {
                const c = store.circles.get(r.circle_id);
                if (!c || c.terminated_at)
                    return false;
                if (low.includes('where cr.caregiver_id = $1'))
                    return r.caregiver_id === params[0];
                return params[0].includes(r.circle_id);
            })
                .map((r) => {
                const asgn = store.assignments.find((a) => a.relationship_id === r.id && a.is_active);
                return {
                    ...r,
                    caregiver_name: store.users.get(r.caregiver_id)?.name,
                    circle_name: store.circles.get(r.circle_id)?.name,
                    patient_id: asgn?.patient_id ?? null,
                    patient_name: asgn ? store.users.get(asgn.patient_id)?.name : null,
                };
            });
            return { rows, rowCount: rows.length };
        }
        return { rows: [], rowCount: 0 };
    };
    config_1.default.query = exec;
    config_1.default.connect = async () => ({ query: exec, release: () => { } });
}
async function reqJson(base, method, path, uid, body) {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', authorization: `Bearer mock-dev-${uid}-token` },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
}
async function main() {
    console.log('======================================================================');
    console.log('BATCH 08 — NOTIFICATIONS, DIGESTS & ACTIVITY BACKEND E2E SUITE');
    console.log('======================================================================\n');
    installMockPool();
    const app = (0, express_1.default)();
    app.use(express_1.default.json());
    app.use('/api/v1/alerts', notifications_router_1.default);
    app.use('/api/v1/activity', activity_router_1.default);
    app.use(response_1.errorHandler);
    const server = app.listen(0);
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/v1`;
    try {
        // 1. Coordinate stripping + per-recipient creation + content_access_allowed
        const nMember = await (0, notification_service_1.createInAppNotification)({
            userId: UUIDS.member,
            patientId: UUIDS.patient,
            alertId: UUIDS.alert1,
            notificationType: 'SOS',
            priority: 'HIGH',
            title: 'SOS triggered',
            body: 'Emergency alert for Patient P.',
            payload: {
                alertId: UUIDS.alert1,
                circleId: UUIDS.circle,
                patientId: UUIDS.patient,
                trigger_lat: 12.9716,
                trigger_lng: 77.5946,
                nested: { latitude: 12.97, longitude: 77.59 },
            },
        });
        strict_1.default.strictEqual(nMember.content_access_allowed, true);
        strict_1.default.strictEqual(nMember.payload.trigger_lat, undefined, 'Coordinates must be stripped from notification payload');
        strict_1.default.strictEqual(nMember.payload.nested.latitude, undefined, 'Nested coordinates must be stripped');
        const nOwner = await (0, notification_service_1.createInAppNotification)({
            userId: UUIDS.owner,
            patientId: UUIDS.patient,
            alertId: UUIDS.alert1,
            notificationType: 'SOS',
            priority: 'HIGH',
            title: 'SOS triggered',
            body: 'Emergency alert for Patient P.',
            payload: { alertId: UUIDS.alert1, circleId: UUIDS.circle, patientId: UUIDS.patient },
        });
        // Cross-user isolation
        const outsiderRead = await reqJson(base, 'GET', `/alerts/notifications/${nMember.id}`, UUIDS.outsider);
        strict_1.default.strictEqual(outsiderRead.status, 404);
        console.log('  ✓ [PASS] 1. Notification creation strips coordinates and enforces recipient isolation');
        // 2. Historical redaction after revocation + read state + pagination without incident mutation
        const page1 = await reqJson(base, 'GET', `/alerts/history?limit=1`, UUIDS.member);
        strict_1.default.strictEqual(page1.status, 200);
        strict_1.default.strictEqual(page1.json.data.notifications[0].content_access_allowed, true);
        strict_1.default.strictEqual(page1.json.data.unread_count, 1);
        // Revoke member from Circle -> historical notification becomes redacted immediately
        store.members = store.members.filter((m) => m.user_id !== UUIDS.member);
        const afterRevoke = await reqJson(base, 'GET', `/alerts/notifications/${nMember.id}`, UUIDS.member);
        strict_1.default.strictEqual(afterRevoke.status, 200);
        strict_1.default.strictEqual(afterRevoke.json.data.notification.content_access_allowed, false);
        strict_1.default.strictEqual(afterRevoke.json.data.notification.title, 'Content unavailable');
        strict_1.default.deepStrictEqual(afterRevoke.json.data.notification.payload, { redacted: true });
        strict_1.default.strictEqual(afterRevoke.json.data.notification.patient_id, null);
        // Mark read for member: updates unread_count, never resolves alert1, never affects owner unread_count
        const markRes = await reqJson(base, 'POST', `/alerts/${nMember.id}/read`, UUIDS.member);
        strict_1.default.strictEqual(markRes.status, 200);
        strict_1.default.strictEqual(markRes.json.data.unread_count, 0);
        strict_1.default.strictEqual(store.alerts[0].status, 'TRIGGERED', 'Reading notification must never close safety incident');
        const ownerUnread = await reqJson(base, 'GET', '/alerts/unread-count', UUIDS.owner);
        strict_1.default.strictEqual(ownerUnread.json.data.unread_count, 1, 'Marking member read must not affect owner unread count');
        const ownerReadAll = await reqJson(base, 'POST', '/alerts/read-all', UUIDS.owner);
        strict_1.default.strictEqual(ownerReadAll.status, 200);
        strict_1.default.strictEqual(ownerReadAll.json.data.unread_count, 0);
        console.log('  ✓ [PASS] 2. Revocation redaction, independent read state & unread totals verified');
        // 3. Settings validation, role enforcement, partial preserve & daily digest sweep + pagination
        const badEnum = await reqJson(base, 'PUT', '/alerts/settings', UUIDS.owner, { digest_frequency: 'HOURLY' });
        strict_1.default.strictEqual(badEnum.status, 400);
        const wrongRole = await reqJson(base, 'PUT', '/alerts/settings', UUIDS.patient, { critical_alert_pref: 'NONE' });
        strict_1.default.strictEqual(wrongRole.status, 403);
        const partialOwner = await reqJson(base, 'PUT', '/alerts/settings', UUIDS.owner, { critical_alert_pref: 'SOS_ONLY' });
        strict_1.default.strictEqual(partialOwner.status, 200);
        strict_1.default.strictEqual(partialOwner.json.data.settings.digest_frequency, 'DAILY', 'Partial save must preserve digest_frequency');
        const digestRes = await (0, notification_service_1.runDigestSweep)('DAILY');
        strict_1.default.strictEqual(digestRes.sentCount, 1);
        const digestDup = await (0, notification_service_1.runDigestSweep)('DAILY');
        strict_1.default.strictEqual(digestDup.sentCount, 0, 'Duplicate daily digest in same window must be skipped');
        // Cursor pagination check for owner (has nOwner + digest)
        const histP1 = await reqJson(base, 'GET', '/alerts/history?limit=1', UUIDS.owner);
        strict_1.default.strictEqual(histP1.json.data.has_more, true);
        const histP2 = await reqJson(base, 'GET', `/alerts/history?limit=1&cursor=${encodeURIComponent(histP1.json.data.next_cursor)}`, UUIDS.owner);
        strict_1.default.strictEqual(histP2.json.data.notifications.length, 1);
        strict_1.default.notStrictEqual(histP1.json.data.notifications[0].id, histP2.json.data.notifications[0].id);
        // Production mode: mock dev tokens rejected (401) AND route layer itself blocks /test/notification (403)
        process.env.NODE_ENV = 'production';
        const prodUnauth = await reqJson(base, 'POST', '/alerts/test/notification', UUIDS.owner);
        strict_1.default.strictEqual(prodUnauth.status, 401);
        const testLayer = notifications_router_1.default.stack.find((l) => l.route?.path === '/test/notification');
        strict_1.default.ok(testLayer, 'test/notification route layer must exist');
        let handlerStatus = 0;
        await testLayer.route.stack[0].handle({ user: store.users.get(UUIDS.owner) }, {}, (err) => { handlerStatus = err?.statusCode ?? 0; });
        strict_1.default.strictEqual(handlerStatus, 403);
        process.env.NODE_ENV = 'test';
        console.log('  ✓ [PASS] 3. Partial settings, role guard, digest worker, pagination & prod test block verified');
        // 4. Permission-scoped Activity feed & audit-log separation
        const famActivity = await reqJson(base, 'GET', '/activity?limit=10', UUIDS.owner);
        strict_1.default.strictEqual(famActivity.status, 200);
        const events = famActivity.json.data.activities.map((a) => a.event_type);
        strict_1.default.ok(events.includes('SOS_TRIGGERED') && events.includes('ROUTINE_COMPLETED'));
        strict_1.default.ok(!events.some((e) => e.includes('TEST_NOTIFICATION') || e.includes('DIGEST')), 'Activity must exclude notification logs');
        // Outsider or revoked member cannot view patient activity
        const revokedActivity = await reqJson(base, 'GET', `/activity?patientId=${UUIDS.patient}`, UUIDS.member);
        strict_1.default.strictEqual(revokedActivity.status, 403);
        const unassignedActivity = await reqJson(base, 'GET', `/activity?patientId=${UUIDS.patient}`, UUIDS.cgUnassigned);
        strict_1.default.strictEqual(unassignedActivity.status, 403);
        // Assigned caregiver sees authorized patient activity
        const cgActivity = await reqJson(base, 'GET', `/activity?patientId=${UUIDS.patient}`, UUIDS.cgAssigned);
        strict_1.default.strictEqual(cgActivity.status, 200);
        strict_1.default.ok(cgActivity.json.data.activities.length >= 2);
        console.log('  ✓ [PASS] 4. Permission-scoped Activity feed, revocation block & audit isolation verified');
        console.log('\n======================================================================');
        console.log('BATCH 08 BACKEND E2E SUITE PASSED: 4 / 4 suites');
        console.log('======================================================================');
    }
    finally {
        server.close();
    }
}
main().catch((err) => {
    console.error('❌ BATCH 08 SUITE FAILED:', err);
    process.exit(1);
});
//# sourceMappingURL=test_batch08_notifications_updates.js.map