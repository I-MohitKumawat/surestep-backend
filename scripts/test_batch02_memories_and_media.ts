/**
 * Batch 02 Comprehensive Verification Suite:
 * Memories, Private Photo & Short-Video Storage, Range Streaming, Authorization,
 * Person Filtering, Cursor Pagination, Per-User Unread Markers & Orphan Cleanup.
 *
 * Exercises real Express `memoriesRouter` + `relationshipsRouter` + `authenticate` +
 * `PatientMediaService` + `AuthoritativeMemoriesService` + `careCircleGuards` over real
 * localhost HTTP against an in-memory relational + BYTEA store simulating Migrations
 * 019, 028, and 029 (mocked DB — distinct from live Postgres verification).
 *
 * Run: ./node_modules/.bin/tsx scripts/test_batch02_memories_and_media.ts
 */
process.env.NODE_ENV = 'test';
process.env.ALLOW_DEV_AUTH_BYPASS = 'true';
process.env.MEDIA_STORAGE_PROVIDER = 'postgres';

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import http from 'node:http';

import pool from '../db/config';
import memoriesRouter from '../modules/memories/memories.router';
import relationshipsRouter from '../modules/relationships/relationships.router';
import { errorHandler } from '../shared/utils/response';
import { PatientMediaService } from '../modules/media/patient-media.service';
import { io } from '../server';

const emittedEvents: Array<{ room: string; event: string; payload: any }> = [];
(io as any).to = (room: string) => ({
  emit: (event: string, payload: any) => {
    emittedEvents.push({ room, event, payload });
  },
});

const UUIDS = {
  patientA: '11111111-1111-4111-8111-111111111111',
  patientB: '22222222-2222-4222-8222-222222222222',
  familyOwnerA: '33333333-3333-4333-8333-333333333333',
  familyDelegateA: '44444444-4444-4444-8444-444444444444',
  familyReadOnlyA: '55555555-5555-4555-8555-555555555555',
  caregiverA: '66666666-6666-4666-8666-666666666666',
  outsider: '77777777-7777-4777-8777-777777777777',
  circleA: '88888888-8888-4888-8888-888888888888',
  memDelegate: '99999999-9999-4999-8999-999999999991',
  memReadOnly: '99999999-9999-4999-8999-999999999992',
  memCaregiver: '99999999-9999-4999-8999-999999999993',
  relCaregiverA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  legacyMemId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
};

const PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);
const MP4_BYTES = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypisom', 'ascii'),
  Buffer.from('00000200isomiso2mp41-sample-video-payload-1234567890', 'ascii'),
]);

