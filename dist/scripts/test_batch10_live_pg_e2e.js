"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * BATCH 10 — LIVE POSTGRESQL FULL WORKFLOW, SECURITY, SAFETY & CONCURRENCY SUITE
 *
 * SAFETY GUARD: Refuses to run unless DATABASE_URL points strictly to a local
 * test database (host in localhost/127.0.0.1 and dbname ending in _test).
 */
const strict_1 = __importDefault(require("node:assert/strict"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_fs_1 = __importDefault(require("node:fs"));
const socket_io_client_1 = require("socket.io-client");
// Enforce isolated local test DB safety BEFORE importing pool/server
const rawDbUrl = process.env.DATABASE_URL || '';
if (!rawDbUrl) {
    console.error('❌ Refusing to run: DATABASE_URL must be explicitly set to local test DB.');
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
const migrator_1 = require("../db/migrator");
const server_1 = require("../server");
const notification_service_1 = require("../modules/notifications/notification.service");
// Mock Firebase Admin token verification & deleteUser for deterministic live-DB HTTP/Socket testing
const tokenDirectory = new Map();
const deletedFirebaseUids = [];
firebase_1.adminAuth.verifyIdToken = async (token) => {
    const claim = tokenDirectory.get(token);
    if (!claim) {
        const err = new Error('Invalid Firebase ID token');
        err.code = 'auth/argument-error';
        throw err;
    }
    return claim;
};
firebase_1.adminAuth.deleteUser = async (uid) => {
    deletedFirebaseUids.push(uid);
};
async function reqJson(base, method, urlPath, token, body) {
    const headers = {};
    if (token)
        headers.Authorization = `Bearer ${token}`;
    if (body !== undefined)
        headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${urlPath}`, {
        method,
        headers,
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
    return { status: res.status, json, headers: res.headers };
}
async function waitForSocketEvent(socket, event, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            socket.off(event, onEvent);
            reject(new Error(`Timed out waiting for socket event "${event}"`));
        }, timeoutMs);
        const onEvent = (payload) => {
            clearTimeout(timer);
            socket.off(event, onEvent);
            resolve(payload);
        };
        socket.on(event, onEvent);
    });
}
async function resetTestTables() {
    const truncatePath = require.resolve('../db/truncate_all.sql');
    const sql = node_fs_1.default.readFileSync(truncatePath, 'utf-8');
    await config_1.default.query(sql);
}
async function main() {
    console.log('======================================================================');
    console.log('BATCH 10 — LIVE POSTGRESQL INTEGRATION, SECURITY & WORKFLOW VERIFICATION');
    console.log(`Target DB: ${parsedDbUrl.hostname}:${parsedDbUrl.port}/${dbName}`);
    console.log('======================================================================\n');
    // ── 1. Migrations 001..031, idempotency, real constraints, tx rollback & concurrency
    const mig1 = await (0, migrator_1.runMigrations)();
    const mig2 = await (0, migrator_1.runMigrations)();
    strict_1.default.equal(mig2.applied.length, 0, 'Migrations 001..031 must be idempotent on re-run');
    const migCount = await config_1.default.query(`SELECT COUNT(*)::int AS c FROM schema_migrations`);
    strict_1.default.ok(migCount.rows[0].c >= 31, `Expected >= 31 migrations applied, found ${migCount.rows[0].c}`);
    await resetTestTables();
    // Transaction & ROLLBACK check
    const rollbackPhone = '+919000009999';
    const txClient = await config_1.default.connect();
    try {
        await txClient.query('BEGIN');
        await txClient.query(`INSERT INTO users (firebase_uid, phone, name, role, onboarding_complete)
       VALUES ('fb-rollback', $1, 'Rollback User', 'PATIENT', TRUE)`, [rollbackPhone]);
        await txClient.query('ROLLBACK');
    }
    finally {
        txClient.release();
    }
    const afterRollback = await config_1.default.query('SELECT id FROM users WHERE phone = $1', [rollbackPhone]);
    strict_1.default.equal(afterRollback.rows.length, 0, 'Rolled-back insert must not persist');
    // Constraint enforcement (CHECK + UNIQUE + FK)
    await strict_1.default.rejects(config_1.default.query(`INSERT INTO activity_attempts (patient_id, activity_type, duration_seconds, completed)
       VALUES ($1, 'CLINICAL_MMSE', 30, TRUE)`, [node_crypto_1.default.randomUUID()]), /chk_activity_type|violates check constraint/i);
    console.log('  ✓ [PASS] 1. Migrations (001..031) idempotent, real SQL constraints & ROLLBACK verified');
    const server = server_1.httpServer.listen(0);
    const address = server.address();
    const rootBase = `http://127.0.0.1:${address.port}`;
    const apiBase = `${rootBase}/api/v1`;
    try {
        // ── 2. Auth provisioning security, phone spoofing & unknown roles
        const tokPatientIndep = 'fb-tok-patient-indep';
        const tokFamOwner = 'fb-tok-fam-owner';
        const tokFamDelegate = 'fb-tok-fam-delegate';
        const tokCgCreator = 'fb-tok-cg-creator';
        const tokCgAssigned = 'fb-tok-cg-assigned';
        const tokCgUnassigned = 'fb-tok-cg-unassigned';
        const tokOutsider = 'fb-tok-outsider';
        tokenDirectory.set(tokPatientIndep, { uid: 'uid-pat-indep', phone_number: '+919111111111' });
        tokenDirectory.set(tokFamOwner, { uid: 'uid-fam-owner', phone_number: '+919222222222' });
        tokenDirectory.set(tokFamDelegate, { uid: 'uid-fam-del', phone_number: '+919333333333' });
        tokenDirectory.set(tokCgCreator, { uid: 'uid-cg-creator', phone_number: '+919444444444' });
        tokenDirectory.set(tokCgAssigned, { uid: 'uid-cg-assigned', phone_number: '+919444444445' });
        tokenDirectory.set(tokCgUnassigned, { uid: 'uid-cg-unassigned', phone_number: '+919555555555' });
        tokenDirectory.set(tokOutsider, { uid: 'uid-outsider', phone_number: '+919666666666' });
        // Spoofed phone rejected 403
        const spoofRes = await reqJson(apiBase, 'POST', '/auth/provision', tokPatientIndep, {
            name: 'Indep Patient',
            role: 'PATIENT',
            phone: '+919222222222',
        });
        strict_1.default.equal(spoofRes.status, 403);
        // Invalid role rejected (422 Zod validation error)
        const badRoleRes = await reqJson(apiBase, 'POST', '/auth/provision', tokPatientIndep, {
            name: 'Indep Patient',
            role: 'DOCTOR',
            phone: '+919111111111',
        });
        strict_1.default.equal(badRoleRes.status, 422);
        // Provision all actors
        const pIndep = (await reqJson(apiBase, 'POST', '/auth/provision', tokPatientIndep, {
            name: 'Asha Independent',
            role: 'PATIENT',
            phone: '+919111111111',
        })).json.data.user;
        const fOwner = (await reqJson(apiBase, 'POST', '/auth/provision', tokFamOwner, {
            name: 'Rohan Owner',
            role: 'FAMILY',
            phone: '+919222222222',
        })).json.data.user;
        const fDelegate = (await reqJson(apiBase, 'POST', '/auth/provision', tokFamDelegate, {
            name: 'Meera Member',
            role: 'FAMILY',
            phone: '+919333333333',
        })).json.data.user;
        const cgCreator = (await reqJson(apiBase, 'POST', '/auth/provision', tokCgCreator, {
            name: 'Drishti Caregiver',
            role: 'CAREGIVER',
            phone: '+919444444444',
        })).json.data.user;
        const cgAssigned = (await reqJson(apiBase, 'POST', '/auth/provision', tokCgAssigned, {
            name: 'Assigned Caregiver',
            role: 'CAREGIVER',
            phone: '+919444444445',
        })).json.data.user;
        const cgUnassigned = (await reqJson(apiBase, 'POST', '/auth/provision', tokCgUnassigned, {
            name: 'Unassigned Caregiver',
            role: 'CAREGIVER',
            phone: '+919555555555',
        })).json.data.user;
        const outsider = (await reqJson(apiBase, 'POST', '/auth/provision', tokOutsider, {
            name: 'Outsider User',
            role: 'FAMILY',
            phone: '+919666666666',
        })).json.data.user;
        // Complete profiles (matching real onboarding payloads)
        strict_1.default.equal((await reqJson(apiBase, 'PUT', '/users/patient', tokPatientIndep, {
            name: 'Asha Independent',
            city: 'Bengaluru',
            living_arrangement: 'WITH_FAMILY',
            severity_level: 'MODERATE',
            emergency_contact_name: 'Vikram',
            emergency_contact_phone: '+919888888888',
            emergency_contact_relation: 'Son',
            takes_medication: false,
        })).status, 200);
        strict_1.default.equal((await reqJson(apiBase, 'PUT', '/users/family', tokFamOwner, { name: 'Rohan Owner', city: 'Bengaluru', relation_label: 'Son' })).status, 200);
        strict_1.default.equal((await reqJson(apiBase, 'PUT', '/users/family', tokFamDelegate, { name: 'Meera Member', city: 'Bengaluru', relation_label: 'Daughter' })).status, 200);
        strict_1.default.equal((await reqJson(apiBase, 'PUT', '/users/caregiver', tokCgCreator, { name: 'Drishti Caregiver', city: 'Bengaluru', years_of_experience: 4, has_dementia_training: true })).status, 200);
        strict_1.default.equal((await reqJson(apiBase, 'PUT', '/users/caregiver', tokCgAssigned, { name: 'Assigned Caregiver', city: 'Bengaluru', years_of_experience: 3, has_dementia_training: true })).status, 200);
        strict_1.default.equal((await reqJson(apiBase, 'PUT', '/users/caregiver', tokCgUnassigned, { name: 'Unassigned Caregiver', city: 'Bengaluru', years_of_experience: 2 })).status, 200);
        // Mock-dev rejected in production mode
        const prevNodeEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        strict_1.default.equal((await reqJson(apiBase, 'GET', '/users/me', 'mock-dev-patient-token')).status, 401);
        strict_1.default.equal((await reqJson(rootBase, 'GET', '/health/db')).status, 404);
        strict_1.default.equal((await reqJson(rootBase, 'GET', '/health/migrations')).status, 404);
        process.env.NODE_ENV = prevNodeEnv;
        const mePatient = await reqJson(apiBase, 'GET', '/users/me', tokPatientIndep);
        strict_1.default.equal(mePatient.status, 200);
        strict_1.default.equal(mePatient.json.data.careContext.profiles.patientCareMode, 'SELF');
        strict_1.default.equal(mePatient.json.data.careContext.profiles.profileSubmitted, true);
        console.log('  ✓ [PASS] 2. Provisioning security, profileSubmitted & production guards verified');
        // ── 3. Independent patient routines, voluntary activities, SOS honest failure & Circle join with retained capabilities
        const createRoutine = await reqJson(apiBase, 'POST', `/patients/${pIndep.id}/routines`, tokPatientIndep, {
            title: 'Morning Walk',
            category: 'EXERCISE',
            schedulePattern: { frequency: 'DAILY', times: ['08:00'] },
        });
        strict_1.default.equal(createRoutine.status, 201);
        const occRes = await reqJson(apiBase, 'GET', `/patients/${pIndep.id}/routines/occurrences`, tokPatientIndep);
        strict_1.default.equal(occRes.status, 200);
        strict_1.default.ok(occRes.json.data.occurrences.length >= 1);
        const occId = occRes.json.data.occurrences[0].id;
        // Concurrent completion clicks on same occurrence: deterministic idempotent completion
        const [comp1, comp2] = await Promise.all([
            reqJson(apiBase, 'POST', `/routines/occurrences/${occId}/sign-off`, tokPatientIndep, { status: 'COMPLETED' }),
            reqJson(apiBase, 'POST', `/routines/occurrences/${occId}/sign-off`, tokPatientIndep, { status: 'COMPLETED' }),
        ]);
        strict_1.default.deepEqual([comp1.status, comp2.status].sort((a, b) => a - b), [200, 400]);
        const compRows = await config_1.default.query('SELECT id FROM routine_completions WHERE occurrence_id = $1', [occId]);
        strict_1.default.equal(compRows.rows.length, 1, 'Concurrent completion must produce 1 completion row');
        // Voluntary activity idempotency & no clinical/incident leakage
        const clientSessionId = node_crypto_1.default.randomUUID();
        const [act1, act2] = await Promise.all([
            reqJson(apiBase, 'POST', `/patients/${pIndep.id}/activities`, tokPatientIndep, {
                activity_type: 'PHOTO_MATCH',
                variant: 'FAMILY_FACES',
                duration_seconds: 45,
                completed: true,
                client_session_id: clientSessionId,
            }),
            reqJson(apiBase, 'POST', `/patients/${pIndep.id}/activities`, tokPatientIndep, {
                activity_type: 'PHOTO_MATCH',
                variant: 'FAMILY_FACES',
                duration_seconds: 45,
                completed: true,
                client_session_id: clientSessionId,
            }),
        ]);
        strict_1.default.deepEqual([act1.status, act2.status].sort((a, b) => a - b), [200, 201]);
        const attRows = await config_1.default.query('SELECT id FROM activity_attempts WHERE patient_id = $1', [pIndep.id]);
        strict_1.default.equal(attRows.rows.length, 1, 'Idempotent activity client_session_id must prevent duplicate rows');
        // Independent patient SOS without circle -> 400 NO_ACTIVE_CIRCLE
        const sosNoCircle = await reqJson(apiBase, 'POST', `/alerts/sos/patient/${pIndep.id}`, tokPatientIndep);
        strict_1.default.equal(sosNoCircle.status, 400);
        strict_1.default.equal(sosNoCircle.json?.error?.code, 'NO_ACTIVE_CIRCLE');
        // Patient cannot create/own a Care Circle -> 403 PATIENT_CANNOT_CREATE_CIRCLE
        const patCircleAttempt = await reqJson(apiBase, 'POST', '/care-circles', tokPatientIndep, { name: 'Forbidden Patient Circle' });
        strict_1.default.equal(patCircleAttempt.status, 403);
        // Family-created Care Circle + invitation + Patient join with retained capability choices
        const famCircleRes = await reqJson(apiBase, 'POST', '/care-circles', tokFamOwner, { name: 'Asha Family Circle' });
        strict_1.default.equal(famCircleRes.status, 201);
        const famCircleId = famCircleRes.json.data.id;
        // Caregiver-created Care Circle check
        const cgCircleRes = await reqJson(apiBase, 'POST', '/care-circles', tokCgCreator, { name: 'Caregiver Circle' });
        strict_1.default.equal(cgCircleRes.status, 201);
        const invPatRes = await reqJson(apiBase, 'POST', `/care-circles/${famCircleId}/invitations`, tokFamOwner, {});
        strict_1.default.equal(invPatRes.status, 201);
        const invPatCode = invPatRes.json.data.invitation.code;
        // Lookup + Patient joins choosing to retain routine mgmt but NOT caregiver discovery
        const patJoinReq = (await reqJson(apiBase, 'POST', `/care-circles/invitations/${invPatCode}/join`, tokPatientIndep, {
            can_manage_own_routines: true,
            can_find_caregivers: false,
        })).json.data;
        strict_1.default.equal((await reqJson(apiBase, 'POST', `/care-circles/${famCircleId}/join-requests/${patJoinReq.id}/review`, tokFamOwner, { decision: 'ACCEPTED' })).status, 200);
        // With only Owner opted-out of SOS alerts and 0 other members/caregivers: SOS records alert but reports emergency_notified === false
        strict_1.default.equal((await reqJson(apiBase, 'PUT', '/alerts/settings', tokFamOwner, { critical_alert_pref: 'NONE' })).status, 200);
        const undeliveredSos = await reqJson(apiBase, 'POST', `/alerts/sos/patient/${pIndep.id}`, tokPatientIndep);
        strict_1.default.equal(undeliveredSos.status, 200);
        strict_1.default.equal(undeliveredSos.json.data.delivery.external_recipient_count, 0);
        strict_1.default.equal(undeliveredSos.json.data.delivery.emergency_notified, false);
        strict_1.default.equal((await reqJson(apiBase, 'POST', `/alerts/${undeliveredSos.json.data.alert.id}/resolve`, tokFamOwner, {})).status, 200);
        // Restore owner alerts & invite/approve delegate member
        strict_1.default.equal((await reqJson(apiBase, 'PUT', '/alerts/settings', tokFamOwner, { critical_alert_pref: 'ALL' })).status, 200);
        const invDelRes = await reqJson(apiBase, 'POST', `/care-circles/${famCircleId}/invitations`, tokFamOwner, {});
        strict_1.default.equal(invDelRes.status, 201);
        const delJoinReq = (await reqJson(apiBase, 'POST', `/care-circles/invitations/${invDelRes.json.data.invitation.code}/join`, tokFamDelegate, {})).json.data;
        strict_1.default.equal((await reqJson(apiBase, 'POST', `/care-circles/${famCircleId}/join-requests/${delJoinReq.id}/review`, tokFamOwner, { decision: 'ACCEPTED' })).status, 200);
        const meAssisted = await reqJson(apiBase, 'GET', '/users/me', tokPatientIndep);
        strict_1.default.equal(meAssisted.json.data.careContext.profiles.patientCareMode, 'ASSISTED');
        strict_1.default.equal(meAssisted.json.data.careContext.profiles.canManageOwnRoutines, true);
        strict_1.default.equal(meAssisted.json.data.careContext.profiles.canFindCaregivers, false);
        // Patient retains ability to edit own routine because can_manage_own_routines === true
        const editOwnRoutine = await reqJson(apiBase, 'PATCH', `/patients/${pIndep.id}/routines/${createRoutine.json.data.routine.id}`, tokPatientIndep, {
            title: 'Morning Stretch & Walk',
            schedulePattern: { frequency: 'DAILY', times: ['08:30'] },
        });
        strict_1.default.equal(editOwnRoutine.status, 200);
        console.log('  ✓ [PASS] 3. Live DB routines, concurrent completions, solo SOS honesty & Circle capability retention verified');
        // ── 4. Delegation, Caregiver Assignment, Private Memories & Media Retrieval, Socket.IO real-time & revocation
        // Connect real Socket.IO clients for fDelegate and outsider
        const delSocket = (0, socket_io_client_1.io)(rootBase, {
            auth: { token: tokFamDelegate },
            transports: ['websocket'],
            reconnection: false,
        });
        const outSocket = (0, socket_io_client_1.io)(rootBase, {
            auth: { token: tokOutsider },
            transports: ['websocket'],
            reconnection: false,
        });
        await Promise.all([waitForSocketEvent(delSocket, 'connect'), waitForSocketEvent(outSocket, 'connect')]);
        // Outsider cannot join patient room
        const unauthJoinPromise = waitForSocketEvent(outSocket, 'error:unauthorized');
        outSocket.emit('join:patient', pIndep.id);
        await unauthJoinPromise;
        // Fetch delegate member id
        const membersRes = await reqJson(apiBase, 'GET', `/care-circles/${famCircleId}/members`, tokFamOwner);
        const membersList = membersRes.json.data?.members ?? membersRes.json.data ?? [];
        const delMember = membersList.find((m) => m.user_id === fDelegate.id);
        strict_1.default.ok(delMember);
        // Grant & verify 'Manage Patient Memories' -> upload private BYTEA photo memory -> retrieve -> revoke
        strict_1.default.equal((await reqJson(apiBase, 'POST', `/care-circles/${famCircleId}/members/${delMember.id}/permissions`, tokFamOwner, {
            permissionName: 'Manage Patient Memories',
        })).status, 201);
        // Upload real PNG binary memory media
        const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
        const form = new FormData();
        form.append('file', new Blob([pngBytes], { type: 'image/png' }), 'family.png');
        form.append('media_type', 'PHOTO');
        const upRes = await fetch(`${apiBase}/patients/${pIndep.id}/memories/media`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${tokFamDelegate}` },
            body: form,
        });
        strict_1.default.equal(upRes.status, 201);
        const upJson = await upRes.json();
        const mediaPath = upJson.data.mediaKey ?? upJson.data.media_url;
        strict_1.default.ok(mediaPath && mediaPath.includes(`/patients/${pIndep.id}/memories/media/`));
        const memCreate = await reqJson(apiBase, 'POST', `/patients/${pIndep.id}/memories`, tokFamDelegate, {
            title: 'Garden Picnic',
            media_type: 'PHOTO',
            media_key: mediaPath,
            associated_person_id: fOwner.id,
        });
        strict_1.default.equal(memCreate.status, 201);
        // Authorized media fetch succeeds; outsider & unassigned caregiver get 403
        const authFetch = await fetch(`${apiBase}${mediaPath}`, { headers: { Authorization: `Bearer ${tokPatientIndep}` } });
        strict_1.default.equal(authFetch.status, 200);
        strict_1.default.equal(Buffer.from(await authFetch.arrayBuffer()).length, pngBytes.length);
        const outMediaFetch = await fetch(`${apiBase}${mediaPath}`, { headers: { Authorization: `Bearer ${tokOutsider}` } });
        strict_1.default.equal(outMediaFetch.status, 403);
        const unCgMediaFetch = await fetch(`${apiBase}${mediaPath}`, { headers: { Authorization: `Bearer ${tokCgUnassigned}` } });
        strict_1.default.equal(unCgMediaFetch.status, 403);
        // Connect caregiver via Circle invitation + patient assignment (cgCreator owns its own circle so single-circle constraint holds)
        const invCgRes = await reqJson(apiBase, 'POST', `/care-circles/${famCircleId}/invitations`, tokFamOwner, {});
        strict_1.default.equal(invCgRes.status, 201);
        const cgJoin = (await reqJson(apiBase, 'POST', `/care-circles/invitations/${invCgRes.json.data.invitation.code}/join`, tokCgAssigned, {})).json.data;
        strict_1.default.equal((await reqJson(apiBase, 'POST', `/care-circles/${famCircleId}/join-requests/${cgJoin.id}/review`, tokFamOwner, { decision: 'ACCEPTED' })).status, 200);
        const estRelRes = await reqJson(apiBase, 'POST', `/care-circles/${famCircleId}/caregivers`, tokFamOwner, {
            caregiverId: cgAssigned.id,
        });
        strict_1.default.equal(estRelRes.status, 201);
        const cgRel = estRelRes.json.data;
        strict_1.default.ok(cgRel?.id);
        strict_1.default.equal((await reqJson(apiBase, 'POST', `/care-circles/${famCircleId}/caregivers/${cgRel.id}/assignments`, tokFamOwner, {
            patientId: pIndep.id,
        })).status, 201);
        // Assigned caregiver can fetch patient activity & media
        const cgMediaFetch = await fetch(`${apiBase}${mediaPath}`, { headers: { Authorization: `Bearer ${tokCgAssigned}` } });
        strict_1.default.equal(cgMediaFetch.status, 200);
        console.log('  ✓ [PASS] 4. Permissions, caregiver assignment, BYTEA memory media & Socket room isolation verified');
        // ── 5. Safety Corrections, Location Consent (Patient + Family/Caregiver), Incident Resolution != SAFE, Alerts & Activity Feed
        // Family & Caregiver explicit location consent required
        const unconsentedFamPing = await reqJson(apiBase, 'POST', '/location/ping', tokFamOwner, {
            lat: 12.97, lng: 77.59, recorded_at: new Date().toISOString(),
        });
        strict_1.default.equal(unconsentedFamPing.status, 200);
        strict_1.default.equal(unconsentedFamPing.json.data.skipped, true);
        strict_1.default.equal(unconsentedFamPing.json.data.reason, 'EXPLICIT_CONSENT_REQUIRED');
        const ulCheck = await config_1.default.query('SELECT user_id FROM user_locations WHERE user_id = $1', [fOwner.id]);
        strict_1.default.equal(ulCheck.rows.length, 0, 'Unconsented family location must never write user_locations');
        const consentedCgPing = await reqJson(apiBase, 'POST', '/location/ping', tokCgAssigned, {
            lat: 12.97, lng: 77.59, recorded_at: new Date().toISOString(), consent_granted: true,
        });
        strict_1.default.equal(consentedCgPing.status, 201);
        // Create Safe Zone & post fresh outside-zone telemetry -> creates ZONE_BREACH alert
        const szRes = await reqJson(apiBase, 'POST', `/care-circles/${famCircleId}/safe-zones`, tokFamOwner, {
            name: 'Home Garden',
            centerLat: 12.9716,
            centerLng: 77.5946,
            radiusMeters: 150,
            monitoredPatientIds: [pIndep.id],
        });
        strict_1.default.equal(szRes.status, 201);
        const pingObs = await reqJson(apiBase, 'POST', '/location/ping', tokPatientIndep, {
            lat: 12.9716,
            lng: 77.5946,
            accuracy_m: 10,
            recorded_at: new Date(Date.now() - 2000).toISOString(),
        });
        strict_1.default.equal(pingObs.status, 201);
        await new Promise((r) => setTimeout(r, 150));
        const breachObs = await reqJson(apiBase, 'POST', `/location/patient/${pIndep.id}/observations`, tokPatientIndep, {
            lat: 13.02,
            lng: 77.65,
            accuracyMeters: 10,
            recordedAt: new Date().toISOString(),
        });
        strict_1.default.equal(breachObs.status, 201);
        strict_1.default.equal(breachObs.json.data.breachAlertGenerated, true);
        // Trigger SOS with active Care Circle external recipients -> emergency_notified === true
        const famSos = await reqJson(apiBase, 'POST', `/alerts/sos/patient/${pIndep.id}`, tokPatientIndep);
        strict_1.default.equal(famSos.status, 200);
        strict_1.default.equal(famSos.json.data.delivery.emergency_notified, true);
        const famSosAlertId = famSos.json.data.alert.id;
        // Caregiver responds (cannot resolve -> 403)
        strict_1.default.equal((await reqJson(apiBase, 'POST', `/alerts/${famSosAlertId}/respond`, tokCgAssigned, { notes: 'Heading there' })).status, 200);
        strict_1.default.equal((await reqJson(apiBase, 'POST', `/alerts/${famSosAlertId}/resolve`, tokCgAssigned, {})).status, 403);
        // Now simulate stale location before Owner resolves ALL open alerts
        await config_1.default.query(`UPDATE location_pings SET recorded_at = NOW() - INTERVAL '35 minutes' WHERE patient_id = $1`, [pIndep.id]);
        await config_1.default.query(`UPDATE patient_states SET last_ping_at = NOW() - INTERVAL '35 minutes' WHERE patient_id = $1`, [pIndep.id]);
        const breachAlertId = breachObs.json.data.triggeredAlerts[0].id;
        strict_1.default.equal((await reqJson(apiBase, 'POST', `/alerts/${breachAlertId}/resolve`, tokFamOwner, { notes: 'Closed breach' })).status, 200);
        const resolveLast = await reqJson(apiBase, 'POST', `/alerts/${famSosAlertId}/resolve`, tokFamOwner, { notes: 'Closed SOS' });
        strict_1.default.equal(resolveLast.status, 200);
        // CRITICAL CHECK: Resolving last open alert with stale location MUST NOT establish safety_state === 'SAFE'!
        strict_1.default.equal(resolveLast.json.data.patient_safety_observation.incident_status, 'NONE');
        strict_1.default.equal(resolveLast.json.data.patient_safety_observation.safety_verified, false);
        strict_1.default.notEqual(resolveLast.json.data.patient_safety_observation.safety_state, 'SAFE');
        strict_1.default.equal(resolveLast.json.data.patient_safety_observation.safety_observation_status, 'STALE_LOCATION');
        const stateAfterResolve = await reqJson(apiBase, 'GET', `/awareness/patient/${pIndep.id}/state`, tokFamOwner);
        strict_1.default.equal(stateAfterResolve.status, 200);
        strict_1.default.equal(stateAfterResolve.json.data.state.safety_verified, false);
        strict_1.default.notEqual(stateAfterResolve.json.data.state.safety_state, 'SAFE');
        // Toggle patient location sharing OFF -> coordinates stripped everywhere
        await reqJson(apiBase, 'PATCH', '/users/patient/capabilities', tokPatientIndep, { location_sharing_enabled: false });
        const awarenessDisabled = await reqJson(apiBase, 'GET', `/awareness/patient/${pIndep.id}/state`, tokFamOwner);
        strict_1.default.equal(awarenessDisabled.json.data.state.location_sharing_enabled, false);
        strict_1.default.equal(awarenessDisabled.json.data.state.location_freshness, 'DISABLED');
        strict_1.default.equal(awarenessDisabled.json.data.state.last_known_lat, null);
        strict_1.default.equal(awarenessDisabled.json.data.state.last_known_lng, null);
        strict_1.default.equal(awarenessDisabled.json.data.state.safety_verified, false);
        // Notifications history, unread count, digest sweep, and Activity multi-page pagination
        const digestRes = await (0, notification_service_1.runDigestSweep)('DAILY');
        strict_1.default.ok(digestRes.sentCount >= 1);
        const actPage1 = await reqJson(apiBase, 'GET', '/activity?limit=2', tokFamOwner);
        strict_1.default.equal(actPage1.status, 200);
        strict_1.default.equal(actPage1.json.data.activities.length, 2);
        strict_1.default.equal(actPage1.json.data.has_more, true);
        const actPage2 = await reqJson(apiBase, 'GET', `/activity?limit=2&cursor=${encodeURIComponent(actPage1.json.data.next_cursor)}`, tokFamOwner);
        strict_1.default.equal(actPage2.status, 200);
        strict_1.default.ok(actPage2.json.data.activities.length >= 1);
        strict_1.default.notEqual(actPage1.json.data.activities[0].id, actPage2.json.data.activities[0].id);
        // Disabled unsafe legacy routes return 503 / 410 cleanly
        strict_1.default.equal((await reqJson(apiBase, 'PATCH', `/payments/caregiver/payments/${node_crypto_1.default.randomUUID()}/complete`, tokFamOwner, {})).status, 503);
        strict_1.default.equal((await reqJson(apiBase, 'POST', '/payments/subscriptions', tokFamOwner, { patient_user_id: pIndep.id, tier: 'PRO' })).status, 503);
        strict_1.default.equal((await reqJson(apiBase, 'GET', `/reports/clinical-export/patient/${pIndep.id}`, tokFamOwner)).status, 410);
        strict_1.default.equal((await reqJson(apiBase, 'GET', `/cognition/assessments/patient/${pIndep.id}`, tokFamOwner)).status, 410);
        // ── 6. Immediate revocation across HTTP API, Media, Notifications, Socket.IO & Account Deletion
        strict_1.default.equal((await reqJson(apiBase, 'DELETE', `/care-circles/${famCircleId}/members/${delMember.id}`, tokFamOwner)).status, 200);
        // Removed member immediately blocked from media, activity & notifications redacted
        strict_1.default.equal((await fetch(`${apiBase}${mediaPath}`, { headers: { Authorization: `Bearer ${tokFamDelegate}` } })).status, 403);
        strict_1.default.equal((await reqJson(apiBase, 'GET', `/activity?patientId=${pIndep.id}`, tokFamDelegate)).status, 403);
        const delHist = await reqJson(apiBase, 'GET', '/alerts/history?limit=10', tokFamDelegate);
        strict_1.default.equal(delHist.status, 200);
        strict_1.default.ok(delHist.json.data.notifications.some((n) => n.content_access_allowed === false && n.payload?.redacted === true));
        // Owner cannot delete account while owning active Circle -> 400
        strict_1.default.equal((await reqJson(apiBase, 'DELETE', '/users/me', tokFamOwner)).status, 400);
        // Removed delegate deletes own account cleanly despite having historical safety/alert/memory actions
        const delAccountRes = await reqJson(apiBase, 'DELETE', '/users/me', tokFamDelegate);
        strict_1.default.equal(delAccountRes.status, 200);
        strict_1.default.ok(deletedFirebaseUids.includes('uid-fam-del'));
        // Deleted patient with historical routines/alerts/memories/activities also deletes cleanly (tombstone preserves FK records)
        const delPatientRes = await reqJson(apiBase, 'DELETE', '/users/me', tokPatientIndep);
        strict_1.default.equal(delPatientRes.status, 200);
        const preservedMem = await config_1.default.query('SELECT id FROM memories WHERE patient_id = $1', [pIndep.id]);
        strict_1.default.equal(preservedMem.rows.length, 1, 'FK-protected historical records preserved after patient tombstone deletion');
        delSocket.disconnect();
        outSocket.disconnect();
        console.log('  ✓ [PASS] 5 & 6. Safety state honesty, consent, /activity pagination, disabled routes, revocation & account deletion verified');
        console.log('\n======================================================================');
        console.log('BATCH 10 LIVE POSTGRESQL E2E SUITE PASSED: ALL SUITES GREEN');
        console.log('======================================================================');
    }
    finally {
        await new Promise((resolve) => server_1.io.close(() => resolve()));
        server.close();
        await config_1.default.end();
    }
}
main().catch((err) => {
    console.error('❌ BATCH 10 LIVE PG SUITE FAILED:', err);
    process.exit(1);
});
//# sourceMappingURL=test_batch10_live_pg_e2e.js.map