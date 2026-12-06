/**
 * CG-01 — LIVE POSTGRESQL MARKETPLACE IMPLEMENTATION SUITE
 *
 * Covers:
 *  1. Caregiver Profile Readiness, Explicit Consent, Optional Transport Mode, Privacy Allowlist
 *  2. Multiple Caregiver Services, Private Drafts, Publish Gate, Ownership & Concurrent 10-Service Limit
 *  3. Structured Weekly Availability, IANA Timezone, Overnight Midnight-Wrap & Overlap Validation
 *  4. Care Requirements Lifecycle, PII/Date/Rate Validation & Assisted Patient Simplified Read-Only Status
 *  5. Opportunity Search, Mixed Hourly/Daily Separation, Beyond-Last-Page Pagination, Bookmarks & Live Authority Revalidation
 *  6. Service-Aware Discovery, Legacy Alias Consent Enforcement & Abuse Reporting Auto-Review
 *
 * SAFETY GUARD: Refuses to run unless DATABASE_URL points strictly to localhost / 127.0.0.1 *_test DB.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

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

import { adminAuth } from '../config/firebase';
import pool from '../db/config';
import { httpServer, io } from '../server';

const tokenDirectory = new Map<string, { uid: string; phone_number?: string }>();
(adminAuth as any).verifyIdToken = async (token: string) => {
  const claim = tokenDirectory.get(token);
  if (!claim) {
    const err: any = new Error('Invalid Firebase ID token');
    err.code = 'auth/argument-error';
    throw err;
  }
  return { uid: claim.uid, phone_number: claim.phone_number };
};

async function reqJson(baseUrl: string, method: string, path: string, token: string, body?: any) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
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

async function main() {
  console.log('CG-01 LIVE POSTGRESQL MARKETPLACE VERIFICATION SUITE');

  const server = httpServer.listen(0);
  const address: any = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

  const createdUserIds: string[] = [];
  const createdCircleIds: string[] = [];

  try {
    const createUser = async (role: 'CAREGIVER' | 'PATIENT' | 'FAMILY', name: string, tag: string) => {
      const fUid = `cg01-${tag}-${crypto.randomUUID().slice(0, 8)}`;
      const phone = `+9192${String(Math.floor(10000000 + Math.random() * 89999999))}`;
      const r = await pool.query(
        `INSERT INTO users (firebase_uid, name, role, phone, city, preferred_language, onboarding_complete, is_active)
         VALUES ($1, $2, $3, $4, 'Bengaluru', 'en', TRUE, TRUE)
         RETURNING id`,
        [fUid, name, role, phone],
      );
      const id = r.rows[0].id as string;
      const token = `tok-${fUid}`;
      tokenDirectory.set(token, { uid: fUid, phone_number: phone });
      createdUserIds.push(id);
      return { id, token, phone };
    };

    const cg1 = await createUser('CAREGIVER', 'Nurse Kavya', 'cg1');
    const cg2 = await createUser('CAREGIVER', 'Ramesh Aide', 'cg2');
    const patSelf = await createUser('PATIENT', 'Anand Self', 'patself');
    const patAssisted = await createUser('PATIENT', 'Lakshmi Assisted', 'patass');
    const famOwner = await createUser('FAMILY', 'Deepa Owner', 'famown');
    const famPermMember = await createUser('FAMILY', 'Kiran Permitted', 'famperm');
    const famPlainMember = await createUser('FAMILY', 'Meena Readonly', 'famplain');

    await pool.query(
      `INSERT INTO patient_profiles (user_id, onboarding_source, care_mode, can_manage_own_routines, can_find_caregivers, location_sharing_enabled)
       VALUES ($1, 'SELF', 'SELF', TRUE, TRUE, TRUE),
              ($2, 'FAMILY', 'ASSISTED', FALSE, FALSE, TRUE)`,
      [patSelf.id, patAssisted.id],
    );

    // Care Circle for Assisted Patient
    const circleRes = await pool.query(
      `INSERT INTO care_circles (name, owner_id) VALUES ('Lakshmi Family Circle', $1) RETURNING id`,
      [famOwner.id],
    );
    const circleId = circleRes.rows[0].id as string;
    createdCircleIds.push(circleId);

    await pool.query(
      `INSERT INTO patient_circle_associations (circle_id, patient_id, associated_by) VALUES ($1, $2, $3)`,
      [circleId, patAssisted.id, famOwner.id],
    );

    const mPermRes = await pool.query(
      `INSERT INTO care_circle_members (circle_id, user_id, role_in_circle) VALUES ($1, $2, 'MEMBER') RETURNING id`,
      [circleId, famPermMember.id],
    );
    const permMemberRowId = mPermRes.rows[0].id as string;
    await pool.query(
      `INSERT INTO circle_permissions (member_id, permission_name, granted_by)
       VALUES ($1, 'Search/Request Caregivers', $2)`,
      [permMemberRowId, famOwner.id],
    );
    await pool.query(
      `INSERT INTO care_circle_members (circle_id, user_id, role_in_circle) VALUES ($1, $2, 'MEMBER')`,
      [circleId, famPlainMember.id],
    );

    // ─── Group 1: Profile Readiness, Explicit Consent, Optional Transport ──────
    const meInit = await reqJson(baseUrl, 'GET', '/profiles/caregiver/me', cg1.token);
    assert.equal(meInit.status, 200);
    assert.equal(meInit.json.data.profile.directoryVisibleConsent, false);
    assert.equal(meInit.json.data.profile.transportationMode, null);
    assert.equal(meInit.json.data.profile.availabilityStatus, null);
    assert.equal(meInit.json.data.readiness.isEligibleForDirectory, false);
    assert.ok(meInit.json.data.readiness.missingRequirements.includes('BIO_MIN_20_CHARS'));

    // Reject spoofed/retired fields and invalid rates
    const spoofed = await reqJson(baseUrl, 'PUT', '/profiles/caregiver', cg1.token, {
      is_verified: true,
      patients_handled: 99,
      emergency_response: true,
    });
    assert.equal(spoofed.status, 422);

    const zeroRate = await reqJson(baseUrl, 'PUT', '/profiles/caregiver', cg1.token, {
      hourly_rate: 0,
    });
    assert.equal(zeroRate.status, 422);

    // Legacy is_discoverable: true MUST NOT grant directory_visible_consent
    const legacyPut = await reqJson(baseUrl, 'PUT', '/profiles/caregiver', cg1.token, {
      professional_role: 'NURSE_CLINICAL',
      headline: 'Calm Alzheimer and morning routine nurse',
      bio: '8 years supporting elders living with dementia in Bengaluru.',
      years_of_experience: 8,
      dementia_experience_years: 5,
      has_dementia_training: true,
      languages_spoken: ['en', 'kn'],
      service_city: 'Bengaluru',
      service_radius_km: 15,
      transportation_mode: 'NONE',
      is_discoverable: true,
    });
    assert.equal(legacyPut.status, 200);
    assert.equal(legacyPut.json.data.profile.directoryVisibleConsent, false);
    assert.equal(legacyPut.json.data.profile.transportationMode, 'NONE');
    assert.equal(legacyPut.json.data.profile.availabilityStatus, null);

    // Incomplete visibility toggle blocked for cg2 (no profile info yet)
    const cg2VisFail = await reqJson(baseUrl, 'PATCH', '/profiles/caregiver/visibility', cg2.token, {
      directoryVisibleConsent: true,
    });
    assert.equal(cg2VisFail.status, 422);

    // Enable explicit directory visibility for cg1 (still 0 published services -> hidden from discovery)
    const visOn = await reqJson(baseUrl, 'PATCH', '/profiles/caregiver/visibility', cg1.token, {
      directoryVisibleConsent: true,
      availabilityStatus: 'AVAILABLE',
    });
    assert.equal(visOn.status, 200);
    assert.equal(visOn.json.data.directoryVisibleConsent, true);
    assert.equal(visOn.json.data.availabilityStatus, 'AVAILABLE');
    assert.equal(visOn.json.data.readiness.isEligibleForDirectory, false);

    // Patient searching now sees 0 services & 404 on detail because cg1 has 0 published services
    const discBeforeSvc = await reqJson(baseUrl, 'GET', '/care/discovery/caregivers', patSelf.token);
    assert.equal(discBeforeSvc.status, 200);
    assert.equal(discBeforeSvc.json.data.caregivers.find((c: any) => c.caregiverId === cg1.id), undefined);
    assert.equal((await reqJson(baseUrl, 'GET', `/profiles/caregiver/${cg1.id}`, patSelf.token)).status, 404);
    console.log('  ✓ [PASS] 1. Profile readiness, optional transportation mode, non-auto availability & consent verified');

    // ─── Group 2: Multiple Services, Private Drafts, Publish & Concurrency ─────
    // Create incomplete draft service -> succeeds
    const draftSvc = await reqJson(baseUrl, 'POST', '/caregiver/services', cg1.token, {
      title: 'Draft Evening Support',
      isPublished: false,
    });
    assert.equal(draftSvc.status, 201);
    const draftId = draftSvc.json.data.service.id as string;
    assert.equal(draftSvc.json.data.service.isPublished, false);
    assert.equal(draftSvc.json.data.service.isReadyToPublish, false);

    // Publishing incomplete draft rejected
    const pubIncomplete = await reqJson(baseUrl, 'POST', `/caregiver/services/${draftId}/publish`, cg1.token, {
      isPublished: true,
    });
    assert.equal(pubIncomplete.status, 422);

    // Reject phone/PII inside service summary
    const piiSvc = await reqJson(baseUrl, 'POST', '/caregiver/services', cg1.token, {
      title: 'Bad Contact Listing',
      summary: 'Call me at 9876543210 directly anytime.',
    });
    assert.equal(piiSvc.status, 422);

    // Complete & publish Service 1 (HOURLY Daytime) and Service 2 (DAILY Overnight)
    const svc1Update = await reqJson(baseUrl, 'PATCH', `/caregiver/services/${draftId}`, cg1.token, {
      title: 'Daytime Routine & Medication Support',
      serviceRole: 'NURSE_CLINICAL',
      summary: 'Calm daytime dementia routine prompts, meal prep, and mobility assistance.',
      capabilities: ['medication_prompts', 'mobility_transfers'],
      specializations: ['alzheimers'],
      scheduleTypes: ['RECURRING', 'FLEXIBLE'],
      supportedShifts: ['DAY_SHIFT'],
      rateType: 'HOURLY',
      rateAmountInr: 400,
      serviceCity: 'Bengaluru',
      serviceRadiusKm: 15,
      isPublished: true,
    });
    assert.equal(svc1Update.status, 200);
    assert.equal(svc1Update.json.data.service.isPublished, true);

    const svc2Create = await reqJson(baseUrl, 'POST', '/caregiver/services', cg1.token, {
      title: 'Overnight Safety & Wandering Support',
      serviceRole: 'DEMENTIA_SPECIALIST',
      summary: 'Attentive overnight wandering monitoring and sundowning reassurance at home.',
      capabilities: ['wandering_prevention', 'behavioral_reassurance'],
      specializations: ['alzheimers', 'lewy_body'],
      scheduleTypes: ['RECURRING', 'DATE_RANGE'],
      supportedShifts: ['OVERNIGHT'],
      rateType: 'DAILY',
      rateAmountInr: 2500,
      serviceCity: 'Bengaluru',
      serviceRadiusKm: 12,
      isPublished: true,
    });
    assert.equal(svc2Create.status, 201);
    const svc2Id = svc2Create.json.data.service.id as string;

    // Cross-caregiver ownership protection
    assert.equal((await reqJson(baseUrl, 'PATCH', `/caregiver/services/${draftId}`, cg2.token, { title: 'Hijack' })).status, 403);
    assert.equal((await reqJson(baseUrl, 'DELETE', `/caregiver/services/${draftId}`, cg2.token)).status, 403);

    // Concurrent service limit test for cg2 (12 parallel creates -> strictly capped at 10 active)
    const cg2Creates = await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        reqJson(baseUrl, 'POST', '/caregiver/services', cg2.token, {
          title: `Service Draft #${idx + 1}`,
          isPublished: false,
        }),
      ),
    );
    const created201 = cg2Creates.filter((r) => r.status === 201);
    const rejected422 = cg2Creates.filter((r) => r.status === 422);
    assert.equal(created201.length, 10, 'Exactly 10 services succeed under concurrent load');
    assert.equal(rejected422.length, 2, 'Excess concurrent creations rejected cleanly');

    // Soft-archive one of cg2's drafts opens 1 slot
    const cg2FirstSvcId = created201[0].json.data.service.id as string;
    assert.equal((await reqJson(baseUrl, 'DELETE', `/caregiver/services/${cg2FirstSvcId}`, cg2.token)).status, 200);
    const cg2Replace = await reqJson(baseUrl, 'POST', '/caregiver/services', cg2.token, { title: 'Replacement Draft' });
    assert.equal(cg2Replace.status, 201);
    console.log('  ✓ [PASS] 2. Multi-service drafts, publish gates, ownership & concurrent 10-service limit verified');

    // ─── Group 3: Structured Availability, Timezone & Overnight Overlap ───────
    const badTz = await reqJson(baseUrl, 'PUT', '/caregiver/availability/me', cg1.token, {
      scheduleTimezone: 'Invalid/Zone_XYZ',
      slots: [],
    });
    assert.equal(badTz.status, 422);

    const daytimeReverseTime = await reqJson(baseUrl, 'PUT', '/caregiver/availability/me', cg1.token, {
      scheduleTimezone: 'Asia/Kolkata',
      slots: [{ dayOfWeek: 1, shiftCode: 'DAY_SHIFT', startTimeLocal: '17:00', endTimeLocal: '09:00' }],
    });
    assert.equal(daytimeReverseTime.status, 422);

    const overnightSpillOverlap = await reqJson(baseUrl, 'PUT', '/caregiver/availability/me', cg1.token, {
      scheduleTimezone: 'Asia/Kolkata',
      slots: [
        { dayOfWeek: 6, shiftCode: 'OVERNIGHT', startTimeLocal: '22:00', endTimeLocal: '06:00' },
        { dayOfWeek: 0, shiftCode: 'DAY_SHIFT', startTimeLocal: '05:30', endTimeLocal: '13:00' },
      ],
    });
    assert.equal(overnightSpillOverlap.status, 422);
    assert.equal(overnightSpillOverlap.json.error.code, 'AVAILABILITY_OVERLAP');

    const validAvail = await reqJson(baseUrl, 'PUT', '/caregiver/availability/me', cg1.token, {
      scheduleTimezone: 'Asia/Kolkata',
      slots: [
        { dayOfWeek: 1, shiftCode: 'DAY_SHIFT', startTimeLocal: '08:00', endTimeLocal: '16:00' },
        { dayOfWeek: 1, shiftCode: 'OVERNIGHT', startTimeLocal: '22:00', endTimeLocal: '06:00' },
        { dayOfWeek: 2, shiftCode: 'DAY_SHIFT', startTimeLocal: '08:00', endTimeLocal: '16:00' },
      ],
    });
    assert.equal(validAvail.status, 200);
    assert.equal(validAvail.json.data.availability.isBookingSchedule, false);
    assert.equal(validAvail.json.data.availability.slots.length, 3);
    assert.equal(validAvail.json.data.availability.slots.find((s: any) => s.shiftCode === 'OVERNIGHT').spansMidnight, true);
    console.log('  ✓ [PASS] 3. Structured weekly availability, timezone & overnight overlap detection verified');

    // ─── Group 4: Service-Aware Discovery, Mixed Rates, Pagination & Consent Revocation ──
    // Searching overnight shift + maxHourlyRate 500 must NOT mix Service 1 (HOURLY 400, DAY_SHIFT) with Service 2 (DAILY 2500, OVERNIGHT)!
    const mismatchedCrossSvc = await reqJson(
      baseUrl,
      'GET',
      '/care/discovery/services?availability=OVERNIGHT&maxHourlyRate=500',
      patSelf.token,
    );
    assert.equal(mismatchedCrossSvc.status, 200);
    assert.equal(
      mismatchedCrossSvc.json.data.services.length,
      0,
      `Unexpected matched services: ${JSON.stringify(mismatchedCrossSvc.json.data.services)}`,
    );

    // Matching Service 2 with OVERNIGHT + maxDailyRate 3000 returns Service 2!
    const matchedDailyOvernight = await reqJson(
      baseUrl,
      'GET',
      '/care/discovery/services?availability=OVERNIGHT&maxDailyRate=3000&dayOfWeek=1',
      patSelf.token,
    );
    assert.equal(matchedDailyOvernight.status, 200);
    assert.equal(matchedDailyOvernight.json.data.services.length, 1);
    assert.equal(matchedDailyOvernight.json.data.services[0].service.serviceId, svc2Id);
    assert.equal(matchedDailyOvernight.json.data.services[0].caregiver.rating, undefined);

    // Also test CaregiverProfileEditScreen + onboarding qualification DTO compatibility
    const setRatesCompat = await reqJson(baseUrl, 'PUT', '/profiles/caregiver', cg1.token, {
      hourly_rate: 400,
    });
    assert.equal(setRatesCompat.status, 200);
    assert.equal(setRatesCompat.json.data.profile.hourlyRate, 400);

    const editCompat = await reqJson(baseUrl, 'PUT', '/profiles/caregiver', cg1.token, {
      bio: 'Updated bio without touching rates or directory consent.',
      qualifications: [{ title: 'Alzheimer Care Certificate', issuer: 'ARDSI', year: 2023 }],
      availability_status: 'AVAILABLE',
    });
    assert.equal(editCompat.status, 200);
    assert.equal(editCompat.json.data.profile.hourlyRate, 400);
    assert.equal(editCompat.json.data.profile.directoryVisibleConsent, true);
    assert.equal(editCompat.json.data.profile.qualifications[0].title, 'Alzheimer Care Certificate');

    // Beyond last page pagination must keep real total!
    const beyondLastPage = await reqJson(baseUrl, 'GET', '/care/discovery/services?limit=1&page=5', patSelf.token);
    assert.equal(beyondLastPage.status, 200);
    assert.equal(beyondLastPage.json.data.services.length, 0);
    assert.equal(beyondLastPage.json.data.pagination.total, 2);
    assert.equal(beyondLastPage.json.data.pagination.totalPages, 2);
    assert.equal(beyondLastPage.json.data.pagination.hasMore, false);

    // Legacy discovery alias /relationships/caregivers/search enforces family targetPatientId + clean DTO
    assert.equal((await reqJson(baseUrl, 'GET', '/relationships/caregivers/search', famOwner.token)).status, 403);
    const legacyFamSearch = await reqJson(
      baseUrl,
      'GET',
      `/relationships/caregivers/search?targetPatientId=${patAssisted.id}&query=Kavya`,
      famOwner.token,
    );
    assert.equal(legacyFamSearch.status, 200);
    assert.equal(legacyFamSearch.json.data.caregivers.length, 1);
    assert.equal(legacyFamSearch.json.data.caregivers[0].rating, undefined);

    // Consent revocation hides immediately across all discovery routes & legacy alias
    await reqJson(baseUrl, 'PATCH', '/profiles/caregiver/visibility', cg1.token, {
      directoryVisibleConsent: false,
    });
    assert.equal((await reqJson(baseUrl, 'GET', '/care/discovery/services', patSelf.token)).json.data.services.length, 0);
    assert.equal((await reqJson(baseUrl, 'GET', '/care/discovery/caregivers', patSelf.token)).json.data.caregivers.length, 0);
    assert.equal((await reqJson(baseUrl, 'GET', `/care/discovery/caregivers/${cg1.id}`, patSelf.token)).status, 404);
    assert.equal(
      (await reqJson(baseUrl, 'GET', `/relationships/caregivers/search?targetPatientId=${patAssisted.id}`, famOwner.token))
        .json.data.caregivers.length,
      0,
    );

    // Restore visibility consent for remaining tests
    await reqJson(baseUrl, 'PATCH', '/profiles/caregiver/visibility', cg1.token, {
      directoryVisibleConsent: true,
    });
    console.log('  ✓ [PASS] 4. Service-aware discovery, non-mixed rate filter, pagination total & consent revocation verified');

    // ─── Group 5: Requirements, Opportunities, Bookmarks & Live Authority Revalidation ──
    // Assisted patient gets simplified read-only recruitment status and cannot create
    const assistedPost = await reqJson(baseUrl, 'POST', '/marketplace/requirements', patAssisted.token, {
      title: 'Attempted Assisted Requirement',
    });
    assert.equal(assistedPost.status, 403);
    assert.equal(assistedPost.json.error.code, 'DISCOVERY_MANAGED_BY_FAMILY');

    // Family member without 'Search/Request Caregivers' permission denied
    const plainFamPost = await reqJson(baseUrl, 'POST', '/marketplace/requirements', famPlainMember.token, {
      patientId: patAssisted.id,
      title: 'Unauthorized Family Post',
    });
    assert.equal(plainFamPost.status, 403);
    assert.equal(plainFamPost.json.error.code, 'SEARCH_REQUEST_CAREGIVERS_PERMISSION_REQUIRED');

    // Permitted family member cannot post PII/phone or invalid date range
    const piiReq = await reqJson(baseUrl, 'POST', '/marketplace/requirements', famPermMember.token, {
      patientId: patAssisted.id,
      title: 'Morning care call 9876543210',
    });
    assert.equal(piiReq.status, 422);

    const invalidDateReq = await reqJson(baseUrl, 'POST', '/marketplace/requirements', famPermMember.token, {
      patientId: patAssisted.id,
      title: 'Valid title for test',
      startDate: '2026-12-20',
      endDate: '2026-12-10',
    });
    assert.equal(invalidDateReq.status, 422);

    // Permitted family saves private draft -> publishes with explicit consent
    const draftReqRes = await reqJson(baseUrl, 'POST', '/marketplace/requirements', famPermMember.token, {
      patientId: patAssisted.id,
      title: 'Morning routine & companionship support in Indiranagar',
      city: 'Bengaluru',
      generalArea: 'Indiranagar',
    });
    assert.equal(draftReqRes.status, 201);
    const req1Id = draftReqRes.json.data.requirement.id as string;
    assert.equal(draftReqRes.json.data.requirement.status, 'DRAFT');
    assert.equal(draftReqRes.json.data.requirement.publicVisibilityConsent, false);

    // Patch details then publish
    await reqJson(baseUrl, 'PATCH', `/marketplace/requirements/${req1Id}`, famPermMember.token, {
      careSummary: 'Seeking a patient caregiver for gentle morning routine cues, breakfast aid, and walks.',
      supportNeeds: ['daily_routines', 'companionship'],
      dementiaExperienceRequired: true,
      scheduleType: 'RECURRING',
      requestedShifts: ['DAY_SHIFT'],
      daysOfWeek: [1, 2, 3, 4, 5],
      requiredCapabilities: ['cognitive_stimulation', 'meal_prep_feeding'],
      preferredLanguages: ['en', 'kn'],
      budgetType: 'HOURLY',
      budgetMinInr: 350,
      budgetMaxInr: 450,
    });
    const pubReqRes = await reqJson(baseUrl, 'POST', `/marketplace/requirements/${req1Id}/publish`, famPermMember.token, {
      publicVisibilityConsent: true,
    });
    assert.equal(pubReqRes.status, 200);
    assert.equal(pubReqRes.json.data.requirement.status, 'OPEN');

    // Assisted patient sees simplified read-only count with ZERO requirement details/IDs
    const assistedStatusRes = await reqJson(baseUrl, 'GET', '/marketplace/requirements/my', patAssisted.token);
    assert.equal(assistedStatusRes.status, 200);
    assert.equal(assistedStatusRes.json.data.mode, 'ASSISTED_READ_ONLY');
    assert.equal(assistedStatusRes.json.data.recruitmentStatus.openRequirementsCount, 1);
    assert.equal(assistedStatusRes.json.data.requirements.length, 0);

    // Also create & publish an OPEN requirement by self patient (DAILY budget 2200) for rate-separation & pagination test
    const selfReqRes = await reqJson(baseUrl, 'POST', '/marketplace/requirements', patSelf.token, {
      title: 'Full-day gentle support for independent elder',
      careSummary: 'Need help with errands, memory cues, and lunch preparation in Jayanagar area.',
      city: 'Bengaluru',
      generalArea: 'Jayanagar',
      scheduleType: 'FLEXIBLE',
      requiredCapabilities: ['cognitive_stimulation'],
      preferredLanguages: ['en'],
      budgetType: 'DAILY',
      budgetMaxInr: 2200,
      status: 'OPEN',
      publicVisibilityConsent: true,
    });
    assert.equal(selfReqRes.status, 201);
    const req2Id = selfReqRes.json.data.requirement.id as string;

    // Caregiver searches opportunities: ensure zero patient/circle IDs exposed
    const oppRes = await reqJson(baseUrl, 'GET', '/marketplace/opportunities?city=Bangalore', cg1.token);
    assert.equal(oppRes.status, 200);
    assert.equal(oppRes.json.data.opportunities.length, 2);
    for (const o of oppRes.json.data.opportunities) {
      assert.equal(o.patientId, undefined);
      assert.equal(o.circleId, undefined);
      assert.equal(o.postedBy, undefined);
      assert.equal(o.phone, undefined);
    }

    // Reject minRateInr or rate_desc without budgetType
    assert.equal((await reqJson(baseUrl, 'GET', '/marketplace/opportunities?minRateInr=300', cg1.token)).status, 422);
    assert.equal((await reqJson(baseUrl, 'GET', '/marketplace/opportunities?sortBy=rate_desc', cg1.token)).status, 422);

    // Bookmark req1 -> visible in /saved (with pagination!) -> pause req1 -> hidden from /saved and detail -> reopen -> revoke poster permission -> hidden!
    assert.equal((await reqJson(baseUrl, 'POST', `/marketplace/opportunities/${req1Id}/save`, cg1.token)).status, 200);
    let savedList = await reqJson(baseUrl, 'GET', '/marketplace/opportunities/saved?page=1&limit=1', cg1.token);
    assert.equal(savedList.json.data.opportunities.length, 1);
    assert.equal(savedList.json.data.pagination.total, 1);
    assert.equal(savedList.json.data.pagination.page, 1);
    assert.equal(savedList.json.data.pagination.hasMore, false);

    // Preferred role filter on /marketplace/opportunities
    const roleFilteredOpp = await reqJson(baseUrl, 'GET', '/marketplace/opportunities?preferredRole=NURSE_CLINICAL', cg1.token);
    assert.equal(roleFilteredOpp.status, 200);
    assert.equal(roleFilteredOpp.json.data.opportunities.length, 0);

    await reqJson(baseUrl, 'POST', `/marketplace/requirements/${req1Id}/pause`, famPermMember.token);
    savedList = await reqJson(baseUrl, 'GET', '/marketplace/opportunities/saved', cg1.token);
    assert.equal(savedList.json.data.opportunities.length, 0, 'Paused requirement must be hidden from saved bookmarks');
    assert.equal((await reqJson(baseUrl, 'GET', `/marketplace/opportunities/${req1Id}`, cg1.token)).status, 404);

    // Reopen req1, then revoke famPermMember's 'Search/Request Caregivers' permission -> live authority check hides req1 immediately!
    await reqJson(baseUrl, 'POST', `/marketplace/requirements/${req1Id}/publish`, famPermMember.token, {
      publicVisibilityConsent: true,
    });
    assert.equal((await reqJson(baseUrl, 'GET', `/marketplace/opportunities/${req1Id}`, cg1.token)).status, 200);

    await pool.query(
      `DELETE FROM circle_permissions WHERE member_id = $1 AND permission_name = 'Search/Request Caregivers'`,
      [permMemberRowId],
    );
    assert.equal(
      (await reqJson(baseUrl, 'GET', `/marketplace/opportunities/${req1Id}`, cg1.token)).status,
      404,
      'Requirement whose poster lost Circle permission must be hidden from caregivers',
    );
    assert.equal(
      (await reqJson(baseUrl, 'GET', '/marketplace/opportunities/saved', cg1.token)).json.data.opportunities.length,
      0,
    );

    // Owner closes req1 cleanly
    await reqJson(baseUrl, 'POST', `/marketplace/requirements/${req1Id}/close`, famOwner.token, {
      status: 'CLOSED',
      closedReason: 'NO_LONGER_NEEDED',
    });
    console.log('  ✓ [PASS] 5. Requirements lifecycle, assisted status, bookmarks & live authority revalidation verified');

    // ─── Group 6: Abuse Reporting & Auto-Review Quarantine ────────────────────
    // Three distinct reporters report svc2 -> escalates to UNDER_REVIEW and disappears from discovery
    const r1 = await reqJson(baseUrl, 'POST', '/marketplace/reports', patSelf.token, {
      targetType: 'CAREGIVER_SERVICE',
      targetId: svc2Id,
      reasonCode: 'MISLEADING_CLAIMS',
      details: 'Test report 1',
    });
    assert.equal(r1.status, 201);
    assert.equal(r1.json.data.escalatedToReview, false);

    // Duplicate reporter blocked
    assert.equal(
      (await reqJson(baseUrl, 'POST', '/marketplace/reports', patSelf.token, {
        targetType: 'CAREGIVER_SERVICE',
        targetId: svc2Id,
        reasonCode: 'SPAM_SCAM',
      })).status,
      409,
    );

    await reqJson(baseUrl, 'POST', '/marketplace/reports', famOwner.token, {
      targetType: 'CAREGIVER_SERVICE',
      targetId: svc2Id,
      reasonCode: 'SPAM_SCAM',
    });
    const r3 = await reqJson(baseUrl, 'POST', '/marketplace/reports', cg2.token, {
      targetType: 'CAREGIVER_SERVICE',
      targetId: svc2Id,
      reasonCode: 'INAPPROPRIATE_CONTENT',
    });
    assert.equal(r3.status, 201);
    assert.equal(r3.json.data.escalatedToReview, true);

    const discAfterQuarantine = await reqJson(
      baseUrl,
      'GET',
      '/care/discovery/services?availability=OVERNIGHT',
      patSelf.token,
    );
    assert.equal(
      discAfterQuarantine.json.data.services.find((s: any) => s.service.serviceId === svc2Id),
      undefined,
      'Quarantined UNDER_REVIEW service must disappear from public discovery',
    );
    console.log('  ✓ [PASS] 6. Abuse reporting & auto-review quarantine safeguard verified');

    console.log('\n✅ CG-01 LIVE POSTGRESQL MARKETPLACE SUITE PASSED: 6 / 6 GROUPS');
  } finally {
    if (createdCircleIds.length > 0) {
      await pool.query('DELETE FROM circle_permissions WHERE member_id IN (SELECT id FROM care_circle_members WHERE circle_id = ANY($1::uuid[]))', [createdCircleIds]);
      await pool.query('DELETE FROM care_circle_members WHERE circle_id = ANY($1::uuid[])', [createdCircleIds]);
      await pool.query('DELETE FROM patient_circle_associations WHERE circle_id = ANY($1::uuid[])', [createdCircleIds]);
      await pool.query('DELETE FROM care_circles WHERE id = ANY($1::uuid[])', [createdCircleIds]);
    }
    if (createdUserIds.length > 0) {
      await pool.query('DELETE FROM marketplace_reports WHERE reporter_id = ANY($1::uuid[])', [createdUserIds]);
      await pool.query('DELETE FROM saved_opportunities WHERE caregiver_id = ANY($1::uuid[])', [createdUserIds]);
      await pool.query('DELETE FROM care_requirements WHERE patient_id = ANY($1::uuid[]) OR posted_by = ANY($1::uuid[])', [createdUserIds]);
      await pool.query('DELETE FROM caregiver_availability_slots WHERE caregiver_id = ANY($1::uuid[])', [createdUserIds]);
      await pool.query('DELETE FROM caregiver_services WHERE caregiver_id = ANY($1::uuid[])', [createdUserIds]);
      await pool.query('DELETE FROM caregiver_profiles WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
      await pool.query('DELETE FROM patient_profiles WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    io.close();
    server.close();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('❌ CG-01 SUITE FAILED:', err);
  process.exit(1);
});