const store = {
  users: new Map<string, any>([
    [UUIDS.patientA, { id: UUIDS.patientA, role: 'PATIENT', name: 'Patient A', phone: '+911111111111', photo_url: null, is_active: true, deleted_at: null }],
    [UUIDS.patientB, { id: UUIDS.patientB, role: 'PATIENT', name: 'Patient B', phone: '+912222222222', photo_url: null, is_active: true, deleted_at: null }],
    [UUIDS.familyOwnerA, { id: UUIDS.familyOwnerA, role: 'FAMILY', name: 'Sunita (Owner)', phone: '+913333333333', photo_url: 'https://cdn.example.com/sunita.jpg', is_active: true, deleted_at: null }],
    [UUIDS.familyDelegateA, { id: UUIDS.familyDelegateA, role: 'FAMILY', name: 'Rohan (Delegate)', phone: '+914444444444', photo_url: null, is_active: true, deleted_at: null }],
    [UUIDS.familyReadOnlyA, { id: UUIDS.familyReadOnlyA, role: 'FAMILY', name: 'Meera (ReadOnly)', phone: '+915555555555', photo_url: null, is_active: true, deleted_at: null }],
    [UUIDS.caregiverA, { id: UUIDS.caregiverA, role: 'CAREGIVER', name: 'Caregiver Anita', phone: '+916666666666', photo_url: null, is_active: true, deleted_at: null }],
    [UUIDS.outsider, { id: UUIDS.outsider, role: 'FAMILY', name: 'Outsider', phone: '+917777777777', photo_url: null, is_active: true, deleted_at: null }],
  ]),
  circles: new Map([[UUIDS.circleA, { id: UUIDS.circleA, owner_id: UUIDS.familyOwnerA, terminated_at: null }]]),
  pca: [{ patient_id: UUIDS.patientA, circle_id: UUIDS.circleA }],
  circleMembers: [
    { id: UUIDS.memDelegate, circle_id: UUIDS.circleA, user_id: UUIDS.familyDelegateA, role_in_circle: 'FAMILY' },
    { id: UUIDS.memReadOnly, circle_id: UUIDS.circleA, user_id: UUIDS.familyReadOnlyA, role_in_circle: 'FAMILY' },
    { id: UUIDS.memCaregiver, circle_id: UUIDS.circleA, user_id: UUIDS.caregiverA, role_in_circle: 'CAREGIVER' },
  ],
  circlePermissions: [
    { member_id: UUIDS.memDelegate, permission_name: 'Manage Patient Memories' },
    // Deliberately inject an invalid caregiver permission row to test defense-in-depth block
    { member_id: UUIDS.memCaregiver, permission_name: 'Manage Patient Memories' },
  ],
  relationships: [{ id: UUIDS.relCaregiverA, circle_id: UUIDS.circleA, caregiver_id: UUIDS.caregiverA, status: 'ACTIVE' }],
  patientAssignments: [{ id: 'pa-1', relationship_id: UUIDS.relCaregiverA, patient_id: UUIDS.patientA, is_active: true }],
  media: new Map<string, any>(),
  memories: [
    {
      id: UUIDS.legacyMemId,
      patient_id: UUIDS.patientA,
      creator_id: UUIDS.familyOwnerA,
      title: 'Legacy Family Picnic',
      media_type: 'PHOTO',
      media_key: 'https://legacy-cdn.example.com/picnic.jpg',
      media_asset_id: null,
      caption: 'Old HTTP URL preserved',
      associated_person_id: null,
      created_at: new Date(Date.now() - 86400_000 * 3).toISOString(),
      updated_at: new Date(Date.now() - 86400_000 * 3).toISOString(),
    },
  ] as any[],
  viewMarkers: new Map<string, string>(),
};

let timeBump = 0;

