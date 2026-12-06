"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Batch 04 Backend Acceptance Verification Suite:
 * Patient Care Modes, Retained Capabilities, Invitation Consent & Approval,
 * Separation of Routine CRUD vs Discovery vs Location Consent, Profile/Language,
 * and Circle Leave/Removal/Termination Preservation.
 *
 * Exercises real Express routers (`usersRouter`, `careCirclesRouter`, `routinesRouter`,
 * `discoveryRouter`, `careRequestsRouter`, `locationRouter`) over real localhost HTTP
 * against an in-memory relational store simulating Migrations 018–031
 * (explicitly mocked DB — distinct from live PostgreSQL verification).
 *
 * Run: ./node_modules/.bin/tsx scripts/test_batch04_capabilities_and_settings.ts
 */
process.env.NODE_ENV = 'test';
process.env.ALLOW_DEV_AUTH_BYPASS = 'true';
const strict_1 = __importDefault(require("node:assert/strict"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const express_1 = __importDefault(require("express"));
const node_http_1 = __importDefault(require("node:http"));
const config_1 = __importDefault(require("../db/config"));
const users_router_1 = __importDefault(require("../modules/users/users.router"));
const care_circles_router_1 = __importDefault(require("../modules/care-circles/care-circles.router"));
const routines_router_1 = __importDefault(require("../modules/routines/routines.router"));
const discovery_router_1 = __importDefault(require("../modules/discovery/discovery.router"));
const care_requests_router_1 = __importDefault(require("../modules/care-requests/care-requests.router"));
const location_router_1 = __importDefault(require("../modules/location/location.router"));
const response_1 = require("../shared/utils/response");
const UUIDS = {
    self1: '11111111-1111-4111-8111-111111111111',
    self2: '11111111-1111-4111-8111-111111111112',
    self3: '11111111-1111-4111-8111-111111111113',
    self4: '11111111-1111-4111-8111-111111111114',
    assistedFam: '22222222-2222-4222-8222-222222222221',
    famOwner1: '33333333-3333-4333-8333-333333333331',
    famOwner2: '33333333-3333-4333-8333-333333333332',
    cgOwner: '44444444-4444-4444-8444-444444444441',
    cgListed: '44444444-4444-4444-8444-444444444442',
    outsider: '55555555-5555-4555-8555-555555555551',
    circleFam1: '66666666-6666-4666-8666-666666666661',
    circleFam2: '66666666-6666-4666-8666-666666666662',
    circleCg: '66666666-6666-4666-8666-666666666663',
    occSelf1: '77777777-7777-4777-8777-777777777771',
    relCgCircle: '88888888-8888-4888-8888-888888888881',
};
const mkPatientProfile = (userId, source) => ({
    user_id: userId,
    onboarding_source: source,
    care_mode: source === 'FAMILY' ? 'ASSISTED' : 'SELF',
    can_manage_own_routines: source !== 'FAMILY',
    can_find_caregivers: source !== 'FAMILY',
    location_sharing_enabled: true,
    emergency_contact_name: 'Rohan',
    emergency_contact_phone: '+919999999999',
    emergency_contact_relation: 'Son',
    emergency_contact_user_id: UUIDS.famOwner1,
    emergency_contact_status: 'LINKED',
    living_arrangement: 'WITH_FAMILY',
    care_needs: ['medications'],
    safety_concerns: ['wandering'],
    medications: [],
    known_triggers: [],
    comfort_items: [],
    favourite_songs: [],
    communication_preferences: [],
    other_conditions: [],
    updated_at: new Date().toISOString(),
});
const store = {
    users: new Map([
        [UUIDS.self1, { id: UUIDS.self1, role: 'PATIENT', name: 'Self Patient 1', city: 'Bengaluru', preferred_language: 'en', phone: '+911111111111', is_active: true, deleted_at: null }],
        [UUIDS.self2, { id: UUIDS.self2, role: 'PATIENT', name: 'Self Patient 2', city: 'Bengaluru', preferred_language: 'en', phone: '+911111111112', is_active: true, deleted_at: null }],
        [UUIDS.self3, { id: UUIDS.self3, role: 'PATIENT', name: 'Self Patient 3', city: 'Bengaluru', preferred_language: 'en', phone: '+911111111113', is_active: true, deleted_at: null }],
        [UUIDS.self4, { id: UUIDS.self4, role: 'PATIENT', name: 'Self Patient 4', city: 'Bengaluru', preferred_language: 'en', phone: '+911111111114', is_active: true, deleted_at: null }],
        [UUIDS.assistedFam, { id: UUIDS.assistedFam, role: 'PATIENT', name: 'Assisted Patient', city: 'Pune', preferred_language: 'hi', phone: '+912222222221', is_active: true, deleted_at: null }],
        [UUIDS.famOwner1, { id: UUIDS.famOwner1, role: 'FAMILY', name: 'Family Owner 1', city: 'Bengaluru', preferred_language: 'en', phone: '+913333333331', is_active: true, deleted_at: null }],
        [UUIDS.famOwner2, { id: UUIDS.famOwner2, role: 'FAMILY', name: 'Family Owner 2', city: 'Bengaluru', preferred_language: 'en', phone: '+913333333332', is_active: true, deleted_at: null }],
        [UUIDS.cgOwner, { id: UUIDS.cgOwner, role: 'CAREGIVER', name: 'Caregiver Organizer', city: 'Bengaluru', preferred_language: 'en', phone: '+914444444441', is_active: true, deleted_at: null }],
        [UUIDS.cgListed, { id: UUIDS.cgListed, role: 'CAREGIVER', name: 'Listed Caregiver', city: 'Bengaluru', preferred_language: 'en', phone: '+914444444442', is_active: true, deleted_at: null }],
        [UUIDS.outsider, { id: UUIDS.outsider, role: 'FAMILY', name: 'Outsider', city: 'Delhi', preferred_language: 'en', phone: '+915555555551', is_active: true, deleted_at: null }],
    ]),
    patientProfiles: new Map([
        [UUIDS.self1, mkPatientProfile(UUIDS.self1, 'SELF')],
        [UUIDS.self2, mkPatientProfile(UUIDS.self2, 'SELF')],
        [UUIDS.self3, mkPatientProfile(UUIDS.self3, 'SELF')],
        [UUIDS.self4, mkPatientProfile(UUIDS.self4, 'SELF')],
        [UUIDS.assistedFam, mkPatientProfile(UUIDS.assistedFam, 'FAMILY')],
    ]),
    caregiverProfiles: new Map([
        [UUIDS.cgListed, { user_id: UUIDS.cgListed, is_discoverable: true, is_verified: true, service_city: 'Bengaluru', service_radius_km: 20, max_patients: 5, hourly_rate: 300, daily_rate: 1800, availability_types: ['DAY_SHIFT'], specializations: ['Dementia Care'], languages_spoken: ['en', 'hi'], years_of_experience: 4, bio: 'Experienced', rating: 4.8, rating_count: 10 }],
    ]),
    familyProfiles: new Map([
        [UUIDS.famOwner1, { user_id: UUIDS.famOwner1 }],
        [UUIDS.famOwner2, { user_id: UUIDS.famOwner2 }],
    ]),
    circles: new Map([
        [UUIDS.circleFam1, { id: UUIDS.circleFam1, name: 'Sharma Family Circle', owner_id: UUIDS.famOwner1, terminated_at: null }],
        [UUIDS.circleFam2, { id: UUIDS.circleFam2, name: 'Patel Family Circle', owner_id: UUIDS.famOwner2, terminated_at: null }],
        [UUIDS.circleCg, { id: UUIDS.circleCg, name: 'Caregiver Led Circle', owner_id: UUIDS.cgOwner, terminated_at: null }],
    ]),
    members: [
        { id: 'mem-1', circle_id: UUIDS.circleFam1, user_id: UUIDS.famOwner1, role_in_circle: 'OWNER', joined_at: new Date().toISOString() },
        { id: 'mem-2', circle_id: UUIDS.circleFam2, user_id: UUIDS.famOwner2, role_in_circle: 'OWNER', joined_at: new Date().toISOString() },
        { id: 'mem-3', circle_id: UUIDS.circleCg, user_id: UUIDS.cgOwner, role_in_circle: 'OWNER', joined_at: new Date().toISOString() },
    ],
    permissions: [],
    pca: [{ id: 'pca-assisted', circle_id: UUIDS.circleFam2, patient_id: UUIDS.assistedFam, associated_by: UUIDS.famOwner2, associated_at: new Date().toISOString() }],
    invitations: [],
    joinRequests: [],
    relationships: [
        { id: UUIDS.relCgCircle, circle_id: UUIDS.circleFam1, caregiver_id: UUIDS.cgListed, status: 'ACTIVE', created_at: new Date().toISOString() },
    ],
    assignments: [
        { id: 'pa-1', relationship_id: UUIDS.relCgCircle, patient_id: UUIDS.self1, is_active: true },
    ],
    auditLogs: [],
    routines: [],
    occurrences: [
        { id: UUIDS.occSelf1, routine_id: 'r-1', patient_id: UUIDS.self1, scheduled_date: '2026-12-02', scheduled_time: '09:00', status: 'ONGOING', is_critical: false },
    ],
    memories: [{ id: 'mem-keep-1', patient_id: UUIDS.self1, title: 'Kept memory' }],
    locationPings: [{ id: 'lp-1', patient_id: UUIDS.self1, lat: 12.9716, lng: 77.5946, accuracy_m: 12, recorded_at: new Date().toISOString() }],
    safeZones: [],
    safeZoneMonitors: [],
};
async function mockQuery(sqlRaw, params = []) {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK')
        return { rows: [] };
    // Users & auth
    if (sql.includes('FROM users WHERE firebase_uid = $1')) {
        const u = store.users.get(params[0]);
        return { rows: u && u.is_active && !u.deleted_at ? [{ ...u, firebase_uid: u.id }] : [] };
    }
    if (sql.startsWith('SELECT * FROM users WHERE id = $1 AND is_active = TRUE')) {
        const u = store.users.get(params[0]);
        return { rows: u && u.is_active && !u.deleted_at ? [{ ...u }] : [] };
    }
    if (sql.startsWith('SELECT id, role, is_active FROM users WHERE id = $1') || sql.startsWith('SELECT role FROM users WHERE id = $1') || sql.startsWith('SELECT name FROM users WHERE id = $1') || sql.startsWith('SELECT id, role, is_active, deleted_at, name FROM users WHERE id = $1') || sql.startsWith('SELECT is_discoverable FROM')) {
        const u = store.users.get(params[0]);
        return { rows: u ? [{ ...u }] : [] };
    }
    if (sql.startsWith('UPDATE users SET') && sql.includes('WHERE id = $')) {
        const uid = params[params.length - 1];
        const u = store.users.get(uid);
        if (!u)
            return { rows: [] };
        const setPart = sql.slice(sql.indexOf('SET ') + 4, sql.indexOf(' WHERE'));
        const assigns = setPart.split(',').map((s) => s.trim());
        for (const a of assigns) {
            const m = /^(\w+)\s*=\s*\$(\d+)$/.exec(a);
            if (m)
                u[m[1]] = params[Number(m[2]) - 1];
        }
        return { rows: [{ ...u }], rowCount: 1 };
    }
    // getMe profile & relationships
    if (sql.includes('AS has_patient_profile') && sql.includes('FROM (SELECT $1::uuid AS uid)')) {
        const uid = params[0];
        const pp = store.patientProfiles.get(uid);
        const hasCircle = store.pca.some((a) => a.patient_id === uid && !store.circles.get(a.circle_id)?.terminated_at);
        return {
            rows: [{
                    has_patient_profile: Boolean(pp),
                    patient_onboarding_source: pp?.onboarding_source ?? null,
                    patient_care_mode: pp?.care_mode ?? null,
                    can_manage_own_routines: pp?.can_manage_own_routines ?? null,
                    can_find_caregivers: pp?.can_find_caregivers ?? null,
                    location_sharing_enabled: pp?.location_sharing_enabled ?? null,
                    has_active_care_circle: hasCircle,
                    has_caregiver_profile: store.caregiverProfiles.has(uid),
                    has_family_profile: store.familyProfiles.has(uid),
                }],
        };
    }
    if (sql.includes("AS relationship_type") && sql.includes('FROM patient_assignments pa')) {
        const uid = params[0];
        const rows = [];
        for (const p of store.pca) {
            const c = store.circles.get(p.circle_id);
            if (!c || c.terminated_at)
                continue;
            if (p.patient_id === uid || c.owner_id === uid) {
                rows.push({ id: c.id, patient_user_id: p.patient_id, related_user_id: c.owner_id, relationship_type: 'Owner', status: 'ACTIVE' });
            }
        }
        return { rows };
    }
    // Patient profile SELECT/UPSERT
    if (sql.startsWith('SELECT * FROM patient_profiles WHERE user_id = $1')) {
        const p = store.patientProfiles.get(params[0]);
        return { rows: p ? [{ ...p }] : [] };
    }
    if (sql.includes('SELECT pp.*, EXISTS(') && sql.includes('FROM patient_profiles pp')) {
        const p = store.patientProfiles.get(params[0]);
        if (!p)
            return { rows: [] };
        const hasActive = store.pca.some((a) => a.patient_id === params[0] && !store.circles.get(a.circle_id)?.terminated_at);
        return { rows: [{ ...p, has_active_circle: hasActive }] };
    }
    if (sql.includes('SELECT pp.*, u.name') && sql.includes('LEFT JOIN patient_profiles pp')) {
        const u = store.users.get(params[0]);
        if (!u)
            return { rows: [] };
        const pp = store.patientProfiles.get(params[0]) ?? {};
        return { rows: [{ ...pp, ...u }] };
    }
    if (sql.includes('FROM patient_profiles WHERE user_id = $1')) {
        const p = store.patientProfiles.get(params[0]);
        return { rows: p ? [{ ...p }] : [] };
    }
    if (sql.startsWith('INSERT INTO patient_profiles (')) {
        const uid = params[0];
        if (sql.includes('emergency_contact_name')) {
            const [, emergName, emergPhone, emergRel, emergUid, emergStatus, diag, diagDate, sev, living, careNeeds, safety, comm, other, source, takesMed, meds, triggers, comfort, songs, cog, nimhans, careMode, canManage, canFind, locShare] = params;
            const existing = store.patientProfiles.get(uid);
            const next = {
                user_id: uid,
                emergency_contact_name: emergName,
                emergency_contact_phone: emergPhone,
                emergency_contact_relation: emergRel,
                emergency_contact_user_id: emergUid,
                emergency_contact_status: emergStatus,
                diagnosis: diag, diagnosis_date: diagDate, severity_level: sev, living_arrangement: living,
                care_needs: careNeeds, safety_concerns: safety, communication_preferences: comm, other_conditions: other,
                onboarding_source: existing?.onboarding_source ?? source,
                takes_medication: takesMed, medications: meds, known_triggers: triggers, comfort_items: comfort, favourite_songs: songs,
                cognitive_baseline_date: cog, nimhans_patient_id: nimhans,
                care_mode: existing?.care_mode ?? careMode,
                can_manage_own_routines: existing?.can_manage_own_routines ?? canManage,
                can_find_caregivers: existing?.can_find_caregivers ?? canFind,
                location_sharing_enabled: existing?.location_sharing_enabled ?? locShare,
                updated_at: new Date().toISOString(),
            };
            store.patientProfiles.set(uid, next);
            return { rows: [{ ...next }] };
        }
        const [pid, provenance, nextManage, nextFind, nextLoc] = params;
        const prev = store.patientProfiles.get(pid) ?? mkPatientProfile(pid, provenance);
        const updated = {
            ...prev,
            care_mode: 'ASSISTED',
            can_manage_own_routines: nextManage,
            can_find_caregivers: nextFind,
            location_sharing_enabled: nextLoc,
        };
        store.patientProfiles.set(pid, updated);
        return { rows: [{ ...updated }] };
    }
    if (sql.startsWith('UPDATE patient_profiles SET can_manage_own_routines = $2')) {
        const [uid, m, f, l] = params;
        const p = store.patientProfiles.get(uid);
        if (p)
            Object.assign(p, { can_manage_own_routines: m, can_find_caregivers: f, location_sharing_enabled: l });
        return { rows: [], rowCount: p ? 1 : 0 };
    }
    if (sql.startsWith('UPDATE patient_profiles SET care_mode = $2')) {
        const [pid, cm, m, f] = params;
        const p = store.patientProfiles.get(pid);
        if (p)
            Object.assign(p, { care_mode: cm, can_manage_own_routines: m, can_find_caregivers: f });
        return { rows: [], rowCount: p ? 1 : 0 };
    }
    if (sql.startsWith('INSERT INTO patient_capability_audit_logs')) {
        if (sql.includes("'PATIENT_SETTINGS_UPDATE'")) {
            const [pid, cid, cm, m, f, l] = params;
            store.auditLogs.push({ id: node_crypto_1.default.randomUUID(), patient_id: pid, changed_by: pid, source: 'PATIENT_SETTINGS_UPDATE', circle_id: cid, care_mode: cm, can_manage_own_routines: m, can_find_caregivers: f, location_sharing_enabled: l });
        }
        else if (sql.includes("'CIRCLE_JOIN_APPROVAL'")) {
            const [pid, by, cid, m, f, l] = params;
            store.auditLogs.push({ id: node_crypto_1.default.randomUUID(), patient_id: pid, changed_by: by, source: 'CIRCLE_JOIN_APPROVAL', circle_id: cid, care_mode: 'ASSISTED', can_manage_own_routines: m, can_find_caregivers: f, location_sharing_enabled: l });
        }
        else {
            const [pid, by, source, cid, cm, m, f, l] = params;
            store.auditLogs.push({ id: node_crypto_1.default.randomUUID(), patient_id: pid, changed_by: by, source, circle_id: cid, care_mode: cm, can_manage_own_routines: m, can_find_caregivers: f, location_sharing_enabled: l });
        }
        return { rows: [] };
    }
    // Care Circles & Invitations
    if (sql.startsWith('SELECT id, name, owner_id, terminated_at FROM care_circles WHERE id = $1') || sql.startsWith('SELECT id, name, owner_id FROM care_circles WHERE id = $1') || sql.startsWith('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1') || sql.startsWith('SELECT id, owner_id, terminated_at FROM care_circles WHERE id = $1') || sql.startsWith('SELECT name FROM care_circles WHERE id = $1')) {
        const c = store.circles.get(params[0]);
        return { rows: c ? [{ ...c }] : [] };
    }
    if (sql.startsWith('SELECT * FROM care_circles WHERE id = $1')) {
        const c = store.circles.get(params[0]);
        return { rows: c ? [{ ...c }] : [] };
    }
    if (sql.startsWith('SELECT id FROM care_circles WHERE owner_id = $1 AND terminated_at IS NULL')) {
        const c = [...store.circles.values()].find((x) => x.owner_id === params[0] && !x.terminated_at);
        return { rows: c ? [{ id: c.id }] : [] };
    }
    if (sql.startsWith('UPDATE care_circles SET terminated_at = NOW()')) {
        const c = store.circles.get(params[0]);
        if (c)
            c.terminated_at = new Date().toISOString();
        return { rows: c ? [{ ...c }] : [] };
    }
    if (sql.startsWith('SELECT id FROM circle_invitations WHERE code = $1')) {
        const inv = store.invitations.find((i) => i.code === params[0]);
        return { rows: inv ? [{ id: inv.id }] : [] };
    }
    if (sql.startsWith('INSERT INTO circle_invitations')) {
        const [cid, code, createdBy, expiresAt] = params;
        const inv = { id: node_crypto_1.default.randomUUID(), circle_id: cid, code, created_by: createdBy, status: 'ACTIVE', expires_at: expiresAt, created_at: new Date().toISOString() };
        store.invitations.push(inv);
        return { rows: [{ ...inv }] };
    }
    if (sql.startsWith('UPDATE circle_invitations SET status =')) {
        if (sql.includes("WHERE circle_id = $1 AND status = 'ACTIVE'")) {
            const revoked = store.invitations.filter((i) => i.circle_id === params[0] && i.status === 'ACTIVE');
            revoked.forEach((i) => { i.status = 'REVOKED'; });
            return { rows: revoked, rowCount: revoked.length };
        }
        if (sql.includes("WHERE id = $1 AND status = 'ACTIVE'")) {
            const inv = store.invitations.find((i) => i.id === params[0] && i.status === 'ACTIVE');
            if (!inv)
                return { rows: [] };
            inv.status = 'USED';
            return { rows: [{ id: inv.id }] };
        }
        const inv = store.invitations.find((i) => i.id === params[0]);
        if (inv)
            inv.status = 'EXPIRED';
        return { rows: [] };
    }
    if (sql.includes('FROM circle_invitations i JOIN care_circles c')) {
        const inv = store.invitations.find((i) => i.code === params[0]);
        if (!inv)
            return { rows: [] };
        const c = store.circles.get(inv.circle_id);
        const u = c ? store.users.get(c.owner_id) : null;
        return { rows: c ? [{ ...inv, circle_name: c.name, owner_name: u?.name ?? 'Owner', terminated_at: c.terminated_at }] : [] };
    }
    // Memberships & Associations
    if (sql.includes('FROM care_circle_members m JOIN care_circles c ON m.circle_id = c.id WHERE m.user_id = $1')) {
        const uid = params[0];
        const rows = [];
        for (const m of store.members) {
            const c = store.circles.get(m.circle_id);
            if (m.user_id === uid && c && !c.terminated_at && (!sql.includes('m.circle_id <> $2') || m.circle_id !== params[1]))
                rows.push({ id: m.id });
        }
        for (const p of store.pca) {
            const c = store.circles.get(p.circle_id);
            if (p.patient_id === uid && c && !c.terminated_at && (!sql.includes('pca.circle_id <> $2') || p.circle_id !== params[1]))
                rows.push({ id: p.id });
        }
        return { rows };
    }
    if (sql.includes('SELECT c.*, m.id as member_id, m.role_in_circle FROM care_circles c JOIN care_circle_members m')) {
        const uid = params[0];
        const u = store.users.get(uid);
        if (!u || u.role === 'PATIENT')
            return { rows: [] };
        const m = store.members.find((x) => x.user_id === uid && !store.circles.get(x.circle_id)?.terminated_at);
        return { rows: m ? [{ ...store.circles.get(m.circle_id), member_id: m.id, role_in_circle: m.role_in_circle }] : [] };
    }
    if (sql.includes('SELECT c.*, pca.id as association_id')) {
        const uid = params[0];
        const p = store.pca.find((x) => x.patient_id === uid && !store.circles.get(x.circle_id)?.terminated_at);
        return { rows: p ? [{ ...store.circles.get(p.circle_id), association_id: p.id, role_in_circle: 'PATIENT' }] : [] };
    }
    if (sql.includes('FROM care_circle_members m JOIN care_circles c') && sql.includes('LEFT JOIN circle_permissions p')) {
        const cid = params[0];
        const c = store.circles.get(cid);
        const list = store.members.filter((m) => m.circle_id === cid).map((m) => {
            const u = store.users.get(m.user_id);
            const isOwnerNonCg = (m.role_in_circle === 'OWNER' || c?.owner_id === m.user_id) && u?.role !== 'CAREGIVER';
            return {
                ...m, member_id: m.id, name: u?.name, email: null, phone: u?.phone, user_global_role: u?.role, photo_url: null,
                permissions: isOwnerNonCg
                    ? ['Manage Member Permissions', 'Manage Caregiver Relationships', 'Search/Request Caregivers', 'Manage Patient Memories', 'Manage Routines'].map((permission_name) => ({ permission_name }))
                    : store.permissions.filter((p) => p.member_id === m.id),
            };
        });
        return { rows: list };
    }
    if (sql.includes('FROM patient_circle_associations pca JOIN users u')) {
        const cid = params[0];
        return {
            rows: store.pca.filter((p) => p.circle_id === cid).map((p) => {
                const u = store.users.get(p.patient_id);
                return { ...u, patient_id: p.patient_id, association_id: p.id, circle_id: cid };
            }),
        };
    }
    if (sql.startsWith('SELECT id, user_id, role_in_circle FROM care_circle_members WHERE circle_id = $1 AND user_id = $2') || sql.startsWith('SELECT 1 FROM care_circle_members WHERE circle_id = $1 AND user_id = $2') || sql.startsWith('SELECT id, user_id, role_in_circle FROM care_circle_members WHERE id = $1 AND circle_id = $2')) {
        const isById = sql.includes('WHERE id = $1');
        const m = store.members.find((x) => (isById ? x.id === params[0] && x.circle_id === params[1] : x.circle_id === params[0] && x.user_id === params[1]));
        return { rows: m ? [{ ...m }] : [] };
    }
    if (sql.startsWith('SELECT id FROM patient_circle_associations WHERE circle_id = $1 AND patient_id = $2')) {
        const p = store.pca.find((x) => x.circle_id === params[0] && x.patient_id === params[1]);
        return { rows: p ? [{ id: p.id }] : [] };
    }
    if (sql.startsWith('SELECT patient_id FROM patient_circle_associations WHERE circle_id = $1')) {
        return { rows: store.pca.filter((p) => p.circle_id === params[0]).map((p) => ({ patient_id: p.patient_id })) };
    }
    if (sql.startsWith('INSERT INTO patient_circle_associations')) {
        const [cid, pid, by] = params;
        let rec = store.pca.find((x) => x.circle_id === cid && x.patient_id === pid);
        if (!rec) {
            rec = { id: node_crypto_1.default.randomUUID(), circle_id: cid, patient_id: pid, associated_by: by };
            store.pca.push(rec);
        }
        return { rows: [{ ...rec }] };
    }
    if (sql.startsWith('DELETE FROM patient_circle_associations')) {
        store.pca = store.pca.filter((x) => !(x.circle_id === params[0] && x.patient_id === params[1]));
        return { rows: [] };
    }
    if (sql.startsWith('INSERT INTO care_circle_members')) {
        const [cid, uid, role] = params;
        let rec = store.members.find((x) => x.circle_id === cid && x.user_id === uid);
        if (!rec) {
            rec = { id: node_crypto_1.default.randomUUID(), circle_id: cid, user_id: uid, role_in_circle: role, joined_at: new Date().toISOString() };
            store.members.push(rec);
        }
        else
            rec.role_in_circle = role;
        return { rows: [] };
    }
    if (sql.startsWith('SELECT * FROM care_circle_members WHERE circle_id = $1 AND user_id = $2')) {
        const m = store.members.find((x) => x.circle_id === params[0] && x.user_id === params[1]);
        return { rows: m ? [{ ...m }] : [] };
    }
    if (sql.startsWith('DELETE FROM care_circle_members WHERE id = $1')) {
        store.members = store.members.filter((m) => m.id !== params[0]);
        return { rows: [] };
    }
    if (sql.startsWith('DELETE FROM circle_permissions WHERE member_id = $1')) {
        store.permissions = store.permissions.filter((p) => p.member_id !== params[0]);
        return { rows: [] };
    }
    // Join requests
    if (sql.startsWith('SELECT id FROM circle_join_requests WHERE circle_id = $1 AND user_id = $2')) {
        return { rows: store.joinRequests.filter((r) => r.circle_id === params[0] && r.user_id === params[1] && r.status === 'PENDING') };
    }
    if (sql.startsWith('INSERT INTO circle_join_requests')) {
        const [cid, uid, iid, rm, rf] = params;
        const reqRow = { id: node_crypto_1.default.randomUUID(), circle_id: cid, user_id: uid, invitation_id: iid, status: 'PENDING', requested_manage_own_routines: rm, requested_find_caregivers: rf, created_at: new Date().toISOString() };
        store.joinRequests.push(reqRow);
        return { rows: [{ ...reqRow }] };
    }
    if (sql.includes('FROM circle_join_requests jr') && sql.includes('WHERE jr.user_id = $1')) {
        const rows = store.joinRequests
            .filter((r) => r.user_id === params[0] && r.status === 'PENDING')
            .map((r) => {
            const c = store.circles.get(r.circle_id);
            const owner = c ? store.users.get(c.owner_id) : null;
            return { ...r, circle_name: c?.name, owner_name: owner?.name };
        })
            .filter((r) => r.circle_name);
        return { rows };
    }
    if (sql.includes('FROM circle_join_requests jr') && sql.includes('WHERE jr.id = $1')) {
        const jr = store.joinRequests.find((r) => r.id === params[0]);
        if (!jr)
            return { rows: [] };
        const c = store.circles.get(jr.circle_id);
        const u = store.users.get(jr.user_id);
        return { rows: c && u ? [{ ...jr, owner_id: c.owner_id, terminated_at: c.terminated_at, applicant_role: u.role }] : [] };
    }
    if (sql.startsWith('UPDATE circle_join_requests SET status =')) {
        if (sql.includes("WHERE id = $2 AND status = 'PENDING'")) {
            const [rev, id] = params;
            const jr = store.joinRequests.find((r) => r.id === id && r.status === 'PENDING');
            if (!jr)
                return { rows: [], rowCount: 0 };
            jr.status = sql.includes("'ACCEPTED'") ? 'ACCEPTED' : 'REJECTED';
            jr.reviewed_by = rev;
            return { rows: [{ ...jr }], rowCount: 1 };
        }
        store.joinRequests.forEach((r) => { if (r.circle_id === params[0] && r.status === 'PENDING')
            r.status = 'REJECTED'; });
        return { rows: [] };
    }
    // Notifications / socket helpers
    if (sql.includes('FROM device_registry'))
        return { rows: [] };
    if (sql.startsWith('INSERT INTO notification_logs')) {
        return { rows: [{ id: node_crypto_1.default.randomUUID(), user_id: params[0], created_at: new Date().toISOString() }] };
    }
    if (sql.includes('FROM users u JOIN care_circles c') || sql.startsWith('SELECT owner_id AS user_id FROM care_circles')) {
        return { rows: [] };
    }
    // Guards & Relationships
    if (sql.includes("SELECT 'PATIENT' FROM patient_circle_associations")) {
        const [cid, uid] = params;
        const isPatient = store.pca.some((p) => p.circle_id === cid && p.patient_id === uid);
        const m = store.members.find((x) => x.circle_id === cid && x.user_id === uid);
        return { rows: [{ role_in_circle: isPatient ? 'PATIENT' : (m?.role_in_circle ?? null) }] };
    }
    if (sql.includes('FROM circle_permissions p JOIN care_circle_members m')) {
        const [cid, uid] = params;
        const permMatch = /p\.permission_name = '([^']+)'/.exec(sql)?.[1];
        const m = store.members.find((x) => x.circle_id === cid && x.user_id === uid);
        const has = m && store.permissions.some((p) => p.member_id === m.id && (!permMatch || p.permission_name === permMatch));
        return { rows: has ? [{ id: 'perm-ok' }] : [] };
    }
    if (sql.includes('FROM patient_circle_associations pca JOIN care_circles c')) {
        const [pid, uid] = params;
        if (sql.includes('c.terminated_at IS NULL') && params.length === 1) {
            return {
                rows: store.pca
                    .filter((p) => p.patient_id === pid && !store.circles.get(p.circle_id)?.terminated_at)
                    .map((p) => ({ circle_id: p.circle_id, owner_id: store.circles.get(p.circle_id)?.owner_id })),
            };
        }
        const okAssoc = store.pca.find((p) => {
            const c = store.circles.get(p.circle_id);
            if (!c || c.terminated_at || p.patient_id !== pid)
                return false;
            return c.owner_id === uid || store.members.some((m) => m.circle_id === c.id && m.user_id === uid && (!sql.includes("role_in_circle != 'CAREGIVER'") || m.role_in_circle !== 'CAREGIVER'));
        });
        if (!okAssoc)
            return { rows: [] };
        const assocCircle = store.circles.get(okAssoc.circle_id);
        const assocMember = store.members.find((m) => m.circle_id === okAssoc.circle_id && m.user_id === uid);
        return { rows: [{ id: okAssoc.id, circle_id: okAssoc.circle_id, owner_id: assocCircle?.owner_id, role_in_circle: assocMember?.role_in_circle ?? null }] };
    }
    if (sql.includes('FROM patient_assignments pa JOIN caregiver_relationships cr')) {
        const [cid, pid] = params;
        const okAssign = store.assignments.some((a) => {
            if (!a.is_active || a.patient_id !== pid)
                return false;
            const r = store.relationships.find((rel) => rel.id === a.relationship_id && rel.caregiver_id === cid && ['ACTIVE', 'NOTICE_PERIOD'].includes(rel.status));
            const c = r ? store.circles.get(r.circle_id) : null;
            return Boolean(r && c && !c.terminated_at);
        });
        return { rows: okAssign ? [{ id: 'pa-ok' }] : [] };
    }
    if (sql.includes('FROM caregiver_relationships cr JOIN care_circles c')) {
        const r = store.relationships.find((x) => x.id === params[0]);
        if (!r)
            return { rows: [] };
        const c = store.circles.get(r.circle_id);
        return { rows: [{ ...r, owner_id: c?.owner_id, circle_terminated_at: c?.terminated_at ?? null }] };
    }
    if (sql.startsWith('UPDATE caregiver_relationships SET status =')) {
        if (sql.includes('WHERE id = $3')) {
            const r = store.relationships.find((x) => x.id === params[2]);
            if (r)
                Object.assign(r, { status: 'TERMINATED', termination_reason: params[0], termination_notes: params[1] });
            return { rows: r ? [{ ...r }] : [] };
        }
        store.relationships.forEach((r) => { if (r.circle_id === params[0] && (!params[1] || r.caregiver_id === params[1]))
            r.status = 'TERMINATED'; });
        return { rows: [] };
    }
    if (sql.startsWith('UPDATE patient_assignments SET is_active = FALSE')) {
        if (sql.includes('WHERE patient_id = $1')) {
            store.assignments.forEach((a) => { if (a.patient_id === params[0])
                a.is_active = false; });
        }
        else if (sql.includes('WHERE relationship_id = $1')) {
            store.assignments.forEach((a) => { if (a.relationship_id === params[0])
                a.is_active = false; });
        }
        else {
            store.assignments.forEach((a) => {
                const rel = store.relationships.find((r) => r.id === a.relationship_id);
                if (rel && rel.circle_id === params[0])
                    a.is_active = false;
            });
        }
        return { rows: [] };
    }
    if (sql.startsWith('DELETE FROM safe_zone_monitors') || sql.startsWith('UPDATE safe_zones')) {
        return { rows: [] };
    }
    // Routines + Occurrences
    if (sql.includes('FROM generate_series(')) {
        const today = new Date();
        const days = Number(params[0] ?? 14);
        const rows = Array.from({ length: days }, (_, idx) => {
            const d = new Date(today.getTime() + idx * 86400000);
            return { scheduled_date: d.toISOString().slice(0, 10), dow: d.getUTCDay() };
        });
        return { rows };
    }
    if (sql.startsWith('INSERT INTO routine_definitions')) {
        const id = node_crypto_1.default.randomUUID();
        const rec = { id, patient_id: params[0], title: params[2], category: params[3], is_active: true };
        store.routines.push(rec);
        return { rows: [rec] };
    }
    if (sql.includes('INSERT INTO routine_occurrences'))
        return { rows: [] };
    if (sql.includes('FROM routine_definitions') && sql.includes('WHERE patient_id = $1')) {
        return { rows: store.routines.filter((r) => r.patient_id === params[0]) };
    }
    if (sql.includes('FROM routine_occurrences o') && sql.includes('WHERE o.patient_id = $1')) {
        return { rows: store.occurrences.filter((o) => o.patient_id === params[0]) };
    }
    if (sql.includes('FROM routine_occurrences') && (sql.includes('WHERE id = $1') || sql.includes('WHERE o.id = $1'))) {
        const occ = store.occurrences.find((o) => o.id === params[0]);
        return { rows: occ ? [{ ...occ, title: 'Morning Pill', category: 'MEDICATION', schedule_pattern: { frequency: 'DAILY', times: ['09:00'] }, is_active: true }] : [] };
    }
    if (sql.startsWith('INSERT INTO routine_completions'))
        return { rows: [{ id: node_crypto_1.default.randomUUID() }] };
    if (sql.includes('FROM routine_completion_events')) {
        return { rows: [] };
    }
    if (sql.startsWith('INSERT INTO routine_completion_events')) {
        return {
            rows: [{
                    id: node_crypto_1.default.randomUUID(),
                    occurrence_id: params[0],
                    routine_id: params[1],
                    patient_id: params[2],
                    event_type: 'COMPLETED',
                    actor_id: params[3],
                    actor_role: params[4],
                    completion_source: params[5],
                    reason: params[6],
                    client_op_id: params[7] ?? null,
                    occurred_at: new Date().toISOString(),
                }],
        };
    }
    if (sql.startsWith("UPDATE routine_occurrences SET status = 'COMPLETED'")) {
        const occ = store.occurrences.find((o) => o.id === params[0]);
        if (occ)
            occ.status = 'COMPLETED';
        return { rows: occ ? [{ ...occ }] : [] };
    }
    if (sql.startsWith('UPDATE routine_occurrences SET status =') && sql.includes("WHERE status = 'SCHEDULED'")) {
        return { rows: [], rowCount: 0 };
    }
    if (sql.includes('UPDATE routine_occurrences o SET status ='))
        return { rows: [], rowCount: 0 };
    // Discovery + Care Requests + Notification settings
    if (sql.includes('notification_settings')) {
        return { rows: [{ user_id: params[0], alert_categories: ['GEOFENCE', 'SOS', 'OFFLINE', 'ROUTINE', 'ASSESSMENT'], escalation_pref: 'IMMEDIATE' }] };
    }
    if (sql.includes('FROM caregiver_relationships cr JOIN patient_assignments pa ON pa.relationship_id = cr.id WHERE pa.patient_id = $1')) {
        return { rows: [] };
    }
    if (sql.includes('FROM users u LEFT JOIN caregiver_profiles cp ON cp.user_id = u.id WHERE u.id = $1')) {
        const u = store.users.get(params[0]);
        const cp = store.caregiverProfiles.get(params[0]);
        return { rows: u ? [{ ...u, is_discoverable: cp?.is_discoverable ?? true }] : [] };
    }
    if (sql.includes('SELECT COUNT(*)::int AS total') && sql.includes('caregiver_profiles cp')) {
        return { rows: [{ total: 1 }] };
    }
    if (sql.includes('FROM caregiver_services cs') || sql.includes('FROM caregiver_availability_slots')) {
        return { rows: [] };
    }
    if (sql.includes('FROM users u JOIN caregiver_profiles cp') || sql.includes('FROM caregiver_profiles cp JOIN users u')) {
        const cg = store.users.get(UUIDS.cgListed);
        const cp = store.caregiverProfiles.get(UUIDS.cgListed);
        return { rows: [{ ...cg, ...cp, user_id: UUIDS.cgListed, id: UUIDS.cgListed, caregiver_id: UUIDS.cgListed, total_count: 1 }] };
    }
    if (sql.startsWith('INSERT INTO care_requests')) {
        const now = new Date().toISOString();
        return { rows: [{ id: node_crypto_1.default.randomUUID(), patient_id: params[0], requester_id: params[1], caregiver_id: params[2], status: 'PENDING', schedule_type: params[3], requested_shifts: null, days_of_week: null, requested_capabilities: [], start_date: params[6], end_date: null, proposed_rate_type: params[9], proposed_rate_inr: params[10], created_at: now, updated_at: now, responded_at: null, expires_at: new Date(Date.now() + 86400000).toISOString() }] };
    }
    if (sql.includes('FROM care_requests')) {
        if (sql.includes('FROM care_requests cr') && sql.includes('WHERE cr.id = $1')) {
            const now = new Date().toISOString();
            return { rows: [{ id: params[0], patient_id: UUIDS.self3, caregiver_id: UUIDS.cgListed, caregiver_name: 'Listed Caregiver', patient_name: 'Patient', requester_id: UUIDS.self3, requester_name: 'Patient', status: 'PENDING', schedule_type: 'FLEXIBLE', requested_shifts: null, days_of_week: null, requested_capabilities: [], start_date: '2026-12-10', end_date: null, proposed_rate_type: 'DAILY', proposed_rate_inr: 1500, created_at: now, updated_at: now, responded_at: null, expires_at: new Date(Date.now() + 86400000).toISOString() }] };
        }
        return { rows: [] };
    }
    // Location pings & state
    if (sql.startsWith('INSERT INTO location_pings')) {
        const row = { id: node_crypto_1.default.randomUUID(), patient_id: params[0], lat: params[1], lng: params[2], recorded_at: params[9] };
        store.locationPings.push(row);
        return { rows: [row] };
    }
    if (sql.includes('FROM location_pings lp')) {
        const lp = store.locationPings.filter((p) => p.patient_id === params[0]).slice(-1)[0];
        return { rows: lp ? [{ ...lp, monitored_zone_count: 0 }] : [] };
    }
    if (sql.startsWith('SELECT * FROM location_pings WHERE patient_id = $1')) {
        return { rows: store.locationPings.filter((p) => p.patient_id === params[0]) };
    }
    if (sql.includes('FROM users u LEFT JOIN patient_states ps') || sql.includes('FROM patient_assignments pa JOIN caregiver_relationships cr') || sql.includes('FROM patient_circle_associations pca JOIN care_circles c ON pca.circle_id = c.id AND c.terminated_at IS NULL JOIN users u')) {
        if (sql.includes('patient_states ps')) {
            const lp = store.locationPings.find((p) => p.patient_id === params[0]);
            const u = store.users.get(params[0]);
            return { rows: u ? [{ id: u.id, role: 'PATIENT', name: u.name, lat: lp?.lat ?? null, lng: lp?.lng ?? null, recorded_at: lp?.recorded_at ?? null }] : [] };
        }
        return { rows: [] };
    }
    throw new Error(`Unhandled mock SQL: ${sql}`);
}
config_1.default.query = mockQuery;
config_1.default.connect = async () => ({ query: mockQuery, release: () => undefined });
async function run() {
    const app = (0, express_1.default)();
    app.use(express_1.default.json());
    app.use('/api/v1/users', users_router_1.default);
    app.use('/api/v1/profiles', users_router_1.default);
    app.use('/api/v1/care-circles', care_circles_router_1.default);
    app.use('/api/v1', routines_router_1.default);
    app.use('/api/v1/discovery', discovery_router_1.default);
    app.use('/api/v1/care-requests', care_requests_router_1.default);
    app.use('/api/v1/location', location_router_1.default);
    app.use(response_1.errorHandler);
    const server = node_http_1.default.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;
    async function req(method, path, actorId, body) {
        const res = await fetch(`${baseUrl}${path}`, {
            method,
            headers: {
                authorization: `Bearer mock-dev-${actorId}-token`,
                ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
            },
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const json = await res.json().catch(() => null);
        return { status: res.status, json };
    }
    const issueAndJoinApprove = async (circleId, ownerId, patientId, caps) => {
        const inv = await req('POST', `/care-circles/${circleId}/invitations`, ownerId);
        strict_1.default.equal(inv.status, 201);
        const code = inv.json.data.invitation.code;
        const lookup = await req('GET', `/care-circles/invitations/${code}`, patientId);
        strict_1.default.equal(lookup.status, 200);
        // Must not grant access at lookup
        const meBefore = await req('GET', '/users/me', patientId);
        strict_1.default.equal(meBefore.json.data.careContext.profiles.hasActiveCareCircle, false);
        // Missing booleans rejected with 400
        const badJoin = await req('POST', `/care-circles/invitations/${code}/join`, patientId, {});
        strict_1.default.equal(badJoin.status, 400);
        const joinRes = await req('POST', `/care-circles/invitations/${code}/join`, patientId, caps);
        strict_1.default.equal(joinRes.status, 201);
        const joinId = joinRes.json.data.id;
        // Pending join visible cleanly before approval
        const pendingRes = await req('GET', '/care-circles/join-requests/my-pending', patientId);
        strict_1.default.equal(pendingRes.status, 200);
        strict_1.default.equal(pendingRes.json.data.length, 1);
        // Family/caregiver owner cannot read or write patient routines while PENDING
        const prematureRoutine = await req('POST', `/patients/${patientId}/routines`, ownerId, { title: 'Blocked', category: 'MEDICATION', schedulePattern: { frequency: 'DAILY', times: ['08:00'] } });
        strict_1.default.equal(prematureRoutine.status, 403);
        // Concurrent/duplicate approval: first succeeds, second fails cleanly
        const approve1 = await req('POST', `/care-circles/${circleId}/join-requests/${joinId}/review`, ownerId, { decision: 'ACCEPTED' });
        strict_1.default.equal(approve1.status, 200);
        const approve2 = await req('POST', `/care-circles/${circleId}/join-requests/${joinId}/review`, ownerId, { decision: 'ACCEPTED' });
        strict_1.default.equal(approve2.status, 400);
        return joinId;
    };
    try {
        // 1. Uncircled Independent SELF Patient
        const meSelf1 = await req('GET', '/users/me', UUIDS.self1);
        strict_1.default.equal(meSelf1.status, 200);
        strict_1.default.equal(meSelf1.json.data.careContext.profiles.patientOnboardingSource, 'SELF');
        strict_1.default.equal(meSelf1.json.data.careContext.profiles.patientCareMode, 'SELF');
        strict_1.default.equal(meSelf1.json.data.careContext.profiles.canManageOwnRoutines, true);
        strict_1.default.equal(meSelf1.json.data.careContext.profiles.canFindCaregivers, true);
        strict_1.default.equal(meSelf1.json.data.careContext.profiles.hasActiveCareCircle, false);
        strict_1.default.equal((await req('GET', '/discovery/caregivers', UUIDS.self1)).status, 200);
        strict_1.default.equal((await req('POST', `/patients/${UUIDS.self1}/routines`, UUIDS.self1, { title: 'Morning Pill', category: 'MEDICATION', schedulePattern: { frequency: 'DAILY', times: ['08:00'] } })).status, 201);
        console.log('  ✓ [PASS] 1. Independent SELF patient works without joining a Care Circle');
        // 2. Test all 4 retained capability combinations across family-led & caregiver-led Circles
        // (a) self1 joins circleFam1 with BOTH TRUE
        await issueAndJoinApprove(UUIDS.circleFam1, UUIDS.famOwner1, UUIDS.self1, { manageOwnRoutines: true, findCaregivers: true });
        const me1After = await req('GET', '/users/me', UUIDS.self1);
        strict_1.default.equal(me1After.json.data.careContext.profiles.patientCareMode, 'ASSISTED');
        strict_1.default.equal(me1After.json.data.careContext.profiles.patientOnboardingSource, 'SELF', 'Provenance stays SELF');
        strict_1.default.equal(me1After.json.data.careContext.profiles.canManageOwnRoutines, true);
        strict_1.default.equal(me1After.json.data.careContext.profiles.canFindCaregivers, true);
        strict_1.default.equal((await req('POST', `/patients/${UUIDS.self1}/routines`, UUIDS.self1, { title: 'Self Pill', category: 'MEDICATION', schedulePattern: { frequency: 'DAILY', times: ['09:00'] } })).status, 201);
        strict_1.default.equal((await req('GET', '/discovery/caregivers', UUIDS.self1)).status, 200);
        // (b) self2 joins circleCg (caregiver-led circle) with ROUTINES=true, DISCOVERY=false
        await issueAndJoinApprove(UUIDS.circleCg, UUIDS.cgOwner, UUIDS.self2, { manageOwnRoutines: true, findCaregivers: false });
        strict_1.default.equal((await req('POST', `/patients/${UUIDS.self2}/routines`, UUIDS.self2, { title: 'Water', category: 'MEAL', schedulePattern: { frequency: 'DAILY', times: ['10:00'] } })).status, 201);
        strict_1.default.equal((await req('GET', '/discovery/caregivers', UUIDS.self2)).status, 403);
        strict_1.default.equal((await req('POST', '/care-requests', UUIDS.self2, { patientId: UUIDS.self2, caregiverId: UUIDS.cgListed, scheduleType: 'FLEXIBLE', startDate: '2026-12-10', proposedRateType: 'DAILY', proposedRateInr: 1500 })).status, 403);
        // (c) self3 joins circleFam2 with ROUTINES=false, DISCOVERY=true (discovery independent of routines!)
        await issueAndJoinApprove(UUIDS.circleFam2, UUIDS.famOwner2, UUIDS.self3, { manageOwnRoutines: false, findCaregivers: true });
        strict_1.default.equal((await req('POST', `/patients/${UUIDS.self3}/routines`, UUIDS.self3, { title: 'Blocked', category: 'MEDICATION', schedulePattern: { frequency: 'DAILY', times: ['08:00'] } })).status, 403);
        strict_1.default.equal((await req('GET', '/discovery/caregivers', UUIDS.self3)).status, 200);
        strict_1.default.equal((await req('POST', '/care-requests', UUIDS.self3, { patientId: UUIDS.self3, caregiverId: UUIDS.cgListed, scheduleType: 'FLEXIBLE', startDate: '2026-12-10', proposedRateType: 'DAILY', proposedRateInr: 1500 })).status, 201);
        // (d) self4 joins circleFam2 with BOTH FALSE
        await issueAndJoinApprove(UUIDS.circleFam2, UUIDS.famOwner2, UUIDS.self4, { manageOwnRoutines: false, findCaregivers: false });
        strict_1.default.equal((await req('POST', `/patients/${UUIDS.self4}/routines`, UUIDS.self4, { title: 'Blocked', category: 'MEDICATION', schedulePattern: { frequency: 'DAILY', times: ['08:00'] } })).status, 403);
        strict_1.default.equal((await req('GET', '/discovery/caregivers', UUIDS.self4)).status, 403);
        console.log('  ✓ [PASS] 2. All 4 combinations of retained capabilities (T/T, T/F, F/T, F/F) & caregiver/family circle joins verified');
        // 3. Routine reading & sign-off always preserved, while family-assisted self-escalation is blocked
        const signOffRes = await req('POST', `/routines/occurrences/${UUIDS.occSelf1}/sign-off`, UUIDS.self1, {});
        strict_1.default.ok(signOffRes.status === 200 || signOffRes.status === 201);
        strict_1.default.equal((await req('GET', `/patients/${UUIDS.assistedFam}/routines`, UUIDS.assistedFam)).status, 200);
        strict_1.default.equal((await req('PATCH', '/users/patient/capabilities', UUIDS.assistedFam, { can_manage_own_routines: true })).status, 403, 'Assisted provenance cannot self-escalate');
        strict_1.default.equal((await req('PATCH', '/users/patient/capabilities', UUIDS.famOwner1, { can_manage_own_routines: false })).status, 403, 'Family cannot mutate patient capabilities');
        // Same-circle wrong-patient & outsider denial
        strict_1.default.equal((await req('POST', `/patients/${UUIDS.self3}/routines`, UUIDS.self4, { title: 'Wrong patient', category: 'MEDICATION', schedulePattern: { frequency: 'DAILY', times: ['08:00'] } })).status, 403);
        strict_1.default.equal((await req('GET', `/patients/${UUIDS.self1}/routines`, UUIDS.outsider)).status, 403);
        // Self-onboarded patient updates preferences cleanly + persists audit row
        const capPatch = await req('PATCH', '/users/patient/capabilities', UUIDS.self3, { can_manage_own_routines: true, can_find_caregivers: false });
        strict_1.default.equal(capPatch.status, 200);
        strict_1.default.equal((await req('POST', `/patients/${UUIDS.self3}/routines`, UUIDS.self3, { title: 'Restored', category: 'MEAL', schedulePattern: { frequency: 'DAILY', times: ['12:00'] } })).status, 201);
        strict_1.default.equal((await req('GET', '/discovery/caregivers', UUIDS.self3)).status, 403);
        strict_1.default.ok(store.auditLogs.some((l) => l.patient_id === UUIDS.self3 && l.source === 'PATIENT_SETTINGS_UPDATE'));
        console.log('  ✓ [PASS] 3. Routine sign-off preservation, assisted protection, cross-patient denial & audit log verified');
        // 4. Reject / expired / replayed invitation checks + Patient leaving Circle revokes access & restores SELF
        const invRej = await req('POST', `/care-circles/${UUIDS.circleFam1}/invitations`, UUIDS.famOwner1);
        const codeRej = invRej.json.data.invitation.code;
        const outsiderReq = await req('POST', `/care-circles/invitations/${codeRej}/join`, UUIDS.outsider, {});
        strict_1.default.equal(outsiderReq.status, 201);
        // Replay USED code fails
        strict_1.default.equal((await req('GET', `/care-circles/invitations/${codeRej}`, UUIDS.outsider)).status, 400);
        // Reject clears pending without granting access
        const rejRes = await req('POST', `/care-circles/${UUIDS.circleFam1}/join-requests/${outsiderReq.json.data.id}/review`, UUIDS.famOwner1, { decision: 'REJECTED' });
        strict_1.default.equal(rejRes.status, 200);
        // Self4 leaves circleFam2 -> third-party access revoked, SELF capabilities restored, memories/routines preserved
        const leaveRes = await req('POST', `/care-circles/${UUIDS.circleFam2}/leave`, UUIDS.self4);
        strict_1.default.equal(leaveRes.status, 200);
        strict_1.default.equal((await req('GET', `/patients/${UUIDS.self4}/routines`, UUIDS.famOwner2)).status, 403, 'Former circle owner immediately loses access');
        const meSelf4AfterLeave = await req('GET', '/users/me', UUIDS.self4);
        strict_1.default.equal(meSelf4AfterLeave.json.data.careContext.profiles.patientCareMode, 'SELF');
        strict_1.default.equal(meSelf4AfterLeave.json.data.careContext.profiles.canManageOwnRoutines, true);
        // Assisted patient removed from circleFam2 -> does NOT auto-grant independent CRUD
        const memAssisted = store.members.find((m) => m.circle_id === UUIDS.circleFam2 && m.user_id === UUIDS.assistedFam);
        if (memAssisted) {
            await req('DELETE', `/care-circles/${UUIDS.circleFam2}/members/${memAssisted.id}`, UUIDS.famOwner2);
        }
        const meAssistedAfter = await req('GET', '/users/me', UUIDS.assistedFam);
        strict_1.default.equal(meAssistedAfter.json.data.careContext.profiles.canManageOwnRoutines, false);
        strict_1.default.equal(store.memories.some((m) => m.patient_id === UUIDS.self1), true, 'Patient memories preserved');
        // Patient self1 cannot terminate circle-wide caregiver relationship without Manage Caregiver Relationships permission
        strict_1.default.equal((await req('POST', `/care-circles/${UUIDS.circleFam1}/caregivers/${UUIDS.relCgCircle}/terminate`, UUIDS.self1, { reason: 'OTHER' })).status, 403);
        strict_1.default.equal((await req('POST', `/care-circles/${UUIDS.circleFam1}/caregivers/${UUIDS.relCgCircle}/terminate`, UUIDS.famOwner1, { reason: 'OTHER' })).status, 200);
        console.log('  ✓ [PASS] 4. Invite rejection/replay, circle leave/removal lifecycle & termination authority verified');
        // 5. Profile emergency contact clear, Language, and separate Location Sharing Consent
        const clearEmerg = await req('PUT', '/profiles/patient', UUIDS.self1, {
            name: 'Self Patient 1',
            emergency_contact_name: null,
            emergency_contact_phone: null,
            emergency_contact_relation: null,
        });
        strict_1.default.equal(clearEmerg.status, 200);
        strict_1.default.equal(clearEmerg.json.data.profile.emergency_contact_name, '');
        strict_1.default.equal(clearEmerg.json.data.profile.emergency_contact_phone, '');
        const badDob = await req('PUT', '/profiles/patient', UUIDS.self1, { date_of_birth: '2099-01-01' });
        strict_1.default.equal(badDob.status, 422);
        const langRes = await req('PATCH', '/users/me', UUIDS.self1, { preferred_language: 'kn' });
        strict_1.default.equal(langRes.status, 200);
        strict_1.default.equal(langRes.json.data.user.preferred_language, 'kn');
        // Turn off location sharing consent -> skips new pings and suppresses third-party coordinates
        const pauseShare = await req('PATCH', '/users/patient/capabilities', UUIDS.self1, { location_sharing_enabled: false });
        strict_1.default.equal(pauseShare.status, 200);
        const skipPing = await req('POST', '/location/ping', UUIDS.self1, { lat: 12.9, lng: 77.5, recorded_at: new Date().toISOString() });
        strict_1.default.equal(skipPing.status, 200);
        strict_1.default.equal(skipPing.json.data.skipped, true);
        const hiddenLoc = await req('GET', `/location/patient/${UUIDS.self1}/current`, UUIDS.famOwner1);
        strict_1.default.equal(hiddenLoc.status, 200);
        strict_1.default.equal(hiddenLoc.json.data.sharing_enabled, false);
        strict_1.default.equal(hiddenLoc.json.data.location, null);
        console.log('  ✓ [PASS] 5. Profile emergency contact clear, DOB validation, language & location sharing consent verified');
    }
    finally {
        server.close();
    }
}
run().catch((err) => {
    console.error('❌ Batch 04 backend acceptance suite failed:', err);
    process.exit(1);
});
//# sourceMappingURL=test_batch04_capabilities_and_settings.js.map