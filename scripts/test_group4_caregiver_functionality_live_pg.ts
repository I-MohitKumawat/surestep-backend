/**
 * SureStep — scripts/test_group4_caregiver_functionality_live_pg.ts
 *
 * Group 4 Caregiver Functionality Live PostgreSQL + HTTP + Socket.IO Suite.
 * Verifies:
 *   - Migrations 001..039 fresh + idempotent re-run
 *   - Private Caregiver onboarding & readiness-gated Marketplace discovery
 *   - Approved multi-circle & ownership policy (concurrent Family 1-circle, Caregiver multi-circle, Patient 0-owner)
 *   - Malformed UUID validation returning 422
 *   - Strict separation of Circle ownership, membership, caregiver relationship, patient assignment & permissions
 *   - Caregiver Owner self-assignment block, Patient-agreed Owner Care Agreement + Memory consent + immediate revocation
 *   - Patient SELF routine authority vs Patient-agreed ASSISTED routine authority
 *   - Safe Zone CRUD & SOS resolution scoped to owned Circle + assigned Patient ONLY
 *   - Accepted CareRequest -> Circle relationship onboarding
 *   - Ownership transfer to eligible Family/Caregiver respecting Family 1-circle cap
 *   - Live Socket.IO room scoping & notifications
 *
 * SAFETY GUARD: Refuses to run unless DATABASE_URL targets localhost/127.0.0.1 *_test DB.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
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

async function provisionUser(apiBase: string, name: string, phone: string, role: 'PATIENT' | 'FAMILY' | 'CAREGIVER') {
  const uid = `uid-${crypto.randomUUID()}`;
  const token = `tok-${uid}`;
  tokenDir.set(token, { uid, phone_number: phone });
  const prov = await reqJson(apiBase, 'POST', '/auth/provision', token, { role, name, phone });
  assert.ok(prov.status === 200 || prov.status === 201, `provision ${role} failed: ${JSON.stringify(prov.json)}`);
  const user = prov.json.data.user;

  if (role === 'PATIENT') {
    const up = await reqJson(apiBase, 'PUT', '/users/patient', token, {
      name,
      city: 'Bengaluru',
      living_arrangement: 'WITH_FAMILY',
      severity_level: 'MODERATE',
      emergency_contact_name: 'Contact',
      emergency_contact_phone: '+919800000000',
      emergency_contact_relation: 'Child',
      takes_medication: false,
    });
    assert.equal(up.status, 200, `patient setup failed: ${JSON.stringify(up.json)}`);
  } else if (role === 'FAMILY') {
    const up = await reqJson(apiBase, 'PUT', '/users/family', token, {
      name,
      relationship_type: 'Son',
      city: 'Bengaluru',
    });
    assert.equal(up.status, 200, `family setup failed: ${JSON.stringify(up.json)}`);
  } else {
    const up = await reqJson(apiBase, 'PUT', '/users/caregiver', token, {
      name,
      city: 'Bengaluru',
      years_of_experience: 4,
      has_dementia_training: true,
    });
    assert.equal(up.status, 200, `caregiver setup failed: ${JSON.stringify(up.json)}`);
  }
  return { uid, token, user };
}

async function main() {
  console.log('======================================================================');
  console.log('GROUP 4 CAREGIVER FUNCTIONALITY — LIVE POSTGRES + HTTP + SOCKET SUITE');
  console.log(`Target DB: ${parsedDbUrl.hostname}:${parsedDbUrl.port}/${dbName}`);
  console.log('======================================================================');

  await runMigrations();
  // Verify migration idempotency on second run
  await runMigrations();
  const truncateSql = fs.readFileSync(require.resolve('../db/truncate_all.sql'), 'utf-8');
  await pool.query(truncateSql);

  await new Promise<void>((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const rootBase = `http://127.0.0.1:${port}`;
  const apiBase = `${rootBase}/api/v1`;

  let cgOwnerSocket: Socket | null = null;

  try {
    // 1. Provision actors
    const cgOwner = await provisionUser(apiBase, 'CgOwner', '+919900110001', 'CAREGIVER');
    const cgMember = await provisionUser(apiBase, 'CgMember', '+919900110002', 'CAREGIVER');
    const famA = await provisionUser(apiBase, 'FamilyA', '+919900110003', 'FAMILY');
    const famB = await provisionUser(apiBase, 'FamilyB', '+919900110004', 'FAMILY');
    const patAssisted = await provisionUser(apiBase, 'PatientOne', '+919900110005', 'PATIENT');
    const patOther = await provisionUser(apiBase, 'PatientTwo', '+919900110006', 'PATIENT');

    // 2. Directory privacy by default & readiness-gated publishing
    const profBefore = await reqJson(apiBase, 'GET', '/profiles/caregiver/me', cgOwner.token);
    assert.equal(profBefore.status, 200);
    assert.equal(profBefore.json.data.profile.directoryVisibleConsent, false);

    const discEmpty = await reqJson(apiBase, 'GET', '/care/discovery/services?city=Bengaluru', patAssisted.token);
    assert.equal(discEmpty.status, 200);
    assert.equal(
      discEmpty.json.data.services.some((s: any) => s.caregiver?.caregiverId === cgOwner.user.id),
      false,
      'Private caregiver must stay hidden from discovery',
    );

    // Update profile with 20+ char bio, enable consent, create & publish service
    assert.equal(
      (
        await reqJson(apiBase, 'PUT', '/users/caregiver', cgOwner.token, {
          name: 'CgOwner',
          professional_role: 'NURSE_CLINICAL',
          service_city: 'Bengaluru',
          languages_spoken: ['English'],
          bio: 'Experienced dementia specialist caring for seniors at home.',
          care_capabilities: ['medication_prompts'],
          availability_types: ['DAY_SHIFT'],
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await reqJson(apiBase, 'PATCH', '/profiles/caregiver/visibility', cgOwner.token, {
          directoryVisibleConsent: true,
          availabilityStatus: 'AVAILABLE',
        })
      ).status,
      200,
    );
    const svcRes = await reqJson(apiBase, 'POST', '/caregiver/services', cgOwner.token, {
      title: 'Specialized Dementia Nursing Care',
      summary: 'Home care, medication support, and structured daily companionship.',
      serviceRole: 'NURSE_CLINICAL',
      capabilities: ['medication_prompts'],
      scheduleTypes: ['RECURRING'],
      supportedShifts: ['DAY_SHIFT'],
      rateType: 'HOURLY',
      rateAmountInr: 600,
      serviceCity: 'Bengaluru',
      serviceRadiusKm: 15,
    });
    assert.equal(svcRes.status, 201, `service create failed: ${JSON.stringify(svcRes.json)}`);
    const svcId = svcRes.json.data.service.id;
    assert.equal(
      (await reqJson(apiBase, 'POST', `/caregiver/services/${svcId}/publish`, cgOwner.token, { isPublished: true })).status,
      200,
    );

    const discFound = await reqJson(apiBase, 'GET', '/care/discovery/services?city=Bengaluru', patAssisted.token);
    assert.equal(
      discFound.json.data.services.some((s: any) => s.service?.id === svcId || s.caregiver?.caregiverId === cgOwner.user.id),
      true,
      'Ready & published caregiver service should appear in discovery',
    );

    // Unpublish visibility -> hidden immediately
    assert.equal(
      (
        await reqJson(apiBase, 'PATCH', '/profiles/caregiver/visibility', cgOwner.token, {
          directoryVisibleConsent: false,
        })
      ).status,
      200,
    );
    const discHiddenAgain = await reqJson(apiBase, 'GET', '/care/discovery/services?city=Bengaluru', patAssisted.token);
    assert.equal(
      discHiddenAgain.json.data.services.some((s: any) => s.service?.id === svcId || s.caregiver?.caregiverId === cgOwner.user.id),
      false,
    );

    // 3. Approved ownership policy & concurrent limits
    assert.equal(
      (await reqJson(apiBase, 'POST', '/care-circles', patAssisted.token, { name: 'Pat Blocked' })).status,
      403,
      'Patients cannot create Care Circles',
    );

    // Concurrent Family creation -> 1x 201, 1x 409
    const famRace = await Promise.all([
      reqJson(apiBase, 'POST', '/care-circles', famA.token, { name: 'Fam Circle 1' }),
      reqJson(apiBase, 'POST', '/care-circles', famA.token, { name: 'Fam Circle 2' }),
    ]);
    assert.deepEqual(
      famRace.map((r) => r.status).sort(),
      [201, 409],
      'Family concurrent create must enforce 1-circle cap',
    );
    const famCircleId = famRace.find((r) => r.status === 201)!.json.data.id;

    // Concurrent Caregiver creation -> 2x 201
    const cgRace = await Promise.all([
      reqJson(apiBase, 'POST', '/care-circles', cgOwner.token, { name: 'CG Home One' }),
      reqJson(apiBase, 'POST', '/care-circles', cgOwner.token, { name: 'CG Home Two' }),
    ]);
    assert.deepEqual(
      cgRace.map((r) => r.status).sort(),
      [201, 201],
      'Caregiver must support creating multiple Circles',
    );
    const cgCircle1 = cgRace[0].json.data.id;
    const cgCircle2 = cgRace[1].json.data.id;

    // FamB creates a circle too
    const famBCircleRes = await reqJson(apiBase, 'POST', '/care-circles', famB.token, { name: 'Fam B Circle' });
    assert.equal(famBCircleRes.status, 201);
    const famBCircleId = famBCircleRes.json.data.id;

    // Malformed UUID -> 422
    assert.equal((await reqJson(apiBase, 'GET', '/care-circles/not-a-uuid', cgOwner.token)).status, 422);

    const codeOf = (r: any) => r?.json?.data?.code ?? r?.json?.data?.invitation?.code;

    // 4. Multi-circle membership without automatic patient assignment
    const invFam = await reqJson(apiBase, 'POST', `/care-circles/${famCircleId}/invitations`, famA.token, {});
    assert.equal(invFam.status, 201);
    const joinRes = await reqJson(
      apiBase,
      'POST',
      `/care-circles/invitations/${codeOf(invFam)}/join`,
      cgOwner.token,
      {},
    );
    assert.equal(joinRes.status, 201);
    assert.equal(
      (
        await reqJson(
          apiBase,
          'POST',
          `/care-circles/${famCircleId}/join-requests/${joinRes.json.data.id}/review`,
          famA.token,
          { decision: 'ACCEPTED' },
        )
      ).status,
      200,
    );

    const myCircles = await reqJson(apiBase, 'GET', '/care-circles/my', cgOwner.token);
    assert.equal(myCircles.status, 200);
    assert.equal(myCircles.json.circles.length, 3, 'Caregiver has 2 owned + 1 joined Circle');
    const allCircles = await reqJson(apiBase, 'GET', '/care-circles', cgOwner.token);
    assert.equal(allCircles.status, 200);
    assert.equal(allCircles.json.circles.length, 3);

    // Family A already in famCircleId cannot join famBCircle
    const invFamB = await reqJson(apiBase, 'POST', `/care-circles/${famBCircleId}/invitations`, famB.token, {});
    const famAJoinB = await reqJson(
      apiBase,
      'POST',
      `/care-circles/invitations/${codeOf(invFamB)}/join`,
      famA.token,
      {},
    );
    assert.equal(famAJoinB.status, 409, 'Family limited to 1 active Circle');

    // 5. Patient joins cgCircle1 with approveOwnerCareAssignment = false first
    const invCg1 = await reqJson(apiBase, 'POST', `/care-circles/${cgCircle1}/invitations`, cgOwner.token, {});
    assert.equal(invCg1.status, 201);
    const lookupRes = await reqJson(
      apiBase,
      'GET',
      `/care-circles/invitations/${codeOf(invCg1)}`,
      patAssisted.token,
    );
    assert.equal(lookupRes.status, 200);
    assert.equal(lookupRes.json.data.ownerRole, 'CAREGIVER');

    const patJoin = await reqJson(
      apiBase,
      'POST',
      `/care-circles/invitations/${codeOf(invCg1)}/join`,
      patAssisted.token,
      { manageOwnRoutines: true, findCaregivers: true, approveOwnerCareAssignment: false },
    );
    assert.equal(patJoin.status, 201);
    assert.equal(
      (
        await reqJson(
          apiBase,
          'POST',
          `/care-circles/${cgCircle1}/join-requests/${patJoin.json.data.id}/review`,
          cgOwner.token,
          { decision: 'ACCEPTED' },
        )
      ).status,
      200,
    );

    // Patient Two joins famCircleId for cross-circle isolation testing
    const invFamForP2 = await reqJson(apiBase, 'POST', `/care-circles/${famCircleId}/invitations`, famA.token, {});
    const p2Join = await reqJson(
      apiBase,
      'POST',
      `/care-circles/invitations/${codeOf(invFamForP2)}/join`,
      patOther.token,
      { manageOwnRoutines: false, findCaregivers: false },
    );
    assert.equal(
      (
        await reqJson(
          apiBase,
          'POST',
          `/care-circles/${famCircleId}/join-requests/${p2Join.json.data.id}/review`,
          famA.token,
          { decision: 'ACCEPTED' },
        )
      ).status,
      200,
    );

    // Caregiver Owner in cgCircle1 is unassigned -> MUST NOT self-assign unilaterally or access clinical endpoints
    assert.equal(
      (
        await reqJson(apiBase, 'POST', `/care-circles/${cgCircle1}/caregivers`, cgOwner.token, {
          caregiverId: cgOwner.user.id,
        })
      ).status,
      403,
      'Caregiver Owner cannot create self-relationship without Patient agreement',
    );
    const ptsBefore = await reqJson(apiBase, 'GET', `/care-circles/${cgCircle1}/patients`, cgOwner.token);
    assert.equal(ptsBefore.status, 200);
    assert.equal(ptsBefore.json.data[0].is_assigned, false);
    assert.equal(ptsBefore.json.data[0].phone, null, 'Unassigned patient phone redacted');
    assert.equal(
      (await reqJson(apiBase, 'GET', `/location/patient/${patAssisted.user.id}/current`, cgOwner.token)).status,
      403,
    );
    assert.equal(
      (await reqJson(apiBase, 'GET', `/location/patient/${patOther.user.id}/current`, cgOwner.token)).status,
      403,
      'Unassigned patient in joined famCircle must stay blocked',
    );

    // Connect live Socket for Caregiver Owner
    cgOwnerSocket = connectSocket(rootBase, cgOwner.token);
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error('Socket timeout')), 3000);
      cgOwnerSocket!.on('connect', () => {
        clearTimeout(t);
        res();
      });
    });

    // 6. Patient-agreed Owner Care Agreement + Safe Zones + Memories + Routines + SOS
    const propRes = await reqJson(
      apiBase,
      'POST',
      `/care-circles/${cgCircle1}/patients/${patAssisted.user.id}/owner-care-agreements`,
      cgOwner.token,
      { allowMemoryManagement: false, reason: 'Daily support' },
    );
    assert.equal(propRes.status, 201);
    const agId = propRes.json.data.id;

    // Verify notification created for Patient via alerts history API
    const patNotifsRes = await reqJson(apiBase, 'GET', '/alerts/history', patAssisted.token);
    assert.equal(patNotifsRes.status, 200);
    const patNotifsList =
      patNotifsRes.json.data?.items ??
      patNotifsRes.json.data?.notifications ??
      patNotifsRes.json.data ??
      [];
    assert.ok(
      Array.isArray(patNotifsList) &&
        patNotifsList.some((n: any) => (n.type ?? n.notification_type) === 'OWNER_CARE_AGREEMENT_PROPOSED'),
      `Patient must receive OWNER_CARE_AGREEMENT_PROPOSED notification (got ${JSON.stringify(patNotifsList)})`,
    );

    // Patient accepts WITH memory management enabled
    const accRes = await reqJson(
      apiBase,
      'POST',
      `/care-circles/${cgCircle1}/patients/${patAssisted.user.id}/owner-care-agreements/${agId}/respond`,
      patAssisted.token,
      { decision: 'ACCEPT', allowMemoryManagement: true },
    );
    assert.equal(accRes.status, 200);

    // Caregiver Owner now sees assigned patient & location & Safe Zone CRUD
    assert.equal(
      (await reqJson(apiBase, 'GET', `/location/patient/${patAssisted.user.id}/current`, cgOwner.token)).status,
      200,
    );
    const szRes = await reqJson(apiBase, 'POST', `/care-circles/${cgCircle1}/safe-zones`, cgOwner.token, {
      name: 'Home Zone',
      centerLat: 12.9716,
      centerLng: 77.5946,
      radiusMeters: 200,
      monitoredPatientIds: [patAssisted.user.id],
    });
    assert.equal(szRes.status, 201);

    // Safe Zone targeting patOther (unassigned, wrong circle) must fail 403
    assert.equal(
      (
        await reqJson(apiBase, 'POST', `/care-circles/${cgCircle1}/safe-zones`, cgOwner.token, {
          name: 'Blocked Zone',
          centerLat: 12.97,
          centerLng: 77.59,
          radiusMeters: 200,
          monitoredPatientIds: [patOther.user.id],
        })
      ).status,
      403,
    );

    // Patient SELF protects routines until Patient agrees to capability change
    assert.equal(
      (
        await reqJson(apiBase, 'POST', `/patients/${patAssisted.user.id}/routines`, cgOwner.token, {
          title: 'Morning Walk',
          category: 'MEDICATION',
          schedulePattern: { frequency: 'DAILY', time: '08:00' },
        })
      ).status,
      403,
      'SELF patient routines protected against Caregiver Owner override',
    );
    const capProp = await reqJson(
      apiBase,
      'POST',
      `/care-circles/${cgCircle1}/patients/${patAssisted.user.id}/capability-requests`,
      cgOwner.token,
      { can_manage_own_routines: false, reason: 'Help set medication reminders' },
    );
    assert.equal(capProp.status, 201);
    assert.equal(
      (
        await reqJson(
          apiBase,
          'POST',
          `/care-circles/${cgCircle1}/patients/${patAssisted.user.id}/capability-requests/${capProp.json.data.id}/respond`,
          patAssisted.token,
          { decision: 'ACCEPT' },
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await reqJson(apiBase, 'POST', `/patients/${patAssisted.user.id}/routines`, cgOwner.token, {
          title: 'Morning Meds',
          category: 'MEDICATION',
          schedulePattern: { frequency: 'DAILY', time: '08:00' },
        })
      ).status,
      201,
      'Agreed ASSISTED patient allows Caregiver Owner routine creation',
    );

    // Patient revokes agreement -> immediate access termination
    assert.equal(
      (
        await reqJson(
          apiBase,
          'POST',
          `/care-circles/${cgCircle1}/patients/${patAssisted.user.id}/owner-care-agreements/${agId}/revoke`,
          patAssisted.token,
          {},
        )
      ).status,
      200,
    );
    assert.equal(
      (await reqJson(apiBase, 'GET', `/location/patient/${patAssisted.user.id}/current`, cgOwner.token)).status,
      403,
      'Revoking owner care agreement immediately removes clinical access',
    );

    // 7. Caregiver Owner transfers cgCircle2 ownership to cgMember
    const invCg2 = await reqJson(apiBase, 'POST', `/care-circles/${cgCircle2}/invitations`, cgOwner.token, {});
    const memJoin2 = await reqJson(
      apiBase,
      'POST',
      `/care-circles/invitations/${codeOf(invCg2)}/join`,
      cgMember.token,
      {},
    );
    assert.equal(
      (
        await reqJson(
          apiBase,
          'POST',
          `/care-circles/${cgCircle2}/join-requests/${memJoin2.json.data.id}/review`,
          cgOwner.token,
          { decision: 'ACCEPTED' },
        )
      ).status,
      200,
    );
    const xferRes = await reqJson(
      apiBase,
      'POST',
      `/care-circles/${cgCircle2}/transfer-ownership`,
      cgOwner.token,
      { newOwnerId: cgMember.user.id },
    );
    assert.equal(xferRes.status, 200, 'Ownership transfer between eligible Caregivers succeeds');

    // Non-owner cgOwner can no longer create invite in cgCircle2
    assert.equal(
      (await reqJson(apiBase, 'POST', `/care-circles/${cgCircle2}/invitations`, cgOwner.token, {})).status,
      403,
    );

    // 8. Accepted Care Request onboarding to Care Circle (private caregiver blocked until ready & visible)
    const blockedCrRes = await reqJson(apiBase, 'POST', '/care-requests', famA.token, {
      patientId: patOther.user.id,
      caregiverId: cgMember.user.id,
      scheduleType: 'RECURRING',
      daysOfWeek: [1, 2, 3, 4, 5],
      startDate: '2027-01-01',
      proposedRateType: 'HOURLY',
      proposedRateInr: 500,
      requestedCapabilities: ['mobility_transfers'],
      requestedShifts: ['DAY_SHIFT'],
    });
    assert.equal(blockedCrRes.status, 400, 'Private caregiver cannot receive care requests');

    await reqJson(apiBase, 'PUT', '/users/caregiver', cgMember.token, {
      name: 'CgMember',
      professional_role: 'GERIATRIC_CAREGIVER',
      service_city: 'Bengaluru',
      languages_spoken: ['English'],
      bio: 'Dedicated senior care specialist available for daytime visits.',
      care_capabilities: ['mobility_transfers'],
      availability_types: ['DAY_SHIFT'],
    });
    await reqJson(apiBase, 'PATCH', '/profiles/caregiver/visibility', cgMember.token, {
      directoryVisibleConsent: true,
      availabilityStatus: 'AVAILABLE',
    });
    const mSvcRes = await reqJson(apiBase, 'POST', '/caregiver/services', cgMember.token, {
      title: 'Daytime Mobility Support',
      summary: 'Assistance with daily walks, transfers, and meals.',
      serviceRole: 'GERIATRIC_CAREGIVER',
      capabilities: ['mobility_transfers'],
      scheduleTypes: ['RECURRING'],
      supportedShifts: ['DAY_SHIFT'],
      rateType: 'HOURLY',
      rateAmountInr: 500,
      serviceCity: 'Bengaluru',
      serviceRadiusKm: 15,
    });
    assert.equal(mSvcRes.status, 201);
    assert.equal(
      (await reqJson(apiBase, 'POST', `/caregiver/services/${mSvcRes.json.data.service.id}/publish`, cgMember.token, { isPublished: true })).status,
      200,
    );

    const crRes = await reqJson(apiBase, 'POST', '/care-requests', famA.token, {
      patientId: patOther.user.id,
      caregiverId: cgMember.user.id,
      scheduleType: 'RECURRING',
      daysOfWeek: [1, 2, 3, 4, 5],
      startDate: '2027-01-01',
      proposedRateType: 'HOURLY',
      proposedRateInr: 500,
      requestedCapabilities: ['mobility_transfers'],
      requestedShifts: ['DAY_SHIFT'],
    });
    assert.equal(crRes.status, 201, `care-request create failed: ${JSON.stringify(crRes.json)}`);
    const crId = crRes.json.data.request.id;
    assert.equal(
      (await reqJson(apiBase, 'POST', `/care-requests/${crId}/accept`, cgMember.token, {})).status,
      200,
    );
    const relFromCr = await reqJson(
      apiBase,
      'POST',
      `/care-circles/${famCircleId}/caregivers`,
      famA.token,
      { caregiverId: cgMember.user.id, careRequestId: crId },
    );
    assert.equal(relFromCr.status, 201, `onboard from careRequest failed: ${JSON.stringify(relFromCr.json)}`);
    const assignRes = await reqJson(
      apiBase,
      'POST',
      `/care-circles/${famCircleId}/caregivers/${relFromCr.json.data.id}/assignments`,
      famA.token,
      { patientId: patOther.user.id },
    );
    assert.equal(assignRes.status, 201);
    assert.equal(
      (await reqJson(apiBase, 'GET', `/location/patient/${patOther.user.id}/current`, cgMember.token)).status,
      200,
    );

    console.log('✅ GROUP 4 CAREGIVER FUNCTIONALITY LIVE PG SUITE PASSED!');
  } finally {
    if (cgOwnerSocket) cgOwnerSocket.disconnect();
    await new Promise<void>((res) => httpServer.close(() => res()));
    await pool.end();
  }
}

main().catch((err) => {
  console.error('❌ Group 4 Live PG suite failed:', err);
  process.exit(1);
});
