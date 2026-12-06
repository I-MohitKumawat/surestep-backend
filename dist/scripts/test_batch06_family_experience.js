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
 * Batch 06 — Family Experience End-to-End Authorization, Relationships & Notification Suite
 * Classification: Express HTTP integration suite with Mocked PostgreSQL pool.
 */
process.env.NODE_ENV = 'test';
process.env.ALLOW_DEV_AUTH_BYPASS = 'true';
const strict_1 = __importDefault(require("node:assert/strict"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const express_1 = __importDefault(require("express"));
const config_1 = __importDefault(require("../db/config"));
const UUIDS = {
    famOwner: '60000000-0000-4000-8000-000000000001',
    famMemberAuth: '60000000-0000-4000-8000-000000000002',
    famReadOnly: '60000000-0000-4000-8000-000000000003',
    famOutsider: '60000000-0000-4000-8000-000000000004',
    patientA: '60000000-0000-4000-8000-000000000005',
    patientB: '60000000-0000-4000-8000-000000000006',
    cgAssignedA: '60000000-0000-4000-8000-000000000007',
    cgAssignedB: '60000000-0000-4000-8000-000000000008',
    cgUnassignedSameCircle: '60000000-0000-4000-8000-000000000009',
    circleMain: '70000000-0000-4000-8000-000000000001',
    relA: '71000000-0000-4000-8000-000000000001',
    relB: '71000000-0000-4000-8000-000000000002',
    relUnassigned: '71000000-0000-4000-8000-000000000003',
};
const store = {
    users: new Map([
        [UUIDS.famOwner, { id: UUIDS.famOwner, role: 'FAMILY', name: 'Owner Family', phone: '+919100000001', city: 'Bengaluru', photo_url: 'https://cdn.example/owner.jpg', preferred_language: 'en', is_active: true }],
        [UUIDS.famMemberAuth, { id: UUIDS.famMemberAuth, role: 'FAMILY', name: 'Auth Member', phone: '+919100000002', city: 'Bengaluru', photo_url: null, preferred_language: 'en', is_active: true }],
        [UUIDS.famReadOnly, { id: UUIDS.famReadOnly, role: 'FAMILY', name: 'Read Only', phone: '+919100000003', city: 'Bengaluru', photo_url: null, preferred_language: 'en', is_active: true }],
        [UUIDS.famOutsider, { id: UUIDS.famOutsider, role: 'FAMILY', name: 'Outsider', phone: '+919100000004', city: 'Mumbai', photo_url: null, preferred_language: 'en', is_active: true }],
        [UUIDS.patientA, { id: UUIDS.patientA, role: 'PATIENT', name: 'Patient A', phone: '+919100000005', city: 'Bengaluru', date_of_birth: '1948-04-12', gender: 'FEMALE', preferred_language: 'en', is_active: true }],
        [UUIDS.patientB, { id: UUIDS.patientB, role: 'PATIENT', name: 'Patient B', phone: '+919100000006', city: 'Bengaluru', date_of_birth: '1946-09-20', gender: 'MALE', preferred_language: 'kn', is_active: true }],
        [UUIDS.cgAssignedA, { id: UUIDS.cgAssignedA, role: 'CAREGIVER', name: 'Caregiver A', phone: '+919100000007', city: 'Bengaluru', is_active: true }],
        [UUIDS.cgAssignedB, { id: UUIDS.cgAssignedB, role: 'CAREGIVER', name: 'Caregiver B', phone: '+919100000008', city: 'Bengaluru', is_active: true }],
        [UUIDS.cgUnassignedSameCircle, { id: UUIDS.cgUnassignedSameCircle, role: 'CAREGIVER', name: 'Caregiver Unassigned', phone: '+919100000009', city: 'Bengaluru', is_active: true }],
    ]),
    patientProfiles: new Map([
        [UUIDS.patientA, { user_id: UUIDS.patientA, onboarding_source: 'FAMILY', care_mode: 'ASSISTED', diagnosis: 'ALZHEIMERS', severity_level: 'MODERATE', takes_medication: true, medications: [{ name: 'Donepezil', dosage: '5mg' }], location_sharing_enabled: true }],
        [UUIDS.patientB, { user_id: UUIDS.patientB, onboarding_source: 'SELF', care_mode: 'SELF', diagnosis: 'MCI', severity_level: 'MILD', takes_medication: false, medications: [], location_sharing_enabled: false }],
    ]),
    familyProfiles: new Map([
        [UUIDS.famOwner, { user_id: UUIDS.famOwner, relation_label: 'Daughter', whatsapp_number: '+919800000001', notify_on_breach: true, notify_on_missed_critical: true, notify_on_sos: true, notify_on_daily_digest: true, digest_frequency: 'DAILY' }],
    ]),
    notificationSettings: new Map(),
    caregiverProfiles: new Map([
        [UUIDS.cgAssignedA, { user_id: UUIDS.cgAssignedA, professional_role: 'Nurse', is_discoverable: true, max_patients: 4, daily_rate: 1200, service_city: 'Bengaluru', rating: 4.8, rating_count: 3, verification_status: 'VERIFIED' }],
        [UUIDS.cgAssignedB, { user_id: UUIDS.cgAssignedB, professional_role: 'Companion', is_discoverable: true, max_patients: 4, daily_rate: 900, service_city: 'Bengaluru', rating: 4.5, rating_count: 2, verification_status: 'VERIFIED' }],
        [UUIDS.cgUnassignedSameCircle, { user_id: UUIDS.cgUnassignedSameCircle, professional_role: 'Night Care', is_discoverable: true, max_patients: 4, daily_rate: 1100, service_city: 'Bengaluru', rating: 4.9, rating_count: 1, verification_status: 'VERIFIED' }],
    ]),
    circles: new Map([
        [UUIDS.circleMain, { id: UUIDS.circleMain, name: 'Patel Care Circle', owner_id: UUIDS.famOwner, terminated_at: null }],
    ]),
    members: [
        { id: '80000000-0000-4000-8000-000000000001', circle_id: UUIDS.circleMain, user_id: UUIDS.famOwner, role_in_circle: 'OWNER', joined_at: '2026-11-01T00:00:00Z' },
        { id: '80000000-0000-4000-8000-000000000002', circle_id: UUIDS.circleMain, user_id: UUIDS.famMemberAuth, role_in_circle: 'MEMBER', joined_at: '2026-11-02T00:00:00Z' },
        { id: '80000000-0000-4000-8000-000000000003', circle_id: UUIDS.circleMain, user_id: UUIDS.famReadOnly, role_in_circle: 'MEMBER', joined_at: '2026-11-03T00:00:00Z' },
        { id: '80000000-0000-4000-8000-000000000004', circle_id: UUIDS.circleMain, user_id: UUIDS.cgAssignedA, role_in_circle: 'CAREGIVER', joined_at: '2026-11-04T00:00:00Z' },
        { id: '80000000-0000-4000-8000-000000000005', circle_id: UUIDS.circleMain, user_id: UUIDS.cgAssignedB, role_in_circle: 'CAREGIVER', joined_at: '2026-11-04T00:00:00Z' },
        { id: '80000000-0000-4000-8000-000000000006', circle_id: UUIDS.circleMain, user_id: UUIDS.cgUnassignedSameCircle, role_in_circle: 'CAREGIVER', joined_at: '2026-11-04T00:00:00Z' },
    ],
    pca: [
        { id: '81000000-0000-4000-8000-000000000001', circle_id: UUIDS.circleMain, patient_id: UUIDS.patientA, associated_at: '2026-11-01T00:00:00Z' },
        { id: '81000000-0000-4000-8000-000000000002', circle_id: UUIDS.circleMain, patient_id: UUIDS.patientB, associated_at: '2026-11-02T00:00:00Z' },
    ],
    permissions: [
        { id: '82000000-0000-4000-8000-000000000001', member_id: '80000000-0000-4000-8000-000000000002', permission_name: 'Search/Request Caregivers', patient_id: null },
    ],
    relationships: [
        { id: UUIDS.relA, circle_id: UUIDS.circleMain, caregiver_id: UUIDS.cgAssignedA, status: 'ACTIVE', created_at: '2026-11-05T00:00:00Z' },
        { id: UUIDS.relB, circle_id: UUIDS.circleMain, caregiver_id: UUIDS.cgAssignedB, status: 'NOTICE_PERIOD', created_at: '2026-11-06T00:00:00Z' },
        { id: UUIDS.relUnassigned, circle_id: UUIDS.circleMain, caregiver_id: UUIDS.cgUnassignedSameCircle, status: 'ACTIVE', created_at: '2026-11-07T00:00:00Z' },
    ],
    assignments: [
        { id: '83000000-0000-4000-8000-000000000001', relationship_id: UUIDS.relA, patient_id: UUIDS.patientA, is_active: true, assigned_at: '2026-11-05T00:00:00Z' },
        { id: '83000000-0000-4000-8000-000000000002', relationship_id: UUIDS.relB, patient_id: UUIDS.patientB, is_active: true, assigned_at: '2026-11-06T00:00:00Z' },
    ],
    alerts: [
        { id: '84000000-0000-4000-8000-000000000001', circle_id: UUIDS.circleMain, patient_id: UUIDS.patientA, alert_type: 'SOS_MANUAL', status: 'ACTIVE', triggered_at: '2026-12-02T05:00:00Z' },
        { id: '84000000-0000-4000-8000-000000000002', circle_id: UUIDS.circleMain, patient_id: UUIDS.patientB, alert_type: 'ZONE_BREACH', status: 'RESOLVED', triggered_at: '2026-12-01T05:00:00Z' },
    ],
    locationPings: [
        { id: '85000000-0000-4000-8000-000000000001', patient_id: UUIDS.patientA, lat: 12.9716, lng: 77.5946, accuracy_m: 10, recorded_at: new Date().toISOString() },
        { id: '85000000-0000-4000-8000-000000000002', patient_id: UUIDS.patientB, lat: 12.9800, lng: 77.6000, accuracy_m: 12, recorded_at: new Date().toISOString() },
    ],
    careRequests: [],
};
async function mockQuery(sqlRaw, params = []) {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK')
        return { rows: [] };
    // Auth / Users
    if (sql.includes('FROM users WHERE id = $1') || sql.includes('FROM users WHERE firebase_uid = $1')) {
        const u = store.users.get(params[0]);
        return { rows: u ? [{ ...u, firebase_uid: u.id, deleted_at: null }] : [] };
    }
    if (sql.startsWith('SELECT role FROM users WHERE id = $1')) {
        const u = store.users.get(params[0]);
        return { rows: u ? [{ role: u.role }] : [] };
    }
    if (sql.startsWith('UPDATE users SET ')) {
        const u = store.users.get(params[0]);
        if (u && sql.includes('onboarding_complete = TRUE'))
            u.onboarding_complete = true;
        return { rows: u ? [{ ...u }] : [], rowCount: u ? 1 : 0 };
    }
    if (sql.includes('FROM users u LEFT JOIN patient_profiles pp ON pp.user_id = u.id WHERE u.id = $1')) {
        const u = store.users.get(params[0]);
        if (!u)
            return { rows: [] };
        return { rows: [{ ...(store.patientProfiles.get(params[0]) || {}), ...u }] };
    }
    if (sql.includes('SELECT COUNT(*)::int AS total') && sql.includes('caregiver_profiles cp')) {
        return { rows: [{ total: [...store.caregiverProfiles.values()].filter((cp) => cp.is_discoverable).length }] };
    }
    if (sql.includes('FROM caregiver_services cs') || sql.includes('FROM caregiver_availability_slots')) {
        return { rows: [] };
    }
    if (sql.includes('FROM users u') && sql.includes('JOIN caregiver_profiles cp') && (sql.includes('cp.is_discoverable = TRUE') || sql.includes('cp.directory_visible_consent = TRUE'))) {
        const rows = [...store.caregiverProfiles.values()]
            .filter((cp) => cp.is_discoverable)
            .map((cp) => {
            const u = store.users.get(cp.user_id);
            return { ...cp, caregiver_id: cp.user_id, name: u?.name, total_count: 3 };
        });
        return { rows };
    }
    if (sql.includes('FROM users u LEFT JOIN caregiver_profiles cp ON cp.user_id = u.id WHERE u.id = $1')) {
        const u = store.users.get(params[0]);
        const cp = store.caregiverProfiles.get(params[0]);
        return { rows: u ? [{ ...u, is_discoverable: cp?.is_discoverable ?? true }] : [] };
    }
    // Family Profiles
    if (sql.includes('FROM family_profiles fp JOIN users u ON u.id = fp.user_id WHERE fp.user_id = $1')) {
        const fp = store.familyProfiles.get(params[0]);
        const u = store.users.get(params[0]);
        return { rows: fp && u ? [{ ...fp, ...u, user_id: params[0] }] : [] };
    }
    if (sql.startsWith('INSERT INTO family_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET')) {
        const uid = params[0];
        const existing = store.familyProfiles.get(uid) || { user_id: uid };
        const setPart = sql.slice(sql.indexOf('DO UPDATE SET ') + 14, sql.indexOf(', updated_at'));
        const next = { ...existing };
        for (const part of setPart.split(',')) {
            const m = /(\w+)\s*=\s*\$(\d+)/.exec(part.trim());
            if (m)
                next[m[1]] = params[Number(m[2]) - 1];
        }
        store.familyProfiles.set(uid, next);
        return { rows: [next] };
    }
    if (sql.startsWith('UPDATE family_profiles SET')) {
        const uid = params[0];
        const existing = store.familyProfiles.get(uid) || { user_id: uid };
        existing.notify_on_daily_digest = params[1];
        existing.digest_frequency = params[2];
        existing.notify_on_sos = params[3];
        existing.notify_on_breach = params[4];
        store.familyProfiles.set(uid, existing);
        return { rows: [existing] };
    }
    // Notification Settings
    if (sql.startsWith('SELECT * FROM notification_settings WHERE user_id = $1')) {
        const ns = store.notificationSettings.get(params[0]);
        return { rows: ns ? [{ ...ns }] : [] };
    }
    if (sql.startsWith('SELECT notify_on_breach, notify_on_sos')) {
        const fp = store.familyProfiles.get(params[0]);
        return { rows: fp ? [fp] : [] };
    }
    if (sql.startsWith('INSERT INTO notification_settings')) {
        const [uid, role, digest_frequency, critical_alert_pref] = params;
        const ns = { user_id: uid, role, alert_categories: ['GEOFENCE', 'SOS', 'OFFLINE', 'ROUTINE', 'ASSESSMENT'], digest_frequency, critical_alert_pref, escalation_pref: 'IMMEDIATE' };
        store.notificationSettings.set(uid, ns);
        return { rows: [ns] };
    }
    if (sql.startsWith('UPDATE notification_settings SET')) {
        const uid = params[params.length - 1];
        const existing = store.notificationSettings.get(uid) || { user_id: uid, role: 'FAMILY' };
        const setPart = sql.slice(sql.indexOf('SET ') + 4, sql.indexOf(', updated_at'));
        for (const part of setPart.split(',')) {
            const m = /(\w+)\s*=\s*\$(\d+)/.exec(part.trim());
            if (m)
                existing[m[1]] = params[Number(m[2]) - 1];
        }
        store.notificationSettings.set(uid, existing);
        return { rows: [existing] };
    }
    // Care Circles & guards
    if (sql.includes('FROM care_circles WHERE id = $1')) {
        const c = store.circles.get(params[0]);
        return { rows: c ? [c] : [] };
    }
    if (sql.includes("SELECT 'PATIENT' FROM patient_circle_associations")) {
        const [cid, uid] = params;
        const isP = store.pca.some((p) => p.circle_id === cid && p.patient_id === uid);
        const m = store.members.find((x) => x.circle_id === cid && x.user_id === uid);
        return { rows: [{ role_in_circle: isP ? 'PATIENT' : (m?.role_in_circle ?? null) }] };
    }
    if (sql.includes('FROM patient_circle_associations pca JOIN care_circles c')) {
        if (params.length === 1) {
            const pid = params[0];
            return {
                rows: store.pca
                    .filter((p) => p.patient_id === pid && !store.circles.get(p.circle_id)?.terminated_at)
                    .map((p) => ({
                    id: p.id,
                    circle_id: p.circle_id,
                    owner_id: store.circles.get(p.circle_id)?.owner_id,
                    patient_city: 'Bengaluru',
                    patient_id: pid,
                })),
            };
        }
        const [pid, uid] = params;
        const hit = store.pca.find((p) => {
            const c = store.circles.get(p.circle_id);
            if (!c || c.terminated_at || p.patient_id !== pid)
                return false;
            return c.owner_id === uid || store.members.some((m) => m.circle_id === c.id && m.user_id === uid);
        });
        if (!hit)
            return { rows: [] };
        const c = store.circles.get(hit.circle_id);
        const m = store.members.find((x) => x.circle_id === hit.circle_id && x.user_id === uid);
        return { rows: [{ id: hit.id, circle_id: hit.circle_id, owner_id: c?.owner_id, patient_city: 'Bengaluru', role_in_circle: m?.role_in_circle ?? null, patient_id: pid }] };
    }
    if (sql.includes('FROM patient_circle_associations pca JOIN users u')) {
        return {
            rows: store.pca.filter((p) => p.circle_id === params[0]).map((p) => {
                const u = store.users.get(p.patient_id);
                const pp = store.patientProfiles.get(p.patient_id);
                return { ...u, patient_id: p.patient_id, association_id: p.id, circle_id: p.circle_id, care_mode: pp?.care_mode ?? 'SELF', location_sharing_enabled: pp?.location_sharing_enabled ?? true };
            }),
        };
    }
    if (sql.includes('FROM circle_permissions p JOIN care_circle_members m')) {
        const [cid, uid] = params;
        const m = store.members.find((x) => x.circle_id === cid && x.user_id === uid);
        if (!m)
            return { rows: [] };
        const permMatch = /p\.permission_name = '([^']+)'/.exec(sql)?.[1];
        return { rows: store.permissions.filter((p) => p.member_id === m.id && (!permMatch || p.permission_name === permMatch)) };
    }
    // Alerts
    if (sql.includes('FROM safety_alerts sa') || sql.includes('FROM patient_safety_alerts')) {
        return {
            rows: store.alerts
                .filter((a) => a.circle_id === params[0])
                .map((a) => ({ ...a, patient_name: store.users.get(a.patient_id)?.name, responses: [] })),
        };
    }
    // Location & Patient profiles
    if (sql.includes('SELECT location_sharing_enabled FROM patient_profiles WHERE user_id = $1')) {
        const pp = store.patientProfiles.get(params[0]);
        return { rows: pp ? [{ location_sharing_enabled: pp.location_sharing_enabled }] : [] };
    }
    if (sql.includes('FROM location_pings lp')) {
        const lp = store.locationPings.find((p) => p.patient_id === params[0]);
        return { rows: lp ? [{ ...lp, safety_state: 'SAFE', monitored_zone_count: 1 }] : [] };
    }
    // Relationships & Care Requests
    if (sql.includes('FROM patient_assignments pa JOIN caregiver_relationships cr')) {
        const pid = params[0];
        return {
            rows: store.assignments
                .filter((a) => a.patient_id === pid && a.is_active)
                .map((a) => {
                const r = store.relationships.find((rel) => rel.id === a.relationship_id);
                const u = store.users.get(r.caregiver_id);
                return { id: u.id, name: u.name, status: r.status, relationship_id: r.id, assigned_patient_ids: [a.patient_id] };
            }),
        };
    }
    if (sql.includes('FROM caregiver_relationships cr JOIN care_circles cc') && sql.includes('patient_assignments pa')) {
        const uid = params[0];
        const callerCircles = new Set([...store.circles.values()]
            .filter((c) => !c.terminated_at && (c.owner_id === uid || store.members.some((m) => m.circle_id === c.id && m.user_id === uid)))
            .map((c) => c.id));
        return {
            rows: store.relationships
                .filter((r) => callerCircles.has(r.circle_id) && ['ACTIVE', 'NOTICE_PERIOD'].includes(r.status))
                .map((r) => {
                const u = store.users.get(r.caregiver_id);
                return {
                    id: u.id,
                    name: u.name,
                    status: r.status,
                    relationship_id: r.id,
                    assigned_patient_ids: store.assignments.filter((a) => a.relationship_id === r.id && a.is_active).map((a) => a.patient_id),
                };
            }),
        };
    }
    if (sql.includes('FROM caregiver_relationships cr JOIN patient_assignments pa ON pa.relationship_id = cr.id')) {
        return { rows: [] };
    }
    if (sql.startsWith('SELECT 1 FROM care_requests') || sql.startsWith('SELECT id, expires_at FROM care_requests')) {
        return { rows: [] };
    }
    if (sql.startsWith('INSERT INTO care_requests')) {
        const row = {
            id: node_crypto_1.default.randomUUID(),
            patient_id: params[0],
            requester_id: params[1],
            caregiver_id: params[2],
            schedule_type: params[3],
            requested_shifts: params[4],
            days_of_week: params[5],
            start_date: params[6],
            end_date: params[7],
            requested_capabilities: params[8],
            proposed_rate_type: params[9],
            proposed_rate_inr: params[10],
            care_context_notes: params[11],
            status: 'PENDING',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 86400000).toISOString(),
        };
        store.careRequests.push(row);
        return { rows: [row] };
    }
    if (sql.startsWith('UPDATE care_requests SET status'))
        return { rows: [] };
    if (sql.includes('FROM care_requests cr')) {
        const rows = store.careRequests
            .filter((r) => (sql.includes('cr.id = $1') ? r.id === params[0] : r.patient_id === params[0]))
            .map((r) => ({
            ...r,
            caregiver_name: store.users.get(r.caregiver_id)?.name,
            patient_name: store.users.get(r.patient_id)?.name,
            requester_name: store.users.get(r.requester_id)?.name,
        }));
        return { rows };
    }
    if (sql.includes('FROM device_registry') || sql.startsWith('INSERT INTO notification_logs')) {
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
    const { default: locationRouter } = await Promise.resolve().then(() => __importStar(require('../modules/location/location.router')));
    const { default: usersRouter } = await Promise.resolve().then(() => __importStar(require('../modules/users/users.router')));
    const { default: familyRouter } = await Promise.resolve().then(() => __importStar(require('../modules/family/family.router')));
    const { default: notificationsRouter } = await Promise.resolve().then(() => __importStar(require('../modules/notifications/notifications.router')));
    const { default: relationshipsRouter } = await Promise.resolve().then(() => __importStar(require('../modules/relationships/relationships.router')));
    const { default: discoveryRouter } = await Promise.resolve().then(() => __importStar(require('../modules/discovery/discovery.router')));
    const { default: careRequestsRouter } = await Promise.resolve().then(() => __importStar(require('../modules/care-requests/care-requests.router')));
    const { errorHandler } = await Promise.resolve().then(() => __importStar(require('../shared/utils/response')));
    app.use('/api/v1/care-circles', careCirclesRouter);
    app.use('/api/v1/location', locationRouter);
    app.use('/api/v1/profiles', usersRouter);
    app.use('/api/v1/family', familyRouter);
    app.use('/api/v1/alerts', notificationsRouter);
    app.use('/api/v1/relationships', relationshipsRouter);
    app.use('/api/v1/discovery', discoveryRouter);
    app.use('/api/v1/care-requests', careRequestsRouter);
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
        console.log('BATCH 06 — FAMILY EXPERIENCE BACKEND ACCEPTANCE SUITE');
        console.log('Classification: Mocked PostgreSQL HTTP Integration Suite');
        console.log('======================================================================\n');
        // 1. Patients list includes care_mode & location_sharing_enabled; location consent respected
        const ptsRes = await req('GET', `/care-circles/${UUIDS.circleMain}/patients`, UUIDS.famOwner);
        strict_1.default.equal(ptsRes.status, 200);
        const ptsList = ptsRes.json.data?.patients ?? ptsRes.json.data ?? [];
        strict_1.default.equal(ptsList.find((p) => p.id === UUIDS.patientA)?.care_mode, 'ASSISTED');
        strict_1.default.equal(ptsList.find((p) => p.id === UUIDS.patientB)?.care_mode, 'SELF');
        const locA = await req('GET', `/location/patient/${UUIDS.patientA}/current`, UUIDS.famReadOnly);
        strict_1.default.equal(locA.status, 200);
        strict_1.default.equal(locA.json.data.sharing_enabled, true);
        strict_1.default.ok(locA.json.data.location.latitude);
        const locB = await req('GET', `/location/patient/${UUIDS.patientB}/current`, UUIDS.famOwner);
        strict_1.default.equal(locB.status, 200);
        strict_1.default.equal(locB.json.data.sharing_enabled, false);
        strict_1.default.equal(locB.json.data.location, null);
        console.log('  ✓ [PASS] 1. Patient care_mode, telemetry freshness & sharing_enabled consent verified');
        // 2. Relationships /my-caregivers separates caller-wide vs patient-specific assignments
        const allCgs = await req('GET', '/relationships/my-caregivers', UUIDS.famOwner);
        strict_1.default.equal(allCgs.status, 200);
        strict_1.default.equal(allCgs.json.data.caregivers.length, 3);
        const cgsA = await req('GET', `/relationships/my-caregivers?patientId=${UUIDS.patientA}`, UUIDS.famOwner);
        strict_1.default.equal(cgsA.status, 200);
        strict_1.default.deepEqual(cgsA.json.data.caregivers.map((c) => c.id), [UUIDS.cgAssignedA]);
        strict_1.default.equal((await req('GET', `/relationships/my-caregivers?patientId=${UUIDS.patientA}`, UUIDS.famOutsider)).status, 403);
        strict_1.default.equal((await req('GET', `/relationships/my-caregivers?patientId=${UUIDS.patientA}`, UUIDS.cgUnassignedSameCircle)).status, 403);
        console.log('  ✓ [PASS] 2. Caller-wide vs patient-specific /relationships/my-caregivers & outsider denial verified');
        // 3. Discovery & Care Requests authorization + target patient isolation
        strict_1.default.equal((await req('GET', `/discovery/caregivers?targetPatientId=${UUIDS.patientA}`, UUIDS.famReadOnly)).status, 403);
        strict_1.default.equal((await req('GET', `/discovery/caregivers?targetPatientId=${UUIDS.patientA}`, UUIDS.famMemberAuth)).status, 200);
        const badReq = await req('POST', '/care-requests', UUIDS.famReadOnly, {
            patientId: UUIDS.patientA,
            caregiverId: UUIDS.cgUnassignedSameCircle,
            scheduleType: 'FLEXIBLE',
            startDate: '2026-12-10',
            proposedRateType: 'DAILY',
            proposedRateInr: 1100,
        });
        strict_1.default.equal(badReq.status, 403);
        const okReq = await req('POST', '/care-requests', UUIDS.famMemberAuth, {
            patientId: UUIDS.patientA,
            caregiverId: UUIDS.cgUnassignedSameCircle,
            scheduleType: 'FLEXIBLE',
            startDate: '2026-12-10',
            proposedRateType: 'DAILY',
            proposedRateInr: 1100,
        });
        strict_1.default.equal(okReq.status, 201);
        const outA = await req('GET', `/care-requests/outgoing?patientId=${UUIDS.patientA}`, UUIDS.famOwner);
        strict_1.default.equal(outA.json.data.requests.length, 1);
        const outB = await req('GET', `/care-requests/outgoing?patientId=${UUIDS.patientB}`, UUIDS.famOwner);
        strict_1.default.equal(outB.json.data.requests.length, 0, 'Patient B must not see Patient A care requests');
        strict_1.default.equal((await req('GET', `/care-requests/outgoing?patientId=${UUIDS.patientA}`, UUIDS.famOutsider)).status, 403);
        console.log('  ✓ [PASS] 3. Authorized discovery & per-patient care request isolation verified');
        // 4. Read-only family patient care profile + family profile WhatsApp clear & joined user fields
        const patProf = await req('GET', `/profiles/patient/${UUIDS.patientA}`, UUIDS.famReadOnly);
        strict_1.default.equal(patProf.status, 200);
        strict_1.default.equal(patProf.json.data.profile.diagnosis, 'ALZHEIMERS');
        strict_1.default.equal((await req('GET', `/profiles/patient/${UUIDS.patientA}`, UUIDS.famOutsider)).status, 403);
        // PUT /profiles/patient must not update another patient's profile from a FAMILY account
        const famPutAttempt = await req('PUT', '/profiles/patient', UUIDS.famOwner, { name: 'Hijack' });
        strict_1.default.equal(famPutAttempt.status, 403);
        strict_1.default.equal(store.users.get(UUIDS.patientA).name, 'Patient A');
        const badWa = await req('PATCH', '/family/profile', UUIDS.famOwner, { whatsapp_number: '123' });
        strict_1.default.equal(badWa.status, 422);
        const clearWa = await req('PATCH', '/family/profile', UUIDS.famOwner, { relation_label: 'Son', whatsapp_number: null });
        strict_1.default.equal(clearWa.status, 200);
        strict_1.default.equal(clearWa.json.data.profile.whatsapp_number, null);
        strict_1.default.equal(clearWa.json.data.profile.name, 'Owner Family', 'PATCH must return joined user name & photo_url');
        strict_1.default.equal(clearWa.json.data.profile.photo_url, 'https://cdn.example/owner.jpg');
        console.log('  ✓ [PASS] 4. Read-only care profile, cross-circle block & family profile update verified');
        // 5. Legacy family prefs <-> canonical /alerts/settings reconciliation
        const initialSettings = await req('GET', '/alerts/settings', UUIDS.famOwner);
        strict_1.default.equal(initialSettings.status, 200);
        strict_1.default.equal(initialSettings.json.data.settings.critical_alert_pref, 'ALL');
        const updSettings = await req('PUT', '/alerts/settings', UUIDS.famOwner, { digest_frequency: 'WEEKLY', critical_alert_pref: 'SOS_ONLY' });
        strict_1.default.equal(updSettings.status, 200);
        strict_1.default.equal(store.familyProfiles.get(UUIDS.famOwner).digest_frequency, 'WEEKLY');
        strict_1.default.equal(store.familyProfiles.get(UUIDS.famOwner).notify_on_sos, true, 'Critical SOS remains enabled');
        strict_1.default.equal(store.familyProfiles.get(UUIDS.famOwner).notify_on_breach, false);
        console.log('  ✓ [PASS] 5. Canonical /alerts/settings and family_profiles preference reconciliation verified');
        console.log('\n✅ 5/5 Batch 06 Family Experience backend checks passed!');
    }
    finally {
        server.close();
    }
}
run().catch((err) => {
    console.error('❌ Batch 06 Family Experience backend suite failed:', err);
    process.exit(1);
});
//# sourceMappingURL=test_batch06_family_experience.js.map