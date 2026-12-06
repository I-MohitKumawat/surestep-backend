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
 * CG-00 — LIVE POSTGRESQL FOUNDATION, SECURITY & CLINICAL DEPRECATION E2E SUITE
 *
 * SAFETY GUARD: Refuses to run unless DATABASE_URL points strictly to a local
 * test database (host in localhost/127.0.0.1 and dbname ending in _test).
 */
const strict_1 = __importDefault(require("node:assert/strict"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const rawDbUrl = process.env.DATABASE_URL || '';
if (!rawDbUrl) {
    console.error('❌ Refusing to run: DATABASE_URL must point to local *_test PostgreSQL.');
    process.exit(1);
}
const parsedDbUrl = new URL(rawDbUrl.replace(/^postgresql:/, 'postgres:'));
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!['127.0.0.1', 'localhost'].includes(parsedDbUrl.hostname) || !dbName.endsWith('_test')) {
    console.error(`❌ Refusing to run against non-test DB (${parsedDbUrl.hostname}/${dbName}).`);
    process.exit(1);
}
const firebase_1 = require("../config/firebase");
const config_1 = __importDefault(require("../db/config"));
const server_1 = require("../server");
const usersSvc = __importStar(require("../modules/users/users.service"));
const tokenDirectory = new Map();
firebase_1.adminAuth.verifyIdToken = async (token) => {
    const claim = tokenDirectory.get(token);
    if (!claim) {
        const err = new Error('Invalid Firebase ID token');
        err.code = 'auth/argument-error';
        throw err;
    }
    return { uid: claim.uid, phone_number: claim.phone_number };
};
async function reqJson(baseUrl, method, path, token, body) {
    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    }
    catch {
        json = { raw: text };
    }
    return { status: res.status, json };
}
async function main() {
    console.log('CG-00 LIVE POSTGRESQL VERIFICATION SUITE');
    const server = server_1.httpServer.listen(0);
    const address = server.address();
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
    const createdUserIds = [];
    const createdCircleIds = [];
    try {
        const uid = (tag) => `cg00-${tag}-${node_crypto_1.default.randomUUID().slice(0, 8)}`;
        const phone = (suffix) => `+9191${suffix}${String(Math.floor(100000 + Math.random() * 899999))}`.slice(0, 13);
        const insertUser = async (role, label, tag) => {
            const fUid = uid(tag);
            const ph = phone(role[0]);
            const r = await config_1.default.query(`INSERT INTO users (firebase_uid, name, role, phone, city, preferred_language, onboarding_complete, is_active)
         VALUES ($1, $2, $3, $4, 'Bengaluru', 'en', TRUE, TRUE)
         RETURNING id, firebase_uid`, [fUid, label, role, ph]);
            const userId = r.rows[0].id;
            const token = `tok-${fUid}`;
            tokenDirectory.set(token, { uid: fUid, phone_number: ph });
            createdUserIds.push(userId);
            return { id: userId, token };
        };
        const cgMain = await insertUser('CAREGIVER', 'Nurse Asha', 'cgmain');
        const cgOther = await insertUser('CAREGIVER', 'Other Carer', 'cgother');
        const patAssisted = await insertUser('PATIENT', 'Meera Assisted', 'patass');
        const patSelf = await insertUser('PATIENT', 'Rohan Self', 'patself');
        const famOwner = await insertUser('FAMILY', 'Vikram Family', 'famown');
        const famOutsider = await insertUser('FAMILY', 'Outsider Family', 'famout');
        // Profiles
        await config_1.default.query(`INSERT INTO patient_profiles (user_id, onboarding_source, care_mode, can_manage_own_routines, can_find_caregivers, location_sharing_enabled)
       VALUES ($1, 'FAMILY', 'ASSISTED', FALSE, FALSE, TRUE),
              ($2, 'SELF', 'SELF', TRUE, TRUE, TRUE)`, [patAssisted.id, patSelf.id]);
        await config_1.default.query(`INSERT INTO caregiver_profiles (
         user_id, years_of_experience, professional_role, specializations, care_capabilities,
         languages_spoken, availability_types, service_city, service_radius_km, max_patients,
         hourly_rate, bio, is_discoverable, directory_visible_consent, directory_consent_at,
         availability_status, is_verified, verification_status, verification_notes,
         verification_method, rating, rating_count
       )
       VALUES (
         $1, 6, 'NURSE_CLINICAL', ARRAY['alzheimers'], ARRAY['medication_prompts'],
         ARRAY['en', 'hi'], ARRAY['DAY_SHIFT'], 'Bengaluru', 15, 2,
         450, 'Experienced dementia nurse serving families in Bengaluru', TRUE, TRUE, NOW(),
         'AVAILABLE', TRUE, 'VERIFIED', 'SECRET_INTERNAL_NOTE_DO_NOT_LEAK',
         'MANUAL_CHECK', 4.9, 10
       )`, [cgMain.id]);
        await config_1.default.query(`INSERT INTO caregiver_services (
         caregiver_id, title, service_role, summary, capabilities, specializations,
         schedule_types, supported_shifts, rate_type, rate_amount_inr,
         service_city, service_radius_km, is_published, published_at, publication_review_status
       )
       VALUES (
         $1, 'Clinical Dementia Support', 'NURSE_CLINICAL',
         'Experienced daytime nursing and medication prompt assistance for dementia patients.',
         ARRAY['medication_prompts'], ARRAY['alzheimers'],
         ARRAY['RECURRING'], ARRAY['DAY_SHIFT'], 'HOURLY', 450,
         'Bengaluru', 15, TRUE, NOW(), 'APPROVED'
       )`, [cgMain.id]);
        // Create Care Circle for FamOwner + Assisted Patient + Caregiver Assignment
        const circleRes = await config_1.default.query(`INSERT INTO care_circles (name, owner_id) VALUES ('Meera Family Circle', $1) RETURNING id`, [famOwner.id]);
        const circleId = circleRes.rows[0].id;
        createdCircleIds.push(circleId);
        await config_1.default.query(`INSERT INTO patient_circle_associations (circle_id, patient_id, associated_by) VALUES ($1, $2, $3)`, [circleId, patAssisted.id, famOwner.id]);
        await config_1.default.query(`INSERT INTO care_circle_members (circle_id, user_id, role_in_circle) VALUES ($1, $2, 'CAREGIVER')`, [circleId, cgMain.id]);
        const relRes = await config_1.default.query(`INSERT INTO caregiver_relationships (circle_id, caregiver_id, status) VALUES ($1, $2, 'ACTIVE') RETURNING id`, [circleId, cgMain.id]);
        const relId = relRes.rows[0].id;
        await config_1.default.query(`INSERT INTO patient_assignments (relationship_id, patient_id, assigned_by, is_active) VALUES ($1, $2, $3, TRUE)`, [relId, patAssisted.id, famOwner.id]);
        // 1. GET /relationships/my-patients must succeed (no cr.start_date crash)
        const myPatients = await reqJson(baseUrl, 'GET', '/relationships/my-patients', cgMain.token);
        strict_1.default.equal(myPatients.status, 200);
        strict_1.default.equal(myPatients.json.data.patients.length, 1);
        strict_1.default.equal(myPatients.json.data.patients[0].id, patAssisted.id);
        strict_1.default.ok(myPatients.json.data.patients[0].confirmed_at, 'confirmed_at populated from cr.created_at');
        console.log('  ✓ [PASS] 1. GET /relationships/my-patients executes without cr.start_date error');
        // 2. Secure /profiles/caregiver/:id + /users/caregiver/:id (auth + allowlist + no internal metadata leak)
        const selfCgProf = await reqJson(baseUrl, 'GET', `/profiles/caregiver/${cgMain.id}`, cgMain.token);
        strict_1.default.equal(selfCgProf.status, 200);
        strict_1.default.equal(selfCgProf.json.data.profile.verification_notes, undefined);
        strict_1.default.equal(selfCgProf.json.data.profile.verification_method, undefined);
        strict_1.default.equal(selfCgProf.json.data.profile.verification_status, undefined);
        strict_1.default.equal(selfCgProf.json.data.profile.is_verified, undefined);
        strict_1.default.equal(selfCgProf.json.data.profile.max_patients, 2);
        const otherCgBlocked = await reqJson(baseUrl, 'GET', `/profiles/caregiver/${cgMain.id}`, cgOther.token);
        strict_1.default.equal(otherCgBlocked.status, 403);
        const outsiderFamBlocked = await reqJson(baseUrl, 'GET', `/profiles/caregiver/${cgMain.id}`, famOutsider.token);
        strict_1.default.equal(outsiderFamBlocked.status, 403);
        const selfPatProf = await reqJson(baseUrl, 'GET', `/profiles/caregiver/${cgMain.id}`, patSelf.token);
        strict_1.default.equal(selfPatProf.status, 200);
        strict_1.default.equal(selfPatProf.json.data.profile.verification_notes, undefined);
        strict_1.default.equal(selfPatProf.json.data.profile.max_patients, undefined);
        strict_1.default.equal(selfPatProf.json.data.profile.rating, undefined);
        strict_1.default.equal(selfPatProf.json.data.profile.qualification_source, 'SELF_REPORTED');
        console.log('  ✓ [PASS] 2. /profiles/caregiver/:id authorization & public-field allowlist verified');
        // 3. Discovery returns canonical normalized role & never exposes verification_notes
        const discRes = await reqJson(baseUrl, 'GET', '/care/discovery/caregivers?role=NURSE_CLINICAL&availability=DAY_SHIFT', patSelf.token);
        strict_1.default.equal(discRes.status, 200);
        const foundCg = discRes.json.data.caregivers.find((c) => c.caregiverId === cgMain.id);
        strict_1.default.ok(foundCg, 'Caregiver found via canonical NURSE_CLINICAL & DAY_SHIFT filters');
        strict_1.default.equal(foundCg.qualificationSource, 'SELF_REPORTED');
        strict_1.default.equal(foundCg.verificationStatus, undefined);
        strict_1.default.equal(foundCg.verification_notes, undefined);
        console.log('  ✓ [PASS] 3. Discovery canonical filters and sanitized public fields verified');
        // 4. upsertFamilyProfile rejects invalid input (422) and throws real PG errors instead of returning null
        const badFam = await reqJson(baseUrl, 'PUT', '/profiles/family', famOwner.token, {
            relation_label: 'X'.repeat(80),
        });
        strict_1.default.equal(badFam.status, 422);
        await strict_1.default.rejects(() => usersSvc.upsertFamilyProfile('00000000-0000-4000-8000-999999999999', { relation_label: 'Daughter' }));
        console.log('  ✓ [PASS] 4. PUT /profiles/family validation & real error propagation verified');
        // 5. Capacity double-counting fix + daysOfWeek 0..6
        const badDaysReq = await reqJson(baseUrl, 'POST', '/care-requests', patSelf.token, {
            patientId: patSelf.id,
            caregiverId: cgMain.id,
            scheduleType: 'RECURRING',
            requestedShifts: ['DAY_SHIFT'],
            daysOfWeek: [7],
            startDate: '2026-12-10',
            requestedCapabilities: ['medication_prompts'],
            proposedRateType: 'HOURLY',
            proposedRateInr: 450,
        });
        strict_1.default.equal(badDaysReq.status, 422);
        // Insert a legacy ACCEPTED care_request for already-assigned patAssisted (should NOT double count against max_patients=2)
        await config_1.default.query(`INSERT INTO care_requests (
         patient_id, requester_id, caregiver_id, status, schedule_type, requested_shifts,
         days_of_week, start_date, requested_capabilities, proposed_rate_type, proposed_rate_inr
       ) VALUES (
         $1, $2, $3, 'ACCEPTED', 'FLEXIBLE', ARRAY['DAY_SHIFT'], NULL, '2026-12-01',
         ARRAY['medication_prompts'], 'HOURLY', 450
       )`, [patAssisted.id, famOwner.id, cgMain.id]);
        const newReq = await reqJson(baseUrl, 'POST', '/care-requests', patSelf.token, {
            patientId: patSelf.id,
            caregiverId: cgMain.id,
            scheduleType: 'RECURRING',
            requestedShifts: ['DAY_SHIFT'],
            daysOfWeek: [0, 1, 5],
            startDate: '2026-12-10',
            requestedCapabilities: ['medication_prompts'],
            proposedRateType: 'HOURLY',
            proposedRateInr: 450,
        });
        strict_1.default.equal(newReq.status, 201);
        const acceptNew = await reqJson(baseUrl, 'POST', `/care-requests/${newReq.json.data.request.id}/accept`, cgMain.token, {});
        strict_1.default.equal(acceptNew.status, 200, 'With max_patients=2, 1 assigned + 1 ACCEPTED for same patient must only count as 1 slot');
        console.log('  ✓ [PASS] 5. Capacity double-counting fixed & daysOfWeek restricted to 0..6');
        // 6. Obsolete clinical endpoints return 410 & preserve historical records; cognitive_assessments scrubbed from family-digest
        const assessInsert = await config_1.default.query(`INSERT INTO care_assessments (patient_id, caregiver_id, version, status, is_latest, mobility, tech_comfort)
       VALUES ($1, $2, 1, 'COMPLETED', TRUE, 'INDEPENDENT', 'MODERATE') RETURNING id`, [patAssisted.id, cgMain.id]);
        const assessId = assessInsert.rows[0].id;
        await config_1.default.query(`INSERT INTO care_plans (patient_id, assessment_id, care_goals, monitoring_requirements)
       VALUES ($1, $2, 'Preserved historical goal', 'Standard daily checks')`, [patAssisted.id, assessId]);
        await config_1.default.query(`INSERT INTO cognitive_assessments (patient_id, period_start, period_end, memory_score)
       VALUES ($1, '2026-11-01', '2026-11-07', 24.5)`, [patAssisted.id]);
        strict_1.default.equal((await reqJson(baseUrl, 'GET', `/assessments/patient/${patAssisted.id}`, cgMain.token)).status, 410);
        strict_1.default.equal((await reqJson(baseUrl, 'POST', `/assessments/patient/${patAssisted.id}`, cgMain.token, {})).status, 410);
        strict_1.default.equal((await reqJson(baseUrl, 'GET', `/assessments/patient/${patAssisted.id}/history`, cgMain.token)).status, 410);
        strict_1.default.equal((await reqJson(baseUrl, 'GET', `/assessments/${assessId}`, cgMain.token)).status, 410);
        strict_1.default.equal((await reqJson(baseUrl, 'GET', `/care-plans/patient/${patAssisted.id}`, cgMain.token)).status, 410);
        const digest = await reqJson(baseUrl, 'GET', `/reports/family-digest/patient/${patAssisted.id}`, famOwner.token);
        strict_1.default.equal(digest.status, 200);
        strict_1.default.equal(digest.json.data.digest.latest_assessment, null);
        // Historical records remain intact in DB
        const histCount = await config_1.default.query('SELECT COUNT(*)::int AS c FROM care_assessments WHERE id = $1', [assessId]);
        strict_1.default.equal(histCount.rows[0].c, 1);
        console.log('  ✓ [PASS] 6. Clinical endpoints return 410 & historical DB records preserved');
        // 7. Payment endpoints remain disabled (503 / 410) & records preserved
        strict_1.default.equal((await reqJson(baseUrl, 'GET', '/payments/subscriptions/my', famOwner.token)).status, 503);
        strict_1.default.equal((await reqJson(baseUrl, 'POST', '/payments/subscriptions', famOwner.token, { patient_user_id: patAssisted.id, tier: 'BASIC' })).status, 503);
        strict_1.default.equal((await reqJson(baseUrl, 'GET', '/payments/caregiver/my-earnings', cgMain.token)).status, 503);
        strict_1.default.equal((await reqJson(baseUrl, 'PATCH', `/payments/caregiver/payments/${node_crypto_1.default.randomUUID()}/complete`, famOwner.token, {})).status, 503);
        strict_1.default.equal((await reqJson(baseUrl, 'GET', '/payments/caregivers/discover', patSelf.token)).status, 410);
        console.log('  ✓ [PASS] 7. Payment endpoints disabled (503 / 410)');
        console.log('\n✅ CG-00 LIVE POSTGRESQL VERIFICATION SUITE PASSED: 7 / 7 GROUPS');
    }
    finally {
        if (createdCircleIds.length > 0) {
            await config_1.default.query('DELETE FROM patient_assignments WHERE relationship_id IN (SELECT id FROM caregiver_relationships WHERE circle_id = ANY($1::uuid[]))', [createdCircleIds]);
            await config_1.default.query('DELETE FROM caregiver_relationships WHERE circle_id = ANY($1::uuid[])', [createdCircleIds]);
            await config_1.default.query('DELETE FROM care_circle_members WHERE circle_id = ANY($1::uuid[])', [createdCircleIds]);
            await config_1.default.query('DELETE FROM patient_circle_associations WHERE circle_id = ANY($1::uuid[])', [createdCircleIds]);
            await config_1.default.query('DELETE FROM care_circles WHERE id = ANY($1::uuid[])', [createdCircleIds]);
        }
        if (createdUserIds.length > 0) {
            await config_1.default.query('DELETE FROM care_requests WHERE caregiver_id = ANY($1::uuid[]) OR patient_id = ANY($1::uuid[])', [createdUserIds]);
            await config_1.default.query('DELETE FROM care_plans WHERE patient_id = ANY($1::uuid[])', [createdUserIds]);
            await config_1.default.query('DELETE FROM care_assessments WHERE patient_id = ANY($1::uuid[]) OR caregiver_id = ANY($1::uuid[])', [createdUserIds]);
            await config_1.default.query('DELETE FROM cognitive_assessments WHERE patient_id = ANY($1::uuid[])', [createdUserIds]);
            await config_1.default.query('DELETE FROM caregiver_profiles WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
            await config_1.default.query('DELETE FROM patient_profiles WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
            await config_1.default.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
        }
        server_1.io.close();
        server.close();
        await config_1.default.end();
    }
}
main().catch((err) => {
    console.error('❌ CG-00 SUITE FAILED:', err);
    process.exit(1);
});
//# sourceMappingURL=test_cg00_marketplace_foundation.js.map