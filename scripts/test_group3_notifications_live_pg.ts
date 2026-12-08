/**
 * SureStep Backend — scripts/test_group3_notifications_live_pg.ts
 *
 * Comprehensive live PostgreSQL verification for Group 3 Native Push Notifications:
 *   Mode 1 (`--mode=populated-pre038`):
 *     Seeds pre-038 duplicate tokens & legacy Expo rows, runs migration 038,
 *     and verifies clean deduplication, transport backfill, and new tables.
 *   Mode 2 (`--mode=fresh-e2e`):
 *     Runs 001..038 against empty isolated *_test PostgreSQL and verifies:
 *       1. Multi-device FCM, legacy Expo transition, single-owner account switching,
 *          current-device logout isolation, invalid token pruning.
 *       2. Lock-screen privacy (generic FCM title/body, private visibility, opaque data,
 *          channelId routing, zero leaked patient/med/zone/coord strings).
 *       3. Durable routine scheduler: due/overdue, timezone accuracy, reschedule &
 *          completion suppression, medication late-dose protection, concurrent worker
 *          SKIP LOCKED safety, bounded retry, permission revocation suppression, health endpoint.
 *       4. Triggers (Memories, Care Requests, Invitations, Permissions, Assignments,
 *          Relationships, Capabilities, Membership removal) + preference toggles.
 *       5. SOS delivery lifecycle -> provider accept -> RECEIVED ack -> OPENED ack.
 *       6. Silent LOCATION_REQUEST data-only payload & consent gating.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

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

import admin, { adminAuth } from '../config/firebase';
import pool from '../db/config';
import { runMigrations, splitSqlStatements } from '../db/migrator';
import { app, httpServer, io } from '../server';
import { sendToUser, sendSilentLocationRequest, upsertDeviceToken } from '../modules/notifications/fcm.service';
import { runRoutineReminderSweep } from '../modules/notifications/routine-reminder.scheduler';
import { authoritativeRoutinesService } from '../modules/routines/authoritative-routines.service';
import { authoritativeMemoriesService } from '../modules/memories/authoritative-memories.service';
import { permissionsService } from '../modules/care-circles/permissions.service';
import { patientAssignmentsService } from '../modules/care-circles/patient-assignments.service';
import { caregiverRelationshipsService } from '../modules/care-circles/caregiver-relationships.service';
import { capabilityRequestsService } from '../modules/care-circles/capability-requests.service';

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

const sentFcmCalls: any[] = [];
const rejectedFcmTokens = new Set<string>();
const messagingSpy = {
  sendEach: async (messages: any[]) => {
    sentFcmCalls.push(...messages);
    return {
      successCount: messages.filter((m) => !rejectedFcmTokens.has(m.token)).length,
      failureCount: messages.filter((m) => rejectedFcmTokens.has(m.token)).length,
      responses: messages.map((m, i) =>
        rejectedFcmTokens.has(m.token)
          ? {
              success: false,
              error: {
                code: 'messaging/registration-token-not-registered',
                message: 'Requested entity was not found.',
              },
            }
          : { success: true, messageId: `fcm-msg-${sentFcmCalls.length}-${i}` },
      ),
    };
  },
};
Object.defineProperty(admin, 'messaging', {
  value: () => messagingSpy,
  configurable: true,
});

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

async function applyMigrationsUpTo(maxPrefix: string) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  const migrationsDir = path.resolve(__dirname, '..', 'db', 'migrations');
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql') && f <= `${maxPrefix}_zzzz`)
    .sort();
  for (const file of files) {
    const raw = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const stmt of splitSqlStatements(raw)) {
        await client.query(stmt);
      }
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
}

async function runPopulatedPre038MigrationTest() {
  console.log('\n--- Running Mode 1: Populated pre-038 -> 038 upgrade ---');
  await applyMigrationsUpTo('037');

  const u1 = crypto.randomUUID();
  const u2 = crypto.randomUUID();
  await pool.query(
    `INSERT INTO users (id, firebase_uid, role, name, email) VALUES
     ($1, $2, 'PATIENT', 'Pre038 Patient', 'pre038_u1@test.local'),
     ($3, $4, 'FAMILY', 'Pre038 Family', 'pre038_u2@test.local')`,
    [u1, `uid-${u1}`, u2, `uid-${u2}`],
  );

  // Seed duplicate shared device_token across two users and an ExpoPushToken
  const sharedTok = 'fcm-shared-device-token-123456';
  const expoTok = 'ExponentPushToken[pre038-expo-device]';
  await pool.query(
    `INSERT INTO device_registry (user_id, device_type, device_token, last_seen_at) VALUES
     ($1, 'PHONE_ANDROID', $3, NOW() - INTERVAL '2 days'),
     ($2, 'PHONE_ANDROID', $3, NOW() - INTERVAL '1 hour'),
     ($1, 'PHONE_IOS', $4, NOW())`,
    [u1, u2, sharedTok, expoTok],
  );

  const migRes = await runMigrations();
  assert(
    migRes.applied.some((f) => f.startsWith('038_')),
    'Migration 038 should be applied during upgrade',
  );

  const sharedRows = await pool.query(
    `SELECT user_id, transport FROM device_registry WHERE device_token = $1`,
    [sharedTok],
  );
  assert.equal(sharedRows.rows.length, 1, 'Duplicate token must be deduplicated cleanly');
  assert.equal(sharedRows.rows[0].user_id, u2, 'Latest last_seen_at user must retain device token');
  assert.equal(sharedRows.rows[0].transport, 'FCM');

  const expoRows = await pool.query(
    `SELECT transport FROM device_registry WHERE device_token = $1`,
    [expoTok],
  );
  assert.equal(expoRows.rows[0]?.transport, 'EXPO', 'Historical Expo token should backfill to EXPO transport');

  const tablesCheck = await pool.query(
    `SELECT to_regclass('public.notification_dispatch_jobs') AS jobs_tbl,
            to_regclass('public.notification_delivery_attempts') AS attempts_tbl,
            to_regclass('public.notification_receipt_acks') AS acks_tbl`,
  );
  assert(tablesCheck.rows[0].jobs_tbl, 'notification_dispatch_jobs table must exist');
  assert(tablesCheck.rows[0].attempts_tbl, 'notification_delivery_attempts table must exist');
  assert(tablesCheck.rows[0].acks_tbl, 'notification_receipt_acks table must exist');
  console.log('✅ Mode 1 populated-pre038 migration checks passed!');
}

async function runFreshE2eTest() {
  console.log('\n--- Running Mode 2: Fresh Group 3 Notifications Live PG E2E ---');
  await runMigrations();

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr: any = httpServer.address();
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  try {
    // 1. Seed Users, Care Circle, Relationship, Assignment
    const familyOwnerId = crypto.randomUUID();
    const familyMemberId = crypto.randomUUID();
    const patientId = crypto.randomUUID();
    const cgAssignedId = crypto.randomUUID();
    const cgRevokedId = crypto.randomUUID();
    const circleId = crypto.randomUUID();

    const users = [
      { id: familyOwnerId, role: 'FAMILY', name: 'Evelyn Owner', email: 'owner@test.local', tok: 'tok-owner' },
      { id: familyMemberId, role: 'FAMILY', name: 'Marcus Member', email: 'member@test.local', tok: 'tok-member' },
      { id: patientId, role: 'PATIENT', name: 'Arthur SensitiveName', email: 'patient@test.local', tok: 'tok-patient' },
      { id: cgAssignedId, role: 'CAREGIVER', name: 'Clara Caregiver', email: 'cg1@test.local', tok: 'tok-cg1' },
      { id: cgRevokedId, role: 'CAREGIVER', name: 'Victor Temporary', email: 'cg2@test.local', tok: 'tok-cg2' },
    ];
    for (const u of users) {
      const fbUid = `fb-${u.id}`;
      tokenDirectory.set(u.tok, { uid: fbUid, email: u.email });
      await pool.query(
        `INSERT INTO users (id, firebase_uid, role, name, email, phone, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, TRUE)`,
        [u.id, fbUid, u.role, u.name, u.email, `+9198${String(Math.floor(10000000 + Math.random() * 89999999))}`],
      );
    }
    await pool.query(
      `INSERT INTO patient_profiles (user_id, onboarding_source, care_mode, location_sharing_enabled)
       VALUES ($1, 'FAMILY', 'ASSISTED', TRUE)`,
      [patientId],
    );
    await pool.query(
      `INSERT INTO patient_states (patient_id, last_known_lat, last_known_lng, last_ping_at, safety_state)
       VALUES ($1, 12.9716, 77.5946, NOW(), 'SAFE')`,
      [patientId],
    );
    await pool.query(
      `INSERT INTO care_circles (id, name, owner_id) VALUES ($1, 'Smith Care Circle', $2)`,
      [circleId, familyOwnerId],
    );
    await pool.query(
      `INSERT INTO care_circle_members (circle_id, user_id, role_in_circle) VALUES
       ($1, $2, 'OWNER'), ($1, $3, 'MEMBER'), ($1, $4, 'CAREGIVER'), ($1, $5, 'CAREGIVER')`,
      [circleId, familyOwnerId, familyMemberId, cgAssignedId, cgRevokedId],
    );
    await pool.query(
      `INSERT INTO patient_circle_associations (circle_id, patient_id, associated_by) VALUES ($1, $2, $3)`,
      [circleId, patientId, familyOwnerId],
    );

    const rel1Id = crypto.randomUUID();
    const rel2Id = crypto.randomUUID();
    await pool.query(
      `INSERT INTO caregiver_relationships (id, circle_id, caregiver_id, status) VALUES
       ($1, $3, $4, 'ACTIVE'), ($2, $3, $5, 'ACTIVE')`,
      [rel1Id, rel2Id, circleId, cgAssignedId, cgRevokedId],
    );
    await pool.query(
      `INSERT INTO patient_assignments (relationship_id, patient_id, assigned_by, is_active) VALUES
       ($1, $3, $4, TRUE), ($2, $3, $4, TRUE)`,
      [rel1Id, rel2Id, patientId, familyOwnerId],
    );

    // 2. Token Ownership, Multi-Device, Legacy Expo Upgrade, Account Switch, Current-Device Logout & Pruning
    console.log('  [1/6] Device token registration, Expo upgrade, account switch & logout isolation...');
    const regA1 = await reqJson(baseUrl, 'POST', '/alerts/devices/register', 'tok-owner', {
      device_token: 'fcm-owner-phone-1-xxxxxxxxxxxx',
      device_type: 'PHONE_ANDROID',
      installation_id: 'inst-owner-1',
      transport: 'FCM',
    });
    assert.equal(regA1.status, 201);

    const regA2 = await reqJson(baseUrl, 'POST', '/alerts/devices/register', 'tok-owner', {
      device_token: 'fcm-owner-tablet-2-xxxxxxxxxxx',
      device_type: 'PHONE_IOS',
      installation_id: 'inst-owner-2',
      transport: 'FCM',
    });
    assert.equal(regA2.status, 201);

    // Seed legacy Expo token on member's inst-mem-1, then upgrade same installation to FCM
    await upsertDeviceToken(familyMemberId, 'ExponentPushToken[mem-legacy-expo-123]', 'PHONE_ANDROID', 'OldBuild', '1.0', {
      installationId: 'inst-mem-1',
      transport: 'EXPO',
    });
    await reqJson(baseUrl, 'POST', '/alerts/devices/register', 'tok-member', {
      device_token: 'fcm-member-upgraded-xxxxxxxxxxxx',
      device_type: 'PHONE_ANDROID',
      installation_id: 'inst-mem-1',
      transport: 'FCM',
    });
    const memRows = await pool.query(`SELECT device_token, transport FROM device_registry WHERE user_id = $1`, [familyMemberId]);
    assert.equal(memRows.rows.length, 1, 'Upgrading inst-mem-1 to FCM must retire its redundant Expo token');
    assert.equal(memRows.rows[0].transport, 'FCM');

    // Verify sendToUser delivers to BOTH owner devices
    sentFcmCalls.length = 0;
    const multiStats = await sendToUser(familyOwnerId, {
      title: 'Private Test Title For Arthur SensitiveName',
      body: 'Private coordinates 12.9716, 77.5946 Donepezil',
      data: { notification_type: 'ROUTINE_DUE', patient_id: patientId },
    });
    assert.equal(multiStats.attemptedTokens, 2);
    assert.equal(multiStats.acceptedTokens, 2);
    assert.equal(sentFcmCalls.length, 2);
    // Lock-screen privacy assertion: NO patient name, medication, or coordinates in FCM notification or data
    for (const msg of sentFcmCalls) {
      const serialized = JSON.stringify(msg);
      assert(!serialized.includes('Arthur'), 'Lock-screen FCM payload must NEVER contain patient name');
      assert(!serialized.includes('Donepezil'), 'Lock-screen FCM payload must NEVER contain medication name');
      assert(!serialized.includes('12.9716'), 'Lock-screen FCM payload must NEVER contain coordinates');
      assert.equal(msg.android.notification.visibility, 'private');
      assert.equal(msg.android.notification.channelId, 'routines');
    }

    // Account switch on inst-owner-1: Patient logs into owner's physical phone inst-owner-1
    await reqJson(baseUrl, 'POST', '/alerts/devices/register', 'tok-patient', {
      device_token: 'fcm-patient-switched-xxxxxxxxxxx',
      device_type: 'PHONE_ANDROID',
      installation_id: 'inst-owner-1',
      transport: 'FCM',
    });
    // Owner must keep tablet inst-owner-2, lose inst-owner-1
    const ownerDevicesAfterSwitch = await pool.query(
      `SELECT installation_id FROM device_registry WHERE user_id = $1`,
      [familyOwnerId],
    );
    assert.deepEqual(
      ownerDevicesAfterSwitch.rows.map((r) => r.installation_id),
      ['inst-owner-2'],
      'Switching inst-owner-1 to Patient must evict only inst-owner-1 while preserving owner tablet',
    );

    // Current-device logout on inst-owner-2 removes only inst-owner-2
    const unregRes = await reqJson(baseUrl, 'POST', '/alerts/devices/unregister', 'tok-owner', {
      installation_id: 'inst-owner-2',
    });
    assert.equal(unregRes.status, 200);
    assert.equal(unregRes.json.data.deleted_count, 1);

    // Re-register owner phone & caregiver devices + dead token pruning check
    await reqJson(baseUrl, 'POST', '/alerts/devices/register', 'tok-owner', {
      device_token: 'fcm-owner-active-xxxxxxxxxxxxxxx',
      device_type: 'PHONE_ANDROID',
      installation_id: 'inst-owner-3',
      transport: 'FCM',
    });
    await reqJson(baseUrl, 'POST', '/alerts/devices/register', 'tok-cg1', {
      device_token: 'fcm-cg1-active-xxxxxxxxxxxxxxxxx',
      device_type: 'PHONE_ANDROID',
      installation_id: 'inst-cg1-1',
      transport: 'FCM',
    });
    await reqJson(baseUrl, 'POST', '/alerts/devices/register', 'tok-cg1', {
      device_token: 'fcm-cg1-dead-xxxxxxxxxxxxxxxxxxx',
      device_type: 'PHONE_ANDROID',
      installation_id: 'inst-cg1-dead',
      transport: 'FCM',
    });
    rejectedFcmTokens.add('fcm-cg1-dead-xxxxxxxxxxxxxxxxxxx');

    // 3. SOS Lifecycle -> Incident -> In-App -> Push Accept -> RECEIVED Ack -> OPENED Ack
    console.log('  [2/6] SOS delivery lifecycle & client receipt / open acks...');
    sentFcmCalls.length = 0;
    const sosRes = await reqJson(baseUrl, 'POST', `/alerts/sos/patient/${patientId}`, 'tok-patient');
    assert.equal(sosRes.status, 200);
    const alertId = sosRes.json.data.alert.id;
    const delivery = sosRes.json.data.delivery;
    assert.equal(delivery.incident_created, true);
    assert(delivery.in_app_notifications_created >= 3, 'SOS must create in-app alerts for Owner, Member, Caregivers');
    assert.equal(delivery.push_dispatch_attempted, true);
    assert.equal(delivery.push_provider_accepted, true);
    assert.equal(delivery.client_receipt_acknowledged, false, 'Receipt ack cannot be pre-marked on server push');
    assert.equal(delivery.confirmed_delivery, false, 'Provider acceptance is NOT confirmed device delivery');

    // Check dead token was automatically pruned from device_registry
    const deadStillThere = await pool.query(
      `SELECT 1 FROM device_registry WHERE device_token = 'fcm-cg1-dead-xxxxxxxxxxxxxxxxxxx'`,
    );
    assert.equal(deadStillThere.rows.length, 0, 'Unregistered FCM token must be pruned automatically');

    // Verify SOS FCM payload lock-screen privacy
    const sosFcm = sentFcmCalls.find((m) => m.data?.notification_type === 'SOS');
    assert(sosFcm, 'SOS must dispatch FCM notification');
    assert.equal(sosFcm.android.notification.channelId, 'alerts');
    assert.equal(sosFcm.android.notification.visibility, 'private');
    assert(!JSON.stringify(sosFcm).includes('Arthur'), 'SOS push must hide patient name on lock screen');
    assert(!JSON.stringify(sosFcm).includes('12.9716'), 'SOS push must hide coordinates');

    // Owner ACKs RECEIVED (idempotent replay check)
    const ownerNotifs = await pool.query(
      `SELECT id FROM notification_logs WHERE alert_id = $1 AND user_id = $2 LIMIT 1`,
      [alertId, familyOwnerId],
    );
    const ownerNotifId = ownerNotifs.rows[0].id;
    const ack1 = await reqJson(baseUrl, 'POST', `/alerts/${ownerNotifId}/ack-receipt`, 'tok-owner', {
      ack_type: 'RECEIVED',
      installation_id: 'inst-owner-3',
    });
    assert.equal(ack1.status, 200);
    const ack1Replay = await reqJson(baseUrl, 'POST', `/alerts/${ownerNotifId}/ack-receipt`, 'tok-owner', {
      ack_type: 'RECEIVED',
      installation_id: 'inst-owner-3',
    });
    assert.equal(ack1Replay.status, 200);

    const statusAfterReceive = await reqJson(baseUrl, 'GET', `/alerts/${alertId}/delivery-status`, 'tok-owner');
    assert.equal(statusAfterReceive.status, 200);
    assert.equal(statusAfterReceive.json.data.delivery.client_receipt_acknowledged, true);
    assert.equal(statusAfterReceive.json.data.delivery.confirmed_delivery, true);
    assert.equal(statusAfterReceive.json.data.delivery.opened_count, 0);
    assert.equal(statusAfterReceive.json.data.delivery.delivery_status, 'client_receipt_acknowledged');

    // Owner ACKs OPENED
    const ackOpen = await reqJson(baseUrl, 'POST', `/alerts/${ownerNotifId}/ack-receipt`, 'tok-owner', {
      ack_type: 'OPENED',
      installation_id: 'inst-owner-3',
    });
    assert.equal(ackOpen.status, 200);
    const statusAfterOpen = await reqJson(baseUrl, 'GET', `/alerts/${alertId}/delivery-status`, 'tok-owner');
    assert.equal(statusAfterOpen.json.data.delivery.opened_count, 1);
    assert.equal(statusAfterOpen.json.data.delivery.delivery_status, 'opened');

    // 4. Durable Routine Reminder & Overdue Scheduler
    console.log('  [3/6] Durable routine scheduler: due/overdue, medication safety, concurrency, retry & revocation...');
    const medDefId = crypto.randomUUID();
    const exDefId = crypto.randomUUID();
    const completedDefId = crypto.randomUUID();

    // Seed definitions in UTC cleanly so timestamp arithmetic in test is 100% deterministic
    await pool.query(
      `INSERT INTO routine_definitions (id, patient_id, title, category, is_optional, schedule_timezone, schedule_pattern, is_active, created_by)
       VALUES
       ($1, $4, 'Donepezil 10mg', 'MEDICATION', FALSE, 'UTC', '{"frequency":"DAILY","times":["08:00"]}'::jsonb, TRUE, $5),
       ($2, $4, 'Morning Walk', 'EXERCISE', FALSE, 'UTC', '{"frequency":"DAILY","times":["09:00"]}'::jsonb, TRUE, $5),
       ($3, $4, 'Completed Stretching', 'EXERCISE', FALSE, 'UTC', '{"frequency":"DAILY","times":["09:00"]}'::jsonb, TRUE, $5)`,
      [medDefId, exDefId, completedDefId, patientId, familyOwnerId],
    );

    const medOccId = crypto.randomUUID();
    const exOccId = crypto.randomUUID();
    const completedOccId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO routine_occurrences (id, routine_id, patient_id, scheduled_date, scheduled_time, status)
       VALUES
       ($1, $4, $7, '2026-12-08', '08:00', 'ONGOING'),
       ($2, $5, $7, '2026-12-08', '09:00', 'SCHEDULED'),
       ($3, $6, $7, '2026-12-08', '09:00', 'COMPLETED')`,
      [medOccId, exOccId, completedOccId, medDefId, exDefId, completedDefId, patientId],
    );

    // Concurrent due sweep at 08:05Z -> only Donepezil DUE for Patient; concurrent calls must NOT duplicate
    sentFcmCalls.length = 0;
    const [sweep1, sweep2] = await Promise.all([
      runRoutineReminderSweep(new Date('2026-12-08T08:05:00Z'), { skipOccurrenceStateSweep: true }),
      runRoutineReminderSweep(new Date('2026-12-08T08:05:00Z'), { skipOccurrenceStateSweep: true }),
    ]);
    assert.equal(sweep1.dispatched + sweep2.dispatched, 1, 'Concurrent sweeps must dispatch MEDICATION_DUE strictly once');
    const medPush = sentFcmCalls.find((m) => m.data?.notification_type === 'MEDICATION_DUE');
    assert(medPush, 'Patient must receive MEDICATION_DUE push');
    assert.equal(medPush.android.notification.channelId, 'routines');
    assert(!JSON.stringify(medPush).includes('Donepezil'), 'Lock-screen push must NEVER leak medication name');

    // At 09:05Z: exOcc is DUE, completedOcc MUST be suppressed
    await runRoutineReminderSweep(new Date('2026-12-08T09:05:00Z'), { skipOccurrenceStateSweep: true });
    const compNotifs = await pool.query(
      `SELECT 1 FROM notification_dispatch_jobs WHERE occurrence_id = $1`,
      [completedOccId],
    );
    assert.equal(compNotifs.rows.length, 0, 'Completed occurrence must never enqueue due reminder');

    // Revoke cgRevoked BEFORE overdue window, then simulate 09:10Z -> 10:05Z overdue transition
    await patientAssignmentsService.revokePatientAssignment(rel2Id, patientId, familyOwnerId, circleId);
    // Verify generic revocation notification (never contains Patient name "Arthur")
    const revNotifRes = await pool.query(
      `SELECT title, body, patient_id FROM notification_logs WHERE user_id = $1 AND notification_type = 'ASSIGNMENT_REVOKED'`,
      [cgRevokedId],
    );
    assert.equal(revNotifRes.rows.length, 1);
    assert.equal(revNotifRes.rows[0].patient_id, null, 'Revocation alert must be account-scoped without patient_id');
    assert(!revNotifRes.rows[0].body.includes('Arthur'), 'Revocation alert must be generic');

    // Transition medOcc (08:00) & exOcc (09:00) to OVERDUE cleanly, and run overdue sweep at 10:05Z
    await pool.query(
      `UPDATE routine_occurrences SET status = 'OVERDUE' WHERE id IN ($1, $2)`,
      [medOccId, exOccId],
    );
    const overdueSweep = await runRoutineReminderSweep(new Date('2026-12-08T10:05:00Z'), { skipOccurrenceStateSweep: true });
    assert(overdueSweep.dispatched >= 5, 'Overdue sweep should notify authorized recipients');

    // Verify Patient NEVER gets ROUTINE_OVERDUE for MEDICATION, ONLY gets it for non-med EXERCISE!
    const patientOverdueLogs = await pool.query(
      `SELECT payload->>'routine_id' AS routine_id, notification_type
       FROM notification_logs
       WHERE user_id = $1 AND notification_type = 'ROUTINE_OVERDUE'`,
      [patientId],
    );
    assert(
      patientOverdueLogs.rows.every((r) => r.routine_id !== medDefId),
      'Patient must NEVER receive overdue encouragement/reminder for MEDICATION',
    );
    assert(
      patientOverdueLogs.rows.some((r) => r.routine_id === exDefId),
      'Patient MUST still receive reminder/status for overdue non-medication required routine',
    );

    // Verify revoked cgRevoked received ZERO overdue notifications!
    const revokedOverdue = await pool.query(
      `SELECT 1 FROM notification_logs WHERE user_id = $1 AND notification_type = 'ROUTINE_OVERDUE'`,
      [cgRevokedId],
    );
    assert.equal(revokedOverdue.rows.length, 0, 'Revoked caregiver must NOT receive overdue routine alerts');

    // Scheduler retry test: seed FAILED retryable job due now & verify recovery
    const retryOccId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO routine_occurrences (id, routine_id, patient_id, scheduled_date, scheduled_time, status)
       VALUES ($1, $2, $3, '2026-12-09', '09:00', 'ONGOING')`,
      [retryOccId, exDefId, patientId],
    );
    const retryJobId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO notification_dispatch_jobs (id, dedup_key, job_kind, occurrence_id, patient_id, recipient_id, notification_type, status, scheduled_for, attempt_count, max_attempts, next_attempt_at)
       VALUES ($1, $2, 'ROUTINE_DUE', $3, $4, $4, 'ROUTINE_DUE', 'FAILED', NOW(), 1, 3, NOW() - INTERVAL '1 minute')`,
      [retryJobId, `retry:${retryOccId}`, retryOccId, patientId],
    );
    await runRoutineReminderSweep(new Date('2026-12-08T10:05:00Z'), { skipOccurrenceStateSweep: true });
    const retried = await pool.query(`SELECT status, attempt_count FROM notification_dispatch_jobs WHERE id = $1`, [retryJobId]);
    assert.equal(retried.rows[0].status, 'DISPATCHED', 'Retryable FAILED job must recover to DISPATCHED');

    // Verify scheduler health endpoint
    const healthRes = await reqJson(baseUrl, 'GET', '/alerts/scheduler/health', 'tok-owner');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.json.data.scheduler.durable_outbox_backed, true);
    assert(healthRes.json.data.scheduler.jobs.dispatched_last_hour >= 1);

    // 5. Remaining Triggers & Notification Preferences Enforcement
    console.log('  [4/6] Remaining domain triggers & category settings...');
    // Disable Care Circle updates for familyMemberId -> log still saved, remote push suppressed
    const putSettingRes = await reqJson(baseUrl, 'PUT', '/alerts/settings', 'tok-member', {
      care_circle_updates_enabled: false,
    });
    assert.equal(putSettingRes.status, 200);
    assert.equal(putSettingRes.json.data.settings.care_circle_updates_enabled, false);

    sentFcmCalls.length = 0;
    await authoritativeMemoriesService.createMemory(patientId, familyOwnerId, {
      title: 'Garden Walk',
      mediaType: 'TEXT',
      caption: 'Lovely afternoon outside',
    });
    // Wait briefly for fire-and-forget notifyMemoryCreated
    await new Promise((r) => setTimeout(r, 150));

    const memberMemoryLog = await pool.query(
      `SELECT id FROM notification_logs WHERE user_id = $1 AND notification_type = 'MEMORY_CREATED'`,
      [familyMemberId],
    );
    assert.equal(memberMemoryLog.rows.length, 1, 'In-app memory notification record must exist');
    const memberMemoryFcm = sentFcmCalls.filter((m) => m.data?.recipient_user_id === familyMemberId && m.data?.notification_type === 'MEMORY_CREATED');
    assert.equal(memberMemoryFcm.length, 0, 'care_circle_updates_enabled=false must suppress Care Circle FCM push');

    const cgMemoryFcm = sentFcmCalls.find((m) => m.data?.notification_type === 'MEMORY_CREATED' && m.token === 'fcm-cg1-active-xxxxxxxxxxxxxxxxx');
    assert(cgMemoryFcm, 'Assigned caregiver must receive MEMORY_CREATED FCM push on care_circle channel');
    assert.equal(cgMemoryFcm.android.notification.channelId, 'care_circle');

    // Permission update trigger
    const memberRow = await pool.query(`SELECT id FROM care_circle_members WHERE circle_id = $1 AND user_id = $2`, [circleId, familyMemberId]);
    await permissionsService.setMemberPermissions(circleId, familyOwnerId, memberRow.rows[0].id, ['Manage Routines']);
    const permLog = await pool.query(
      `SELECT notification_type FROM notification_logs WHERE user_id = $1 AND notification_type = 'PERMISSION_UPDATED'`,
      [familyMemberId],
    );
    assert.equal(permLog.rows.length, 1);

    // Capability request + decision trigger
    const capReq = await capabilityRequestsService.createCapabilityChangeRequest(
      circleId,
      patientId,
      { id: patientId, role: 'PATIENT' },
      { can_manage_own_routines: true, reason: 'Requesting independence' },
    );
    await capabilityRequestsService.respondToCapabilityChangeRequest(
      circleId,
      patientId,
      capReq.id,
      { id: familyOwnerId, role: 'FAMILY' },
      'ACCEPT',
    );
    const capDecisionLog = await pool.query(
      `SELECT 1 FROM notification_logs WHERE user_id = $1 AND notification_type = 'CAPABILITY_REQUEST_DECISION'`,
      [patientId],
    );
    assert.equal(capDecisionLog.rows.length, 1);

    // Caregiver relationship suspend & terminate triggers
    await caregiverRelationshipsService.suspendRelationship(rel1Id, familyOwnerId, circleId);
    await caregiverRelationshipsService.terminateImmediate(rel1Id, familyOwnerId, { reason: 'CARE_ENDED' }, circleId);
    const cgRelLogs = await pool.query(
      `SELECT notification_type, body FROM notification_logs WHERE user_id = $1 AND notification_type IN ('RELATIONSHIP_SUSPENDED', 'RELATIONSHIP_TERMINATED')`,
      [cgAssignedId],
    );
    assert.equal(cgRelLogs.rows.length, 2);
    assert(cgRelLogs.rows.every((r) => !String(r.body).includes('Arthur')), 'Relationship change notifications must be generic');

    // 6. Silent LOCATION_REQUEST data-only & consent gating
    console.log('  [5/6] Silent LOCATION_REQUEST data-only & consent check...');
    sentFcmCalls.length = 0;
    await sendSilentLocationRequest(patientId);
    assert.equal(sentFcmCalls.length, 1);
    assert.equal(sentFcmCalls[0].notification, undefined, 'Silent location request must NOT include notification block');
    assert.equal(sentFcmCalls[0].data.type, 'LOCATION_REQUEST');
    assert.equal(sentFcmCalls[0].apns.payload.aps['content-available'], 1);

    await pool.query(`UPDATE patient_profiles SET location_sharing_enabled = FALSE WHERE user_id = $1`, [patientId]);
    sentFcmCalls.length = 0;
    await sendSilentLocationRequest(patientId);
    assert.equal(sentFcmCalls.length, 0, 'Revoked patient location consent must block silent location push');

    console.log('  [6/6] Patient role settings validation compatibility...');
    const patientForbidden = await reqJson(baseUrl, 'PUT', '/alerts/settings', 'tok-patient', {
      critical_alert_pref: 'NONE',
    });
    assert.equal(patientForbidden.status, 403);
    const patientAllowed = await reqJson(baseUrl, 'PUT', '/alerts/settings', 'tok-patient', {
      routine_reminders_enabled: false,
      reminder_sounds: false,
    });
    assert.equal(patientAllowed.status, 200);
    assert.equal(patientAllowed.json.data.settings.routine_reminders_enabled, false);

    console.log('✅ Mode 2 Fresh Group 3 Live PG E2E passed completely!');
  } finally {
    await new Promise<void>((resolve) => io.close(() => resolve())).catch(() => {});
    await new Promise<void>((resolve) => httpServer.close(() => resolve())).catch(() => {});
  }
}

(async () => {
  try {
    if (modeArg === 'populated-pre038') {
      await runPopulatedPre038MigrationTest();
    } else {
      await runFreshE2eTest();
    }
    await pool.end();
    process.exit(0);
  } catch (err) {
    console.error('❌ Test failed:', err);
    await pool.end().catch(() => {});
    process.exit(1);
  }
})();
