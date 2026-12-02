"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Batch 03 Backend Verification Suite: Voluntary Activities, Idempotency,
 * Canonical Types/Variants, Authorization & Voluntary Isolation.
 *
 * Exercises real Express `memoriesRouter` + `relationshipsRouter` + `authenticate` +
 * `careCircleGuards` + `AuthoritativeMemoriesService` + `ROUTINE_CATEGORIES` over real
 * localhost HTTP against an in-memory relational mock simulating Migrations 019 & 030
 * (explicitly mocked DB — distinct from live PostgreSQL verification).
 *
 * Run: ./node_modules/.bin/tsx scripts/test_batch03_activities.ts
 */
process.env.NODE_ENV = 'test';
process.env.ALLOW_DEV_AUTH_BYPASS = 'true';
const strict_1 = __importDefault(require("node:assert/strict"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const express_1 = __importDefault(require("express"));
const node_http_1 = __importDefault(require("node:http"));
const config_1 = __importDefault(require("../db/config"));
const memories_router_1 = __importDefault(require("../modules/memories/memories.router"));
const relationships_router_1 = __importDefault(require("../modules/relationships/relationships.router"));
const authoritative_routines_service_1 = require("../modules/routines/authoritative-routines.service");
const response_1 = require("../shared/utils/response");
const UUIDS = {
    patientSelf: '11111111-1111-4111-8111-111111111111',
    patientAssisted: '22222222-2222-4222-8222-222222222222',
    familyOwner: '33333333-3333-4333-8333-333333333333',
    caregiverActive: '44444444-4444-4444-8444-444444444444',
    caregiverRevoked: '55555555-5555-4555-8555-555555555555',
    outsider: '66666666-6666-4666-8666-666666666666',
    circleAssisted: '77777777-7777-4777-8777-777777777777',
    relActive: '88888888-8888-4888-8888-888888888881',
    relRevoked: '88888888-8888-4888-8888-888888888882',
    historicAttemptId: '99999999-9999-4999-8999-999999999991',
    privateMediaId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
};
let seqTick = 0;
const store = {
    users: new Map([
        [UUIDS.patientSelf, { id: UUIDS.patientSelf, role: 'PATIENT', name: 'Self Patient', phone: '+911111111111', photo_url: null, is_active: true, deleted_at: null }],
        [UUIDS.patientAssisted, { id: UUIDS.patientAssisted, role: 'PATIENT', name: 'Assisted Patient', phone: '+912222222222', photo_url: null, is_active: true, deleted_at: null }],
        [UUIDS.familyOwner, { id: UUIDS.familyOwner, role: 'FAMILY', name: 'Meera (Daughter)', phone: '+913333333333', photo_url: 'https://cdn.example.com/meera.jpg', is_active: true, deleted_at: null }],
        [UUIDS.caregiverActive, { id: UUIDS.caregiverActive, role: 'CAREGIVER', name: 'Anita (Nurse)', phone: '+914444444444', photo_url: null, is_active: true, deleted_at: null }],
        [UUIDS.caregiverRevoked, { id: UUIDS.caregiverRevoked, role: 'CAREGIVER', name: 'Former Caregiver', phone: '+915555555555', photo_url: 'https://cdn.example.com/former.jpg', is_active: true, deleted_at: null }],
        [UUIDS.outsider, { id: UUIDS.outsider, role: 'FAMILY', name: 'Stranger', phone: '+916666666666', photo_url: null, is_active: true, deleted_at: null }],
    ]),
    circles: new Map([[UUIDS.circleAssisted, { id: UUIDS.circleAssisted, owner_id: UUIDS.familyOwner, terminated_at: null }]]),
    pca: [{ patient_id: UUIDS.patientAssisted, circle_id: UUIDS.circleAssisted }],
    circleMembers: [],
    relationships: [
        { id: UUIDS.relActive, circle_id: UUIDS.circleAssisted, caregiver_id: UUIDS.caregiverActive, status: 'ACTIVE' },
        { id: UUIDS.relRevoked, circle_id: UUIDS.circleAssisted, caregiver_id: UUIDS.caregiverRevoked, status: 'TERMINATED' },
    ],
    patientAssignments: [
        { id: 'pa-active', relationship_id: UUIDS.relActive, patient_id: UUIDS.patientAssisted, is_active: true },
        { id: 'pa-revoked', relationship_id: UUIDS.relRevoked, patient_id: UUIDS.patientAssisted, is_active: false },
    ],
    memories: [
        {
            id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
            patient_id: UUIDS.patientAssisted,
            creator_id: UUIDS.familyOwner,
            title: 'Anita smiling',
            media_type: 'PHOTO',
            media_key: `/api/v1/patients/${UUIDS.patientAssisted}/memories/media/${UUIDS.privateMediaId}`,
            media_asset_id: UUIDS.privateMediaId,
            caption: 'Morning tea',
            associated_person_id: UUIDS.caregiverActive,
            created_at: new Date(Date.now() - 86400000).toISOString(),
            updated_at: new Date(Date.now() - 86400000).toISOString(),
        },
    ],
    activities: [
        {
            id: UUIDS.historicAttemptId,
            patient_id: UUIDS.patientAssisted,
            activity_type: 'PUZZLE',
            activity_id: null,
            variant: null,
            client_session_id: null,
            duration_seconds: 95,
            completed: true,
            completed_at: new Date(Date.now() - 86400000 * 2).toISOString(),
            recorded_by: UUIDS.patientAssisted,
            metrics: {},
            created_at: new Date(Date.now() - 86400000 * 2).toISOString(),
        },
    ],
};
async function mockQuery(sqlRaw, params = []) {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK')
        return { rows: [] };
    if (sql.includes('FROM users WHERE firebase_uid = $1')) {
        const u = store.users.get(params[0]);
        return { rows: u ? [{ ...u, firebase_uid: u.id }] : [] };
    }
    if (sql.includes('FROM patient_assignments pa') && sql.includes('JOIN caregiver_relationships cr')) {
        const [cid, pid] = params;
        const activeRels = store.relationships.filter((r) => r.caregiver_id === cid && (r.status === 'ACTIVE' || r.status === 'NOTICE_PERIOD'));
        for (const rel of activeRels) {
            const pa = store.patientAssignments.find((a) => a.relationship_id === rel.id && a.patient_id === pid && a.is_active);
            const circle = store.circles.get(rel.circle_id);
            if (pa && circle && !circle.terminated_at) {
                return { rows: [{ id: pa.id }] };
            }
        }
        return { rows: [] };
    }
    if (sql.includes('FROM patient_circle_associations pca') && sql.includes('care_circle_members ccm')) {
        const [pid] = params;
        if (pid !== UUIDS.patientAssisted)
            return { rows: [] };
        const owner = store.users.get(UUIDS.familyOwner);
        return {
            rows: owner
                ? [
                    {
                        id: owner.id,
                        name: owner.name,
                        photo_url: owner.photo_url,
                        phone: owner.phone,
                        relationship_type: 'Owner',
                        status: 'CONFIRMED',
                        confirmed_at: '',
                    },
                ]
                : [],
        };
    }
    if (sql.includes('FROM patient_circle_associations pca') && sql.includes('JOIN care_circles c')) {
        const [pid, uid] = params;
        const matching = store.pca
            .filter((a) => a.patient_id === pid)
            .map((a) => store.circles.get(a.circle_id))
            .filter((c) => Boolean(c && !c.terminated_at));
        const ok = matching.some((c) => c.owner_id === uid || store.circleMembers.some((m) => m.circle_id === c.id && m.user_id === uid));
        return { rows: ok ? [{ circle_id: matching[0].id }] : [] };
    }
    // Activity attempts idempotent lookup
    if (sql.includes('FROM activity_attempts') && sql.includes('WHERE patient_id = $1 AND client_session_id = $2')) {
        const [pid, sid] = params;
        const found = store.activities.find((a) => a.patient_id === pid && a.client_session_id === sid);
        return { rows: found ? [{ ...found }] : [] };
    }
    // Activity attempts insert
    if (sql.startsWith('INSERT INTO activity_attempts')) {
        const hasNullSession = sql.includes('VALUES ( $1, $2, $3, $4, NULL,');
        let pid;
        let activity_type;
        let activity_id;
        let variant;
        let client_session_id;
        let duration_seconds;
        let completed;
        let recorded_by;
        let metricsJson;
        if (hasNullSession) {
            [pid, activity_type, activity_id, variant, duration_seconds, completed, recorded_by, metricsJson] = params;
            client_session_id = null;
        }
        else {
            [pid, activity_type, activity_id, variant, client_session_id, duration_seconds, completed, recorded_by, metricsJson] = params;
        }
        if (client_session_id &&
            store.activities.some((a) => a.patient_id === pid && a.client_session_id === client_session_id)) {
            return { rows: [] };
        }
        const ts = new Date(Date.now() + ++seqTick * 1000).toISOString();
        const row = {
            id: node_crypto_1.default.randomUUID(),
            patient_id: pid,
            activity_type,
            activity_id,
            variant,
            client_session_id,
            duration_seconds,
            completed,
            completed_at: completed ? ts : null,
            recorded_by,
            metrics: JSON.parse(metricsJson),
            created_at: ts,
        };
        store.activities.push(row);
        return { rows: [{ ...row }] };
    }
    // Activity attempts paginated SELECT
    if (sql.includes('FROM activity_attempts WHERE patient_id = $1')) {
        const pid = params[0];
        let pIdx = 1;
        let cursorTs;
        let cursorId;
        if (sql.includes('(created_at, id) <')) {
            cursorTs = params[pIdx++];
            cursorId = params[pIdx++];
        }
        else if (sql.includes('created_at <')) {
            cursorTs = params[pIdx++];
        }
        const limitPlusOne = Number(params[pIdx]);
        let list = store.activities.filter((a) => a.patient_id === pid);
        list.sort((a, b) => {
            const dt = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
            return dt !== 0 ? dt : b.id.localeCompare(a.id);
        });
        if (cursorTs) {
            const cTime = new Date(cursorTs).getTime();
            list = list.filter((a) => {
                const aTime = new Date(a.created_at).getTime();
                if (cursorId)
                    return aTime < cTime || (aTime === cTime && a.id < cursorId);
                return aTime < cTime;
            });
        }
        return { rows: list.slice(0, limitPlusOne).map((r) => ({ ...r })) };
    }
    // Memories SELECT for family-photo portrait verification
    if (sql.includes('FROM memories m JOIN users u_creator')) {
        const pid = params[0];
        const rows = store.memories
            .filter((m) => m.patient_id === pid)
            .map((m) => {
            const c = store.users.get(m.creator_id);
            const a = m.associated_person_id ? store.users.get(m.associated_person_id) : null;
            return {
                ...m,
                creator_name: c?.name ?? 'User',
                creator_photo_url: c?.photo_url ?? null,
                associated_person_name: a?.name ?? null,
                associated_person_photo_url: a?.photo_url ?? null,
            };
        });
        return { rows };
    }
    throw new Error(`Unhandled mock SQL: ${sql}`);
}
config_1.default.query = mockQuery;
config_1.default.connect = async () => ({ query: mockQuery, release: () => undefined });
async function run() {
    const app = (0, express_1.default)();
    app.use(express_1.default.json());
    app.use('/api/v1', memories_router_1.default);
    app.use('/api/v1/relationships', relationships_router_1.default);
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
    try {
        // 1. Authorization matrix: Self-managed & Assisted Patients allowed; non-patient write blocked
        const selfPost = await req('POST', `/patients/${UUIDS.patientSelf}/activities`, UUIDS.patientSelf, {
            activity_id: 'word-search',
            activity_type: 'WORD_GAME',
            variant: 'HOME',
            client_session_id: 'sess-self-1',
            duration_seconds: 42,
            completed: true,
        });
        strict_1.default.equal(selfPost.status, 201);
        const assistedPost = await req('POST', `/patients/${UUIDS.patientAssisted}/activities`, UUIDS.patientAssisted, {
            activity_id: 'memory-match',
            activity_type: 'PHOTO_MATCH',
            variant: 'family-photos',
            client_session_id: 'sess-assisted-photo',
            duration_seconds: 78,
            completed: true,
            metrics: { card_set: 'family-photos', pairs_count: 2, score: 100, clinicalTrend: 'ignored' },
        });
        strict_1.default.equal(assistedPost.status, 201);
        strict_1.default.equal(assistedPost.json.data.activity.activity_type, 'PHOTO_MATCH');
        strict_1.default.equal(assistedPost.json.data.activity.variant, 'family-photos');
        strict_1.default.equal(assistedPost.json.data.activity.metrics.score, undefined, 'Must strip clinical/score fields');
        strict_1.default.equal(assistedPost.json.data.activity.metrics.clinicalTrend, undefined);
        strict_1.default.ok(assistedPost.json.data.activity.completed_at, 'Completed attempts set completed_at');
        // Family & Caregiver must not forge patient activity attempts
        const famWrite = await req('POST', `/patients/${UUIDS.patientAssisted}/activities`, UUIDS.familyOwner, {
            activity_type: 'PUZZLE',
            duration_seconds: 10,
            completed: true,
        });
        strict_1.default.equal(famWrite.status, 403);
        const cgWrite = await req('POST', `/patients/${UUIDS.patientAssisted}/activities`, UUIDS.caregiverActive, {
            activity_type: 'PUZZLE',
            duration_seconds: 10,
            completed: true,
        });
        strict_1.default.equal(cgWrite.status, 403);
        const crossWrite = await req('POST', `/patients/${UUIDS.patientAssisted}/activities`, UUIDS.patientSelf, {
            activity_type: 'PUZZLE',
            duration_seconds: 10,
            completed: true,
        });
        strict_1.default.equal(crossWrite.status, 403);
        // Reads: authorized family, active caregiver & patient allowed; revoked caregiver, outsider & cross-patient blocked
        strict_1.default.equal((await req('GET', `/patients/${UUIDS.patientAssisted}/activities`, UUIDS.familyOwner)).status, 200);
        strict_1.default.equal((await req('GET', `/patients/${UUIDS.patientAssisted}/activities`, UUIDS.caregiverActive)).status, 200);
        strict_1.default.equal((await req('GET', `/patients/${UUIDS.patientAssisted}/activities`, UUIDS.caregiverRevoked)).status, 403);
        strict_1.default.equal((await req('GET', `/patients/${UUIDS.patientAssisted}/activities`, UUIDS.outsider)).status, 403);
        strict_1.default.equal((await req('GET', `/patients/${UUIDS.patientAssisted}/activities`, UUIDS.patientSelf)).status, 403);
        console.log('  ✓ [PASS] 1. Independent/assisted patient auth, write isolation & revoked-caregiver blocking verified');
        // 2. Canonical types/variants, voluntary exit vs completion & strict validation
        const exitPost = await req('POST', `/patients/${UUIDS.patientAssisted}/activities`, UUIDS.patientAssisted, {
            activity_id: 'music-listen',
            activity_type: 'MUSIC_LISTEN',
            variant: 'ocean-breeze',
            client_session_id: 'sess-music-exit',
            duration_seconds: 19,
            completed: false,
            metrics: { exit_reason: 'voluntary_exit' },
        });
        strict_1.default.equal(exitPost.status, 201);
        strict_1.default.equal(exitPost.json.data.activity.completed, false);
        strict_1.default.equal(exitPost.json.data.activity.completed_at, null);
        const retryDup = await req('POST', `/patients/${UUIDS.patientAssisted}/activities`, UUIDS.patientAssisted, {
            activity_id: 'music-listen',
            activity_type: 'MUSIC_LISTEN',
            variant: 'ocean-breeze',
            client_session_id: 'sess-music-exit',
            duration_seconds: 19,
            completed: false,
        });
        strict_1.default.equal(retryDup.status, 200);
        strict_1.default.equal(retryDup.json.data.deduplicated, true);
        strict_1.default.equal(retryDup.json.data.activity.id, exitPost.json.data.activity.id);
        // Fruit matching records MEMORY_MATCH (not mislabeled PHOTO_MATCH)
        const fruitPost = await req('POST', `/patients/${UUIDS.patientAssisted}/activities`, UUIDS.patientAssisted, {
            activity_id: 'memory-match',
            activity_type: 'MEMORY_MATCH',
            variant: 'Fruit',
            client_session_id: 'sess-fruit-1',
            duration_seconds: 50,
            completed: true,
        });
        strict_1.default.equal(fruitPost.status, 201);
        strict_1.default.equal(fruitPost.json.data.activity.activity_type, 'MEMORY_MATCH');
        const badType = await req('POST', `/patients/${UUIDS.patientAssisted}/activities`, UUIDS.patientAssisted, {
            activity_type: 'CLINICAL_MMSE',
            duration_seconds: 10,
            completed: true,
        });
        strict_1.default.equal(badType.status, 400);
        const negativeDur = await req('POST', `/patients/${UUIDS.patientAssisted}/activities`, UUIDS.patientAssisted, {
            activity_type: 'PUZZLE',
            duration_seconds: -5,
            completed: true,
        });
        strict_1.default.equal(negativeDur.status, 400);
        console.log('  ✓ [PASS] 2. Canonical types/variants, voluntary exit vs completed, idempotent retry & validation verified');
        // 3. Paginated history preserves historical rows and disclaimer
        const page1 = await req('GET', `/patients/${UUIDS.patientAssisted}/activities?limit=2`, UUIDS.patientAssisted);
        strict_1.default.equal(page1.status, 200);
        strict_1.default.equal(page1.json.data.activities.length, 2);
        strict_1.default.equal(page1.json.data.has_more, true);
        strict_1.default.ok(page1.json.data.clinical_disclaimer.includes('Not a clinical assessment'));
        const page2 = await req('GET', `/patients/${UUIDS.patientAssisted}/activities?limit=2&cursor=${encodeURIComponent(page1.json.data.next_cursor)}`, UUIDS.patientAssisted);
        strict_1.default.equal(page2.status, 200);
        strict_1.default.equal(page2.json.data.activities.length, 2);
        strict_1.default.ok(page2.json.data.activities.some((a) => a.id === UUIDS.historicAttemptId && a.activity_type === 'PUZZLE'));
        strict_1.default.equal((await req('GET', `/patients/${UUIDS.patientAssisted}/activities?cursor=not-a-date`, UUIDS.patientAssisted)).status, 400);
        strict_1.default.equal((await req('GET', `/patients/${UUIDS.patientAssisted}/activities?limit=0`, UUIDS.patientAssisted)).status, 400);
        console.log('  ✓ [PASS] 3. Cursor pagination, historic PUZZLE row preservation & malformed query rejection verified');
        // 4. Voluntary activities isolated from essential routine categories
        strict_1.default.deepEqual([...authoritative_routines_service_1.ROUTINE_CATEGORIES], ['MEDICATION', 'MEAL', 'EXERCISE', 'HYGIENE', 'APPOINTMENT'], 'Routine categories must never include voluntary ACTIVITIES');
        // 5. Connected family/memories check excludes revoked caregiver portrait
        const famPeople = await req('GET', `/relationships/my-family`, UUIDS.patientAssisted);
        strict_1.default.equal(famPeople.status, 200);
        const returnedIds = famPeople.json.data.family.map((f) => f.id);
        strict_1.default.ok(returnedIds.includes(UUIDS.familyOwner));
        strict_1.default.ok(!returnedIds.includes(UUIDS.caregiverRevoked), 'Revoked caregiver must not appear');
        console.log('  ✓ [PASS] 4-5. Essential-care routine isolation & revoked-member exclusion verified');
    }
    finally {
        server.close();
    }
}
run().catch((err) => {
    console.error('❌ Batch 03 backend suite failed:', err);
    process.exit(1);
});
//# sourceMappingURL=test_batch03_activities.js.map