async function mockQuery(sqlRaw: string, params: any[] = []): Promise<{ rows: any[]; rowCount?: number }> {
  const sql = sqlRaw.replace(/\s+/g, ' ').trim();
  if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };

  if (sql.includes('FROM users WHERE firebase_uid = $1')) {
    const u = store.users.get(params[0]);
    return { rows: u ? [{ ...u, firebase_uid: u.id }] : [] };
  }

  if (sql.includes('FROM users u WHERE u.id = $2')) {
    const [pid, personId] = params;
    const circle = store.pca.find((a) => a.patient_id === pid)?.circle_id;
    const c = circle ? store.circles.get(circle) : null;
    const isConnected =
      c &&
      !c.terminated_at &&
      (c.owner_id === personId ||
        store.circleMembers.some((m) => m.circle_id === c.id && m.user_id === personId) ||
        store.relationships.some(
          (r) =>
            r.circle_id === c.id &&
            r.caregiver_id === personId &&
            (r.status === 'ACTIVE' || r.status === 'NOTICE_PERIOD') &&
            store.patientAssignments.some((a) => a.relationship_id === r.id && a.patient_id === pid && a.is_active),
        ));
    return { rows: isConnected ? [{ ok: 1 }] : [] };
  }

  // Care Circle & patient assignment guards
  if (sql.includes('FROM patient_assignments pa') && sql.includes('JOIN caregiver_relationships cr')) {
    const [cid, pid] = params;
    const rel = store.relationships.find((r) => r.caregiver_id === cid && (r.status === 'ACTIVE' || r.status === 'NOTICE_PERIOD'));
    const pa = rel && store.patientAssignments.find((a) => a.relationship_id === rel.id && a.patient_id === pid && a.is_active);
    const circle = rel && store.circles.get(rel.circle_id);
    return { rows: pa && circle && !circle.terminated_at ? [{ id: pa.id }] : [] };
  }

  if (sql.includes('FROM patient_circle_associations pca') && sql.includes('JOIN care_circles c')) {
    const [pid, uid] = params;
    const matching = store.pca
      .filter((a) => a.patient_id === pid)
      .map((a) => store.circles.get(a.circle_id))
      .filter((c): c is { id: string; owner_id: string; terminated_at: null } => Boolean(c && !c.terminated_at));

    if (sql.includes('WHERE c.id =')) {
      return { rows: [] };
    }
    if (sql.includes('m.circle_id = $1 AND m.user_id = $2') || sql.includes('SELECT c.id, c.owner_id FROM patient_circle_associations')) {
      return { rows: matching.map((c) => ({ id: c.id, owner_id: c.owner_id })) };
    }

    const ok = matching.some(
      (c) =>
        c.owner_id === uid ||
        store.circleMembers.some((m) => m.circle_id === c.id && m.user_id === uid),
    );
    return { rows: ok ? [{ circle_id: matching[0].id }] : [] };
  }

  if (sql.includes('FROM circle_permissions p JOIN care_circle_members m')) {
    const [cid, uid] = params;
    const mem = store.circleMembers.find((m) => m.circle_id === cid && m.user_id === uid);
    const u = store.users.get(uid);
    const hasPerm = mem && store.circlePermissions.some((p) => p.member_id === mem.id && p.permission_name === 'Manage Patient Memories');
    const roleOk = !sql.includes('NOT IN') || (u && u.role !== 'PATIENT' && u.role !== 'CAREGIVER');
    return { rows: hasPerm && roleOk ? [{ ok: 1 }] : [] };
  }

  // Media assets
  if (sql.startsWith('INSERT INTO patient_media_assets')) {
    const [id, patient_id, uploaded_by, scope, storage_backend, storage_key, mime_type, size_bytes, sha256, content_bytes] = params;
    store.media.set(id, {
      id,
      patient_id,
      uploaded_by,
      scope,
      storage_backend,
      storage_key,
      mime_type,
      size_bytes,
      sha256,
      content_bytes,
      created_at: new Date().toISOString(),
      deleted_at: null,
    });
    return { rows: [] };
  }

  if (sql.includes('FROM patient_media_assets WHERE')) {
    const [a, b, c] = params;
    const isPatientFirst = sql.includes('WHERE patient_id = $1');
    const pid = isPatientFirst ? a : b;
    const mid = isPatientFirst ? b : a;
    const row = store.media.get(mid);
    if (!row || row.patient_id !== pid || row.deleted_at) return { rows: [] };
    if (sql.includes('scope = $3') && row.scope !== c) return { rows: [] };
    if (sql.includes("scope IN ('MEMORY_PHOTO', 'MEMORY_VIDEO')") && !['MEMORY_PHOTO', 'MEMORY_VIDEO'].includes(row.scope)) return { rows: [] };
    return { rows: [row] };
  }

  if (sql.includes('SELECT media_asset_id, media_key FROM memories')) {
    const [pid, ids, paths] = params;
    const rows = store.memories.filter(
      (m) => m.patient_id === pid && ((m.media_asset_id && ids.includes(m.media_asset_id)) || (m.media_key && paths.includes(m.media_key))),
    );
    return { rows };
  }

  if (sql.startsWith('UPDATE patient_media_assets SET deleted_at = NOW()')) {
    const [pid, ids] = params;
    const deleted: any[] = [];
    for (const id of ids) {
      const r = store.media.get(id);
      if (r && r.patient_id === pid && !r.deleted_at) {
        r.deleted_at = new Date().toISOString();
        r.content_bytes = null;
        deleted.push(r);
      }
    }
    return { rows: deleted, rowCount: deleted.length };
  }

  // Memories CRUD
  if (sql.startsWith('INSERT INTO memories')) {
    const [patient_id, creator_id, title, media_type, media_key, media_asset_id, caption, associated_person_id] = params;
    const id = crypto.randomUUID();
    const ts = new Date(Date.now() + ++timeBump * 1000).toISOString();
    const rec = {
      id,
      patient_id,
      creator_id,
      title,
      media_type,
      media_key,
      media_asset_id,
      caption,
      associated_person_id,
      created_at: ts,
      updated_at: ts,
    };
    store.memories.push(rec);
    return { rows: [{ id }] };
  }

  if (sql.startsWith('SELECT * FROM memories WHERE id = $1 AND patient_id = $2')) {
    const m = store.memories.find((x) => x.id === params[0] && x.patient_id === params[1]);
    return { rows: m ? [{ ...m }] : [] };
  }

  if (sql.startsWith('UPDATE memories SET title = $1')) {
    const [title, media_type, media_key, media_asset_id, caption, associated_person_id, id, patient_id] = params;
    const m = store.memories.find((x) => x.id === id && x.patient_id === patient_id);
    if (!m) return { rows: [] };
    Object.assign(m, { title, media_type, media_key, media_asset_id, caption, associated_person_id, updated_at: new Date().toISOString() });
    return { rows: [m] };
  }

  if (sql.startsWith('DELETE FROM memories WHERE id = $1 AND patient_id = $2')) {
    const idx = store.memories.findIndex((x) => x.id === params[0] && x.patient_id === params[1]);
    if (idx >= 0) store.memories.splice(idx, 1);
    return { rows: [] };
  }

  if (sql.includes('FROM memories m JOIN users u_creator')) {
    const hydrate = (m: any) => {
      const c = store.users.get(m.creator_id);
      const a = m.associated_person_id ? store.users.get(m.associated_person_id) : null;
      return {
        ...m,
        creator_name: c?.name ?? 'User',
        creator_photo_url: c?.photo_url ?? null,
        associated_person_name: a?.name ?? null,
        associated_person_photo_url: a?.photo_url ?? null,
      };
    };

    if (sql.includes('WHERE m.id = $1 AND m.patient_id = $2')) {
      const m = store.memories.find((x) => x.id === params[0] && x.patient_id === params[1]);
      return { rows: m ? [hydrate(m)] : [] };
    }

    const pid = params[0];
    let pIdx = 1;
    let personFilter: string | undefined;
    let cursorTs: string | undefined;
    let cursorId: string | undefined;

    if (sql.includes('AND (m.creator_id =')) personFilter = params[pIdx++];
    if (sql.includes('(m.created_at, m.id) <')) {
      cursorTs = params[pIdx++];
      cursorId = params[pIdx++];
    } else if (sql.includes('m.created_at <')) {
      cursorTs = params[pIdx++];
    }
    const limitPlusOne = Number(params[pIdx]);

    let list = store.memories.filter((m) => m.patient_id === pid);
    if (personFilter) {
      list = list.filter((m) => m.creator_id === personFilter || m.associated_person_id === personFilter);
    }
    list.sort((a, b) => {
      const dt = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      return dt !== 0 ? dt : b.id.localeCompare(a.id);
    });
    if (cursorTs) {
      const cTime = new Date(cursorTs).getTime();
      list = list.filter((m) => {
        const mTime = new Date(m.created_at).getTime();
        if (cursorId) return mTime < cTime || (mTime === cTime && m.id < cursorId);
        return mTime < cTime;
      });
    }
    return { rows: list.slice(0, limitPlusOne).map(hydrate) };
  }

  // Fresh/unread markers
  if (sql.includes('FROM (SELECT $1::uuid AS patient_id, $2::uuid AS user_id) ctx')) {
    const [pid, uid] = params;
    const lastViewed = store.viewMarkers.get(`${uid}:${pid}`) ?? null;
    const unread = store.memories.filter(
      (m) =>
        m.patient_id === pid &&
        m.creator_id !== uid &&
        (!lastViewed || new Date(m.created_at).getTime() > new Date(lastViewed).getTime()),
    );
    const latest = unread.length
      ? unread.map((m) => m.created_at).sort().reverse()[0]
      : store.memories.filter((m) => m.patient_id === pid).map((m) => m.created_at).sort().reverse()[0] ?? null;
    return { rows: [{ last_viewed_at: lastViewed, unread_count: unread.length, latest_memory_at: latest }] };
  }

  if (sql.startsWith('INSERT INTO memory_view_markers')) {
    const [uid, pid] = params;
    const ts = new Date(Date.now() + ++timeBump * 1000).toISOString();
    store.viewMarkers.set(`${uid}:${pid}`, ts);
    return { rows: [{ last_viewed_at: ts }] };
  }

  // Relationships connected people query (family/caregivers)
  if (sql.includes('FROM patient_circle_associations pca') && sql.includes('care_circle_members ccm')) {
    const [pid] = params;
    if (pid !== UUIDS.patientA) return { rows: [] };
    const members = [
      ...store.circleMembers.filter((m) => m.role_in_circle === 'FAMILY').map((m) => store.users.get(m.user_id)),
      store.users.get(UUIDS.familyOwnerA),
    ]
      .filter(Boolean)
      .map((u) => ({ id: u.id, name: u.name, photo_url: u.photo_url, phone: u.phone, relationship_type: u.id === UUIDS.familyOwnerA ? 'Owner' : 'FAMILY', status: 'CONFIRMED', confirmed_at: '' }));
    return { rows: members };
  }

  throw new Error(`Unhandled mock SQL: ${sql}`);
}

