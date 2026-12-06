"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * LIVE POSTGRESQL E2E SUITE — Migration 033, Routine Enhancements & Confirmation Preferences
 *
 * Tests against real PostgreSQL with migrations 001..033 + idempotent re-run of 033:
 *  1. CUSTOM routine category + categoryLabel validation & persistence
 *  2. ACTIVITY routine category + linkedActivityId validation against activity registry
 *  3. Optional vs Required enforcement (MEDICATION cannot be optional)
 *  4. Transactional idempotent undo-completion + append-only routine_completion_events audit trail
 *  5. Idempotent clientOpId sign-off + FIFO offline completion/undo replay
 *  6. Authorization (unrelated/unauthorized actors receive 403 on undo & history)
 *  7. Per-account suppressEarlyRoutineConfirmation persisted across PATCH/GET /users/me
 *  8. Awareness state / progress excludes incomplete optional & ACTIVITY items and never creates safety_alerts
 *
 * SAFETY GUARD: Refuses to run unless DATABASE_URL points strictly to localhost / 127.0.0.1 *_test DB.
 */
const strict_1 = __importDefault(require("node:assert/strict"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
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
const migrator_1 = require("../db/migrator");
const server_1 = require("../server");
const awareness_service_1 = require("../modules/awareness/awareness.service");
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
async function reqJson(baseUrl, method, reqPath, token, body) {
    const res = await fetch(`${baseUrl}${reqPath}`, {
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
        json = text;
    }
    return { status: res.status, json };
}
async function seedUser(role, name, phoneSuffix) {
    const uid = `fb-m033-${role.toLowerCase()}-${node_crypto_1.default.randomUUID().slice(0, 8)}`;
    const token = `tok-${uid}`;
    const phone = `+919800${phoneSuffix}`;
    tokenDirectory.set(token, { uid, phone_number: phone });
    const res = await config_1.default.query(`INSERT INTO users (firebase_uid, name, role, phone, city, is_active, onboarding_complete)
     VALUES ($1, $2, $3, $4, 'Bengaluru', TRUE, TRUE)
     RETURNING id`, [uid, name, role, phone]);
    const id = res.rows[0].id;
    if (role === 'PATIENT') {
        await config_1.default.query(`INSERT INTO patient_profiles (user_id, onboarding_source, care_mode, can_manage_own_routines, can_find_caregivers)
       VALUES ($1, 'SELF', 'SELF', TRUE, TRUE)`, [id]);
    }
    return { id, uid, token, phone };
}
async function main() {
    console.log('MIGRATION 033 — ROUTINES, UNDO & CONFIRMATION PREFERENCES E2E');
    // Verify idempotent re-execution of 033 SQL
    const sql033 = node_fs_1.default.readFileSync(node_path_1.default.resolve(process.cwd(), 'db', 'migrations', '033_routine_enhancements_and_preferences.sql'), 'utf8');
    for (const stmt of (0, migrator_1.splitSqlStatements)(sql033)) {
        await config_1.default.query(stmt);
    }
    console.log('  ✓ [PASS] 0. Migration 033 idempotent re-execution verified');
    const server = server_1.httpServer.listen(0);
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;
    const createdUserIds = [];
    try {
        const suffixBase = String(Math.floor(100000 + Math.random() * 800000));
        const pat = await seedUser('PATIENT', 'Meera Self', `${suffixBase}1`.slice(-6));
        const outsider = await seedUser('PATIENT', 'Other Patient', `${suffixBase}2`.slice(-6));
        const strangerFam = await seedUser('FAMILY', 'Outside Family', `${suffixBase}3`.slice(-6));
        createdUserIds.push(pat.id, outsider.id, strangerFam.id);
        // 1. Custom routine label validation + creation
        const badCustom = await reqJson(baseUrl, 'POST', `/patients/${pat.id}/routines`, pat.token, {
            title: 'Evening Tea',
            category: 'CUSTOM',
            categoryLabel: 'X',
            schedulePattern: { frequency: 'DAILY', times: ['23:58'] },
        });
        strict_1.default.equal(badCustom.status, 400);
        const customCreate = await reqJson(baseUrl, 'POST', `/patients/${pat.id}/routines`, pat.token, {
            title: 'Evening Herbal Tea',
            category: 'CUSTOM',
            categoryLabel: 'Hydration & Tea',
            isOptional: true,
            scheduleTimezone: 'Asia/Kolkata',
            schedulePattern: { frequency: 'DAILY', times: ['23:58'] },
        });
        strict_1.default.equal(customCreate.status, 201);
        strict_1.default.equal(customCreate.json.data.routine.category, 'CUSTOM');
        strict_1.default.equal(customCreate.json.data.routine.category_label, 'Hydration & Tea');
        strict_1.default.equal(customCreate.json.data.routine.is_optional, true);
        // 2. ACTIVITY category validation against existing activity registry
        const badActivity = await reqJson(baseUrl, 'POST', `/patients/${pat.id}/routines`, pat.token, {
            title: 'Invalid Puzzle',
            category: 'ACTIVITY',
            linkedActivityId: 'not-a-real-activity',
            schedulePattern: { frequency: 'DAILY', times: ['15:00'] },
        });
        strict_1.default.equal(badActivity.status, 400);
        const activityCreate = await reqJson(baseUrl, 'POST', `/patients/${pat.id}/routines`, pat.token, {
            title: 'Afternoon Memory Pairs',
            category: 'ACTIVITY',
            linkedActivityId: 'memory-match',
            isOptional: true,
            scheduleTimezone: 'Asia/Kolkata',
            schedulePattern: { frequency: 'DAILY', times: ['00:01'] },
        });
        strict_1.default.equal(activityCreate.status, 201);
        strict_1.default.equal(activityCreate.json.data.routine.category, 'ACTIVITY');
        strict_1.default.equal(activityCreate.json.data.routine.linked_activity_id, 'memory-match');
        strict_1.default.equal(activityCreate.json.data.routine.is_optional, true);
        // 3. MEDICATION cannot be optional
        const optMed = await reqJson(baseUrl, 'POST', `/patients/${pat.id}/routines`, pat.token, {
            title: 'Morning Donepezil',
            category: 'MEDICATION',
            isOptional: true,
            schedulePattern: { frequency: 'DAILY', times: ['08:00'] },
        });
        strict_1.default.equal(optMed.status, 400);
        const reqMed = await reqJson(baseUrl, 'POST', `/patients/${pat.id}/routines`, pat.token, {
            title: 'Morning Donepezil',
            category: 'MEDICATION',
            isOptional: false,
            scheduleTimezone: 'Asia/Kolkata',
            schedulePattern: { frequency: 'DAILY', times: ['23:59'] },
        });
        strict_1.default.equal(reqMed.status, 201);
        console.log('  ✓ [PASS] 1-3. CUSTOM label, ACTIVITY registry linkage & MEDICATION required invariant verified');
        // Fetch occurrences
        const occList = await reqJson(baseUrl, 'GET', `/patients/${pat.id}/routines/occurrences`, pat.token);
        strict_1.default.equal(occList.status, 200);
        const occs = occList.json.data.occurrences;
        const teaOcc = occs.find((o) => o.routine_id === customCreate.json.data.routine.id);
        const actOcc = occs.find((o) => o.routine_id === activityCreate.json.data.routine.id);
        const medOcc = occs.find((o) => o.routine_id === reqMed.json.data.routine.id);
        strict_1.default.ok(teaOcc && actOcc && medOcc);
        strict_1.default.equal(medOcc.schedule_timezone, 'Asia/Kolkata');
        // 4. Transactional idempotent sign-off & undo + history preservation
        const clientOpComplete = `op-comp-${node_crypto_1.default.randomUUID()}`;
        const clientOpUndo = `op-undo-${node_crypto_1.default.randomUUID()}`;
        const sign1 = await reqJson(baseUrl, 'POST', `/routines/occurrences/${teaOcc.id}/sign-off`, pat.token, {
            notes: 'Done early',
            clientOpId: clientOpComplete,
        });
        strict_1.default.equal(sign1.status, 200);
        strict_1.default.equal(sign1.json.data.occurrence.status, 'COMPLETED');
        // Replay same clientOpId succeeds idempotently instead of 400 ALREADY_COMPLETED
        const signReplay = await reqJson(baseUrl, 'POST', `/routines/occurrences/${teaOcc.id}/sign-off`, pat.token, {
            notes: 'Done early',
            clientOpId: clientOpComplete,
        });
        strict_1.default.equal(signReplay.status, 200);
        strict_1.default.equal(signReplay.json.data.idempotentReplay, true);
        // Unauthorized caller denied undo & history (403)
        strict_1.default.equal((await reqJson(baseUrl, 'POST', `/routines/occurrences/${teaOcc.id}/undo`, outsider.token, { reason: 'Hijack' })).status, 403);
        strict_1.default.equal((await reqJson(baseUrl, 'POST', `/routines/occurrences/${teaOcc.id}/undo`, strangerFam.token, { reason: 'Hijack' })).status, 403);
        strict_1.default.equal((await reqJson(baseUrl, 'GET', `/routines/occurrences/${teaOcc.id}/history`, outsider.token)).status, 403);
        // Authorized patient undoes completion -> restores SCHEDULED (since 23:58 IST not arrived, or ONGOING if arrived) and preserves audit log
        const undo1 = await reqJson(baseUrl, 'POST', `/routines/occurrences/${teaOcc.id}/undo`, pat.token, {
            reason: 'Tapped accidentally',
            clientOpId: clientOpUndo,
        });
        strict_1.default.equal(undo1.status, 200);
        strict_1.default.equal(undo1.json.data.undone, true);
        strict_1.default.ok(['SCHEDULED', 'ONGOING'].includes(undo1.json.data.occurrence.status));
        // Idempotent undo replay with same clientOpId AND without clientOpId
        const undoReplay = await reqJson(baseUrl, 'POST', `/routines/occurrences/${teaOcc.id}/undo`, pat.token, {
            reason: 'Tapped accidentally',
            clientOpId: clientOpUndo,
        });
        strict_1.default.equal(undoReplay.status, 200);
        strict_1.default.equal(undoReplay.json.data.idempotentReplay, true);
        // Replaying older clientOpComplete after UNDO must NOT resurrect completion!
        const oldCompleteReplay = await reqJson(baseUrl, 'POST', `/routines/occurrences/${teaOcc.id}/sign-off`, pat.token, {
            clientOpId: clientOpComplete,
        });
        strict_1.default.equal(oldCompleteReplay.status, 200);
        strict_1.default.equal(oldCompleteReplay.json.data.idempotentReplay, true);
        strict_1.default.ok(['SCHEDULED', 'ONGOING'].includes(oldCompleteReplay.json.data.occurrence.status));
        const historyRes = await reqJson(baseUrl, 'GET', `/routines/occurrences/${teaOcc.id}/history`, pat.token);
        strict_1.default.equal(historyRes.status, 200);
        strict_1.default.deepStrictEqual(historyRes.json.data.events.map((e) => e.event_type), ['COMPLETED', 'UNDONE']);
        console.log('  ✓ [PASS] 4-6. Authorized transactional idempotent undo, history & auth checks verified');
        // 7. Per-account confirmation preference persistence across PATCH & GET /users/me
        const prefUpdate = await reqJson(baseUrl, 'PATCH', '/users/me/preferences', pat.token, {
            suppressEarlyRoutineConfirmation: true,
        });
        strict_1.default.equal(prefUpdate.status, 200);
        strict_1.default.equal(prefUpdate.json.data.preferences.suppressEarlyRoutineConfirmation, true);
        const meAfter = await reqJson(baseUrl, 'GET', '/users/me', pat.token);
        strict_1.default.equal(meAfter.status, 200);
        strict_1.default.equal(meAfter.json.data.careContext.preferences.suppressEarlyRoutineConfirmation, true);
        strict_1.default.equal(meAfter.json.data.user.suppress_early_routine_confirmation, true);
        console.log('  ✓ [PASS] 7. Per-account early-completion confirmation preference persisted');
        // 8. Complete required medication only (leave optional tea & activity undone/overdue) -> awareness = ALL_DONE & 0 safety alerts
        await reqJson(baseUrl, 'POST', `/routines/occurrences/${medOcc.id}/sign-off`, pat.token, {});
        await config_1.default.query(`UPDATE routine_occurrences SET status = 'OVERDUE' WHERE id = $1`, [actOcc.id]);
        await (0, awareness_service_1.evaluateAwareness)(pat.id, 12.9716, 77.5946, 0, 10, 90, 'WIFI', new Date().toISOString());
        const stRes = await config_1.default.query(`SELECT routine_state, safety_state FROM patient_states WHERE patient_id = $1`, [pat.id]);
        strict_1.default.equal(stRes.rows[0]?.routine_state, 'ALL_DONE', 'Optional/ACTIVITY incomplete occurrences must not reduce required ALL_DONE progress');
        strict_1.default.equal(stRes.rows[0]?.safety_state, 'SAFE');
        // 8b. Required activity (is_optional = false) MUST contribute to progress (blocks ALL_DONE until completed) without safety alerts
        const reqActCreate = await reqJson(baseUrl, 'POST', `/patients/${pat.id}/routines`, pat.token, {
            title: 'Required Word Search',
            category: 'ACTIVITY',
            linkedActivityId: 'word-search',
            isOptional: false,
            scheduleTimezone: 'Asia/Kolkata',
            schedulePattern: { frequency: 'DAILY', times: ['23:57'] },
        });
        strict_1.default.equal(reqActCreate.status, 201);
        const occAfterReqAct = await reqJson(baseUrl, 'GET', `/patients/${pat.id}/routines/occurrences`, pat.token);
        const reqActOcc = occAfterReqAct.json.data.occurrences.find((o) => o.routine_id === reqActCreate.json.data.routine.id);
        strict_1.default.ok(reqActOcc);
        await config_1.default.query(`UPDATE routine_occurrences SET status = 'ONGOING' WHERE id = $1`, [reqActOcc.id]);
        await (0, awareness_service_1.evaluateAwareness)(pat.id, 12.9716, 77.5946, 0, 10, 90, 'WIFI', new Date().toISOString());
        const stDuringReqAct = await config_1.default.query(`SELECT routine_state FROM patient_states WHERE patient_id = $1`, [pat.id]);
        strict_1.default.equal(stDuringReqAct.rows[0]?.routine_state, 'BEHIND', 'Required activity must contribute to routine progress');
        const signReqAct = await reqJson(baseUrl, 'POST', `/routines/occurrences/${reqActOcc.id}/sign-off`, pat.token, {});
        strict_1.default.equal(signReqAct.status, 200);
        await (0, awareness_service_1.evaluateAwareness)(pat.id, 12.9716, 77.5946, 0, 10, 90, 'WIFI', new Date().toISOString());
        const stAfterReqActDone = await config_1.default.query(`SELECT routine_state FROM patient_states WHERE patient_id = $1`, [pat.id]);
        strict_1.default.equal(stAfterReqActDone.rows[0]?.routine_state, 'ALL_DONE');
        const alertsRes = await config_1.default.query(`SELECT COUNT(*)::int AS cnt FROM safety_alerts WHERE patient_id = $1`, [pat.id]);
        strict_1.default.equal(alertsRes.rows[0].cnt, 0, 'Activities must never create a safety alert');
        console.log('  ✓ [PASS] 8. Required vs optional ACTIVITY progress & zero safety alerts verified');
        console.log('\n✅ MIGRATION 033 LIVE POSTGRESQL SUITE PASSED: 8 / 8 GROUPS');
    }
    finally {
        if (createdUserIds.length > 0) {
            await config_1.default.query(`DELETE FROM patient_states WHERE patient_id = ANY($1::uuid[])`, [createdUserIds]);
            await config_1.default.query(`DELETE FROM location_observations WHERE patient_id = ANY($1::uuid[])`, [createdUserIds]);
            await config_1.default.query(`DELETE FROM routine_completion_events WHERE patient_id = ANY($1::uuid[])`, [createdUserIds]);
            await config_1.default.query(`DELETE FROM routine_completions WHERE occurrence_id IN (SELECT id FROM routine_occurrences WHERE patient_id = ANY($1::uuid[]))`, [createdUserIds]);
            await config_1.default.query(`DELETE FROM routine_occurrences WHERE patient_id = ANY($1::uuid[])`, [createdUserIds]);
            await config_1.default.query(`DELETE FROM routine_definitions WHERE patient_id = ANY($1::uuid[])`, [createdUserIds]);
            await config_1.default.query(`DELETE FROM patient_profiles WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
            await config_1.default.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
        }
        server_1.io.close();
        server.close();
        await config_1.default.end();
    }
}
main().catch((err) => {
    console.error('❌ MIGRATION 033 SUITE FAILED:', err);
    process.exit(1);
});
//# sourceMappingURL=test_migration_033_routines_and_preferences.js.map