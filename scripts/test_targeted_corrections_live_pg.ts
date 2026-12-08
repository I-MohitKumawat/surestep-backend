/**
 * SureStep Backend — scripts/test_targeted_corrections_live_pg.ts
 *
 * Tests against isolated local PostgreSQL databases (name ending in `_test`):
 *   Mode 1 (`--mode=populated-pre036`):
 *     Applies 001..035, seeds historical pre-036 completion + event rows,
 *     applies 036..037, and verifies historical `server_received_at IS NULL`
 *     (never backfilled with migration NOW()), while new completions populate
 *     `server_received_at` cleanly.
 *   Mode 2 (`--mode=fresh-e2e`):
 *     Applies all 001..037 on an empty DB and verifies:
 *       1. Overdue non-medication (`EXERCISE`) completion allowed with
 *          `is_late_completion = TRUE`, preserving actual timestamp + idempotency;
 *          overdue `MEDICATION` online completion blocked (`400 INVALID_STATE`);
 *          offline pre-expiry retroactive `EXERCISE` preserves `is_late_completion = FALSE`.
 *       2. Persistent revocable `member_location_consents` (default FALSE),
 *          ping rejection when unconsented or inaccurate, multi-caregiver + family
 *          markers in `care-circle-map`, stale/low-accuracy filtering, immediate
 *          coordinate cleanup & socket broadcast on revocation, and trail filtering.
 *       3. SOS lifecycle distinction (`incident_created`, `in_app_notifications_created`,
 *          `push_provider_accepted`, `confirmed_delivery`).
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { io as createSocketClient, type Socket } from 'socket.io-client';

const rawDbUrl = process.env.DATABASE_URL || '';
if (!rawDbUrl) {
  console.error('❌ Refusing to run: DATABASE_URL must be set to an isolated *_test DB.');
  process.exit(1);
}
const parsedDbUrl = new URL(rawDbUrl.replace(/^postgresql:/, 'postgres:'));
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!['127.0.0.1', 'localhost'].includes(parsedDbUrl.hostname) || !dbName.endsWith('_test')) {
  console.error(`❌ Refusing to run against non-test DB (${parsedDbUrl.hostname}/${dbName}).`);
  process.exit(1);
}

const modeArg = process.argv.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'fresh-e2e';

import { adminAuth } from '../config/firebase';
import pool from '../db/config';
import { runMigrations, splitSqlStatements } from '../db/migrator';
import { app, httpServer, io } from '../server';
import { authoritativeRoutinesService } from '../modules/routines/authoritative-routines.service';

const tokenDirectory = new Map<string, { uid: string; phone_number?: string; email?: string }>();
(adminAuth as any).verifyIdToken = async (token: string) => {
  const claim = tokenDirectory.get(token);
  if (!claim) {
    const err: any = new Error('Invalid token');
    err.code = 'auth/argument-error';
    throw err;
  }
  return claim;
};
(adminAuth as any).deleteUser = async () => undefined;

async function reqJson(
  base: string,
  method: string,
  urlPath: string,
  token?: string | null,
  body?: any,
): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

function waitForEvent<T = any>(socket: Socket, event: string, timeoutMs = 4000): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for socket event "${event}"`));
    }, timeoutMs);
    const handler = (d: T) => {
      clearTimeout(t);
      socket.off(event, handler);
      resolve(d);
    };
    socket.on(event, handler);
  });
}

async function seedAuthUser(opts: {
  role: 'PATIENT' | 'FAMILY' | 'CAREGIVER';
  name: string;
  phone: string;
}) {
  const uid = `pgtest_${opts.role.toLowerCase()}_${crypto.randomUUID().slice(0, 8)}`;
  const token = `tok_${uid}`;
  tokenDirectory.set(token, { uid, phone_number: opts.phone });
  const res = await pool.query(
    `INSERT INTO users (firebase_uid, role, name, phone)
     VALUES ($1, $2, $3, $4)
     RETURNING id, role, name, phone`,
    [uid, opts.role, opts.name, opts.phone],
  );
  return { ...res.rows[0], token, uid };
}

async function applySqlFile(filePath: string) {
  const sql = fs.readFileSync(filePath, 'utf8');
  for (const stmt of splitSqlStatements(sql)) {
    try {
      await pool.query(stmt);
    } catch (err: any) {
      const isDup =
        err.code === '42710' ||
        err.code === '42P07' ||
        err.code === '42701' ||
        err.message?.includes('already exists');
      if (!isDup) throw err;
    }
  }
}

async function runPopulatedPre036Test() {
  console.log('══ Mode: populated-pre036 ═════════════════════════════════════════════');
  const migrationsDir = path.resolve(__dirname, '../db/migrations');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  const pre036 = files.filter((f) => f < '036_');
  const post035 = files.filter((f) => f >= '036_');

  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  for (const f of pre036) {
    await applySqlFile(path.join(migrationsDir, f));
    await pool.query(`INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING`, [f]);
  }

  // Verify pre-036 schema does NOT yet have server_received_at
  const colBefore = await pool.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_name = 'routine_completions' AND column_name = 'server_received_at'`,
  );
  assert.equal(colBefore.rows.length, 0, 'Pre-036 DB must not have server_received_at yet');

  // Seed historical rows written BEFORE migration 036 existed
  const pat = await seedAuthUser({ role: 'PATIENT', name: 'Pre036 Patient', phone: '+919900001001' });
  await pool.query(
    `INSERT INTO patient_profiles (user_id, onboarding_source) VALUES ($1, 'SELF')`,
    [pat.id],
  );
  const defRes = await pool.query(
    `INSERT INTO routine_definitions (patient_id, title, category, schedule_pattern, created_by)
     VALUES ($1, 'Historical Walk', 'EXERCISE', '{"frequency":"DAILY","times":["08:00"]}'::jsonb, $1)
     RETURNING id`,
    [pat.id],
  );
  const routineId = defRes.rows[0].id;
  const histCompletedAt = '2026-10-01T08:15:00.000Z';

  const occHistRes = await pool.query(
    `INSERT INTO routine_occurrences (routine_id, patient_id, scheduled_date, scheduled_time, status, completed_at)
     VALUES ($1, $2, '2026-10-01', '08:00:00', 'COMPLETED', $3::timestamptz)
     RETURNING id`,
    [routineId, pat.id, histCompletedAt],
  );
  const occHistId = occHistRes.rows[0].id;

  await pool.query(
    `INSERT INTO routine_completions (occurrence_id, completed_by, completion_source, completed_at)
     VALUES ($1, $2, 'PATIENT_SELF', $3::timestamptz)`,
    [occHistId, pat.id, histCompletedAt],
  );
  await pool.query(
    `INSERT INTO routine_completion_events (occurrence_id, routine_id, patient_id, event_type, actor_id, actor_role, completion_source, occurred_at)
     VALUES ($1, $2, $3, 'COMPLETED', $3, 'PATIENT', 'PATIENT_SELF', $4::timestamptz)`,
    [occHistId, routineId, pat.id, histCompletedAt],
  );

  // Now run migrations 036 & 037 on the populated DB
  const migRes = await runMigrations();
  for (const f of post035) {
    assert(migRes.applied.includes(f), `Expected migration ${f} to be applied`);
  }

  // Assert historical rows keep server_received_at = NULL (never fabricated as migration NOW())
  const histComp = await pool.query(
    `SELECT completed_at, server_received_at, is_late_completion FROM routine_completions WHERE occurrence_id = $1`,
    [occHistId],
  );
  assert.equal(histComp.rows.length, 1);
  assert.equal(histComp.rows[0].server_received_at, null, 'Historical completion MUST keep server_received_at = NULL');
  assert.equal(histComp.rows[0].is_late_completion, false);

  const histEvt = await pool.query(
    `SELECT occurred_at, server_received_at, is_late_completion FROM routine_completion_events WHERE occurrence_id = $1`,
    [occHistId],
  );
  assert.equal(histEvt.rows.length, 1);
  assert.equal(histEvt.rows[0].server_received_at, null, 'Historical completion event MUST keep server_received_at = NULL');

  // Create a post-036 completion and verify server_received_at IS populated accurately
  const occNewRes = await pool.query(
    `INSERT INTO routine_occurrences (routine_id, patient_id, scheduled_date, scheduled_time, status)
     VALUES ($1, $2, '2026-12-08', '08:00:00', 'ONGOING')
     RETURNING id`,
    [routineId, pat.id],
  );
  const occNewId = occNewRes.rows[0].id;
  await authoritativeRoutinesService.signOffOccurrence(
    pat.id,
    routineId,
    occNewId,
    pat as any,
    'Done after 036',
  );
  const newComp = await pool.query(
    `SELECT server_received_at, is_late_completion FROM routine_completions WHERE occurrence_id = $1`,
    [occNewId],
  );
  assert(newComp.rows[0].server_received_at instanceof Date, 'Post-036 completion must set server_received_at');
  assert.equal(newComp.rows[0].is_late_completion, false);

  console.log('✅ PASS populated-pre036: Historical server_received_at preserved as NULL; new completions recorded cleanly.');
}

async function runFreshE2ETest() {
  console.log('══ Mode: fresh-e2e ════════════════════════════════════════════════════');
  const mig = await runMigrations();
  assert(mig.applied.includes('036_routine_completion_timestamps.sql'), 'Fresh DB applied migration 036');
  assert(mig.applied.includes('037_late_completion_and_member_location_consent.sql'), 'Fresh DB applied migration 037');

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = (httpServer.address() as any).port;
  const origin = `http://127.0.0.1:${port}`;
  const apiBase = `${origin}/api/v1`;

  let socket: Socket | null = null;
  try {
    // ── Seed identities & Circle ──
    const patient = await seedAuthUser({ role: 'PATIENT', name: 'Meera Patient', phone: '+919911001001' });
    const owner = await seedAuthUser({ role: 'FAMILY', name: 'Arun Owner', phone: '+919911001002' });
    const cg1 = await seedAuthUser({ role: 'CAREGIVER', name: 'Kiran CG1', phone: '+919911001003' });
    const cg2 = await seedAuthUser({ role: 'CAREGIVER', name: 'Maya CG2', phone: '+919911001004' });
    const outsider = await seedAuthUser({ role: 'CAREGIVER', name: 'Outside User', phone: '+919911001005' });

    await pool.query(
      `INSERT INTO patient_profiles (user_id, onboarding_source, location_sharing_enabled) VALUES ($1, 'SELF', TRUE)`,
      [patient.id],
    );
    const circleRes = await pool.query(
      `INSERT INTO care_circles (name, owner_id) VALUES ('Test Circle', $1) RETURNING id`,
      [owner.id],
    );
    const circleId = circleRes.rows[0].id;
    await pool.query(
      `INSERT INTO patient_circle_associations (patient_id, circle_id, associated_by) VALUES ($1, $2, $3)`,
      [patient.id, circleId, owner.id],
    );
    await pool.query(
      `INSERT INTO care_circle_members (circle_id, user_id, role_in_circle) VALUES ($1, $2, 'OWNER')`,
      [circleId, owner.id],
    );

    for (const cg of [cg1, cg2]) {
      await pool.query(
        `INSERT INTO care_circle_members (circle_id, user_id, role_in_circle) VALUES ($1, $2, 'CAREGIVER')`,
        [circleId, cg.id],
      );
      const rel = await pool.query(
        `INSERT INTO caregiver_relationships (circle_id, caregiver_id, status) VALUES ($1, $2, 'ACTIVE') RETURNING id`,
        [circleId, cg.id],
      );
      await pool.query(
        `INSERT INTO patient_assignments (relationship_id, patient_id, assigned_by, is_active) VALUES ($1, $2, $3, TRUE)`,
        [rel.rows[0].id, patient.id, owner.id],
      );
    }

    // ── 1. Overdue Non-Medication vs Medication Policy ──
    const exDef = await pool.query(
      `INSERT INTO routine_definitions (patient_id, title, category, schedule_pattern, schedule_timezone, created_by)
       VALUES ($1, 'Morning Walk', 'EXERCISE', '{"frequency":"DAILY","times":["07:00"]}'::jsonb, 'Asia/Kolkata', $1)
       RETURNING id`,
      [patient.id],
    );
    const medDef = await pool.query(
      `INSERT INTO routine_definitions (patient_id, title, category, schedule_pattern, schedule_timezone, created_by)
       VALUES ($1, 'BP Tablet', 'MEDICATION', '{"frequency":"DAILY","times":["07:00"]}'::jsonb, 'Asia/Kolkata', $1)
       RETURNING id`,
      [patient.id],
    );

    const exOverdueOcc = (
      await pool.query(
        `INSERT INTO routine_occurrences (routine_id, patient_id, scheduled_date, scheduled_time, status)
         VALUES ($1, $2, '2026-12-08', '07:00:00', 'OVERDUE') RETURNING id`,
        [exDef.rows[0].id, patient.id],
      )
    ).rows[0].id;
    const medOverdueOcc = (
      await pool.query(
        `INSERT INTO routine_occurrences (routine_id, patient_id, scheduled_date, scheduled_time, status)
         VALUES ($1, $2, '2026-12-08', '07:00:00', 'OVERDUE') RETURNING id`,
        [medDef.rows[0].id, patient.id],
      )
    ).rows[0].id;
    const exRetroOcc = (
      await pool.query(
        `INSERT INTO routine_occurrences (routine_id, patient_id, scheduled_date, scheduled_time, status)
         VALUES ($1, $2, '2026-12-07', '07:00:00', 'OVERDUE') RETURNING id`,
        [exDef.rows[0].id, patient.id],
      )
    ).rows[0].id;

    // 1a. Overdue MEDICATION rejected online (400 INVALID_STATE)
    const medFail = await reqJson(apiBase, 'POST', `/routines/occurrences/${medOverdueOcc}/sign-off`, patient.token, {});
    assert.equal(medFail.status, 400);
    assert.equal(medFail.json?.error?.code, 'INVALID_STATE');

    // 1b. Overdue EXERCISE allowed online with client op + is_late_completion = TRUE
    const lateSign = await reqJson(apiBase, 'POST', `/routines/occurrences/${exOverdueOcc}/sign-off`, patient.token, {
      clientOpId: 'op-late-ex-1',
      notes: 'Completed later',
    });
    assert.equal(lateSign.status, 200);
    assert.equal(lateSign.json?.data?.completion?.is_late_completion, true);
    assert.equal(lateSign.json?.data?.event?.is_late_completion, true);

    // 1c. Idempotent replay returns same event without duplicating
    const lateReplay = await reqJson(apiBase, 'POST', `/routines/occurrences/${exOverdueOcc}/sign-off`, patient.token, {
      clientOpId: 'op-late-ex-1',
    });
    assert.equal(lateReplay.status, 200);
    assert.equal(lateReplay.json?.data?.idempotentReplay, true);

    // 1d. Offline pre-expiry completion (< 60m after 07:00 IST = 01:30Z -> 01:45Z = 07:15 IST) keeps is_late_completion = FALSE
    const retroClientIso = '2026-12-07T01:45:00.000Z';
    const retroRes = await reqJson(apiBase, 'POST', `/routines/occurrences/${exRetroOcc}/sign-off`, patient.token, {
      clientOpId: 'op-retro-ontime-1',
      clientCompletedAt: retroClientIso,
    });
    assert.equal(retroRes.status, 200);
    assert.equal(retroRes.json?.data?.completion?.is_late_completion, false);
    assert.equal(new Date(retroRes.json?.data?.completion?.completed_at).toISOString(), retroClientIso);
    assert.ok(retroRes.json?.data?.completion?.server_received_at);

    console.log('  ✓ [PASS] 1. Overdue non-medication completion, medication block, timestamps & idempotency verified');

    // ── 2. Member Location Sharing Consent, Revocation, Multi-Caregiver & Trail Filtering ──
    const defaultConsent = await reqJson(apiBase, 'GET', '/location/member/consent', cg1.token);
    assert.equal(defaultConsent.status, 200);
    assert.equal(defaultConsent.json?.data?.consent?.sharing_enabled, false, 'Consent defaults to FALSE');

    // Posting ping BEFORE persistent opt-in must be skipped even with payload consent_granted=true
    const unconsentedPing = await reqJson(apiBase, 'POST', '/location/ping', cg1.token, {
      lat: 12.9716,
      lng: 77.5946,
      accuracy_m: 15,
      recorded_at: new Date().toISOString(),
      consent_granted: true,
    });
    assert.equal(unconsentedPing.status, 200);
    assert.equal(unconsentedPing.json?.data?.skipped, true);
    assert.equal(unconsentedPing.json?.data?.reason, 'MEMBER_CONSENT_DISABLED');

    // Connect Family Owner WebSocket to patient:<id> room
    socket = createSocketClient(origin, {
      auth: { token: owner.token },
      transports: ['websocket'],
      forceNew: true,
    });
    await waitForEvent(socket, 'connect');
    socket.emit('join:patient', patient.id);
    await new Promise((r) => setTimeout(r, 150));

    // Opt in BOTH Caregivers and Owner
    for (const m of [cg1, cg2, owner]) {
      const optRes = await reqJson(apiBase, 'PATCH', '/location/member/consent', m.token, { sharing_enabled: true });
      assert.equal(optRes.status, 200);
      assert.equal(optRes.json?.data?.consent?.sharing_enabled, true);
    }

    // Inaccurate caregiver ping (>50m) skipped server-side
    const lowAccRes = await reqJson(apiBase, 'POST', '/location/ping', cg1.token, {
      lat: 12.9716,
      lng: 77.5946,
      accuracy_m: 140,
      recorded_at: new Date().toISOString(),
      consent_granted: true,
    });
    assert.equal(lowAccRes.status, 200);
    assert.equal(lowAccRes.json?.data?.skipped, true);
    assert.equal(lowAccRes.json?.data?.reason, 'LOW_ACCURACY_OR_INVALID_SAMPLE');

    // Valid accurate fresh pings for CG1, CG2, Owner
    const nowIso = new Date().toISOString();
    assert.equal((await reqJson(apiBase, 'POST', '/location/ping', cg1.token, { lat: 12.9720, lng: 77.5950, accuracy_m: 12, recorded_at: nowIso, consent_granted: true })).status, 201);
    assert.equal((await reqJson(apiBase, 'POST', '/location/ping', cg2.token, { lat: 12.9730, lng: 77.5960, accuracy_m: 14, recorded_at: nowIso, consent_granted: true })).status, 201);
    assert.equal((await reqJson(apiBase, 'POST', '/location/ping', owner.token, { lat: 12.9710, lng: 77.5940, accuracy_m: 10, recorded_at: nowIso, consent_granted: true })).status, 201);

    // Unauthorized outsider denied (403)
    assert.equal((await reqJson(apiBase, 'GET', `/location/patient/${patient.id}/care-circle-map`, outsider.token)).status, 403);
    assert.equal((await reqJson(apiBase, 'GET', `/location/patient/${patient.id}/trail`, outsider.token)).status, 403);

    // Both Owner and Caregiver maps see ALL authorized consented caregivers + family members
    for (const viewerTok of [owner.token, cg1.token]) {
      const mapRes = await reqJson(apiBase, 'GET', `/location/patient/${patient.id}/care-circle-map`, viewerTok);
      assert.equal(mapRes.status, 200);
      const mapData = mapRes.json.data;
      assert.equal(mapData.caregivers.length, 2, 'Both assigned caregivers returned (no LIMIT 1 loss)');
      assert(mapData.caregivers.every((c: any) => c.location_available === true && c.lat != null));
      assert.equal(mapData.familyMembers.length, 1);
      assert.equal(mapData.familyMembers[0].location_available, true);
    }

    // Stale (>30 min) sample forced in user_locations for CG2 -> masked server-side!
    await pool.query(
      `UPDATE user_locations SET recorded_at = NOW() - INTERVAL '45 minutes' WHERE user_id = $1`,
      [cg2.id],
    );
    const staleCheckMap = await reqJson(apiBase, 'GET', `/location/patient/${patient.id}/care-circle-map`, owner.token);
    const cg2Entry = staleCheckMap.json.data.caregivers.find((c: any) => c.id === cg2.id);
    assert.equal(cg2Entry.location_available, false, 'Stale >30m member location must not be exposed');
    assert.equal(cg2Entry.lat, null);

    // Revoke CG1 consent -> immediate socket broadcast + DB deletion + coordinates masked
    const consentEvtPromise = waitForEvent(socket, 'care-circle:member-consent');
    const revokeRes = await reqJson(apiBase, 'PATCH', '/location/member/consent', cg1.token, { sharing_enabled: false });
    assert.equal(revokeRes.status, 200);
    const consentEvt = await consentEvtPromise;
    assert.equal(consentEvt.user_id, cg1.id);
    assert.equal(consentEvt.sharing_enabled, false);

    const ulAfterRevoke = await pool.query(`SELECT 1 FROM user_locations WHERE user_id = $1`, [cg1.id]);
    assert.equal(ulAfterRevoke.rows.length, 0, 'Revocation immediately deletes user_locations row');

    const mapAfterRevoke = await reqJson(apiBase, 'GET', `/location/patient/${patient.id}/care-circle-map`, owner.token);
    const cg1After = mapAfterRevoke.json.data.caregivers.find((c: any) => c.id === cg1.id);
    assert.equal(cg1After.sharing_enabled, false);
    assert.equal(cg1After.lat, null);

    // Suspending CG1 relationship revokes live access (403) even if still listed historically
    await pool.query(
      `UPDATE caregiver_relationships SET status = 'SUSPENDED' WHERE circle_id = $1 AND caregiver_id = $2`,
      [circleId, cg1.id],
    );
    const suspendedMapAccess = await reqJson(apiBase, 'GET', `/location/patient/${patient.id}/care-circle-map`, cg1.token);
    assert.equal(suspendedMapAccess.status, 403, 'Suspended caregiver must be denied live map access');
    // Restore ACTIVE status for subsequent SOS count check
    await pool.query(
      `UPDATE caregiver_relationships SET status = 'ACTIVE' WHERE circle_id = $1 AND caregiver_id = $2`,
      [circleId, cg1.id],
    );

    // Patient trail filtering: insert good, low-acc (>50m), stale (>6h), and future (+10m) pings
    await pool.query(
      `INSERT INTO location_pings (patient_id, lat, lng, accuracy_m, recorded_at) VALUES
       ($1, 12.9716, 77.5946, 10, NOW() - INTERVAL '5 minutes'),
       ($1, 12.9720, 77.5950, 12, NOW() - INTERVAL '2 minutes'),
       ($1, 12.9800, 77.6000, 120, NOW() - INTERVAL '1 minute'),
       ($1, 12.9900, 77.6100, 10, NOW() - INTERVAL '8 hours'),
       ($1, 12.9950, 77.6150, 10, NOW() + INTERVAL '15 minutes')`,
      [patient.id],
    );
    const trailRes = await reqJson(apiBase, 'GET', `/location/patient/${patient.id}/trail`, owner.token);
    assert.equal(trailRes.status, 200);
    assert.equal(trailRes.json.data.pings.length, 2, 'Only reliable fresh non-future pings returned in trail');
    assert(trailRes.json.data.pings.every((p: any) => Number(p.accuracy_m) <= 50));

    console.log('  ✓ [PASS] 2. Member consent enforcement, live revocation, multi-caregiver map & trail filtering verified');

    // ── 3. SOS Lifecycle Distinction (Incident vs In-App Created vs Push Accepted vs Confirmed Delivery) ──
    const sosRes = await reqJson(apiBase, 'POST', `/alerts/sos/patient/${patient.id}`, patient.token);
    assert.equal(sosRes.status, 200);
    const d = sosRes.json.data.delivery;
    assert.equal(d.incident_created, true);
    assert.equal(d.external_recipient_count, 3, 'Owner + CG1 + CG2');
    assert.equal(d.in_app_notifications_created, 3);
    assert.equal(d.push_tokens_attempted, 0);
    assert.equal(d.push_provider_accepted, false);
    assert.equal(d.confirmed_delivery, false, 'In-app DB notification must NEVER report confirmed device delivery');
    assert.equal(d.delivery_status, 'in_app_created_only');
    assert.match(sosRes.json.data.message, /not confirmed/i);

    console.log('  ✓ [PASS] 3. SOS incident / in-app / push-provider / confirmed-delivery separation verified');
    console.log('\n✅ TARGETED CORRECTIONS LIVE POSTGRESQL E2E SUITE PASSED');
  } finally {
    socket?.disconnect();
    io.close();
    httpServer.close();
  }
}

(async () => {
  try {
    if (modeArg === 'populated-pre036') {
      await runPopulatedPre036Test();
    } else {
      await runFreshE2ETest();
    }
    await pool.end();
    process.exit(0);
  } catch (err) {
    console.error('❌ Live PG test failed:', err);
    await pool.end().catch(() => undefined);
    process.exit(1);
  }
})();