(pool as any).query = mockQuery;
(pool as any).connect = async () => ({ query: mockQuery, release: () => undefined });

async function run() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', memoriesRouter);
  app.use('/api/v1/relationships', relationshipsRouter);
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as any;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  async function req(method: string, path: string, actorId: string, body?: any, headers: Record<string, string> = {}) {
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer mock-dev-${actorId}-token`,
        ...(!isForm && body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: isForm ? body : body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, headers: res.headers, res };
  }

  try {
    // 1. Authorization Matrix
    const textCreateForbidden = await req('POST', `/patients/${UUIDS.patientA}/memories`, UUIDS.familyReadOnlyA, { title: 'Blocked', media_type: 'TEXT' });
    assert.equal(textCreateForbidden.status, 403);

    const caregiverCreateBlocked = await req('POST', `/patients/${UUIDS.patientA}/memories`, UUIDS.caregiverA, { title: 'CG blocked', media_type: 'TEXT' });
    assert.equal(caregiverCreateBlocked.status, 403, 'Caregiver must be blocked even if stale permission row exists');

    const patientCreateBlocked = await req('POST', `/patients/${UUIDS.patientA}/memories`, UUIDS.patientA, { title: 'Self blocked', media_type: 'TEXT' });
    assert.equal(patientCreateBlocked.status, 403);

    const outsiderGetBlocked = await req('GET', `/patients/${UUIDS.patientA}/memories`, UUIDS.outsider);
    assert.equal(outsiderGetBlocked.status, 403);

    const crossPatientBlocked = await req('GET', `/patients/${UUIDS.patientA}/memories`, UUIDS.patientB);
    assert.equal(crossPatientBlocked.status, 403);
    console.log('  ✓ [PASS] 1. Authorization matrix blocks read-only family, caregiver, patient, outsider, and cross-patient');

    // 2. Private Photo & Short-Video Upload, Restart Persistence & Range Streaming
    const badForm = new FormData();
    badForm.append('mediaType', 'VIDEO');
    badForm.append('file', new Blob([PNG_BYTES], { type: 'image/png' }), 'not_a_video.png');
    const mismatchRes = await req('POST', `/patients/${UUIDS.patientA}/memories/media`, UUIDS.familyDelegateA, badForm);
    assert.equal(mismatchRes.status, 400);

    const photoForm = new FormData();
    photoForm.append('mediaType', 'PHOTO');
    photoForm.append('file', new Blob([PNG_BYTES], { type: 'image/png' }), 'tea.png');
    const photoUp = await req('POST', `/patients/${UUIDS.patientA}/memories/media`, UUIDS.familyDelegateA, photoForm);
    assert.equal(photoUp.status, 201);
    const photoJson: any = await photoUp.res.json();
    const photoMediaId = photoJson.data.mediaId;
    const photoMediaKey = photoJson.data.mediaKey;
    assert.equal(photoMediaKey, `/patients/${UUIDS.patientA}/memories/media/${photoMediaId}`);

    const videoForm = new FormData();
    videoForm.append('mediaType', 'VIDEO');
    videoForm.append('file', new Blob([MP4_BYTES], { type: 'video/mp4' }), 'walk.mp4');
    const videoUp = await req('POST', `/patients/${UUIDS.patientA}/memories/media`, UUIDS.familyOwnerA, videoForm);
    assert.equal(videoUp.status, 201);
    const videoJson: any = await videoUp.res.json();
    const videoMediaId = videoJson.data.mediaId;
    const videoMediaKey = videoJson.data.mediaKey;

    // Fresh service instance persistence + Range 206 streaming + outsider denial
    const freshMediaSvc = new PatientMediaService();
    const persisted = await freshMediaSvc.getMemoryMedia(UUIDS.patientA, videoMediaId);
    assert.deepEqual(persisted.buffer, MP4_BYTES);

    const rangeRes = await req('GET', videoMediaKey, UUIDS.patientA, undefined, { Range: 'bytes=0-11' });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('cache-control'), 'private, no-store');
    assert.equal(rangeRes.headers.get('content-range'), `bytes 0-11/${MP4_BYTES.length}`);
    assert.deepEqual(Buffer.from(await rangeRes.res.arrayBuffer()), MP4_BYTES.subarray(0, 12));

    const outsiderMediaRes = await req('GET', videoMediaKey, UUIDS.outsider);
    assert.equal(outsiderMediaRes.status, 403);
    console.log('  ✓ [PASS] 2. Private Photo/Video upload, MIME mismatch rejection, 206 byte-range streaming & auth verified');

    // 3. Create (snake_case DTO), local URI rejection, associated_person_id check
    const localUriRejected = await req('POST', `/patients/${UUIDS.patientA}/memories`, UUIDS.familyOwnerA, {
      title: 'Local URI',
      media_type: 'PHOTO',
      media_key: 'file:///tmp/x.jpg',
    });
    assert.equal(localUriRejected.status, 400);

    const badPersonRejected = await req('POST', `/patients/${UUIDS.patientA}/memories`, UUIDS.familyOwnerA, {
      title: 'Stranger tag',
      media_type: 'TEXT',
      associated_person_id: UUIDS.outsider,
    });
    assert.equal(badPersonRejected.status, 400);

    const photoMem = await req('POST', `/patients/${UUIDS.patientA}/memories`, UUIDS.familyDelegateA, {
      title: 'Morning Tea',
      media_type: 'PHOTO',
      media_key: photoMediaKey,
      media_asset_id: photoMediaId,
      caption: 'Smiling on the porch',
      associated_person_id: UUIDS.caregiverA,
    });
    assert.equal(photoMem.status, 201);
    const photoMemId = (await photoMem.res.json() as any).data.memory.id;

    const videoMem = await req('POST', `/patients/${UUIDS.patientA}/memories`, UUIDS.familyOwnerA, {
      title: 'Garden Walk',
      media_type: 'VIDEO',
      media_key: videoMediaKey,
      media_asset_id: videoMediaId,
      caption: 'Sunny afternoon',
    });
    assert.equal(videoMem.status, 201);
    const videoMemId = (await videoMem.res.json() as any).data.memory.id;

    const textMem = await req('POST', `/patients/${UUIDS.patientA}/memories`, UUIDS.familyOwnerA, {
      title: 'Family Joke',
      media_type: 'TEXT',
      caption: 'You laughed so hard today',
    });
    assert.equal(textMem.status, 201);
    console.log('  ✓ [PASS] 3. Snake-case memory creation, validation, connected person tagging & socket emit verified');

    // 4. Pagination & personId filter + Legacy preservation
    const page1 = await req('GET', `/patients/${UUIDS.patientA}/memories?limit=2`, UUIDS.patientA);
    assert.equal(page1.status, 200);
    const p1Json: any = await page1.res.json();
    assert.equal(p1Json.data.memories.length, 2);
    assert.equal(p1Json.data.has_more, true);

    const page2 = await req('GET', `/patients/${UUIDS.patientA}/memories?limit=2&cursor=${encodeURIComponent(p1Json.data.next_cursor)}`, UUIDS.patientA);
    const p2Json: any = await page2.res.json();
    assert.equal(p2Json.data.memories.length, 2);
    assert.ok(p2Json.data.memories.some((m: any) => m.id === UUIDS.legacyMemId && m.media_key.startsWith('https://legacy-cdn.example.com')), 'Legacy HTTPS memory preserved');

    const byCaregiver = await req('GET', `/patients/${UUIDS.patientA}/memories?personId=${UUIDS.caregiverA}`, UUIDS.patientA);
    const cgJson: any = await byCaregiver.res.json();
    assert.equal(cgJson.data.memories.length, 1);
    assert.equal(cgJson.data.memories[0].id, photoMemId);

    const badCursor = await req('GET', `/patients/${UUIDS.patientA}/memories?cursor=bad-date`, UUIDS.patientA);
    assert.equal(badCursor.status, 400);
    console.log('  ✓ [PASS] 4. Cursor pagination, personId filtering, legacy HTTPS preservation & invalid cursor check verified');

    // 5. Edit (PATCH preserves media on metadata-only edit) & Safe Orphan Cleanup + Delete
    const patchMeta = await req('PATCH', `/patients/${UUIDS.patientA}/memories/${photoMemId}`, UUIDS.familyDelegateA, {
      title: 'Warm Morning Tea',
      caption: 'Updated note',
    });
    assert.equal(patchMeta.status, 200);
    const patchedJson: any = await patchMeta.res.json();
    assert.equal(patchedJson.data.memory.media_key, photoMediaKey, 'Metadata-only PATCH must preserve media_key');

    // Orphan delete must refuse to delete still-referenced asset, but deletes unreferenced orphan
    const orphanBlocked = await req('DELETE', `/patients/${UUIDS.patientA}/memories/media/${photoMediaId}`, UUIDS.familyDelegateA);
    assert.equal((await orphanBlocked.res.json() as any).data.deleted, false);

    // Revoke delegate permission -> delete must return 403!
    store.circlePermissions = store.circlePermissions.filter((p) => p.member_id !== UUIDS.memDelegate);
    const revokedDelete = await req('DELETE', `/patients/${UUIDS.patientA}/memories/${photoMemId}`, UUIDS.familyDelegateA);
    assert.equal(revokedDelete.status, 403, 'Revoked delegate must lose delete authority immediately');

    // Owner deletes video memory -> deletes both memory and its unreferenced asset
    const ownerDel = await req('DELETE', `/patients/${UUIDS.patientA}/memories/${videoMemId}`, UUIDS.familyOwnerA);
    assert.equal(ownerDel.status, 200);
    const deletedMediaAfterDel = await req('GET', videoMediaKey, UUIDS.patientA);
    assert.equal(deletedMediaAfterDel.status, 404, 'Deleted memory unreferenced media asset is purged');
    console.log('  ✓ [PASS] 5. PATCH metadata preservation, orphan cleanup safety, revocation enforcement & DELETE purge verified');

    // 6. Per-user persistent Unread / View markers
    const unread1 = await (await req('GET', `/patients/${UUIDS.patientA}/memories/unread-status`, UUIDS.patientA)).res.json() as any;
    assert.equal(unread1.data.hasUnread, true);
    assert.ok(unread1.data.unreadCount >= 2);

    const marked = await req('POST', `/patients/${UUIDS.patientA}/memories/viewed`, UUIDS.patientA);
    assert.equal(marked.status, 200);

    const unread2 = await (await req('GET', `/patients/${UUIDS.patientA}/memories/unread-status`, UUIDS.patientA)).res.json() as any;
    assert.equal(unread2.data.hasUnread, false);

    // New memory makes unread true again for patientA
    await req('POST', `/patients/${UUIDS.patientA}/memories`, UUIDS.familyOwnerA, { title: 'Brand new note', media_type: 'TEXT' });
    const unread3 = await (await req('GET', `/patients/${UUIDS.patientA}/memories/unread-status`, UUIDS.patientA)).res.json() as any;
    assert.equal(unread3.data.hasUnread, true);
    assert.ok(emittedEvents.some((e) => e.event === 'memory:created' && e.room === `patient:${UUIDS.patientA}`));
    assert.ok(emittedEvents.some((e) => e.event === 'memory:deleted' && e.room === `patient:${UUIDS.patientA}`));
    console.log('  ✓ [PASS] 6. Per-user persistent unread markers & realtime Socket.IO events verified');
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error('❌ Batch 02 backend suite failed:', err);
  process.exit(1);
});
