"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Verification Suite: Private Persistent Routine Instruction Media (End-to-End HTTP + Service)
 *
 * Exercises the actual Express `routines.router.ts` routes (`POST /patients/:patientId/routines/media`,
 * `GET /patients/:patientId/routines/media/:mediaId`, and routine CRUD routes),
 * `PatientMediaService`, `AuthoritativeRoutinesService`, `multer` validation, and
 * `careCircleGuards` over real localhost HTTP requests against an in-memory
 * relational + binary store simulating PostgreSQL (`patient_media_assets` BYTEA)
 * without touching production or resetting user data.
 *
 * Run: ./node_modules/.bin/tsx scripts/test_routine_instruction_media.ts
 */
const strict_1 = __importDefault(require("node:assert/strict"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const express_1 = __importDefault(require("express"));
const node_http_1 = __importDefault(require("node:http"));
const config_1 = __importDefault(require("../db/config"));
const routines_router_1 = __importDefault(require("../modules/routines/routines.router"));
const response_1 = require("../shared/utils/response");
const authoritative_routines_service_1 = require("../modules/routines/authoritative-routines.service");
const patient_media_service_1 = require("../modules/media/patient-media.service");
// Force POSTGRES BYTEA backend in this hermetic check (real S3 credentials not provisioned locally)
process.env.MEDIA_STORAGE_PROVIDER = 'postgres';
const UUIDS = {
    patientSelf: '11111111-1111-4111-8111-111111111111',
    patientAssisted: '22222222-2222-4222-8222-222222222222',
    patientOther: '33333333-3333-4333-8333-333333333333',
    familyOwner: '44444444-4444-4444-8444-444444444444',
    familyOutsider: '55555555-5555-4555-8555-555555555555',
    caregiverAuthorized: '66666666-6666-4666-8666-666666666666',
    caregiverReadOnly: '77777777-7777-4777-8777-777777777777',
    caregiverOutsider: '88888888-8888-4888-8888-888888888888',
    circle1: '99999999-9999-4999-8999-999999999999',
    memCgAuth: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    memCgRead: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    relAuth: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    relRead: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
};
// Minimal valid 1x1 PNG & JPEG magic-byte buffers
const PNG_SAMPLE_1 = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');
const PNG_SAMPLE_2 = Buffer.concat([PNG_SAMPLE_1, Buffer.from('extra-chunk-2')]);
const JPEG_SAMPLE_3 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
const store = {
    users: new Map([
        [UUIDS.patientSelf, { id: UUIDS.patientSelf, role: 'PATIENT' }],
        [UUIDS.patientAssisted, { id: UUIDS.patientAssisted, role: 'PATIENT' }],
        [UUIDS.patientOther, { id: UUIDS.patientOther, role: 'PATIENT' }],
        [UUIDS.familyOwner, { id: UUIDS.familyOwner, role: 'FAMILY' }],
        [UUIDS.familyOutsider, { id: UUIDS.familyOutsider, role: 'FAMILY' }],
        [UUIDS.caregiverAuthorized, { id: UUIDS.caregiverAuthorized, role: 'CAREGIVER' }],
        [UUIDS.caregiverReadOnly, { id: UUIDS.caregiverReadOnly, role: 'CAREGIVER' }],
        [UUIDS.caregiverOutsider, { id: UUIDS.caregiverOutsider, role: 'CAREGIVER' }],
    ]),
    patientProfiles: new Map([
        [UUIDS.patientSelf, { user_id: UUIDS.patientSelf, onboarding_source: 'SELF' }],
        [UUIDS.patientAssisted, { user_id: UUIDS.patientAssisted, onboarding_source: 'FAMILY' }],
        [UUIDS.patientOther, { user_id: UUIDS.patientOther, onboarding_source: 'FAMILY' }],
    ]),
    circles: new Map([
        [UUIDS.circle1, { id: UUIDS.circle1, owner_id: UUIDS.familyOwner, terminated_at: null }],
    ]),
    patientCircleAssociations: [
        { patient_id: UUIDS.patientAssisted, circle_id: UUIDS.circle1 },
    ],
    circleMembers: [
        { id: 'mem-owner', circle_id: UUIDS.circle1, user_id: UUIDS.familyOwner, role_in_circle: 'OWNER' },
        { id: UUIDS.memCgAuth, circle_id: UUIDS.circle1, user_id: UUIDS.caregiverAuthorized, role_in_circle: 'CAREGIVER' },
        [UUIDS.memCgRead, UUIDS.circle1, UUIDS.caregiverReadOnly, 'CAREGIVER'].length
            ? { id: UUIDS.memCgRead, circle_id: UUIDS.circle1, user_id: UUIDS.caregiverReadOnly, role_in_circle: 'CAREGIVER' }
            : null,
    ].filter(Boolean),
    circlePermissions: [
        {
            id: 'perm-1',
            member_id: UUIDS.memCgAuth,
            permission_name: 'Manage Routines',
            patient_id: UUIDS.patientAssisted,
            granted_by: UUIDS.familyOwner,
        },
    ],
    relationships: [
        { id: UUIDS.relAuth, circle_id: UUIDS.circle1, caregiver_id: UUIDS.caregiverAuthorized, status: 'ACTIVE' },
        { id: UUIDS.relRead, circle_id: UUIDS.circle1, caregiver_id: UUIDS.caregiverReadOnly, status: 'ACTIVE' },
    ],
    patientAssignments: [
        { id: 'pa-1', relationship_id: UUIDS.relAuth, patient_id: UUIDS.patientAssisted, is_active: true },
        { id: 'pa-2', relationship_id: UUIDS.relRead, patient_id: UUIDS.patientAssisted, is_active: true },
    ],
    media: new Map(),
    definitions: [],
    occurrences: [],
};
let seq = 1;
const makeUuid = () => {
    const hex = String(seq++).padStart(12, '0');
    return `eeeeeeee-eeee-4eee-8eee-${hex}`;
};
async function mockQuery(sqlRaw, params = []) {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [] };
    }
    // Care Circle & Permission Guards
    if (sql.includes("FROM patient_circle_associations pca") && sql.includes("JOIN circle_permissions p")) {
        const [caregiverId, patientId] = params;
        const rows = store.patientCircleAssociations
            .filter((pca) => pca.patient_id === patientId)
            .flatMap((pca) => {
            const c = store.circles.get(pca.circle_id);
            if (!c || c.terminated_at)
                return [];
            const hasAssign = store.relationships.some((r) => r.circle_id === c.id &&
                r.caregiver_id === caregiverId &&
                (r.status === 'ACTIVE' || r.status === 'NOTICE_PERIOD') &&
                store.patientAssignments.some((pa) => pa.relationship_id === r.id && pa.patient_id === patientId && pa.is_active));
            if (!hasAssign)
                return [];
            const mems = store.circleMembers.filter((m) => m.circle_id === c.id && m.user_id === caregiverId);
            return mems.flatMap((m) => store.circlePermissions.filter((p) => p.member_id === m.id &&
                p.permission_name === 'Manage Routines' &&
                p.granted_by !== caregiverId &&
                p.patient_id === patientId));
        });
        return { rows: rows.slice(0, 1).map((r) => ({ id: r.id })) };
    }
    if (sql.includes("FROM patient_profiles") && sql.includes("onboarding_source")) {
        const row = store.patientProfiles.get(params[0]);
        return { rows: row ? [{ onboarding_source: row.onboarding_source, care_mode: row.onboarding_source === 'FAMILY' ? 'ASSISTED' : 'SELF', can_manage_own_routines: row.onboarding_source !== 'FAMILY' }] : [] };
    }
    if (sql.includes("FROM patient_circle_associations pca") && sql.includes("role_in_circle != 'CAREGIVER'")) {
        const [patientId, userId] = params;
        const rows = store.patientCircleAssociations
            .filter((pca) => pca.patient_id === patientId)
            .flatMap((pca) => {
            const c = store.circles.get(pca.circle_id);
            if (!c || c.terminated_at)
                return [];
            const ok = c.owner_id === userId ||
                store.circleMembers.some((m) => m.circle_id === c.id && m.user_id === userId && m.role_in_circle !== 'CAREGIVER');
            return ok ? [{ id: c.id }] : [];
        });
        return { rows };
    }
    if (sql.includes("FROM patient_circle_associations pca") && sql.includes("m.user_id = $2")) {
        const [patientId, userId] = params;
        const rows = store.patientCircleAssociations
            .filter((pca) => pca.patient_id === patientId)
            .flatMap((pca) => {
            const c = store.circles.get(pca.circle_id);
            if (!c || c.terminated_at)
                return [];
            const ok = c.owner_id === userId ||
                store.circleMembers.some((m) => m.circle_id === c.id && m.user_id === userId);
            return ok ? [{ circle_id: c.id }] : [];
        });
        return { rows };
    }
    if (sql.includes("FROM patient_assignments pa") && sql.includes("JOIN caregiver_relationships cr")) {
        const [caregiverId, patientId] = params;
        const rows = store.patientAssignments
            .filter((pa) => {
            if (!pa.is_active || pa.patient_id !== patientId)
                return false;
            const rel = store.relationships.find((r) => r.id === pa.relationship_id);
            if (!rel || rel.caregiver_id !== caregiverId)
                return false;
            const c = store.circles.get(rel.circle_id);
            return Boolean(c && !c.terminated_at);
        })
            .map((pa) => ({ id: pa.id }));
        return { rows };
    }
    // Media assets
    if (sql.startsWith("INSERT INTO patient_media_assets")) {
        const [id, patientId, uploadedBy, storageBackend, storageKey, mimeType, sizeBytes, sha256, contentBytes] = params;
        const row = {
            id,
            patient_id: patientId,
            uploaded_by: uploadedBy,
            scope: 'ROUTINE_INSTRUCTION',
            storage_backend: storageBackend,
            storage_key: storageKey,
            mime_type: mimeType,
            size_bytes: sizeBytes,
            sha256,
            content_bytes: contentBytes,
            created_at: new Date().toISOString(),
            deleted_at: null,
        };
        store.media.set(id, row);
        return { rows: [row] };
    }
    if (sql.includes("FROM patient_media_assets WHERE id = $1 AND patient_id = $2")) {
        const [mediaId, patientId] = params;
        const row = store.media.get(mediaId);
        if (!row || row.patient_id !== patientId || row.deleted_at !== null) {
            return { rows: [] };
        }
        return { rows: [row] };
    }
    if (sql.includes("SELECT id FROM patient_media_assets WHERE patient_id = $1 AND id = ANY($2::uuid[])")) {
        const [patientId, ids] = params;
        const rows = ids
            .map((id) => store.media.get(id))
            .filter((r) => Boolean(r && r.patient_id === patientId && !r.deleted_at))
            .map((r) => ({ id: r.id }));
        return { rows };
    }
    if (sql.startsWith("SELECT instructions FROM routine_definitions WHERE patient_id = $1")) {
        const [patientId] = params;
        return {
            rows: store.definitions
                .filter((d) => d.patient_id === patientId && d.instructions !== null)
                .map((d) => ({ instructions: d.instructions })),
        };
    }
    if (sql.startsWith("UPDATE patient_media_assets SET deleted_at = NOW()")) {
        const [patientId, ids] = params;
        const deleted = [];
        for (const id of ids) {
            const row = store.media.get(id);
            if (row && row.patient_id === patientId && !row.deleted_at) {
                row.deleted_at = new Date().toISOString();
                row.content_bytes = null;
                deleted.push({ id: row.id, storage_backend: row.storage_backend, storage_key: row.storage_key });
            }
        }
        return { rows: deleted };
    }
    // Routine definitions & occurrences
    if (sql.startsWith("INSERT INTO routine_definitions")) {
        const [patientId, title, category, description, instructionsJson, notes, patternJson, createdBy] = params;
        const now = new Date().toISOString();
        const def = {
            id: makeUuid(),
            patient_id: patientId,
            title,
            category,
            description,
            instructions: instructionsJson ? JSON.parse(instructionsJson) : null,
            notes,
            schedule_pattern: JSON.parse(patternJson),
            is_active: true,
            created_by: createdBy,
            created_at: now,
            updated_at: now,
        };
        store.definitions.push(def);
        return { rows: [def] };
    }
    if (sql.startsWith("SELECT * FROM routine_definitions WHERE id = $1 AND patient_id = $2")) {
        const [routineId, patientId] = params;
        const d = store.definitions.find((r) => r.id === routineId && r.patient_id === patientId);
        return { rows: d ? [d] : [] };
    }
    if (sql.startsWith("SELECT * FROM routine_definitions WHERE patient_id = $1")) {
        const [patientId] = params;
        const onlyActive = sql.includes("is_active = TRUE");
        return {
            rows: store.definitions.filter((d) => d.patient_id === patientId && (!onlyActive || d.is_active)),
        };
    }
    if (sql.startsWith("UPDATE routine_definitions SET title = $1")) {
        const [title, category, desc, instJson, notes, patternJson, isActive, routineId, patientId] = params;
        const def = store.definitions.find((d) => d.id === routineId && d.patient_id === patientId);
        if (!def)
            return { rows: [] };
        def.title = title;
        def.category = category;
        def.description = desc;
        def.instructions = instJson ? JSON.parse(instJson) : null;
        def.notes = notes;
        def.schedule_pattern = JSON.parse(patternJson);
        def.is_active = isActive;
        def.updated_at = new Date().toISOString();
        return { rows: [def] };
    }
    if (sql.includes("FROM generate_series(")) {
        const today = new Date().toISOString().slice(0, 10);
        return { rows: [{ scheduled_date: today, dow: new Date().getUTCDay() }] };
    }
    if (sql.startsWith("INSERT INTO routine_occurrences")) {
        const [routineId, patientId, dates, times] = params;
        const inserted = [];
        for (let i = 0; i < dates.length; i++) {
            const occ = {
                id: makeUuid(),
                routine_id: routineId,
                patient_id: patientId,
                scheduled_date: dates[i],
                scheduled_time: times[i],
                status: 'SCHEDULED',
                started_at: null,
                created_at: new Date().toISOString(),
            };
            store.occurrences.push(occ);
            inserted.push({ id: occ.id });
        }
        return { rows: inserted, rowCount: inserted.length };
    }
    if (sql.startsWith("UPDATE routine_occurrences SET status = 'CANCELLED'")) {
        return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith("UPDATE routine_occurrences SET status = 'ONGOING'") || sql.startsWith("UPDATE routine_occurrences o SET status = 'OVERDUE'")) {
        return { rows: [], rowCount: 0 };
    }
    if (sql.includes("FROM routine_occurrences o JOIN routine_definitions d ON o.routine_id = d.id")) {
        const [patientId] = params;
        const rows = store.occurrences
            .filter((o) => o.patient_id === patientId && o.status !== 'CANCELLED')
            .map((o) => {
            const d = store.definitions.find((def) => def.id === o.routine_id);
            return {
                ...o,
                title: d?.title ?? '',
                category: d?.category ?? 'APPOINTMENT',
                description: d?.description ?? null,
                instructions: d?.instructions ?? null,
                notes: d?.notes ?? null,
                completed_by: null,
                completion_source: null,
                completion_notes: null,
                signed_off_at: null,
            };
        });
        return { rows };
    }
    throw new Error(`Unhandled mock SQL: ${sql}`);
}
config_1.default.query = mockQuery;
config_1.default.connect = async () => ({ query: mockQuery, release: () => undefined });
// Seed one existing legacy routine without images so we prove it remains unaffected
store.definitions.push({
    id: '91000000-0000-4000-8000-000000000001',
    patient_id: UUIDS.patientSelf,
    title: 'Legacy No-Image Routine',
    category: 'HYGIENE',
    description: '1. Wash face - Use warm water',
    instructions: null,
    notes: null,
    schedule_pattern: { frequency: 'DAILY', time: '07:30', times: ['07:30'], daysOfWeek: [] },
    is_active: true,
    created_by: UUIDS.patientSelf,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
});
// Build an Express app injecting req.user from `x-test-user-id` (replacing only Firebase verification)
function createTestApp() {
    const app = (0, express_1.default)();
    app.use(express_1.default.json());
    app.use((req, _res, next) => {
        const uid = req.header('x-test-user-id');
        if (uid && store.users.has(uid)) {
            const u = store.users.get(uid);
            req.user = { id: u.id, role: u.role };
        }
        next();
    });
    // Mount routinesRouter after injecting user, bypassing Firebase network call in `authenticate`
    const api = express_1.default.Router();
    for (const layer of routines_router_1.default.stack) {
        if (layer.handle?.name === 'authenticate')
            continue;
        api.stack.push(layer);
    }
    app.use('/api/v1', api);
    app.use(response_1.errorHandler);
    return app;
}
async function requestJsonOrBinary(baseUrl, method, urlPath, userId, options) {
    const headers = {};
    if (userId)
        headers['x-test-user-id'] = userId;
    let body;
    if (options?.json !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(options.json);
    }
    else if (options?.multipart) {
        const form = new FormData();
        const blob = new Blob([new Uint8Array(options.multipart.bytes)], { type: options.multipart.mimeType });
        form.append(options.multipart.fieldName, blob, options.multipart.fileName);
        body = form;
    }
    const res = await fetch(`${baseUrl}${urlPath}`, { method, headers, body });
    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    let json;
    if ((res.headers.get('content-type') || '').includes('application/json')) {
        json = JSON.parse(buf.toString('utf8'));
    }
    return { status: res.status, headers: res.headers, json, buffer: buf };
}
async function runTests() {
    const app = createTestApp();
    const server = node_http_1.default.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
    try {
        // 1. Existing routine without images & creating a routine without images
        {
            const createRes = await requestJsonOrBinary(baseUrl, 'POST', `/patients/${UUIDS.patientSelf}/routines`, UUIDS.patientSelf, {
                json: {
                    title: 'No Image Pills',
                    category: 'MEDICATION',
                    instructions: [{ id: 'step-a', title: 'Swallow pill', description: 'With water' }],
                    notes: 'Before breakfast',
                    schedulePattern: { frequency: 'DAILY', times: ['08:00'] },
                },
            });
            strict_1.default.equal(createRes.status, 201);
            strict_1.default.equal(createRes.json.data.routine.instructions.length, 1);
            strict_1.default.equal(createRes.json.data.routine.instructions[0].mediaId, undefined);
            const listRes = await requestJsonOrBinary(baseUrl, 'GET', `/patients/${UUIDS.patientSelf}/routines`, UUIDS.patientSelf);
            strict_1.default.equal(listRes.status, 200);
            strict_1.default.ok(listRes.json.data.routines.some((r) => r.title === 'Legacy No-Image Routine' && r.instructions === null));
            console.log('  ✓ [PASS] 1. Legacy & new routines without images remain valid and unaffected');
        }
        // 2 & 3. Upload multiple instruction images & create multi-step routine as Caregiver (scoped) and Family
        let media1;
        let media2;
        let media3Replacement;
        {
            const up1 = await requestJsonOrBinary(baseUrl, 'POST', `/patients/${UUIDS.patientAssisted}/routines/media`, UUIDS.caregiverAuthorized, { multipart: { fieldName: 'photo', fileName: 'step1.png', mimeType: 'image/png', bytes: PNG_SAMPLE_1 } });
            strict_1.default.equal(up1.status, 201, 'Caregiver with patient-scoped Manage Routines must upload successfully');
            media1 = up1.json.data;
            strict_1.default.ok(media1.photoUrl.startsWith(`/patients/${UUIDS.patientAssisted}/routines/media/${media1.mediaId}`));
            strict_1.default.ok(!media1.photoUrl.includes('/uploads/'), 'Private media URL must never use public /uploads');
            const up2 = await requestJsonOrBinary(baseUrl, 'POST', `/patients/${UUIDS.patientAssisted}/routines/media`, UUIDS.familyOwner, { multipart: { fieldName: 'photo', fileName: 'step2.png', mimeType: 'image/png', bytes: PNG_SAMPLE_2 } });
            strict_1.default.equal(up2.status, 201);
            media2 = up2.json.data;
            const up3 = await requestJsonOrBinary(baseUrl, 'POST', `/patients/${UUIDS.patientAssisted}/routines/media`, UUIDS.caregiverAuthorized, { multipart: { fieldName: 'photo', fileName: 'step3.jpg', mimeType: 'image/jpeg', bytes: JPEG_SAMPLE_3 } });
            strict_1.default.equal(up3.status, 201);
            media3Replacement = up3.json.data;
            console.log('  ✓ [PASS] 2-3. Multiple private reference images uploaded for authorized roles');
        }
        // Create routine with 2 steps carrying distinct images & reopen via definitions + occurrences + binary GET
        let routineId = '';
        {
            const createRes = await requestJsonOrBinary(baseUrl, 'POST', `/patients/${UUIDS.patientAssisted}/routines`, UUIDS.caregiverAuthorized, {
                json: {
                    title: 'Evening Medication Guide',
                    category: 'MEDICATION',
                    instructions: [
                        { id: 'step-first', title: 'Blue organizer slot', mediaId: media1.mediaId },
                        { id: 'step-second', title: 'Full glass of water', mediaId: media2.mediaId },
                    ],
                    notes: 'Give calmly after dinner',
                    schedulePattern: { frequency: 'DAILY', times: ['20:00'] },
                },
            });
            strict_1.default.equal(createRes.status, 201);
            routineId = createRes.json.data.routine.id;
            // Reopen definition & check binary retrieval (Patient assisted, Family owner, Read-only Caregiver)
            const reopenRes = await requestJsonOrBinary(baseUrl, 'GET', `/patients/${UUIDS.patientAssisted}/routines/${routineId}`, UUIDS.patientAssisted);
            strict_1.default.equal(reopenRes.status, 200);
            strict_1.default.equal(reopenRes.json.data.routine.instructions[0].mediaId, media1.mediaId);
            strict_1.default.equal(reopenRes.json.data.routine.instructions[1].mediaId, media2.mediaId);
            // Occurrences carry hydrated instructions + photoUrl
            const occRes = await requestJsonOrBinary(baseUrl, 'GET', `/patients/${UUIDS.patientAssisted}/routines/occurrences`, UUIDS.caregiverReadOnly);
            strict_1.default.equal(occRes.status, 200);
            const occ = occRes.json.data.occurrences.find((o) => o.routine_id === routineId);
            strict_1.default.equal(occ.instructions[0].photoUrl, media1.photoUrl);
            strict_1.default.equal(occ.instructions[1].photoUrl, media2.photoUrl);
            // Binary GET returns exact uploaded image bytes
            const binRes = await requestJsonOrBinary(baseUrl, 'GET', media1.photoUrl, UUIDS.caregiverReadOnly);
            strict_1.default.equal(binRes.status, 200, 'Assigned read-only caregiver must be able to view step images');
            strict_1.default.equal(binRes.headers.get('content-type'), 'image/png');
            strict_1.default.equal(node_crypto_1.default.createHash('sha256').update(binRes.buffer).digest('hex'), node_crypto_1.default.createHash('sha256').update(PNG_SAMPLE_1).digest('hex'));
            console.log('  ✓ [PASS] 4. Saved images restored on reopen, occurrences, and authorized binary GET');
        }
        // 5, 6, 7. Reorder steps, schedule-only edit, replace image & remove image
        {
            // Reorder: swap step-second and step-first
            const reorderRes = await requestJsonOrBinary(baseUrl, 'PATCH', `/patients/${UUIDS.patientAssisted}/routines/${routineId}`, UUIDS.familyOwner, {
                json: {
                    instructions: [
                        { id: 'step-second', title: 'Full glass of water', mediaId: media2.mediaId },
                        { id: 'step-first', title: 'Blue organizer slot', mediaId: media1.mediaId },
                    ],
                },
            });
            strict_1.default.equal(reorderRes.status, 200);
            strict_1.default.equal(reorderRes.json.data.routine.instructions[0].id, 'step-second');
            strict_1.default.equal(reorderRes.json.data.routine.instructions[0].mediaId, media2.mediaId);
            strict_1.default.equal(reorderRes.json.data.routine.instructions[1].mediaId, media1.mediaId);
            // Schedule-only edit preserves existing instructions + images
            const schedOnlyRes = await requestJsonOrBinary(baseUrl, 'PATCH', `/patients/${UUIDS.patientAssisted}/routines/${routineId}`, UUIDS.caregiverAuthorized, { json: { schedulePattern: { frequency: 'DAILY', times: ['20:30'] } } });
            strict_1.default.equal(schedOnlyRes.status, 200);
            strict_1.default.equal(schedOnlyRes.json.data.routine.instructions[0].mediaId, media2.mediaId);
            strict_1.default.equal(schedOnlyRes.json.data.routine.instructions[1].mediaId, media1.mediaId);
            // Replace media1 with media3Replacement, remove media2 -> old media1 & media2 safely cleaned up
            const replaceRes = await requestJsonOrBinary(baseUrl, 'PATCH', `/patients/${UUIDS.patientAssisted}/routines/${routineId}`, UUIDS.familyOwner, {
                json: {
                    instructions: [
                        { id: 'step-second', title: 'Full glass of water' },
                        { id: 'step-first', title: 'Blue organizer slot', mediaId: media3Replacement.mediaId },
                    ],
                },
            });
            strict_1.default.equal(replaceRes.status, 200);
            strict_1.default.equal(replaceRes.json.data.routine.instructions[0].mediaId, undefined);
            strict_1.default.equal(replaceRes.json.data.routine.instructions[1].mediaId, media3Replacement.mediaId);
            strict_1.default.equal((await requestJsonOrBinary(baseUrl, 'GET', media1.photoUrl, UUIDS.familyOwner)).status, 404);
            strict_1.default.equal((await requestJsonOrBinary(baseUrl, 'GET', media2.photoUrl, UUIDS.familyOwner)).status, 404);
            const bin3 = await requestJsonOrBinary(baseUrl, 'GET', media3Replacement.photoUrl, UUIDS.patientAssisted);
            strict_1.default.equal(bin3.status, 200);
            strict_1.default.equal(bin3.headers.get('content-type'), 'image/jpeg');
            console.log('  ✓ [PASS] 5-7. Step reordering, schedule-only edit, replacement & safe cleanup verified');
        }
        // 8 & 9. Validation safeguards: invalid magic bytes, oversize >5MB, file:// / data: / /uploads/, missing file, cross-patient media
        {
            const badMagic = await requestJsonOrBinary(baseUrl, 'POST', `/patients/${UUIDS.patientAssisted}/routines/media`, UUIDS.familyOwner, { multipart: { fieldName: 'photo', fileName: 'fake.jpg', mimeType: 'image/jpeg', bytes: Buffer.from('NOT_AN_IMAGE') } });
            strict_1.default.equal(badMagic.status, 400);
            const tooBig = await requestJsonOrBinary(baseUrl, 'POST', `/patients/${UUIDS.patientAssisted}/routines/media`, UUIDS.familyOwner, { multipart: { fieldName: 'photo', fileName: 'huge.png', mimeType: 'image/png', bytes: Buffer.alloc(5 * 1024 * 1024 + 10) } });
            strict_1.default.equal(tooBig.status, 400);
            const noFile = await requestJsonOrBinary(baseUrl, 'POST', `/patients/${UUIDS.patientAssisted}/routines/media`, UUIDS.familyOwner);
            strict_1.default.equal(noFile.status, 400);
            for (const badPhoto of ['file:///tmp/x.jpg', 'data:image/png;base64,AAA', 'http://localhost:3000/uploads/x.jpg']) {
                const res = await requestJsonOrBinary(baseUrl, 'POST', `/patients/${UUIDS.patientSelf}/routines`, UUIDS.patientSelf, {
                    json: {
                        title: 'Rejected Uri Routine',
                        category: 'MEAL',
                        instructions: [{ id: 's1', title: 'Step', photoUrl: badPhoto }],
                        schedulePattern: { frequency: 'DAILY', times: ['12:00'] },
                    },
                });
                strict_1.default.equal(res.status, 400, `Expected 400 for unsafe photoUrl: ${badPhoto}`);
            }
            // Cross-patient media reference injection must fail with 400
            const crossMedia = await requestJsonOrBinary(baseUrl, 'POST', `/patients/${UUIDS.patientSelf}/routines`, UUIDS.patientSelf, {
                json: {
                    title: 'Cross Patient Inject',
                    category: 'MEAL',
                    instructions: [{ id: 's1', title: 'Steal photo', mediaId: media3Replacement.mediaId }],
                    schedulePattern: { frequency: 'DAILY', times: ['12:00'] },
                },
            });
            strict_1.default.equal(crossMedia.status, 400);
            console.log('  ✓ [PASS] 8-9. Magic-byte validation, 5 MB limit, empty upload & unsafe/cross-patient URI rejection verified');
        }
        // 10. Unauthorized upload & access denied
        {
            // Read-only caregiver (assigned without Manage Routines) cannot upload
            const cgReadUpload = await requestJsonOrBinary(baseUrl, 'POST', `/patients/${UUIDS.patientAssisted}/routines/media`, UUIDS.caregiverReadOnly, { multipart: { fieldName: 'photo', fileName: 'step.png', mimeType: 'image/png', bytes: PNG_SAMPLE_1 } });
            strict_1.default.equal(cgReadUpload.status, 403);
            // Assisted patient cannot upload
            const patAssistedUpload = await requestJsonOrBinary(baseUrl, 'POST', `/patients/${UUIDS.patientAssisted}/routines/media`, UUIDS.patientAssisted, { multipart: { fieldName: 'photo', fileName: 'step.png', mimeType: 'image/png', bytes: PNG_SAMPLE_1 } });
            strict_1.default.equal(patAssistedUpload.status, 403);
            // Outsider family / outsider caregiver denied both POST & GET
            for (const outsider of [UUIDS.familyOutsider, UUIDS.caregiverOutsider]) {
                const up = await requestJsonOrBinary(baseUrl, 'POST', `/patients/${UUIDS.patientAssisted}/routines/media`, outsider, { multipart: { fieldName: 'photo', fileName: 'step.png', mimeType: 'image/png', bytes: PNG_SAMPLE_1 } });
                strict_1.default.equal(up.status, 403);
                const getRes = await requestJsonOrBinary(baseUrl, 'GET', media3Replacement.photoUrl, outsider);
                strict_1.default.equal(getRes.status, 403);
            }
            console.log('  ✓ [PASS] 10. Authorization checks deny unauthorized uploads and image retrieval cleanly');
        }
        // 11. Restart persistence simulation (fresh service instances reading durable DB rows)
        {
            const freshRoutineSvc = new authoritative_routines_service_1.AuthoritativeRoutinesService();
            const freshMediaSvc = new patient_media_service_1.PatientMediaService();
            const def = await freshRoutineSvc.getDefinitionById(UUIDS.patientAssisted, routineId);
            strict_1.default.equal(def.instructions[1].mediaId, media3Replacement.mediaId);
            const img = await freshMediaSvc.getRoutineInstructionImage(UUIDS.patientAssisted, media3Replacement.mediaId);
            strict_1.default.deepEqual(img.buffer, JPEG_SAMPLE_3);
            console.log('  ✓ [PASS] 11. Fresh service instances after simulated restart restore instruction & image bytes');
        }
        console.log('\n✅ All private routine instruction media HTTP & persistence checks passed!');
    }
    finally {
        await new Promise((resolve) => server.close(() => resolve()));
    }
}
runTests().catch((err) => {
    console.error('❌ Verification failed:', err);
    process.exit(1);
});
//# sourceMappingURL=test_routine_instruction_media.js.map