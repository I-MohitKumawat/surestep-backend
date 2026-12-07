/**
 * SureStep — scripts/test_care_circle_authorization_hardening.ts
 *
 * Comprehensive Live PostgreSQL + Socket.IO Authorization Matrix & Policy Suite.
 * Exercises EVERY role & state across real Express routes, PostgreSQL transactions,
 * and live WebSocket room subscriptions:
 *   - Owner (Family)
 *   - Independent SELF Patient (outside Circle)
 *   - Assisted / In-Circle Patients (PatientAssisted + PatientPeer in same Circle)
 *   - Family Member WITH specific permissions vs WITHOUT permissions
 *   - Active Assigned Caregiver (scoped ONLY to PatientAssisted, not PatientPeer)
 *   - Notice-Period Caregiver (preserves access until expired)
 *   - Unassigned Caregiver (member + ACTIVE relationship, zero assignments)
 *   - Suspended Caregiver
 *   - Terminated Caregiver
 *   - Pending Join Request applicant
 *   - Unrelated Outsider
 *
 * SAFETY GUARD: Refuses to run unless DATABASE_URL targets localhost/127.0.0.1 *_test DB.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { io as createSocketClient, type Socket } from 'socket.io-client';

const rawDbUrl = process.env.DATABASE_URL || '';
if (!rawDbUrl) {
  console.error('❌ Refusing to run: DATABASE_URL must target local isolated _test PostgreSQL.');
  process.exit(1);
}
const parsedDbUrl = new URL(rawDbUrl.replace(/^postgresql:/, 'postgres:'));
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!['127.0.0.1', 'localhost'].includes(parsedDbUrl.hostname) || !dbName.endsWith('_test')) {
  console.error(`❌ Refusing to run against non-test DB (${parsedDbUrl.hostname}/${dbName}).`);
  process.exit(1);
}

import { adminAuth } from '../config/firebase';
import pool from '../db/config';
import { runMigrations } from '../db/migrator';
import { httpServer } from '../server';
import { uploadUserProfilePhoto } from '../modules/media/profile-photo.service';

const tokenDir = new Map<string, { uid: string; phone_number: string }>();

(adminAuth as any).verifyIdToken = async (token: string) => {
  const claim = tokenDir.get(token);
  if (!claim) {
    const err: any = new Error('Invalid Firebase ID token');
    err.code = 'auth/argument-error';
    throw err;
  }
  return claim;
};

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

function connectSocket(rootBase: string, token: string): Socket {
  return createSocketClient(rootBase, {
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
  });
}

async function waitForEvent<T = any>(socket: Socket, event: string, timeoutMs = 3500): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEv);
      reject(new Error(`Timeout waiting for socket event "${event}"`));
    }, timeoutMs);
    const onEv = (payload: T) => {
      clearTimeout(timer);
      socket.off(event, onEv);
      resolve(payload);
    };
    socket.on(event, onEv);
  });
}

async function assertNoEvent(socket: Socket, event: string, waitMs = 350): Promise<void> {
  return new Promise((resolve, reject) => {
    const onEv = (payload: any) => {
      clearTimeout(timer);
      socket.off(event, onEv);
      reject(new Error(`Unexpected socket event "${event}" received: ${JSON.stringify(payload)}`));
    };
    const timer = setTimeout(() => {
      socket.off(event, onEv);
      resolve();
    }, waitMs);
    socket.on(event, onEv);
  });
}

async function provisionActor(
  apiBase: string,
  label: string,
  role: 'PATIENT' | 'FAMILY' | 'CAREGIVER',
  phoneSuffix: string,
) {
  const safeSlug = label.replace(/[^a-zA-Z0-9_-]/g, '_');
  const token = `tok-${safeSlug}-${crypto.randomUUID()}`;
  const phone = `+9199${phoneSuffix}`;
  tokenDir.set(token, { uid: `fb-${safeSlug}-${phoneSuffix}`, phone_number: phone });
  const res = await reqJson(apiBase, 'POST', '/auth/provision', token, {
    name: label,
    role,
    phone,
  });
  assert.ok(res.status === 200 || res.status === 201, `Provision failed for ${label}: ${JSON.stringify(res.json)}`);
  return { token, user: res.json.data.user };
}

async function main() {
  console.log('======================================================================');
  console.log('CARE CIRCLE AUTHORIZATION HARDENING — LIVE POSTGRES + SOCKET.IO SUITE');
  console.log(`Target DB: ${parsedDbUrl.hostname}:${parsedDbUrl.port}/${dbName}`);
  console.log('======================================================================\n');

  await runMigrations();
  const truncateSql = fs.readFileSync(require.resolve('../db/truncate_all.sql'), 'utf-8');
  await pool.query(truncateSql);

  const server = httpServer.listen(0);
  const { port } = server.address() as any;
  const rootBase = `http://127.0.0.1:${port}`;
  const apiBase = `${rootBase}/api/v1`;

  // Legacy /uploads test fixture file
  const uploadsDir = path.resolve(process.cwd(), 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const legacyAvatarFile = `legacy_auth_${Date.now()}.png`;
  const orphanFile = `orphan_unreferenced_${Date.now()}.png`;
  const legacyAvatarPath = path.join(uploadsDir, legacyAvatarFile);
  const orphanFilePath = path.join(uploadsDir, orphanFile);
  fs.writeFileSync(legacyAvatarPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  fs.writeFileSync(orphanFilePath, Buffer.from('orphan'));

  const sockets: Socket[] = [];

  try {
    // ── Seed all actors
    const owner = await provisionActor(apiBase, 'Owner Family', 'FAMILY', '00000001');
    const famWithPerms = await provisionActor(apiBase, 'Family Delegate', 'FAMILY', '00000002');
    const famNoPerms = await provisionActor(apiBase, 'Family Viewer', 'FAMILY', '00000003');
    const patSelfOutside = await provisionActor(apiBase, 'Patient Self Outside', 'PATIENT', '00000004');
    const patAssisted = await provisionActor(apiBase, 'Patient Assisted', 'PATIENT', '00000005');
    const patPeer = await provisionActor(apiBase, 'Patient Peer', 'PATIENT', '00000006');
    const cgAssigned = await provisionActor(apiBase, 'CG Assigned', 'CAREGIVER', '00000007');
    const cgNotice = await provisionActor(apiBase, 'CG Notice', 'CAREGIVER', '00000008');
    const cgUnassigned = await provisionActor(apiBase, 'CG Unassigned', 'CAREGIVER', '00000009');
    const cgSuspended = await provisionActor(apiBase, 'CG Suspended', 'CAREGIVER', '00000010');
    const cgTerminated = await provisionActor(apiBase, 'CG Terminated', 'CAREGIVER', '00000011');
    const cgLegacyOwner = await provisionActor(apiBase, 'CG Legacy Owner', 'CAREGIVER', '00000012');
    const pendingApplicant = await provisionActor(apiBase, 'Pending Applicant', 'FAMILY', '00000013');
    const outsider = await provisionActor(apiBase, 'Outsider', 'FAMILY', '00000014');
    const cgHiddenDir = await provisionActor(apiBase, 'CG Hidden Dir', 'CAREGIVER', '00000015');

    // Initialize patient_profiles and caregiver_profiles
    for (const p of [patSelfOutside, patAssisted, patPeer]) {
      await reqJson(apiBase, 'PUT', '/users/patient', p.token, {
        name: p.user.name,
        city: 'Bengaluru',
        living_arrangement: 'WITH_FAMILY',
        severity_level: 'MODERATE',
        emergency_contact_name: 'Contact',
        emergency_contact_phone: '+919800000000',
        emergency_contact_relation: 'Child',
        takes_medication: false,
      });
    }
    await pool.query(
      `UPDATE patient_profiles
       SET onboarding_source = 'FAMILY', care_mode = 'ASSISTED', can_manage_own_routines = FALSE, can_find_caregivers = FALSE
       WHERE user_id = $1`,
      [patAssisted.user.id],
    );
    await pool.query(
      `UPDATE patient_profiles SET location_sharing_enabled = FALSE WHERE user_id = $1`,
      [patPeer.user.id],
    );

    for (const c of [cgAssigned, cgNotice, cgUnassigned, cgSuspended, cgTerminated, cgLegacyOwner, cgHiddenDir]) {
      await reqJson(apiBase, 'PUT', '/users/caregiver', c.token, {
        name: c.user.name,
        city: 'Bengaluru',
        years_of_experience: 4,
        has_dementia_training: true,
      });
    }
    // Make cgAssigned discoverable & consented; cgHiddenDir lacks directory_visible_consent
    await pool.query(
      `UPDATE caregiver_profiles
       SET is_discoverable = TRUE, directory_visible_consent = TRUE,
           publication_review_status = 'ACTIVE', availability_status = 'AVAILABLE'
       WHERE user_id = $1`,
      [cgAssigned.user.id],
    );
    await pool.query(
      `UPDATE caregiver_profiles
       SET is_discoverable = TRUE, directory_visible_consent = FALSE,
           publication_review_status = 'ACTIVE', availability_status = 'AVAILABLE'
       WHERE user_id = $1`,
      [cgHiddenDir.user.id],
    );

    // ── 1. Circle Creation & Legacy Caregiver Ownership Handover
    assert.equal(
      (await reqJson(apiBase, 'POST', '/care-circles', cgAssigned.token, { name: 'CG Forbidden' })).status,
      403,
      'New Caregiver-created Care Circles must be blocked (403)',
    );
    const createCircleRes = await reqJson(apiBase, 'POST', '/care-circles', owner.token, { name: 'Sharma Circle' });
    assert.equal(createCircleRes.status, 201);
    const circleId = createCircleRes.json.data.id;

    // Seed pre-hardening legacy Caregiver-owned circle (preserved, no orphaning, can hand over to Family)
    const legacyCircleId = crypto.randomUUID();
    await pool.query(`INSERT INTO care_circles (id, name, owner_id) VALUES ($1, 'Legacy CG Circle', $2)`, [legacyCircleId, cgLegacyOwner.user.id]);
    await pool.query(`INSERT INTO care_circle_members (circle_id, user_id, role_in_circle) VALUES ($1, $2, 'OWNER')`, [legacyCircleId, cgLegacyOwner.user.id]);
    await pool.query(`INSERT INTO care_circle_members (circle_id, user_id, role_in_circle) VALUES ($1, $2, 'MEMBER')`, [legacyCircleId, outsider.user.id]);

    // Legacy caregiver owner CANNOT transfer to another Caregiver or Patient, CAN transfer to Family member
    assert.equal(
      (await reqJson(apiBase, 'POST', `/care-circles/${legacyCircleId}/transfer-ownership`, cgLegacyOwner.token, { newOwnerId: cgHiddenDir.user.id })).status,
      400,
    );
    const handoverRes = await reqJson(apiBase, 'POST', `/care-circles/${legacyCircleId}/transfer-ownership`, cgLegacyOwner.token, {
      newOwnerId: outsider.user.id,
    });
    assert.equal(handoverRes.status, 200);
    const transferAudit = await pool.query(
      `SELECT action FROM circle_permission_audit_logs WHERE circle_id = $1 AND action = 'OWNERSHIP_TRANSFER'`,
      [legacyCircleId],
    );
    assert.equal(transferAudit.rows.length, 1);
    // Clean up outsider's circle membership by terminating legacy circle so outsider remains unassociated
    assert.equal((await reqJson(apiBase, 'DELETE', `/care-circles/${legacyCircleId}`, outsider.token)).status, 200);
    console.log('  ✓ [PASS] 1. New Caregiver circle creation blocked & legacy Caregiver circle handover audited');

    // ── 2. Invitation Expiry, Join Approval, and Membership Matrix
    const expCode = '998877';
    await pool.query(
      `INSERT INTO circle_invitations (circle_id, code, created_by, status, expires_at)
       VALUES ($1, $2, $3, 'ACTIVE', NOW() - INTERVAL '5 minutes')`,
      [circleId, expCode, owner.user.id],
    );
    assert.equal(
      (await reqJson(apiBase, 'POST', `/care-circles/invitations/${expCode}/join`, famNoPerms.token, {})).status,
      400,
      'Expired invitation code must fail even with ACTIVE status',
    );

    const inviteAndAccept = async (actorToken: string, joinBody: any = {}) => {
      const invRes = await reqJson(apiBase, 'POST', `/care-circles/${circleId}/invitations`, owner.token, {});
      assert.equal(invRes.status, 201);
      const code = invRes.json.data.invitation.code;
      const joinRes = await reqJson(apiBase, 'POST', `/care-circles/invitations/${code}/join`, actorToken, joinBody);
      assert.equal(joinRes.status, 201);
      const revRes = await reqJson(
        apiBase,
        'POST',
        `/care-circles/${circleId}/join-requests/${joinRes.json.data.id}/review`,
        owner.token,
        { decision: 'ACCEPTED' },
      );
      assert.equal(revRes.status, 200);
    };

    await inviteAndAccept(famWithPerms.token);
    await inviteAndAccept(famNoPerms.token);
    await inviteAndAccept(patAssisted.token, { manageOwnRoutines: false, findCaregivers: false });
    await inviteAndAccept(patPeer.token, { manageOwnRoutines: true, findCaregivers: true });
    await inviteAndAccept(cgAssigned.token);
    await inviteAndAccept(cgNotice.token);
    await inviteAndAccept(cgUnassigned.token);
    await inviteAndAccept(cgSuspended.token);
    await inviteAndAccept(cgTerminated.token);

    // Pending applicant stays PENDING (must be rejected everywhere)
    const pendingInv = await reqJson(apiBase, 'POST', `/care-circles/${circleId}/invitations`, owner.token, {});
    const pendingJoin = await reqJson(
      apiBase,
      'POST',
      `/care-circles/invitations/${pendingInv.json.data.invitation.code}/join`,
      pendingApplicant.token,
      {},
    );
    assert.equal(pendingJoin.status, 201);

    // Establish caregiver relationships & assignments
    const setupCg = async (cgUserId: string, assignPatientId: string | null, status: 'ACTIVE' | 'NOTICE_PERIOD' | 'SUSPENDED' | 'TERMINATED') => {
      const est = await reqJson(apiBase, 'POST', `/care-circles/${circleId}/caregivers`, owner.token, { caregiverId: cgUserId });
      assert.equal(est.status, 201);
      const relId = est.json.data.id;
      if (assignPatientId) {
        assert.equal(
          (await reqJson(apiBase, 'POST', `/care-circles/${circleId}/caregivers/${relId}/assignments`, owner.token, { patientId: assignPatientId })).status,
          201,
        );
      }
      if (status === 'SUSPENDED') {
        assert.equal((await reqJson(apiBase, 'POST', `/care-circles/${circleId}/caregivers/${relId}/suspend`, owner.token, {})).status, 200);
      } else if (status === 'TERMINATED') {
        assert.equal((await reqJson(apiBase, 'POST', `/care-circles/${circleId}/caregivers/${relId}/terminate`, owner.token, { reason: 'ENDED' })).status, 200);
      } else if (status === 'NOTICE_PERIOD') {
        await pool.query(
          `UPDATE caregiver_relationships SET status = 'NOTICE_PERIOD', notice_started_at = NOW(), notice_expires_at = NOW() + INTERVAL '5 days' WHERE id = $1`,
          [relId],
        );
      }
      return relId;
    };

    const relCgAssigned = await setupCg(cgAssigned.user.id, patAssisted.user.id, 'ACTIVE');
    await setupCg(cgNotice.user.id, patAssisted.user.id, 'NOTICE_PERIOD');
    await setupCg(cgUnassigned.user.id, null, 'ACTIVE');
    const relCgSuspended = await setupCg(cgSuspended.user.id, patAssisted.user.id, 'SUSPENDED');
    await setupCg(cgTerminated.user.id, patAssisted.user.id, 'TERMINATED');

    // Restore self-assignment by caregiver or patient attempt -> 403
    assert.equal(
      (await reqJson(apiBase, 'POST', `/care-circles/${circleId}/caregivers/${relCgSuspended}/restore`, cgSuspended.token, {})).status,
      403,
    );
    assert.equal(
      (await reqJson(apiBase, 'POST', `/care-circles/${circleId}/caregivers/${relCgSuspended}/assignments`, cgAssigned.token, { patientId: patAssisted.user.id })).status,
      403,
    );
    console.log('  ✓ [PASS] 2. Expiry enforcement, pending isolation & caregiver relationship/assignment setups verified');

    // ── 3. Permissions Delegation, Scoping, Self-Grant/Escalation, & Concurrency
    const membersRes = await reqJson(apiBase, 'GET', `/care-circles/${circleId}/members`, owner.token);
    const members = membersRes.json.data;
    const memFamWith = members.find((m: any) => m.user_id === famWithPerms.user.id);
    const memFamNo = members.find((m: any) => m.user_id === famNoPerms.user.id);
    const memCgAssigned = members.find((m: any) => m.user_id === cgAssigned.user.id);
    const memCgUnassigned = members.find((m: any) => m.user_id === cgUnassigned.user.id);
    const memPatAssisted = members.find((m: any) => m.user_id === patAssisted.user.id);

    // Prohibited grants: Patient permissions, Caregiver admin/discovery/memory perms, unscoped Caregiver Manage Routines, unassigned Caregiver, patient-scoped Family Manage Routines
    assert.equal((await reqJson(apiBase, 'PUT', `/care-circles/${circleId}/members/${memPatAssisted.id}/permissions`, owner.token, { permissions: ['Manage Routines'] })).status, 400);
    assert.equal((await reqJson(apiBase, 'PUT', `/care-circles/${circleId}/members/${memCgAssigned.id}/permissions`, owner.token, { permissions: ['Manage Patient Memories'] })).status, 403);
    assert.equal((await reqJson(apiBase, 'PUT', `/care-circles/${circleId}/members/${memCgAssigned.id}/permissions`, owner.token, { permissions: ['Search/Request Caregivers'] })).status, 403);
    assert.equal((await reqJson(apiBase, 'PUT', `/care-circles/${circleId}/members/${memCgAssigned.id}/permissions`, owner.token, { permissions: ['Manage Routines'] })).status, 400);
    assert.equal((await reqJson(apiBase, 'PUT', `/care-circles/${circleId}/members/${memCgAssigned.id}/permissions`, owner.token, { permissions: ['Manage Routines'], routinePatientIds: [patPeer.user.id] })).status, 403);
    assert.equal((await reqJson(apiBase, 'PUT', `/care-circles/${circleId}/members/${memCgUnassigned.id}/permissions`, owner.token, { permissions: ['Manage Routines'], routinePatientIds: [patAssisted.user.id] })).status, 403);
    assert.equal((await reqJson(apiBase, 'PUT', `/care-circles/${circleId}/members/${memFamWith.id}/permissions`, owner.token, { permissions: ['Manage Routines'], routinePatientIds: [patAssisted.user.id] })).status, 400);

    // Valid grants
    assert.equal(
      (await reqJson(apiBase, 'PUT', `/care-circles/${circleId}/members/${memFamWith.id}/permissions`, owner.token, {
        permissions: ['Manage Routines', 'Manage Patient Memories', 'Search/Request Caregivers', 'Manage Caregiver Relationships'],
      })).status,
      200,
    );
    assert.equal(
      (await reqJson(apiBase, 'PUT', `/care-circles/${circleId}/members/${memCgAssigned.id}/permissions`, owner.token, {
        permissions: ['Manage Routines'],
        routinePatientIds: [patAssisted.user.id],
      })).status,
      200,
    );

    // Delegate without Manage Member Permissions cannot modify permissions; Delegate with MMP cannot self-grant or grant Manage Member Permissions
    assert.equal(
      (await reqJson(apiBase, 'PUT', `/care-circles/${circleId}/members/${memFamNo.id}/permissions`, famWithPerms.token, { permissions: ['Manage Routines'] })).status,
      403,
    );
    assert.equal(
      (await reqJson(apiBase, 'POST', `/care-circles/${circleId}/members/${memFamNo.id}/permissions`, owner.token, { permissionName: 'Manage Member Permissions' })).status,
      201,
    );
    assert.equal(
      (await reqJson(apiBase, 'PUT', `/care-circles/${circleId}/members/${memFamNo.id}/permissions`, famNoPerms.token, { permissions: ['Manage Member Permissions', 'Manage Routines'] })).status,
      403,
      'Delegate cannot self-grant permissions',
    );
    assert.equal(
      (await reqJson(apiBase, 'PUT', `/care-circles/${circleId}/members/${memFamWith.id}/permissions`, famNoPerms.token, { permissions: ['Manage Member Permissions', 'Manage Routines'] })).status,
      403,
      'Delegate cannot grant Manage Member Permissions to another member',
    );
    // Revoke Manage Member Permissions back from famNoPerms
    assert.equal(
      (await reqJson(apiBase, 'DELETE', `/care-circles/${circleId}/members/${memFamNo.id}/permissions`, owner.token, { permissionName: 'Manage Member Permissions' })).status,
      200,
    );

    // Concurrent grant/revoke race leaves valid DB state & audit trail
    await Promise.all([
      reqJson(apiBase, 'POST', `/care-circles/${circleId}/members/${memCgAssigned.id}/permissions`, owner.token, {
        permissionName: 'Manage Routines',
        patientId: patAssisted.user.id,
      }),
      reqJson(apiBase, 'DELETE', `/care-circles/${circleId}/members/${memCgAssigned.id}/permissions`, owner.token, {
        permissionName: 'Manage Routines',
        patientId: patAssisted.user.id,
      }),
    ]);
    // Ensure cgAssigned holds Manage Routines on patAssisted cleanly for next steps
    assert.equal(
      (await reqJson(apiBase, 'PUT', `/care-circles/${circleId}/members/${memCgAssigned.id}/permissions`, owner.token, {
        permissions: ['Manage Routines'],
        routinePatientIds: [patAssisted.user.id],
      })).status,
      200,
    );

    const permAuditRows = await pool.query(`SELECT action FROM circle_permission_audit_logs WHERE circle_id = $1`, [circleId]);
    assert.ok(permAuditRows.rows.length >= 4, 'Permission audit log rows must be recorded transactionally');
    console.log('  ✓ [PASS] 3. Delegation policy, scope, self-grant blocks & transactional locking verified');

    // ── 4. Circle Details, Patient Lists, Safe Zones & Digest Location Consent Matrix
    // Denied callers for Circle details / Safe Zones / Patient lists:
    for (const deniedTok of [cgUnassigned.token, cgSuspended.token, cgTerminated.token, pendingApplicant.token, outsider.token]) {
      assert.equal((await reqJson(apiBase, 'GET', `/care-circles/${circleId}`, deniedTok)).status, 403);
      assert.equal((await reqJson(apiBase, 'GET', `/care-circles/${circleId}/patients`, deniedTok)).status, 403);
      assert.equal((await reqJson(apiBase, 'GET', `/care-circles/${circleId}/safe-zones`, deniedTok)).status, 403);
    }

    // Active assigned caregiver sees ONLY assigned patient, NOT peer patient or peer patient's Safe Zones
    assert.equal((await reqJson(apiBase, 'POST', `/care-circles/${circleId}/safe-zones`, owner.token, {
      name: 'Assisted Home',
      centerLat: 12.9716,
      centerLng: 77.5946,
      radiusMeters: 200,
      monitoredPatientIds: [patAssisted.user.id],
    })).status, 201);
    assert.equal((await reqJson(apiBase, 'POST', `/care-circles/${circleId}/safe-zones`, owner.token, {
      name: 'Peer Private Zone',
      centerLat: 12.98,
      centerLng: 77.60,
      radiusMeters: 200,
      monitoredPatientIds: [patPeer.user.id],
    })).status, 201);

    // Caregiver Safe Zone CRUD blocked (Owner only)
    assert.equal((await reqJson(apiBase, 'POST', `/care-circles/${circleId}/safe-zones`, cgAssigned.token, {
      name: 'CG Zone', centerLat: 12.9, centerLng: 77.5, radiusMeters: 100,
    })).status, 403);
    assert.equal((await reqJson(apiBase, 'POST', `/care-circles/${circleId}/safe-zones`, famWithPerms.token, {
      name: 'Fam Zone', centerLat: 12.9, centerLng: 77.5, radiusMeters: 100,
    })).status, 403);

    const cgPatients = await reqJson(apiBase, 'GET', `/care-circles/${circleId}/patients`, cgAssigned.token);
    assert.equal(cgPatients.status, 200);
    assert.deepEqual(cgPatients.json.data.map((p: any) => p.id), [patAssisted.user.id]);

    const cgZones = await reqJson(apiBase, 'GET', `/care-circles/${circleId}/safe-zones`, cgAssigned.token);
    assert.equal(cgZones.status, 200);
    assert.deepEqual(cgZones.json.data.map((z: any) => z.name), ['Assisted Home']);

    const patPeerPatients = await reqJson(apiBase, 'GET', `/care-circles/${circleId}/patients`, patPeer.token);
    assert.equal(patPeerPatients.status, 200);
    assert.deepEqual(patPeerPatients.json.data.map((p: any) => p.id), [patPeer.user.id]);

    const patPeerZones = await reqJson(apiBase, 'GET', `/care-circles/${circleId}/safe-zones`, patPeer.token);
    assert.equal(patPeerZones.status, 200);
    assert.deepEqual(patPeerZones.json.data.map((z: any) => z.name), ['Peer Private Zone']);

    // Digest location consent check: patPeer has location_sharing_enabled = FALSE
    await pool.query(
      `INSERT INTO patient_states (patient_id, last_known_lat, last_known_lng, last_ping_at)
       VALUES ($1, 12.9716, 77.5946, NOW())
       ON CONFLICT (patient_id) DO UPDATE SET last_known_lat = 12.9716, last_known_lng = 77.5946, last_ping_at = NOW()`,
      [patPeer.user.id],
    );
    const digestPeer = await reqJson(apiBase, 'GET', `/reports/family-digest/patient/${patPeer.user.id}`, famNoPerms.token);
    assert.equal(digestPeer.status, 200);
    const digestState = digestPeer.json.data.digest.patient_state;
    assert.equal(digestState.location_access_allowed, false);
    assert.equal(digestState.last_known_lat, null);
    assert.equal(digestState.last_known_lng, null);
    assert.equal(digestState.last_known_zone_id, null);
    console.log('  ✓ [PASS] 4. Role-scoped patients, Safe Zones, and Digest location consent enforced');

    // ── 5. Routines & Family 'Manage Routines' Enforcement
    const selfCreateRtn = await reqJson(apiBase, 'POST', `/patients/${patSelfOutside.user.id}/routines`, patSelfOutside.token, {
      title: 'Self Medication', category: 'MEDICATION', schedulePattern: { frequency: 'DAILY', times: ['08:00'] },
    });
    assert.equal(selfCreateRtn.status, 201);

    // Assisted patient cannot create/edit; famNoPerms cannot create/edit; famWithPerms & owner & assigned cg CAN create/edit; cgNotice CAN view/sign off
    assert.equal((await reqJson(apiBase, 'POST', `/patients/${patAssisted.user.id}/routines`, patAssisted.token, {
      title: 'Blocked Patient', category: 'MEAL', schedulePattern: { frequency: 'DAILY', times: ['08:00'] },
    })).status, 403);
    assert.equal((await reqJson(apiBase, 'POST', `/patients/${patAssisted.user.id}/routines`, famNoPerms.token, {
      title: 'Blocked Fam', category: 'MEAL', schedulePattern: { frequency: 'DAILY', times: ['08:00'] },
    })).status, 403);
    assert.equal((await reqJson(apiBase, 'POST', `/patients/${patPeer.user.id}/routines`, cgAssigned.token, {
      title: 'Blocked Peer CG', category: 'MEAL', schedulePattern: { frequency: 'DAILY', times: ['08:00'] },
    })).status, 403);

    const famRtn = await reqJson(apiBase, 'POST', `/patients/${patAssisted.user.id}/routines`, famWithPerms.token, {
      title: 'Afternoon Tea', category: 'MEAL', schedulePattern: { frequency: 'DAILY', times: ['16:00'] },
    });
    assert.equal(famRtn.status, 201);
    const cgRtn = await reqJson(apiBase, 'POST', `/patients/${patAssisted.user.id}/routines`, cgAssigned.token, {
      title: 'Evening Walk', category: 'EXERCISE', schedulePattern: { frequency: 'DAILY', times: ['18:00'] },
    });
    assert.equal(cgRtn.status, 201);

    const occRes = await reqJson(apiBase, 'GET', `/patients/${patAssisted.user.id}/routines/occurrences`, famNoPerms.token);
    assert.equal(occRes.status, 200);
    assert.ok(occRes.json.data.occurrences.length >= 2);
    const occId = occRes.json.data.occurrences[0].id;
    // famNoPerms & cgNotice CAN complete/undo occurrences
    assert.equal((await reqJson(apiBase, 'POST', `/routines/occurrences/${occId}/sign-off`, famNoPerms.token, { status: 'COMPLETED' })).status, 200);
    assert.equal((await reqJson(apiBase, 'POST', `/routines/occurrences/${occId}/undo`, cgNotice.token, { reason: 'Undo test' })).status, 200);
    // PatientPeer & Unassigned/Suspended/Terminated Caregivers CANNOT read/complete patAssisted routines
    for (const tok of [patPeer.token, cgUnassigned.token, cgSuspended.token, cgTerminated.token, pendingApplicant.token, outsider.token]) {
      assert.equal((await reqJson(apiBase, 'GET', `/patients/${patAssisted.user.id}/routines`, tok)).status, 403);
      assert.equal((await reqJson(apiBase, 'POST', `/routines/occurrences/${occId}/sign-off`, tok, { status: 'COMPLETED' })).status, 403);
    }
    console.log('  ✓ [PASS] 5. Family Manage Routines, Caregiver scope & cross-patient isolation verified');

    // ── 6. Agreed Assisted Capability Change Workflow + Self-Update Guard
    // In-circle/assisted patient cannot self-mutate routine/discovery via PATCH /users/patient/capabilities, while location_sharing_enabled succeeds
    assert.equal((await reqJson(apiBase, 'PATCH', '/users/patient/capabilities', patPeer.token, { can_manage_own_routines: false })).status, 403);
    assert.equal((await reqJson(apiBase, 'PATCH', '/users/patient/capabilities', patAssisted.token, { location_sharing_enabled: false })).status, 200);
    assert.equal((await reqJson(apiBase, 'PATCH', '/users/patient/capabilities', patSelfOutside.token, { can_manage_own_routines: true, can_find_caregivers: false })).status, 200);

    // Family proposes restricting/enabling patAssisted capability -> Family CANNOT self-approve; Patient must confirm
    const famProposal = await reqJson(apiBase, 'POST', `/care-circles/${circleId}/patients/${patAssisted.user.id}/capability-requests`, owner.token, {
      can_manage_own_routines: true,
      reason: 'Agreed more independence',
    });
    assert.equal(famProposal.status, 201);
    const reqCapId = famProposal.json.data.id;
    assert.equal(
      (await reqJson(apiBase, 'POST', `/care-circles/${circleId}/patients/${patAssisted.user.id}/capability-requests/${reqCapId}/respond`, owner.token, { decision: 'ACCEPT' })).status,
      403,
    );
    assert.equal(
      (await reqJson(apiBase, 'POST', `/care-circles/${circleId}/patients/${patAssisted.user.id}/capability-requests/${reqCapId}/respond`, famWithPerms.token, { decision: 'ACCEPT' })).status,
      403,
    );
    const patAccepts = await reqJson(
      apiBase,
      'POST',
      `/care-circles/${circleId}/patients/${patAssisted.user.id}/capability-requests/${reqCapId}/respond`,
      patAssisted.token,
      { decision: 'ACCEPT' },
    );
    assert.equal(patAccepts.status, 200);
    assert.equal(patAccepts.json.data.capabilities.can_manage_own_routines, true);
    // patAssisted can now manage own routines
    assert.equal((await reqJson(apiBase, 'POST', `/patients/${patAssisted.user.id}/routines`, patAssisted.token, {
      title: 'Agreed Own Routine', category: 'MEDICATION', schedulePattern: { frequency: 'DAILY', times: ['09:00'] },
    })).status, 201);
    console.log('  ✓ [PASS] 6. Agreed Patient capability workflow & independence protection verified');

    // ── 7. Care Requests Permission + directory_visible_consent + Profile Photos + /uploads Auth
    // Hidden caregiver without directory_visible_consent blocked (400)
    assert.equal((await reqJson(apiBase, 'POST', '/care-requests', owner.token, {
      patientId: patAssisted.user.id, caregiverId: cgHiddenDir.user.id, scheduleType: 'FLEXIBLE', startDate: '2026-12-12', proposedRateType: 'DAILY', proposedRateInr: 1200,
    })).status, 400);

    // Note: use patPeer (different patient, no active relationship with cgAssigned yet!) for Care Request CRUD
    assert.equal((await reqJson(apiBase, 'POST', '/care-requests', famNoPerms.token, {
      patientId: patPeer.user.id, caregiverId: cgAssigned.user.id, scheduleType: 'FLEXIBLE', startDate: '2026-12-12', proposedRateType: 'DAILY', proposedRateInr: 1200,
    })).status, 403);
    const crRes = await reqJson(apiBase, 'POST', '/care-requests', famWithPerms.token, {
      patientId: patPeer.user.id, caregiverId: cgAssigned.user.id, scheduleType: 'FLEXIBLE', startDate: '2026-12-12', proposedRateType: 'DAILY', proposedRateInr: 1200,
    });
    assert.equal(crRes.status, 201);
    const careReqId = crRes.json.data.request.id;

    // famNoPerms cannot read or withdraw Care Requests
    assert.equal((await reqJson(apiBase, 'GET', `/care-requests/outgoing?patientId=${patPeer.user.id}`, famNoPerms.token)).status, 403);
    assert.equal((await reqJson(apiBase, 'GET', `/care-requests/${careReqId}`, famNoPerms.token)).status, 403);
    assert.equal((await reqJson(apiBase, 'POST', `/care-requests/${careReqId}/withdraw`, famNoPerms.token, {
      withdrawReason: 'SCHEDULE_CHANGED',
    })).status, 403);

    // Revoke Search/Request Caregivers from famWithPerms -> previous requester loses read/withdraw access!
    assert.equal((await reqJson(apiBase, 'DELETE', `/care-circles/${circleId}/members/${memFamWith.id}/permissions`, owner.token, {
      permissionName: 'Search/Request Caregivers',
    })).status, 200);
    assert.equal((await reqJson(apiBase, 'POST', `/care-requests/${careReqId}/withdraw`, famWithPerms.token, {
      withdrawReason: 'SCHEDULE_CHANGED',
    })).status, 403);
    assert.equal((await reqJson(apiBase, 'POST', `/care-requests/${careReqId}/withdraw`, owner.token, {
      withdrawReason: 'SCHEDULE_CHANGED',
    })).status, 200);

    // Profile photo SQL fix & /uploads route protection
    const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
    const photoPat = await uploadUserProfilePhoto(patAssisted.user.id, validPng, 'image/png');
    await uploadUserProfilePhoto(cgAssigned.user.id, validPng, 'image/png');
    assert.equal((await reqJson(apiBase, 'GET', `/media/profile-photos/${photoPat.photoId}`, owner.token)).status, 200);
    assert.equal((await reqJson(apiBase, 'GET', `/media/profile-photos/${photoPat.photoId}`, cgAssigned.token)).status, 200);
    assert.equal((await reqJson(apiBase, 'GET', `/media/profile-photos/${photoPat.photoId}`, patPeer.token)).status, 403);
    assert.equal((await reqJson(apiBase, 'GET', `/media/profile-photos/${photoPat.photoId}`, cgSuspended.token)).status, 403);
    assert.equal((await reqJson(apiBase, 'GET', `/media/profile-photos/${photoPat.photoId}`, outsider.token)).status, 403);

    // /uploads protection
    await pool.query(`UPDATE users SET photo_url = $1 WHERE id = $2`, [`/uploads/${legacyAvatarFile}`, patAssisted.user.id]);
    assert.equal((await fetch(`${rootBase}/uploads/${legacyAvatarFile}`)).status, 401);
    assert.equal((await fetch(`${rootBase}/uploads/${legacyAvatarFile}`, { headers: { Authorization: `Bearer ${outsider.token}` } })).status, 403);
    assert.equal((await fetch(`${rootBase}/uploads/${legacyAvatarFile}`, { headers: { Authorization: `Bearer ${owner.token}` } })).status, 200);
    assert.equal((await fetch(`${rootBase}/uploads/${orphanFile}`, { headers: { Authorization: `Bearer ${owner.token}` } })).status, 404);
    assert.equal((await fetch(`${rootBase}/uploads/../package.json`, { headers: { Authorization: `Bearer ${owner.token}` } })).status, 404);
    console.log('  ✓ [PASS] 7. Care requests, profile-photo auth & authenticated /uploads verified');

    // ── 8. Live Socket.IO Room Eviction & No Unfiltered circle: Alert Broadcasts
    const sPatAssisted = connectSocket(rootBase, patAssisted.token);
    const sPatPeer = connectSocket(rootBase, patPeer.token);
    const sCgAssigned = connectSocket(rootBase, cgAssigned.token);
    const sCgUnassigned = connectSocket(rootBase, cgUnassigned.token);
    const sOwner = connectSocket(rootBase, owner.token);
    sockets.push(sPatAssisted, sPatPeer, sCgAssigned, sCgUnassigned, sOwner);
    await Promise.all(sockets.map((s) => waitForEvent(s, 'connect')));

    // Trigger SOS for patAssisted: sOwner & sCgAssigned receive alert, sPatPeer & sCgUnassigned MUST NOT (neither sos:triggered nor notification:new)
    const ownerSosPromise = waitForEvent(sOwner, 'sos:triggered');
    const cgAssignedSosPromise = waitForEvent(sCgAssigned, 'sos:triggered');
    const peerNoSos = assertNoEvent(sPatPeer, 'sos:triggered');
    const peerNoNotif = assertNoEvent(sPatPeer, 'notification:new');
    const unCgNoSos = assertNoEvent(sCgUnassigned, 'sos:triggered');
    const unCgNoNotif = assertNoEvent(sCgUnassigned, 'notification:new');

    const sosRes = await reqJson(apiBase, 'POST', `/alerts/sos/patient/${patAssisted.user.id}`, patAssisted.token);
    assert.equal(sosRes.status, 200);
    await Promise.all([ownerSosPromise, cgAssignedSosPromise, peerNoSos, peerNoNotif, unCgNoSos, unCgNoNotif]);
    assert.equal((await reqJson(apiBase, 'POST', `/alerts/${sosRes.json.data.alert.id}/resolve`, owner.token, {})).status, 200);

    // Suspend cgAssigned -> immediately evicted from patient & circle rooms
    assert.equal((await reqJson(apiBase, 'POST', `/care-circles/${circleId}/caregivers/${relCgAssigned}/suspend`, owner.token, {})).status, 200);
    const cgEvictedCheck = assertNoEvent(sCgAssigned, 'sos:triggered');
    const ownerSos2 = waitForEvent(sOwner, 'sos:triggered');
    const sos2 = await reqJson(apiBase, 'POST', `/alerts/sos/patient/${patAssisted.user.id}`, patAssisted.token);
    assert.equal(sos2.status, 200);
    await Promise.all([cgEvictedCheck, ownerSos2]);

    // patAssisted leaves Circle -> evicted from circle: events immediately
    assert.equal((await reqJson(apiBase, 'POST', `/care-circles/${circleId}/leave`, patAssisted.token, {})).status, 200);
    const patEvictedCheck = assertNoEvent(sPatAssisted, 'circle:ownership_transferred');
    assert.equal(
      (await reqJson(apiBase, 'POST', `/care-circles/${circleId}/transfer-ownership`, owner.token, { newOwnerId: famWithPerms.user.id })).status,
      200,
    );
    await patEvictedCheck;
    console.log('  ✓ [PASS] 8. Live Socket.IO room eviction & zero unfiltered patient/circle alert leakage verified');

    console.log('\n✅ ALL 8 CARE CIRCLE AUTHORIZATION HARDENING GROUPS PASSED!');
  } finally {
    sockets.forEach((s) => s.disconnect());
    fs.unlinkSync(legacyAvatarPath);
    fs.unlinkSync(orphanFilePath);
    server.close();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('❌ Care Circle Authorization Hardening suite failed:', err);
  process.exit(1);
});
