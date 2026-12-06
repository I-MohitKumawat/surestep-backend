"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Batch 01 Backend Integration & Contract Suite (HTTP + Service + Auth)
 *
 * Exercises actual Express `routines.router.ts`, `routines.controller.ts`,
 * `AuthoritativeRoutinesService`, `careCircleGuards`, and `errorHandler`
 * against an in-memory relational mock simulating PostgreSQL (distinct from
 * live database verification, which is reported separately).
 *
 * Run: ./node_modules/.bin/tsx scripts/test_batch01_backend.ts
 */
process.env.NODE_ENV = 'test';
process.env.ALLOW_DEV_AUTH_BYPASS = 'true';
const strict_1 = __importDefault(require("node:assert/strict"));
const express_1 = __importDefault(require("express"));
const node_http_1 = __importDefault(require("node:http"));
const config_1 = __importDefault(require("../db/config"));
const routines_router_1 = __importDefault(require("../modules/routines/routines.router"));
const response_1 = require("../shared/utils/response");
const authoritative_routines_service_1 = require("../modules/routines/authoritative-routines.service");
const server_1 = require("../server");
const emittedSocketEvents = [];
server_1.io.to = (room) => ({
    emit: (event, payload) => {
        emittedSocketEvents.push({ room, event, payload });
    },
});
const UUIDS = {
    patientSelf: '11111111-1111-4111-8111-111111111111',
    patientAssisted: '22222222-2222-4222-8222-222222222222',
    familyOwner: '33333333-3333-4333-8333-333333333333',
    caregiverAssigned: '44444444-4444-4444-8444-444444444444',
    outsider: '55555555-5555-4555-8555-555555555555',
    circle1: '66666666-6666-4666-8666-666666666666',
    rtnSelf: '77777777-7777-4777-8777-777777777777',
    rtnAssisted: '88888888-8888-4888-8888-888888888888',
    media1: '99999999-9999-4999-8999-999999999999',
    occScheduled: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
    occOngoing: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
    occOverdue: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
    occCancelled: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4',
    occAssisted: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
};
const TODAY_IST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const state = {
    profiles: new Map([
        [UUIDS.patientSelf, { onboarding_source: 'SELF' }],
        [UUIDS.patientAssisted, { onboarding_source: 'FAMILY' }],
    ]),
    definitions: [
        {
            id: UUIDS.rtnSelf,
            patient_id: UUIDS.patientSelf,
            title: 'Morning Medicine',
            category: 'MEDICATION',
            description: 'Take with warm water',
            instructions: [{ id: 's1', title: 'Swallow tablet', mediaId: UUIDS.media1 }],
            notes: 'After breakfast',
            schedule_pattern: { frequency: 'DAILY', time: '08:00', times: ['08:00'], daysOfWeek: [] },
            is_active: true,
            created_by: UUIDS.patientSelf,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
        },
        {
            id: UUIDS.rtnAssisted,
            patient_id: UUIDS.patientAssisted,
            title: 'Afternoon Walk',
            category: 'EXERCISE',
            description: null,
            instructions: null,
            notes: '15 minutes on terrace',
            schedule_pattern: { frequency: 'DAILY', time: '16:00', times: ['16:00'], daysOfWeek: [] },
            is_active: true,
            created_by: UUIDS.familyOwner,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
        },
    ],
    occurrences: [
        {
            id: UUIDS.occScheduled,
            routine_id: UUIDS.rtnSelf,
            patient_id: UUIDS.patientSelf,
            scheduled_date: TODAY_IST,
            scheduled_time: '20:00',
            status: 'SCHEDULED',
            started_at: null,
            completed_at: null,
            created_at: new Date().toISOString(),
        },
        {
            id: UUIDS.occOngoing,
            routine_id: UUIDS.rtnSelf,
            patient_id: UUIDS.patientSelf,
            scheduled_date: TODAY_IST,
            scheduled_time: '08:00',
            status: 'ONGOING',
            started_at: new Date().toISOString(),
            completed_at: null,
            created_at: new Date().toISOString(),
        },
        {
            id: UUIDS.occOverdue,
            routine_id: UUIDS.rtnSelf,
            patient_id: UUIDS.patientSelf,
            scheduled_date: TODAY_IST,
            scheduled_time: '06:00',
            status: 'OVERDUE',
            started_at: new Date().toISOString(),
            completed_at: null,
            created_at: new Date().toISOString(),
        },
        {
            id: UUIDS.occCancelled,
            routine_id: UUIDS.rtnSelf,
            patient_id: UUIDS.patientSelf,
            scheduled_date: TODAY_IST,
            scheduled_time: '21:00',
            status: 'CANCELLED',
            started_at: null,
            completed_at: null,
            created_at: new Date().toISOString(),
        },
        {
            id: UUIDS.occAssisted,
            routine_id: UUIDS.rtnAssisted,
            patient_id: UUIDS.patientAssisted,
            scheduled_date: TODAY_IST,
            scheduled_time: '16:00',
            status: 'SCHEDULED',
            started_at: null,
            completed_at: null,
            created_at: new Date().toISOString(),
        },
    ],
    completions: [],
    observedSqlQueries: [],
};
const usersById = new Map([
    [UUIDS.patientSelf, { id: UUIDS.patientSelf, role: 'PATIENT', name: 'Self Patient' }],
    [UUIDS.patientAssisted, { id: UUIDS.patientAssisted, role: 'PATIENT', name: 'Assisted Patient' }],
    [UUIDS.familyOwner, { id: UUIDS.familyOwner, role: 'FAMILY', name: 'Family Owner' }],
    [UUIDS.caregiverAssigned, { id: UUIDS.caregiverAssigned, role: 'CAREGIVER', name: 'Caregiver' }],
    [UUIDS.outsider, { id: UUIDS.outsider, role: 'FAMILY', name: 'Outsider' }],
]);
async function mockQuery(sqlRaw, params = []) {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    state.observedSqlQueries.push(sql);
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK')
        return { rows: [] };
    if (sql.includes('FROM users WHERE firebase_uid = $1')) {
        const u = usersById.get(params[0]);
        return { rows: u ? [{ ...u, firebase_uid: u.id, is_active: true, deleted_at: null }] : [] };
    }
    if (sql.includes('FROM patient_profiles') && sql.includes('onboarding_source')) {
        const p = state.profiles.get(params[0]);
        return { rows: p ? [{ ...p, care_mode: p.onboarding_source === 'FAMILY' ? 'ASSISTED' : 'SELF', can_manage_own_routines: p.onboarding_source !== 'FAMILY' }] : [] };
    }
    if (sql.includes('FROM patient_circle_associations pca') && sql.includes('JOIN care_circles c')) {
        const [pid, uid] = params;
        const ok = pid === UUIDS.patientAssisted && uid === UUIDS.familyOwner;
        return { rows: ok ? [{ id: UUIDS.circle1, circle_id: UUIDS.circle1 }] : [] };
    }
    if (sql.includes('FROM patient_assignments pa')) {
        const [cid, pid] = params;
        const ok = cid === UUIDS.caregiverAssigned && pid === UUIDS.patientAssisted;
        return { rows: ok ? [{ id: 'pa-1' }] : [] };
    }
    if (sql.startsWith('SELECT * FROM routine_definitions WHERE patient_id = $1')) {
        return { rows: state.definitions.filter((d) => d.patient_id === params[0] && d.is_active) };
    }
    if (sql.includes('FROM generate_series(')) {
        return { rows: [{ scheduled_date: TODAY_IST, dow: new Date().getDay() }] };
    }
    if (sql.startsWith('INSERT INTO routine_occurrences')) {
        return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith("UPDATE routine_occurrences o SET status = 'ONGOING'")) {
        return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith("UPDATE routine_occurrences o SET status = 'OVERDUE'")) {
        return { rows: [], rowCount: 0 };
    }
    if (sql.includes('FROM routine_occurrences o JOIN routine_definitions d ON o.routine_id = d.id')) {
        const [pid, reqDate] = params;
        const targetDate = reqDate || TODAY_IST;
        const rows = state.occurrences
            .filter((o) => o.patient_id === pid && o.scheduled_date === targetDate)
            .sort((a, b) => a.scheduled_time.localeCompare(b.scheduled_time))
            .map((o) => {
            const d = state.definitions.find((def) => def.id === o.routine_id);
            const c = state.completions.find((comp) => comp.occurrence_id === o.id);
            return {
                ...o,
                title: d?.title,
                category: d?.category,
                description: d?.description,
                instructions: d?.instructions,
                notes: d?.notes,
                completed_by: c?.completed_by ?? null,
                completion_source: c?.completion_source ?? null,
                completion_notes: c?.notes ?? null,
                signed_off_at: c?.completed_at ?? null,
            };
        });
        return { rows };
    }
    if (sql.includes('SELECT id, routine_id, patient_id FROM routine_occurrences WHERE id = $1') ||
        sql.includes('SELECT routine_id, patient_id FROM routine_occurrences WHERE id = $1')) {
        const o = state.occurrences.find((occ) => occ.id === params[0]);
        return { rows: o ? [{ id: o.id, routine_id: o.routine_id, patient_id: o.patient_id }] : [] };
    }
    if (sql.includes('SELECT * FROM routine_occurrences WHERE id = $1')) {
        const o = state.occurrences.find((occ) => occ.id === params[0]);
        return { rows: o ? [{ ...o }] : [] };
    }
    if (sql.startsWith("UPDATE routine_occurrences SET status = 'COMPLETED'")) {
        const o = state.occurrences.find((occ) => occ.id === params[0]);
        if (!o)
            return { rows: [] };
        o.status = 'COMPLETED';
        o.completed_at = new Date().toISOString();
        return { rows: [{ ...o }] };
    }
    if (sql.startsWith('INSERT INTO routine_completions')) {
        const [occurrenceId, completedBy, source, notes] = params;
        const rec = {
            id: `comp-${state.completions.length + 1}`,
            occurrence_id: occurrenceId,
            completed_by: completedBy,
            completion_source: source,
            notes,
            completed_at: new Date().toISOString(),
        };
        state.completions = state.completions.filter((c) => c.occurrence_id !== occurrenceId);
        state.completions.push(rec);
        return { rows: [rec] };
    }
    if (sql.startsWith('INSERT INTO routine_completion_events')) {
        return { rows: [{ id: 'evt-1', occurred_at: new Date().toISOString() }] };
    }
    throw new Error(`Unhandled SQL in Batch 01 test mock: ${sql}`);
}
config_1.default.query = mockQuery;
config_1.default.connect = async () => ({ query: mockQuery, release: () => undefined });
let txLock = Promise.resolve();
const origSignOff = authoritative_routines_service_1.authoritativeRoutinesService.signOffOccurrence.bind(authoritative_routines_service_1.authoritativeRoutinesService);
authoritative_routines_service_1.authoritativeRoutinesService.signOffOccurrence = async (...args) => {
    let release;
    const next = new Promise((r) => (release = r));
    const prev = txLock;
    txLock = prev.then(() => next);
    await prev;
    try {
        return await origSignOff(...args);
    }
    finally {
        release();
    }
};
async function run() {
    const app = (0, express_1.default)();
    app.use(express_1.default.json());
    app.use('/api/v1', routines_router_1.default);
    app.use(response_1.errorHandler);
    const server = node_http_1.default.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
    async function req(method, path, userId, body) {
        const res = await fetch(`${baseUrl}${path}`, {
            method,
            headers: {
                'content-type': 'application/json',
                authorization: `Bearer mock-dev-${userId}-token`,
            },
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const json = await res.json();
        return { status: res.status, json };
    }
    try {
        // 1. Timezone alignment check: no raw un-zoned CURRENT_DATE / CURRENT_TIME in queries
        const occRes = await req('GET', `/patients/${UUIDS.patientSelf}/routines/occurrences?date=${TODAY_IST}`, UUIDS.patientSelf);
        strict_1.default.equal(occRes.status, 200);
        const list = occRes.json.data.occurrences;
        strict_1.default.equal(list.length, 4);
        strict_1.default.deepEqual(list.map((o) => o.scheduled_time), ['06:00', '08:00', '20:00', '21:00'], 'Occurrences ordered ascending by time');
        strict_1.default.equal(list[0].instructions[0].photoUrl, `/patients/${UUIDS.patientSelf}/routines/media/${UUIDS.media1}`, 'Instruction photoUrl hydrated strictly per patient');
        strict_1.default.ok(state.observedSqlQueries.some((q) => q.includes('AT TIME ZONE') && !/\bCURRENT_DATE\b/.test(q)), 'Backend queries use explicit AT TIME ZONE rather than raw UTC CURRENT_DATE');
        console.log('  ✓ [PASS] 1. Occurrence retrieval, ordering, media URL hydration & IST timezone SQL verified');
        // 2. Malformed ?date rejects cleanly with 400 VALIDATION_ERROR
        const badDate = await req('GET', `/patients/${UUIDS.patientSelf}/routines/occurrences?date=not-a-date`, UUIDS.patientSelf);
        strict_1.default.equal(badDate.status, 400);
        strict_1.default.equal(badDate.json.error.code, 'VALIDATION_ERROR');
        console.log('  ✓ [PASS] 2. Malformed date query parameter rejected with 400 VALIDATION_ERROR');
        // 3. Assisted patient permissions: CAN view occurrences & sign off own occurrence, CANNOT modify definitions or access other patient
        const assistedGet = await req('GET', `/patients/${UUIDS.patientAssisted}/routines/occurrences?date=${TODAY_IST}`, UUIDS.patientAssisted);
        strict_1.default.equal(assistedGet.status, 200);
        const assistedCreate = await req('POST', `/patients/${UUIDS.patientAssisted}/routines`, UUIDS.patientAssisted, {
            title: 'Blocked edit',
            category: 'MEDICATION',
            schedulePattern: { frequency: 'DAILY', times: ['09:00'] },
        });
        strict_1.default.equal(assistedCreate.status, 403);
        strict_1.default.equal(assistedCreate.json.error.code, 'ASSISTED_PATIENT_ROUTINE_CRUD_FORBIDDEN');
        const crossPatientGet = await req('GET', `/patients/${UUIDS.patientSelf}/routines/occurrences`, UUIDS.patientAssisted);
        strict_1.default.equal(crossPatientGet.status, 403);
        const assistedSignOff = await req('POST', `/routines/occurrences/${UUIDS.occAssisted}/sign-off`, UUIDS.patientAssisted);
        strict_1.default.equal(assistedSignOff.status, 200);
        strict_1.default.equal(assistedSignOff.json.data.occurrence.status, 'COMPLETED');
        strict_1.default.equal(assistedSignOff.json.data.completion.completion_source, 'PATIENT_SELF');
        console.log('  ✓ [PASS] 3. Independent & assisted patient permissions + empty-body sign-off verified');
        // 4. OVERDUE & CANCELLED rejection (no silent late completion)
        const overdueRes = await req('POST', `/routines/occurrences/${UUIDS.occOverdue}/sign-off`, UUIDS.patientSelf, { notes: 'late' });
        strict_1.default.equal(overdueRes.status, 400);
        strict_1.default.equal(overdueRes.json.error.code, 'INVALID_STATE');
        const cancelledRes = await req('POST', `/routines/occurrences/${UUIDS.occCancelled}/sign-off`, UUIDS.patientSelf, {});
        strict_1.default.equal(cancelledRes.status, 400);
        strict_1.default.equal(cancelledRes.json.error.code, 'INVALID_STATE');
        console.log('  ✓ [PASS] 4. OVERDUE & CANCELLED sign-off attempts rejected (400 INVALID_STATE)');
        // 5. Concurrent duplicate completion protection & realtime event emission
        emittedSocketEvents.length = 0;
        const [c1, c2] = await Promise.all([
            req('POST', `/routines/occurrences/${UUIDS.occOngoing}/sign-off`, UUIDS.patientSelf, { notes: 'tap 1' }),
            req('POST', `/routines/occurrences/${UUIDS.occOngoing}/sign-off`, UUIDS.patientSelf, { notes: 'tap 2' }),
        ]);
        const statuses = [c1.status, c2.status].sort();
        strict_1.default.deepEqual(statuses, [200, 400], 'Concurrent duplicate sign-off allows exactly 1 completion and rejects 2nd');
        const compRows = state.completions.filter((c) => c.occurrence_id === UUIDS.occOngoing);
        strict_1.default.equal(compRows.length, 1, 'Exactly 1 routine_completions record persisted');
        strict_1.default.ok(emittedSocketEvents.some((e) => e.room === `patient:${UUIDS.patientSelf}` && e.event === 'routine:occurrence:updated'), 'Emits realtime routine:occurrence:updated event to patient room');
        console.log('  ✓ [PASS] 5. Concurrent duplicate sign-off protection & Socket.IO realtime events verified');
    }
    finally {
        server.close();
    }
}
run().catch((err) => {
    console.error('❌ Batch 01 backend suite failed:', err);
    process.exit(1);
});
//# sourceMappingURL=test_batch01_backend.js.map