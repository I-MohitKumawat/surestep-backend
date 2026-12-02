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
/**
 * Batch 05 — Care Circle End-to-End Authorization, Lifecycle & Scope Integration Suite
 * Classification: Express HTTP integration suite with Mocked PostgreSQL pool.
 */
const strict_1 = __importDefault(require("node:assert/strict"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const express_1 = __importDefault(require("express"));
const config_1 = __importDefault(require("../db/config"));
process.env.NODE_ENV = 'test';
process.env.ALLOW_DEV_AUTH_BYPASS = 'true';
const UUIDS = {
    famOwner: '10000000-0000-4000-8000-000000000001',
    famDelegateGlobal: '10000000-0000-4000-8000-000000000002',
    famDelegateScopedA: '10000000-0000-4000-8000-000000000003',
    famRegular: '10000000-0000-4000-8000-000000000004',
    cgMember: '10000000-0000-4000-8000-000000000005',
    cgCreator: '10000000-0000-4000-8000-000000000006',
    famRecipientOfCgCircle: '10000000-0000-4000-8000-000000000007',
    patientSelfA: '10000000-0000-4000-8000-000000000008',
    patientAssistedB: '10000000-0000-4000-8000-000000000009',
    outsider: '10000000-0000-4000-8000-000000000010',
};
const store = {
    users: new Map([
        [UUIDS.famOwner, { id: UUIDS.famOwner, role: 'FAMILY', name: 'Family Owner', phone: '+919000000001', is_active: true }],
        [UUIDS.famDelegateGlobal, { id: UUIDS.famDelegateGlobal, role: 'FAMILY', name: 'Delegate Global', phone: '+919000000002', is_active: true }],
        [UUIDS.famDelegateScopedA, { id: UUIDS.famDelegateScopedA, role: 'FAMILY', name: 'Delegate Scoped A', phone: '+919000000003', is_active: true }],
        [UUIDS.famRegular, { id: UUIDS.famRegular, role: 'FAMILY', name: 'Family Regular', phone: '+919000000004', is_active: true }],
        [UUIDS.cgMember, { id: UUIDS.cgMember, role: 'CAREGIVER', name: 'Caregiver Member', phone: '+919000000005', is_active: true }],
        [UUIDS.cgCreator, { id: UUIDS.cgCreator, role: 'CAREGIVER', name: 'Caregiver Creator', phone: '+919000000006', is_active: true }],
        [UUIDS.famRecipientOfCgCircle, { id: UUIDS.famRecipientOfCgCircle, role: 'FAMILY', name: 'Recipient Family', phone: '+919000000007', is_active: true }],
        [UUIDS.patientSelfA, { id: UUIDS.patientSelfA, role: 'PATIENT', name: 'Patient Self A', phone: '+919000000008', is_active: true }],
        [UUIDS.patientAssistedB, { id: UUIDS.patientAssistedB, role: 'PATIENT', name: 'Patient Assisted B', phone: '+919000000009', is_active: true }],
        [UUIDS.outsider, { id: UUIDS.outsider, role: 'FAMILY', name: 'Outsider', phone: '+919000000010', is_active: true }],
    ]),
    profiles: new Map([
        [UUIDS.patientSelfA, { user_id: UUIDS.patientSelfA, onboarding_source: 'SELF', care_mode: 'SELF', can_manage_own_routines: true, can_find_caregivers: true, location_sharing_enabled: true }],
        [UUIDS.patientAssistedB, { user_id: UUIDS.patientAssistedB, onboarding_source: 'FAMILY', care_mode: 'ASSISTED', can_manage_own_routines: false, can_find_caregivers: false, location_sharing_enabled: true }],
    ]),
    circles: new Map(),
    members: [],
    pca: [],
    invitations: [],
    joinRequests: [],
    permissions: [],
    relationships: [],
    assignments: [],
    safeZones: [],
    routines: [
        { id: '20000000-0000-4000-8000-000000000001', patient_id: UUIDS.patientSelfA, title: 'Morning Walk', category: 'EXERCISE', is_active: true, schedule_pattern: { frequency: 'DAILY', times: ['08:00'] } },
    ],
    memories: [
        { id: '30000000-0000-4000-8000-000000000001', patient_id: UUIDS.patientSelfA, title: 'Garden Photo', is_deleted: false },
    ],
    activities: [
        { id: '40000000-0000-4000-8000-000000000001', patient_id: UUIDS.patientSelfA, activity_type: 'MEMORY_MATCH', status: 'COMPLETED' },
    ],
    auditLogs: [],
};
async function mockQuery(sqlRaw, params = []) {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK')
        return { rows: [] };
    // Auth lookup
    if (sql.includes('FROM users WHERE id = $1') || sql.includes('FROM users WHERE firebase_uid = $1')) {
        const u = store.users.get(params[0]);
        return { rows: u ? [{ ...u, firebase_uid: u.id, deleted_at: null }] : [] };
    }
    if (sql.startsWith('SELECT role FROM users WHERE id = $1')) {
        const u = store.users.get(params[0]);
        return { rows: u ? [{ role: u.role }] : [] };
    }
    if (sql.startsWith('SELECT id, role, is_active FROM users WHERE id = $1')) {
        const u = store.users.get(params[0]);
        return { rows: u ? [{ id: u.id, role: u.role, is_active: u.is_active }] : [] };
    }
    // Profiles & capability updates
    if (sql.includes('FROM patient_profiles') && sql.includes('FOR UPDATE')) {
        const p = store.profiles.get(params[0]);
        return { rows: p ? [{ ...p }] : [] };
    }
    if (sql.includes('FROM patient_profiles')) {
        const p = store.profiles.get(params[0]);
        return { rows: p ? [{ ...p }] : [] };
    }
    if (sql.startsWith('INSERT INTO patient_profiles')) {
        const [uid, cm, mr, fc, ls] = params;
        const prev = store.profiles.get(uid) || { user_id: uid, onboarding_source: 'SELF' };
        const next = { ...prev, care_mode: cm, can_manage_own_routines: mr, can_find_caregivers: fc, location_sharing_enabled: ls };
        store.profiles.set(uid, next);
        return { rows: [next] };
    }
    if (sql.startsWith('UPDATE patient_profiles SET care_mode = $2')) {
        const [uid, cm, mr, fc] = params;
        const prev = store.profiles.get(uid);
        if (prev)
            Object.assign(prev, { care_mode: cm, can_manage_own_routines: mr, can_find_caregivers: fc });
        return { rows: prev ? [{ ...prev }] : [] };
    }
    if (sql.startsWith('INSERT INTO patient_capability_audit_logs')) {
        store.auditLogs.push({ id: node_crypto_1.default.randomUUID(), params });
        return { rows: [] };
    }
    // Care Circles
    if (sql.startsWith('SELECT id FROM care_circles WHERE owner_id = $1 AND terminated_at IS NULL')) {
        const rows = [...store.circles.values()].filter((c) => c.owner_id === params[0] && !c.terminated_at);
        return { rows };
    }
    if (sql.includes('FROM care_circle_members m JOIN care_circles c ON m.circle_id = c.id WHERE m.user_id = $1 AND c.terminated_at IS NULL')) {
        const rows = store.members.filter((m) => m.user_id === params[0] && !store.circles.get(m.circle_id)?.terminated_at);
        return { rows };
    }
    if (sql.startsWith('INSERT INTO care_circles (name, owner_id)')) {
        const row = { id: node_crypto_1.default.randomUUID(), name: params[0], owner_id: params[1], terminated_at: null, created_at: new Date().toISOString() };
        store.circles.set(row.id, row);
        return { rows: [row] };
    }
    if (sql.includes('SELECT * FROM care_circles WHERE id = $1')) {
        const c = store.circles.get(params[0]);
        return { rows: c ? [{ ...c }] : [] };
    }
    if (sql.startsWith('SELECT c.*, u.name as owner_name')) {
        const c = store.circles.get(params[0]);
        if (!c)
            return { rows: [] };
        const u = store.users.get(c.owner_id);
        return { rows: [{ ...c, owner_name: u?.name }] };
    }
    if (sql.startsWith('SELECT id, name, owner_id, terminated_at FROM care_circles WHERE id = $1') ||
        sql.startsWith('SELECT id, name, owner_id FROM care_circles WHERE id = $1') ||
        sql.startsWith('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1') ||
        sql.startsWith('SELECT id, owner_id, terminated_at FROM care_circles WHERE id = $1')) {
        const c = store.circles.get(params[0]);
        return { rows: c ? [{ ...c }] : [] };
    }
    if (sql.startsWith('UPDATE care_circles SET owner_id = $1')) {
        const c = store.circles.get(params[1]);
        if (c)
            c.owner_id = params[0];
        return { rows: c ? [{ ...c }] : [] };
    }
    if (sql.startsWith('UPDATE care_circles SET terminated_at = NOW()')) {
        const c = store.circles.get(params[0]);
        if (c)
            c.terminated_at = new Date().toISOString();
        return { rows: c ? [{ ...c }] : [] };
    }
    // Active circle queries
    if (sql.includes('FROM care_circles c JOIN care_circle_members m')) {
        const m = store.members.find((x) => {
            const c = store.circles.get(x.circle_id);
            const u = store.users.get(x.user_id);
            return x.user_id === params[0] && c && !c.terminated_at && u?.role !== 'PATIENT';
        });
        if (!m)
            return { rows: [] };
        const c = store.circles.get(m.circle_id);
        return { rows: [{ ...c, member_id: m.id, role_in_circle: m.role_in_circle }] };
    }
    if (sql.includes('SELECT c.*, pca.id as association_id')) {
        const p = store.pca.find((x) => x.patient_id === params[0] && !store.circles.get(x.circle_id)?.terminated_at);
        return { rows: p ? [{ ...store.circles.get(p.circle_id), association_id: p.id, role_in_circle: 'PATIENT' }] : [] };
    }
    // Members & PCA
    if (sql.includes('FROM care_circle_members m JOIN care_circles c ON m.circle_id = c.id') && sql.includes('LEFT JOIN circle_permissions p')) {
        const c = store.circles.get(params[0]);
        return {
            rows: store.members
                .filter((m) => m.circle_id === params[0])
                .map((m) => {
                const u = store.users.get(m.user_id);
                const isOwnerNonCg = (m.role_in_circle === 'OWNER' || c?.owner_id === m.user_id) && u?.role !== 'CAREGIVER';
                const recs = isOwnerNonCg
                    ? ['Manage Member Permissions', 'Manage Caregiver Relationships', 'Search/Request Caregivers', 'Manage Patient Memories', 'Manage Routines'].map((p) => ({ permission_name: p }))
                    : store.permissions.filter((p) => p.member_id === m.id);
                return { ...m, member_id: m.id, name: u?.name, phone: u?.phone, user_global_role: u?.role, permissions: recs };
            }),
        };
    }
    if (sql.includes('FROM patient_circle_associations pca JOIN users u')) {
        return {
            rows: store.pca.filter((p) => p.circle_id === params[0]).map((p) => ({ ...store.users.get(p.patient_id), patient_id: p.patient_id, association_id: p.id, circle_id: params[0] })),
        };
    }
    if (sql.includes('SELECT DISTINCT patient_id FROM patient_circle_associations')) {
        return { rows: store.pca.filter((p) => p.circle_id === params[0]).map((p) => ({ patient_id: p.patient_id })) };
    }
    if (sql.startsWith('SELECT patient_id FROM patient_circle_associations WHERE circle_id = $1 AND patient_id = ANY')) {
        const [cid, pids] = params;
        return { rows: store.pca.filter((p) => p.circle_id === cid && pids.includes(p.patient_id)).map((p) => ({ patient_id: p.patient_id })) };
    }
    if (sql.startsWith('SELECT patient_id FROM patient_circle_associations WHERE circle_id = $1')) {
        return { rows: store.pca.filter((p) => p.circle_id === params[0]).map((p) => ({ patient_id: p.patient_id })) };
    }
    if (sql.startsWith('SELECT owner_id AS user_id FROM care_circles')) {
        const c = store.circles.get(params[0]);
        const ids = new Set();
        if (c)
            ids.add(c.owner_id);
        store.members.filter((m) => m.circle_id === params[0]).forEach((m) => ids.add(m.user_id));
        store.pca.filter((p) => p.circle_id === params[0]).forEach((p) => ids.add(p.patient_id));
        store.relationships.filter((r) => r.circle_id === params[0]).forEach((r) => ids.add(r.caregiver_id));
        return { rows: [...ids].map((user_id) => ({ user_id })) };
    }
    if (sql.includes("SELECT 'PATIENT' FROM patient_circle_associations")) {
        const [cid, uid] = params;
        const isP = store.pca.some((p) => p.circle_id === cid && p.patient_id === uid);
        const m = store.members.find((x) => x.circle_id === cid && x.user_id === uid);
        return { rows: [{ role_in_circle: isP ? 'PATIENT' : (m?.role_in_circle ?? null) }] };
    }
    if (sql.includes('FROM care_circle_members m JOIN users u ON u.id = m.user_id WHERE m.id = $1 AND m.circle_id = $2')) {
        const m = store.members.find((x) => x.id === params[0] && x.circle_id === params[1]);
        if (!m)
            return { rows: [] };
        return { rows: [{ ...m, user_role: store.users.get(m.user_id)?.role }] };
    }
    if (sql.startsWith('SELECT * FROM care_circle_members WHERE circle_id = $1 AND user_id = $2') ||
        sql.startsWith('SELECT id, user_id, role_in_circle FROM care_circle_members WHERE circle_id = $1 AND user_id = $2') ||
        sql.startsWith('SELECT id, user_id, role_in_circle FROM care_circle_members WHERE id = $1 AND circle_id = $2') ||
        sql.startsWith('SELECT id, role_in_circle FROM care_circle_members WHERE circle_id = $1 AND user_id = $2') ||
        sql.startsWith('SELECT id FROM care_circle_members WHERE circle_id = $1 AND user_id = $2')) {
        const byId = sql.includes('WHERE id = $1');
        const m = store.members.find((x) => byId ? (x.id === params[0] && x.circle_id === params[1]) : (x.circle_id === params[0] && x.user_id === params[1]));
        return { rows: m ? [{ ...m }] : [] };
    }
    if (sql.includes('FROM care_circle_members m JOIN care_circles c ON m.circle_id = c.id') && sql.includes('UNION')) {
        const [uid, excludeCid] = params;
        const mHit = store.members.some((m) => m.user_id === uid && (!excludeCid || m.circle_id !== excludeCid) && !store.circles.get(m.circle_id)?.terminated_at);
        const pHit = store.pca.some((p) => p.patient_id === uid && (!excludeCid || p.circle_id !== excludeCid) && !store.circles.get(p.circle_id)?.terminated_at);
        return { rows: mHit || pHit ? [{ id: 'active-hit' }] : [] };
    }
    if (sql.startsWith('INSERT INTO care_circle_members')) {
        const [cid, uid, role] = params;
        let m = store.members.find((x) => x.circle_id === cid && x.user_id === uid);
        if (!m) {
            m = { id: node_crypto_1.default.randomUUID(), circle_id: cid, user_id: uid, role_in_circle: role, joined_at: new Date().toISOString() };
            store.members.push(m);
        }
        else
            m.role_in_circle = role;
        return { rows: [m] };
    }
    if (sql.startsWith('UPDATE care_circle_members SET role_in_circle =')) {
        const m = store.members.find((x) => x.id === params[0]);
        if (m)
            m.role_in_circle = sql.includes("'OWNER'") ? 'OWNER' : params[1];
        return { rows: [] };
    }
    if (sql.startsWith('DELETE FROM care_circle_members WHERE id = $1')) {
        store.members = store.members.filter((m) => m.id !== params[0]);
        return { rows: [] };
    }
    if (sql.startsWith('INSERT INTO patient_circle_associations')) {
        const [cid, pid, by] = params;
        let p = store.pca.find((x) => x.circle_id === cid && x.patient_id === pid);
        if (!p) {
            p = { id: node_crypto_1.default.randomUUID(), circle_id: cid, patient_id: pid, associated_by: by };
            store.pca.push(p);
        }
        return { rows: [p] };
    }
    if (sql.startsWith('SELECT id FROM patient_circle_associations WHERE circle_id = $1 AND patient_id = $2')) {
        const p = store.pca.find((x) => x.circle_id === params[0] && x.patient_id === params[1]);
        return { rows: p ? [{ id: p.id }] : [] };
    }
    if (sql.startsWith('DELETE FROM patient_circle_associations')) {
        store.pca = store.pca.filter((x) => !(x.circle_id === params[0] && x.patient_id === params[1]));
        return { rows: [] };
    }
    // Invitations & join requests
    if (sql.startsWith('SELECT id FROM circle_invitations WHERE code = $1')) {
        return { rows: store.invitations.filter((i) => i.code === params[0]) };
    }
    if (sql.startsWith('INSERT INTO circle_invitations')) {
        const inv = { id: node_crypto_1.default.randomUUID(), circle_id: params[0], code: params[1], created_by: params[2], status: 'ACTIVE', expires_at: params[3], created_at: new Date().toISOString() };
        store.invitations.push(inv);
        return { rows: [inv] };
    }
    if (sql.startsWith('SELECT * FROM circle_invitations WHERE circle_id = $1')) {
        const rows = store.invitations.filter((i) => i.circle_id === params[0] && i.status === 'ACTIVE').reverse();
        return { rows: rows.slice(0, 1) };
    }
    if (sql.startsWith('UPDATE circle_invitations SET status = \'REVOKED\'')) {
        const rev = [];
        store.invitations.forEach((i) => { if (i.circle_id === params[0] && i.status === 'ACTIVE') {
            i.status = 'REVOKED';
            rev.push(i);
        } });
        return { rows: rev };
    }
    if (sql.startsWith("UPDATE circle_invitations SET status = 'EXPIRED'")) {
        const i = store.invitations.find((x) => x.id === params[0]);
        if (i)
            i.status = 'EXPIRED';
        return { rows: [] };
    }
    if (sql.startsWith("UPDATE circle_invitations SET status = 'USED'")) {
        const i = store.invitations.find((x) => x.id === params[0] && x.status === 'ACTIVE');
        if (!i)
            return { rows: [] };
        i.status = 'USED';
        return { rows: [{ id: i.id }] };
    }
    if (sql.includes('FROM circle_invitations i JOIN care_circles c')) {
        const i = store.invitations.find((x) => x.code === params[0]);
        if (!i)
            return { rows: [] };
        const c = store.circles.get(i.circle_id);
        const u = c ? store.users.get(c.owner_id) : null;
        return { rows: [{ ...i, circle_name: c?.name, owner_name: u?.name, terminated_at: c?.terminated_at }] };
    }
    if (sql.startsWith('SELECT id FROM circle_join_requests WHERE circle_id = $1 AND user_id = $2')) {
        return { rows: store.joinRequests.filter((r) => r.circle_id === params[0] && r.user_id === params[1] && r.status === 'PENDING') };
    }
    if (sql.startsWith('INSERT INTO circle_join_requests')) {
        const [cid, uid, iid, rm, rf] = params;
        const r = { id: node_crypto_1.default.randomUUID(), circle_id: cid, user_id: uid, invitation_id: iid, status: 'PENDING', requested_manage_own_routines: rm, requested_find_caregivers: rf, created_at: new Date().toISOString() };
        store.joinRequests.push(r);
        return { rows: [r] };
    }
    if (sql.includes('FROM circle_join_requests jr') && sql.includes('WHERE jr.circle_id = $1')) {
        return { rows: store.joinRequests.filter((r) => r.circle_id === params[0] && r.status === 'PENDING').map((r) => ({ ...r, name: store.users.get(r.user_id)?.name, applicant_role: store.users.get(r.user_id)?.role })) };
    }
    if (sql.includes('FROM circle_join_requests jr') && sql.includes('WHERE jr.user_id = $1')) {
        return {
            rows: store.joinRequests.filter((r) => r.user_id === params[0] && r.status === 'PENDING' && !store.circles.get(r.circle_id)?.terminated_at).map((r) => ({
                ...r,
                circle_name: store.circles.get(r.circle_id)?.name,
                owner_name: store.users.get(store.circles.get(r.circle_id)?.owner_id)?.name,
            })),
        };
    }
    if (sql.includes('FROM circle_join_requests jr') && sql.includes('WHERE jr.id = $1')) {
        const jr = store.joinRequests.find((r) => r.id === params[0]);
        if (!jr)
            return { rows: [] };
        const c = store.circles.get(jr.circle_id);
        const u = store.users.get(jr.user_id);
        return { rows: [{ ...jr, owner_id: c?.owner_id, terminated_at: c?.terminated_at, applicant_role: u?.role }] };
    }
    if (sql.startsWith('UPDATE circle_join_requests SET status =')) {
        if (sql.includes('WHERE id = $2')) {
            const jr = store.joinRequests.find((r) => r.id === params[1] && r.status === 'PENDING');
            if (!jr)
                return { rows: [], rowCount: 0 };
            jr.status = sql.includes("'ACCEPTED'") ? 'ACCEPTED' : 'REJECTED';
            return { rows: [jr], rowCount: 1 };
        }
        store.joinRequests.forEach((r) => { if (r.circle_id === params[0] && r.status === 'PENDING')
            r.status = 'REJECTED'; });
        return { rows: [] };
    }
    // Permissions
    if (sql.includes('FROM circle_permissions p JOIN care_circle_members m')) {
        const [cid, uid] = params;
        const m = store.members.find((x) => x.circle_id === cid && x.user_id === uid);
        if (!m)
            return { rows: [] };
        const permMatch = /p\.permission_name = '([^']+)'/.exec(sql)?.[1];
        return {
            rows: store.permissions.filter((p) => {
                if (p.member_id !== m.id)
                    return false;
                if (permMatch && p.permission_name !== permMatch)
                    return false;
                if (sql.includes('p.patient_id = $4'))
                    return p.patient_id === params[3];
                if (sql.includes('AND (p.patient_id IS NULL OR p.patient_id = $4)'))
                    return !p.patient_id || p.patient_id === params[3];
                return true;
            }),
        };
    }
    if (sql.startsWith('SELECT permission_name, patient_id FROM circle_permissions WHERE member_id = $1') ||
        sql.startsWith('SELECT id, member_id, permission_name, patient_id')) {
        return { rows: store.permissions.filter((p) => p.member_id === params[0]) };
    }
    if (sql.startsWith('INSERT INTO circle_permissions')) {
        const hasLit = sql.includes("VALUES ($1, 'Manage Routines'");
        const member_id = params[0];
        const permission_name = hasLit ? 'Manage Routines' : params[1];
        const patient_id = hasLit ? params[1] : (sql.includes('VALUES ($1, $2, NULL') ? null : params[2]);
        const granted_by = hasLit ? params[2] : (sql.includes('VALUES ($1, $2, NULL') ? params[2] : params[3]);
        let row = store.permissions.find((p) => p.member_id === member_id && p.permission_name === permission_name && (p.patient_id ?? null) === (patient_id ?? null));
        if (!row) {
            row = { id: node_crypto_1.default.randomUUID(), member_id, permission_name, patient_id: patient_id ?? null, granted_by, granted_at: new Date().toISOString() };
            store.permissions.push(row);
        }
        else
            row.granted_by = granted_by;
        return { rows: [row] };
    }
    if (sql.startsWith('DELETE FROM circle_permissions WHERE member_id = $1 AND permission_name = ANY')) {
        store.permissions = store.permissions.filter((p) => !(p.member_id === params[0] && params[1].includes(p.permission_name)));
        return { rows: [] };
    }
    if (sql.startsWith("DELETE FROM circle_permissions WHERE member_id = $1 AND permission_name = 'Manage Routines'")) {
        store.permissions = store.permissions.filter((p) => !(p.member_id === params[0] && p.permission_name === 'Manage Routines'));
        return { rows: [] };
    }
    if (sql.startsWith('DELETE FROM circle_permissions WHERE member_id = $1 AND permission_name = $2')) {
        const removed = [];
        store.permissions = store.permissions.filter((p) => {
            const hit = p.member_id === params[0] && p.permission_name === params[1] && (!params[2] || p.patient_id === params[2]);
            if (hit)
                removed.push(p);
            return !hit;
        });
        return { rows: removed };
    }
    if (sql.startsWith('DELETE FROM circle_permissions WHERE member_id = $1')) {
        store.permissions = store.permissions.filter((p) => p.member_id !== params[0]);
        return { rows: [] };
    }
    // Caregiver relationships, assignments, safe zones, notifications
    if (sql.includes('FROM patient_assignments pa JOIN caregiver_relationships cr')) {
        const [cgId, pid, cid] = params;
        const hit = store.assignments.some((a) => {
            const r = store.relationships.find((rel) => rel.id === a.relationship_id);
            const c = r ? store.circles.get(r.circle_id) : null;
            return a.is_active && a.patient_id === pid && r && r.caregiver_id === cgId && (!cid || r.circle_id === cid) && ['ACTIVE', 'NOTICE_PERIOD'].includes(r.status) && c && !c.terminated_at;
        });
        return { rows: hit ? [{ id: 'pa-hit' }] : [] };
    }
    if (sql.startsWith('UPDATE caregiver_relationships SET status =')) {
        store.relationships.forEach((r) => { if (r.circle_id === params[0] && (!params[1] || r.caregiver_id === params[1]))
            r.status = 'TERMINATED'; });
        return { rows: [] };
    }
    if (sql.startsWith('UPDATE patient_assignments SET is_active = FALSE')) {
        store.assignments.forEach((a) => {
            if (params[0] && (a.patient_id === params[0] || store.relationships.some((r) => r.id === a.relationship_id && r.circle_id === params[0]))) {
                a.is_active = false;
            }
        });
        return { rows: [] };
    }
    if (sql.startsWith('DELETE FROM safe_zone_monitors') || sql.startsWith('UPDATE safe_zones'))
        return { rows: [] };
    if (sql.includes('FROM patient_circle_associations pca JOIN care_circles c')) {
        const [pid, uid] = params;
        const p = store.pca.find((x) => {
            const c = store.circles.get(x.circle_id);
            if (!c || c.terminated_at || x.patient_id !== pid)
                return false;
            return c.owner_id === uid || store.members.some((m) => m.circle_id === c.id && m.user_id === uid && (!sql.includes("role_in_circle != 'CAREGIVER'") || m.role_in_circle !== 'CAREGIVER'));
        });
        return { rows: p ? [{ id: p.id, circle_id: p.circle_id }] : [] };
    }
    if (sql.includes('FROM routine_definitions WHERE patient_id = $1') || sql.includes('FROM routine_definitions d')) {
        return { rows: store.routines.filter((r) => r.patient_id === params[0]) };
    }
    if (sql.includes('FROM generate_series(')) {
        return { rows: [{ scheduled_date: '2026-12-02', dow: 3 }] };
    }
    if (sql.startsWith('INSERT INTO routine_occurrences') || sql.startsWith('UPDATE routine_occurrences')) {
        return { rows: [], rowCount: 0 };
    }
    if (sql.includes('notification_settings')) {
        return { rows: [{ user_id: params[0], alert_categories: ['GEOFENCE', 'SOS', 'OFFLINE', 'ROUTINE', 'ASSESSMENT'], escalation_pref: 'IMMEDIATE' }] };
    }
    if (sql.startsWith('SELECT name FROM care_circles WHERE id = $1')) {
        const c = store.circles.get(params[0]);
        return { rows: c ? [{ name: c.name }] : [] };
    }
    if (sql.includes('FROM device_registry') || sql.startsWith('INSERT INTO notification_logs') || sql.includes('FROM users u JOIN care_circles c')) {
        return { rows: [{ id: node_crypto_1.default.randomUUID(), created_at: new Date().toISOString() }] };
    }
    throw new Error(`Unhandled mock SQL: ${sql}`);
}
config_1.default.query = mockQuery;
config_1.default.connect = async () => ({ query: mockQuery, release: () => undefined });
async function run() {
    const app = (0, express_1.default)();
    app.use(express_1.default.json());
    const { default: careCirclesRouter } = await Promise.resolve().then(() => __importStar(require('../modules/care-circles/care-circles.router')));
    const { default: routinesRouter } = await Promise.resolve().then(() => __importStar(require('../modules/routines/routines.router')));
    const { errorHandler } = await Promise.resolve().then(() => __importStar(require('../shared/utils/response')));
    app.use('/api/v1/care-circles', careCirclesRouter);
    app.use('/api/v1', routinesRouter);
    app.use(errorHandler);
    const server = app.listen(0);
    const { port } = server.address();
    const req = async (method, path, uid, body) => {
        const res = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
            method,
            headers: { 'content-type': 'application/json', authorization: `Bearer mock-dev-${uid}-token` },
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const json = await res.json().catch(() => ({}));
        return { status: res.status, json };
    };
    try {
        console.log('======================================================================');
        console.log('BATCH 05 — CARE CIRCLE BACKEND AUTHORIZATION & LIFECYCLE SUITE');
        console.log('Classification: Mocked PostgreSQL HTTP Integration Suite');
        console.log('======================================================================\n');
        // 1. Family-created & Caregiver-created circles + patient blocked + duplicate blocked
        strict_1.default.equal((await req('POST', '/care-circles', UUIDS.patientSelfA, { name: 'Bad' })).status, 403);
        const famCircleRes = await req('POST', '/care-circles', UUIDS.famOwner, { name: 'Sharma Family' });
        strict_1.default.equal(famCircleRes.status, 201);
        const circleId = famCircleRes.json.data.id;
        strict_1.default.equal((await req('POST', '/care-circles', UUIDS.famOwner, { name: 'Second' })).status, 409);
        const cgCircleRes = await req('POST', '/care-circles', UUIDS.cgCreator, { name: 'Caregiver Circle' });
        strict_1.default.equal(cgCircleRes.status, 201);
        const cgCircleId = cgCircleRes.json.data.id;
        console.log('  ✓ [PASS] 1. Family-created and Caregiver-created Care Circles verified');
        // 2. Invitation generation, replacement, revoke, expiry, replay & pending join
        const inv1 = (await req('POST', `/care-circles/${circleId}/invitations`, UUIDS.famOwner)).json.data.invitation.code;
        const inv2 = (await req('POST', `/care-circles/${circleId}/invitations`, UUIDS.famOwner)).json.data.invitation.code;
        strict_1.default.equal((await req('GET', `/care-circles/invitations/${inv1}`, UUIDS.famRegular)).status, 400, 'Replaced code must be REVOKED');
        strict_1.default.equal((await req('POST', `/care-circles/${circleId}/invitations/revoke`, UUIDS.famOwner)).status, 200);
        strict_1.default.equal((await req('GET', `/care-circles/invitations/${inv2}`, UUIDS.famRegular)).status, 400, 'Explicitly revoked code fails');
        // Expired code rejected
        const expInvRes = await req('POST', `/care-circles/${circleId}/invitations`, UUIDS.famOwner);
        const expCode = expInvRes.json.data.invitation.code;
        store.invitations.find((i) => i.code === expCode).expires_at = new Date(Date.now() - 60000).toISOString();
        strict_1.default.equal((await req('GET', `/care-circles/invitations/${expCode}`, UUIDS.famRegular)).status, 400);
        // Helper to invite & accept
        const inviteAndAccept = async (uid, caps) => {
            const code = (await req('POST', `/care-circles/${circleId}/invitations`, UUIDS.famOwner)).json.data.invitation.code;
            const jr = await req('POST', `/care-circles/invitations/${code}/join`, uid, caps || {});
            strict_1.default.equal(jr.status, 201);
            // Pending grants NO access
            strict_1.default.equal((await req('GET', `/care-circles/${circleId}`, uid)).status, 403);
            const rev = await req('POST', `/care-circles/${circleId}/join-requests/${jr.json.data.id}/review`, UUIDS.famOwner, { decision: 'ACCEPTED' });
            strict_1.default.equal(rev.status, 200);
            // Replay of approved join request fails
            strict_1.default.equal((await req('POST', `/care-circles/${circleId}/join-requests/${jr.json.data.id}/review`, UUIDS.famOwner, { decision: 'ACCEPTED' })).status, 400);
        };
        await inviteAndAccept(UUIDS.famDelegateGlobal);
        await inviteAndAccept(UUIDS.famDelegateScopedA);
        await inviteAndAccept(UUIDS.famRegular);
        await inviteAndAccept(UUIDS.cgMember);
        await inviteAndAccept(UUIDS.patientSelfA, { manageOwnRoutines: false, findCaregivers: true });
        await inviteAndAccept(UUIDS.patientAssistedB, { manageOwnRoutines: false, findCaregivers: false });
        console.log('  ✓ [PASS] 2. Invitation lifecycle, expiry/replay/revocation, and patient consent join verified');
        // 3. Ownership transfer on Caregiver-created circle preserves CAREGIVER role for old owner
        const invCgC = (await req('POST', `/care-circles/${cgCircleId}/invitations`, UUIDS.cgCreator)).json.data.invitation.code;
        const jrRecip = await req('POST', `/care-circles/invitations/${invCgC}/join`, UUIDS.famRecipientOfCgCircle, {});
        strict_1.default.equal((await req('POST', `/care-circles/${cgCircleId}/join-requests/${jrRecip.json.data.id}/review`, UUIDS.cgCreator, { decision: 'ACCEPTED' })).status, 200);
        const xferRes = await req('POST', `/care-circles/${cgCircleId}/transfer-ownership`, UUIDS.cgCreator, { newOwnerId: UUIDS.famRecipientOfCgCircle });
        strict_1.default.equal(xferRes.status, 200);
        strict_1.default.equal(store.circles.get(cgCircleId).owner_id, UUIDS.famRecipientOfCgCircle);
        strict_1.default.equal(store.members.find((m) => m.circle_id === cgCircleId && m.user_id === UUIDS.cgCreator)?.role_in_circle, 'CAREGIVER');
        // Patient transfer blocked
        strict_1.default.equal((await req('POST', `/care-circles/${circleId}/transfer-ownership`, UUIDS.famOwner, { newOwnerId: UUIDS.patientSelfA })).status, 400);
        console.log('  ✓ [PASS] 3. Ownership transfer & Caregiver-created circle handover verified');
        // 4. Delegated permissions, patient scope enforcement & caregiver assignment requirement
        const memGlobalId = store.members.find((m) => m.circle_id === circleId && m.user_id === UUIDS.famDelegateGlobal).id;
        const memScopedAId = store.members.find((m) => m.circle_id === circleId && m.user_id === UUIDS.famDelegateScopedA).id;
        const memRegularId = store.members.find((m) => m.circle_id === circleId && m.user_id === UUIDS.famRegular).id;
        const memCgId = store.members.find((m) => m.circle_id === circleId && m.user_id === UUIDS.cgMember).id;
        // Owner gives famDelegateGlobal global Manage Routines + Manage Member Permissions
        strict_1.default.equal((await req('PUT', `/care-circles/${circleId}/members/${memGlobalId}/permissions`, UUIDS.famOwner, {
            permissions: ['Manage Member Permissions', 'Manage Routines', 'Manage Patient Memories'],
        })).status, 200);
        // Owner gives famDelegateScopedA ONLY Patient A Manage Routines + Manage Member Permissions
        strict_1.default.equal((await req('PUT', `/care-circles/${circleId}/members/${memScopedAId}/permissions`, UUIDS.famOwner, {
            permissions: ['Manage Member Permissions', 'Manage Routines'],
            routinePatientIds: [UUIDS.patientSelfA],
        })).status, 200);
        // Caregiver without active patient assignment is blocked from receiving Manage Routines
        strict_1.default.equal((await req('PUT', `/care-circles/${circleId}/members/${memCgId}/permissions`, UUIDS.famOwner, {
            permissions: ['Manage Routines'],
            routinePatientIds: [UUIDS.patientSelfA],
        })).status, 403);
        // Add caregiver relationship & active assignments for A and B
        const relCg = { id: node_crypto_1.default.randomUUID(), circle_id: circleId, caregiver_id: UUIDS.cgMember, status: 'ACTIVE' };
        store.relationships.push(relCg);
        store.assignments.push({ id: node_crypto_1.default.randomUUID(), relationship_id: relCg.id, patient_id: UUIDS.patientSelfA, is_active: true });
        store.assignments.push({ id: node_crypto_1.default.randomUUID(), relationship_id: relCg.id, patient_id: UUIDS.patientAssistedB, is_active: true });
        // Self-grant blocked
        strict_1.default.equal((await req('PUT', `/care-circles/${circleId}/members/${memGlobalId}/permissions`, UUIDS.famDelegateGlobal, { permissions: ['Search/Request Caregivers'] })).status, 403);
        // Delegate cannot grant Manage Member Permissions
        strict_1.default.equal((await req('PUT', `/care-circles/${circleId}/members/${memRegularId}/permissions`, UUIDS.famDelegateGlobal, { permissions: ['Manage Member Permissions'] })).status, 403);
        // Global family delegate grants caregiver Manage Routines for Patient B
        strict_1.default.equal((await req('PUT', `/care-circles/${circleId}/members/${memCgId}/permissions`, UUIDS.famDelegateGlobal, {
            permissions: ['Manage Routines'],
            routinePatientIds: [UUIDS.patientAssistedB],
        })).status, 200);
        // Scoped-A delegate CANNOT touch Patient B (attempting to drop B or replace B fails 403!)
        strict_1.default.equal((await req('PUT', `/care-circles/${circleId}/members/${memCgId}/permissions`, UUIDS.famDelegateScopedA, {
            permissions: ['Manage Routines'],
            routinePatientIds: [UUIDS.patientSelfA],
        })).status, 403, 'Scoped-A delegate cannot implicitly strip Patient B');
        // Scoped-A delegate CAN add Patient A while preserving Patient B!
        strict_1.default.equal((await req('PUT', `/care-circles/${circleId}/members/${memCgId}/permissions`, UUIDS.famDelegateScopedA, {
            permissions: ['Manage Routines'],
            routinePatientIds: [UUIDS.patientSelfA, UUIDS.patientAssistedB],
        })).status, 200);
        // Revoke Patient A from caregiver by Scoped-A delegate succeeds, leaving Patient B intact
        strict_1.default.equal((await req('PUT', `/care-circles/${circleId}/members/${memCgId}/permissions`, UUIDS.famDelegateScopedA, {
            permissions: ['Manage Routines'],
            routinePatientIds: [UUIDS.patientAssistedB],
        })).status, 200);
        strict_1.default.deepEqual(store.permissions.filter((p) => p.member_id === memCgId).map((p) => p.patient_id), [UUIDS.patientAssistedB]);
        console.log('  ✓ [PASS] 4. Delegated scope, owner-only grants, self-grant block & assignment checks verified');
        // 5. Non-destructive Circle Termination restores SELF A, leaves Assisted B protected, retains patient data
        strict_1.default.equal((await req('DELETE', `/care-circles/${circleId}`, UUIDS.famOwner)).status, 200);
        strict_1.default.equal(store.profiles.get(UUIDS.patientSelfA)?.care_mode, 'SELF');
        strict_1.default.equal(store.profiles.get(UUIDS.patientSelfA)?.can_manage_own_routines, true);
        strict_1.default.equal(store.profiles.get(UUIDS.patientAssistedB)?.can_manage_own_routines, false);
        strict_1.default.equal(store.routines.some((r) => r.patient_id === UUIDS.patientSelfA), true);
        strict_1.default.equal(store.memories.some((m) => m.patient_id === UUIDS.patientSelfA), true);
        strict_1.default.equal(store.activities.some((a) => a.patient_id === UUIDS.patientSelfA), true);
        strict_1.default.equal((await req('GET', `/care-circles/${circleId}/members`, UUIDS.famRegular)).status, 404);
        strict_1.default.equal((await req('GET', `/patients/${UUIDS.patientSelfA}/routines`, UUIDS.famRegular)).status, 403);
        strict_1.default.equal((await req('GET', `/patients/${UUIDS.patientSelfA}/routines`, UUIDS.patientSelfA)).status, 200);
        console.log('  ✓ [PASS] 5. Non-destructive termination, capability restoration & record preservation verified');
        console.log('\n✅ 5/5 Batch 05 Care Circle backend checks passed!');
    }
    finally {
        server.close();
    }
}
run().catch((err) => {
    console.error('❌ Batch 05 Care Circle backend suite failed:', err);
    process.exit(1);
});
//# sourceMappingURL=test_batch05_care_circle.js.map