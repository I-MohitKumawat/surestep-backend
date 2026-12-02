"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Batch 09 (Revised) — Auth Provisioning, Profile Completion, Payments & Legacy Reports Security Suite
 * Classification: Express HTTP + Service integration suite with Mocked PostgreSQL pool.
 */
process.env.NODE_ENV = 'test';
process.env.ALLOW_DEV_AUTH_BYPASS = 'true';
const strict_1 = __importDefault(require("node:assert/strict"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const express_1 = __importDefault(require("express"));
const config_1 = __importDefault(require("../db/config"));
const firebase_1 = require("../config/firebase");
const auth_router_1 = __importDefault(require("../modules/auth/auth.router"));
const users_router_1 = __importDefault(require("../modules/users/users.router"));
const payments_router_1 = __importDefault(require("../modules/payments/payments.router"));
const reports_router_1 = __importDefault(require("../modules/cognition/reports.router"));
const response_1 = require("../shared/utils/response");
const UUIDS = {
    family: '90000000-0000-4000-8000-000000000001',
    patient: '90000000-0000-4000-8000-000000000002',
    malformedUser: '90000000-0000-4000-8000-000000000003',
    circle: '91000000-0000-4000-8000-000000000001',
    payment: '92000000-0000-4000-8000-000000000001',
    alert: '93000000-0000-4000-8000-000000000001',
};
const store = {
    users: new Map([
        [UUIDS.family, { id: UUIDS.family, firebase_uid: UUIDS.family, role: 'FAMILY', name: 'Fam', phone: '+919800000001', is_active: true, onboarding_complete: false }],
        [UUIDS.patient, { id: UUIDS.patient, firebase_uid: UUIDS.patient, role: 'PATIENT', name: 'Pat', phone: '+919800000002', is_active: true, onboarding_complete: false }],
        [UUIDS.malformedUser, { id: UUIDS.malformedUser, firebase_uid: UUIDS.malformedUser, role: 'DOCTOR', name: 'BadRole', phone: '+919800000003', is_active: true, onboarding_complete: true }],
    ]),
    patientProfiles: new Map([
        [UUIDS.patient, { user_id: UUIDS.patient, living_arrangement: 'ALONE', severity_level: 'Mild', location_sharing_enabled: false }],
    ]),
    familyProfiles: new Map([
        [UUIDS.family, { user_id: UUIDS.family, relation_label: null, proximity: null }],
    ]),
    circles: new Map([
        [UUIDS.circle, { id: UUIDS.circle, name: 'Circle', owner_id: UUIDS.family, terminated_at: null }],
    ]),
    pca: [{ id: 'pca1', circle_id: UUIDS.circle, patient_id: UUIDS.patient }],
    alerts: [{
            id: UUIDS.alert,
            circle_id: UUIDS.circle,
            patient_id: UUIDS.patient,
            alert_type: 'SOS_MANUAL',
            status: 'TRIGGERED',
            trigger_lat: 12.9716,
            trigger_lng: 77.5946,
            triggered_at: '2026-12-01T10:00:00Z',
        }],
};
function installMocks() {
    firebase_1.adminAuth.verifyIdToken = async (tok) => {
        if (tok === 'real-fb-pat-tok') {
            return { uid: 'fb-uid-real-1', email: undefined, phone_number: '+919800000099' };
        }
        throw new Error('Invalid token');
    };
    const exec = async (rawSql, params = []) => {
        const sql = rawSql.replace(/\s+/g, ' ').trim();
        const low = sql.toLowerCase();
        if (low === 'begin' || low === 'commit' || low === 'rollback')
            return { rows: [], rowCount: 0 };
        if (low.includes('from users where firebase_uid = $1') || low.includes('from users where id = $1')) {
            const u = [...store.users.values()].find((x) => x.firebase_uid === params[0] || x.id === params[0]);
            return { rows: u ? [u] : [], rowCount: u ? 1 : 0 };
        }
        if (low.includes('from users where phone = $1')) {
            const u = [...store.users.values()].find((x) => x.phone === params[0]);
            return { rows: u ? [u] : [], rowCount: u ? 1 : 0 };
        }
        if (low.startsWith('insert into users')) {
            const row = {
                id: node_crypto_1.default.randomUUID(),
                firebase_uid: params[0],
                email: params[1],
                name: params[2],
                role: params[3],
                phone: params[4],
                preferred_language: params[5],
                is_active: true,
                onboarding_complete: false,
            };
            store.users.set(row.id, row);
            return { rows: [row], rowCount: 1 };
        }
        if (low.startsWith('insert into caregiver_profiles (user_id)'))
            return { rows: [], rowCount: 1 };
        if (low.startsWith('insert into patient_profiles (user_id)'))
            return { rows: [], rowCount: 1 };
        if (low.startsWith('insert into patient_states (patient_id)'))
            return { rows: [], rowCount: 1 };
        if (low.startsWith('insert into family_profiles (user_id)'))
            return { rows: [], rowCount: 1 };
        if (low.includes('has_patient_profile') && low.includes('profile_submitted')) {
            const uid = params[0];
            const pp = store.patientProfiles.get(uid);
            const fp = store.familyProfiles.get(uid);
            return {
                rows: [{
                        has_patient_profile: Boolean(pp),
                        patient_profile_submitted: Boolean(pp?.living_arrangement || pp?.severity_level),
                        patient_onboarding_source: pp?.onboarding_source ?? null,
                        patient_care_mode: pp?.care_mode ?? null,
                        can_manage_own_routines: null,
                        can_find_caregivers: null,
                        location_sharing_enabled: pp?.location_sharing_enabled ?? true,
                        has_active_care_circle: store.pca.some((p) => p.patient_id === uid),
                        has_caregiver_profile: false,
                        caregiver_profile_submitted: false,
                        has_family_profile: Boolean(fp),
                        family_profile_submitted: Boolean(fp?.relation_label || fp?.proximity),
                    }],
                rowCount: 1,
            };
        }
        if (low.includes('from patient_circle_associations pca') && low.includes('join care_circles c on pca.circle_id = c.id')) {
            const ok = store.pca.some((p) => {
                const c = store.circles.get(p.circle_id);
                return c && !c.terminated_at && p.patient_id === params[0] && (params.length < 2 || c.owner_id === params[1] || c.owner_id === params[2]);
            });
            return { rows: ok ? [{ owner_id: UUIDS.family, role_in_circle: 'OWNER', ok: 1 }] : [], rowCount: ok ? 1 : 0 };
        }
        if (low.includes('select location_sharing_enabled from patient_profiles where user_id = $1')) {
            const pp = store.patientProfiles.get(params[0]);
            return { rows: pp ? [{ location_sharing_enabled: pp.location_sharing_enabled }] : [], rowCount: pp ? 1 : 0 };
        }
        if (low.includes('from safety_alerts sa') && low.includes('where sa.patient_id = $1')) {
            const rows = store.alerts.filter((a) => a.patient_id === params[0]);
            return { rows, rowCount: rows.length };
        }
        if (low.includes('from routine_occurrences where patient_id = $1')) {
            return { rows: [{ status: 'COMPLETED', count: '1' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    };
    config_1.default.query = exec;
    config_1.default.connect = async () => ({ query: exec, release: () => { } });
}
async function reqJson(base, method, path, token, body) {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', authorization: `Bearer ${token}` },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
}
async function main() {
    console.log('======================================================================');
    console.log('BATCH 09 (REVISED) — AUTH, PAYMENTS & LEGACY REPORTS BACKEND SUITE');
    console.log('======================================================================\n');
    installMocks();
    const app = (0, express_1.default)();
    app.use(express_1.default.json());
    app.use('/api/v1/auth', auth_router_1.default);
    app.use('/api/v1/users', users_router_1.default);
    app.use('/api/v1/payments', payments_router_1.default);
    app.use('/api/v1/reports', reports_router_1.default);
    app.use(response_1.errorHandler);
    const server = app.listen(0);
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/v1`;
    try {
        // 1. Verified phone spoof rejection + unsupported role block
        const spoofPhone = await reqJson(base, 'POST', '/auth/provision', 'real-fb-pat-tok', {
            name: 'Attacker',
            role: 'PATIENT',
            phone: '+919800000001',
        });
        strict_1.default.strictEqual(spoofPhone.status, 403);
        const validProv = await reqJson(base, 'POST', '/auth/provision', 'real-fb-pat-tok', {
            name: 'Verified New User',
            role: 'CAREGIVER',
            phone: '+919800000099',
        });
        strict_1.default.strictEqual(validProv.status, 201);
        strict_1.default.strictEqual(validProv.json.data.user.role, 'CAREGIVER');
        const badRoleProv = await reqJson(base, 'POST', '/auth/provision', `mock-dev-${UUIDS.family}-token`, {
            name: 'Admin Try',
            role: 'DOCTOR',
        });
        strict_1.default.strictEqual(badRoleProv.status, 422);
        console.log('  ✓ [PASS] 1. Firebase phone-claim anti-spoofing and role validation verified');
        // 2. /users/me fail-closed role + profileSubmitted accuracy
        const malformedMe = await reqJson(base, 'GET', '/users/me', `mock-dev-${UUIDS.malformedUser}-token`);
        strict_1.default.strictEqual(malformedMe.status, 200);
        strict_1.default.strictEqual(malformedMe.json.data.activeRole, 'NEW_USER', 'Unknown DB role must fail closed to NEW_USER');
        const incompleteFam = await reqJson(base, 'GET', '/users/me', `mock-dev-${UUIDS.family}-token`);
        strict_1.default.strictEqual(incompleteFam.json.data.careContext.profiles.profileSubmitted, false);
        const submittedPat = await reqJson(base, 'GET', '/users/me', `mock-dev-${UUIDS.patient}-token`);
        strict_1.default.strictEqual(submittedPat.json.data.careContext.profiles.profileSubmitted, true);
        console.log('  ✓ [PASS] 2. /users/me fail-closed activeRole and profileSubmitted accuracy verified');
        // 3. Payment completion endpoint disabled & role/owner gated
        const payDirect = await reqJson(base, 'PATCH', `/payments/caregiver/payments/${UUIDS.payment}/complete`, `mock-dev-${UUIDS.family}-token`);
        strict_1.default.strictEqual(payDirect.status, 503);
        const payWrongRole = await reqJson(base, 'PATCH', `/payments/caregiver/payments/${UUIDS.payment}/complete`, `mock-dev-${UUIDS.patient}-token`);
        strict_1.default.strictEqual(payWrongRole.status, 403);
        console.log('  ✓ [PASS] 3. Payment completion endpoint secured and disabled by default');
        // 4. Legacy family-digest strips unconsented alert coordinates
        const digest = await reqJson(base, 'GET', `/reports/family-digest/patient/${UUIDS.patient}`, `mock-dev-${UUIDS.family}-token`);
        strict_1.default.strictEqual(digest.status, 200);
        strict_1.default.strictEqual(digest.json.data.digest.last_alert.location_access_allowed, false);
        strict_1.default.strictEqual(digest.json.data.digest.last_alert.trigger_lat, null);
        strict_1.default.strictEqual(digest.json.data.digest.last_alert.trigger_lng, null);
        console.log('  ✓ [PASS] 4. Legacy family-digest sanitizes coordinates via location_access_allowed');
        console.log('\n======================================================================');
        console.log('BATCH 09 BACKEND SUITE PASSED: 4 / 4 suites');
        console.log('======================================================================');
    }
    finally {
        server.close();
    }
}
main().catch((err) => {
    console.error('❌ BATCH 09 SUITE FAILED:', err);
    process.exit(1);
});
//# sourceMappingURL=test_batch09_auth_onboarding.js.map