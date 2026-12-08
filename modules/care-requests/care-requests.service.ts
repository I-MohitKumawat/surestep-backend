import pool from '../../db/config';
import { AppError } from '../../shared/errors/AppError';
import { User } from '../../shared/types';
import {
  CreateCareRequestInput,
  CreateCareRequestSchema,
  DeclineCareRequestInput,
  WithdrawCareRequestInput,
  CareRequestResponse,
  CareRequestRow,
  CanonicalShift,
  CanonicalCapability,
  CARE_REQUEST_EXPIRY_HOURS,
} from './care-requests.types';

// ─── HELPERS ─────────────────────────────────────────────────────────────────

function computeAge(dob: string | Date | null | undefined): number | null {
  if (!dob) return null;
  const birth = new Date(dob);
  if (isNaN(birth.getTime())) return null;
  const ageDiff = Date.now() - birth.getTime();
  return Math.floor(ageDiff / (365.25 * 24 * 60 * 60 * 1000));
}

function formatDate(dateVal: any): string {
  if (!dateVal) return '';
  if (dateVal instanceof Date) {
    return dateVal.toISOString().split('T')[0];
  }
  return String(dateVal).split('T')[0];
}

function mapCareRequestResponse(
  row: any,
  options: {
    isCaregiverViewer?: boolean;
    isRequesterViewer?: boolean;
  } = {}
): CareRequestResponse {
  const isAccepted = row.status === 'ACCEPTED';
  const isExpired = row.status === 'PENDING' && new Date(row.expires_at).getTime() <= Date.now();
  const effectiveStatus = isExpired ? 'EXPIRED' : row.status;

  const response: CareRequestResponse = {
    id: row.id,
    patientId: row.patient_id,
    requesterId: row.requester_id,
    caregiverId: row.caregiver_id,
    status: effectiveStatus,
    scheduleType: row.schedule_type,
    requestedShifts: row.requested_shifts as CanonicalShift[] | null,
    daysOfWeek: row.days_of_week as number[] | null,
    startDate: formatDate(row.start_date),
    endDate: row.end_date ? formatDate(row.end_date) : null,
    requestedCapabilities: (row.requested_capabilities || []) as CanonicalCapability[],
    proposedRateType: row.proposed_rate_type,
    proposedRateInr: Number(row.proposed_rate_inr),
    careContextNotes: row.care_context_notes || null,
    declineReason: row.decline_reason || null,
    withdrawReason: row.withdraw_reason || null,
    responseNotes: row.response_notes || null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    respondedAt: row.responded_at ? new Date(row.responded_at).toISOString() : null,
    expiresAt: new Date(row.expires_at).toISOString(),
    isExpired,
  };

  // Add patient summary if present
  if (row.patient_name) {
    const firstName = row.patient_name.trim().split(' ')[0] || 'Patient';
    response.patient = {
      id: row.patient_id,
      firstName,
      photoUrl: row.patient_photo_url || null,
      approximateAge: computeAge(row.patient_dob),
      city: row.patient_city || null,
    };

    // Staged disclosure: Legal full name and phone revealed strictly post-acceptance
    if (isAccepted || !options.isCaregiverViewer) {
      response.patient.fullName = row.patient_name;
      if (row.patient_phone) {
        response.patient.phone = row.patient_phone;
      }
    }
  }

  // Add requester summary if present
  if (row.requester_name) {
    response.requester = {
      id: row.requester_id,
      name: row.requester_name,
      relationshipType: row.requester_relationship_type || (row.requester_id === row.patient_id ? 'SELF' : 'FAMILY'),
    };
  }

  // Add caregiver summary if present
  if (row.caregiver_name) {
    response.caregiver = {
      id: row.caregiver_id,
      name: row.caregiver_name,
      photoUrl: row.caregiver_photo_url || null,
      professionalRole: row.professional_role || null,
      rating: row.rating ? parseFloat(Number(row.rating).toFixed(1)) : null,
      ratingCount: parseInt(row.rating_count, 10) || 0,
      city: row.caregiver_city || null,
    };

    // Caregiver phone revealed strictly post-acceptance to requester/patient
    if (isAccepted && row.caregiver_phone) {
      response.caregiver.phone = row.caregiver_phone;
    }
  }

  return response;
}

// ─── SERVICE IMPLEMENTATION ──────────────────────────────────────────────────

/**
 * 1. Create a Care Request
 */
async function getPatientDiscoveryCapability(patientId: string): Promise<boolean> {
  const profRes = await pool.query(
    'SELECT onboarding_source, can_find_caregivers FROM patient_profiles WHERE user_id = $1',
    [patientId],
  );
  const prof = profRes.rows[0];
  return prof
    ? (prof.can_find_caregivers !== undefined && prof.can_find_caregivers !== null
        ? Boolean(prof.can_find_caregivers)
        : prof.onboarding_source !== 'FAMILY')
    : false;
}

async function hasFamilySearchRequestPermission(
  familyUserId: string,
  patientId: string,
  db: any = pool,
): Promise<{ inActiveCircle: boolean; hasPermission: boolean }> {
  const circleRes = await db.query(
    `SELECT pca.circle_id,
            c.owner_id,
            EXISTS (
              SELECT 1
              FROM care_circle_members m
              JOIN circle_permissions p ON p.member_id = m.id
              WHERE m.circle_id = c.id
                AND m.user_id = $2
                AND m.role_in_circle <> 'CAREGIVER'
                AND p.permission_name = 'Search/Request Caregivers'
                AND p.patient_id IS NULL
            ) AS has_delegated_perm
     FROM patient_circle_associations pca
     JOIN care_circles c ON pca.circle_id = c.id
     WHERE pca.patient_id = $1 AND c.terminated_at IS NULL`,
    [patientId, familyUserId],
  );

  if (circleRes.rows.length === 0) {
    return { inActiveCircle: false, hasPermission: false };
  }

  const hasPermission = circleRes.rows.some(
    (row: any) => row.owner_id === familyUserId || Boolean(row.has_delegated_perm),
  );
  return { inActiveCircle: true, hasPermission };
}

export async function createCareRequest(
  user: User,
  rawInput: CreateCareRequestInput,
): Promise<CareRequestResponse> {
  const input = CreateCareRequestSchema.parse(rawInput);

  // Authorization 1: Caregiver cannot initiate care requests
  if (user.role === 'CAREGIVER') {
    throw new AppError('ROLE_NOT_PERMITTED', 'Caregivers cannot initiate care requests', 403);
  }

  // Authorization 2: Self-Patient rule
  if (user.role === 'PATIENT') {
    if (input.patientId !== user.id) {
      throw new AppError('TARGET_PATIENT_UNAUTHORIZED', 'Patients can only request care for themselves', 403);
    }
    const canFindCaregivers = await getPatientDiscoveryCapability(user.id);
    if (!canFindCaregivers) {
      throw new AppError('DISCOVERY_MANAGED_BY_FAMILY', 'Care discovery and requests are managed by your care circle', 403);
    }
  }

  // Authorization 3: Family member rule
  if (user.role === 'FAMILY') {
    const auth = await hasFamilySearchRequestPermission(user.id, input.patientId);
    if (!auth.inActiveCircle) {
      throw new AppError(
        'TARGET_PATIENT_UNAUTHORIZED',
        'Patient must belong to an active Care Circle to request care',
        403,
      );
    }
    if (!auth.hasPermission) {
      throw new AppError(
        'SEARCH_REQUEST_CAREGIVERS_PERMISSION_REQUIRED',
        'You require the "Search/Request Caregivers" permission in the patient\'s Care Circle to request care',
        403,
      );
    }
  }

  // Validate target patient exists, is active, and has PATIENT role
  const ptRes = await pool.query(
    'SELECT id, role, is_active, deleted_at, name FROM users WHERE id = $1',
    [input.patientId],
  );
  const targetPatient = ptRes.rows[0];
  if (!targetPatient || targetPatient.role !== 'PATIENT' || !targetPatient.is_active || targetPatient.deleted_at) {
    throw new AppError('NOT_FOUND', 'Target patient not found or inactive', 404);
  }

  // Validate target caregiver exists, is active CAREGIVER, and has consented to discovery publication
  const cgRes = await pool.query(
    `SELECT u.id, u.role, u.is_active, u.deleted_at, u.name,
            cp.is_discoverable, cp.directory_visible_consent,
            cp.publication_review_status, cp.availability_status
     FROM users u
     LEFT JOIN caregiver_profiles cp ON cp.user_id = u.id
     WHERE u.id = $1`,
    [input.caregiverId],
  );
  const cg = cgRes.rows[0];
  if (!cg || cg.role !== 'CAREGIVER' || !cg.is_active || cg.deleted_at) {
    throw new AppError('NOT_FOUND', 'Caregiver not found or inactive', 404);
  }
  if (
    cg.is_discoverable === false ||
    cg.directory_visible_consent !== true ||
    cg.publication_review_status !== 'ACTIVE' ||
    cg.availability_status === 'PAUSED'
  ) {
    throw new AppError('CAREGIVER_NOT_DISCOVERABLE', 'Caregiver is not currently accepting care inquiries', 400);
  }

  // Pre-check: Ensure no active Care Relationship exists
  const activeRelCheck = await pool.query(
    `SELECT cr.id FROM caregiver_relationships cr
     JOIN patient_assignments pa ON pa.relationship_id = cr.id
     WHERE pa.patient_id = $1 AND cr.caregiver_id = $2
       AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD') AND pa.is_active = TRUE`,
    [input.patientId, input.caregiverId],
  );
  if (activeRelCheck.rows.length > 0) {
    throw new AppError(
      'ACTIVE_RELATIONSHIP_EXISTS',
      'An active care relationship already exists with this caregiver',
      409,
    );
  }

  // Pre-check: Duplicate PENDING request check with lazy expiration
  const pendingCheck = await pool.query(
    `SELECT id, expires_at FROM care_requests
     WHERE patient_id = $1 AND caregiver_id = $2 AND status = 'PENDING'`,
    [input.patientId, input.caregiverId],
  );
  if (pendingCheck.rows[0]) {
    const existing = pendingCheck.rows[0];
    if (new Date(existing.expires_at).getTime() <= Date.now()) {
      // Lazily mark expired
      await pool.query(
        "UPDATE care_requests SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1",
        [existing.id],
      );
    } else {
      throw new AppError(
        'DUPLICATE_REQUEST_PENDING',
        'A pending care request already exists for this patient and caregiver',
        409,
      );
    }
  }

  // Insert Care Request
  const insertRes = await pool.query<CareRequestRow>(
    `INSERT INTO care_requests (
       patient_id,
       requester_id,
       caregiver_id,
       status,
       schedule_type,
       requested_shifts,
       days_of_week,
       start_date,
       end_date,
       requested_capabilities,
       proposed_rate_type,
       proposed_rate_inr,
       care_context_notes,
       expires_at
     ) VALUES (
       $1, $2, $3, 'PENDING', $4, $5, $6, $7, $8, $9, $10, $11, $12,
       NOW() + ($13 * INTERVAL '1 hour')
     ) RETURNING *`,
    [
      input.patientId,
      user.id,
      input.caregiverId,
      input.scheduleType,
      input.requestedShifts && input.requestedShifts.length > 0 ? input.requestedShifts : null,
      input.daysOfWeek && input.daysOfWeek.length > 0 ? input.daysOfWeek : null,
      input.startDate,
      input.endDate || null,
      input.requestedCapabilities || [],
      input.proposedRateType,
      input.proposedRateInr,
      input.careContextNotes || null,
      CARE_REQUEST_EXPIRY_HOURS,
    ],
  );

  const newRow = insertRes.rows[0];

  // Dispatch In-App Notification to Caregiver
  try {
    const patientFirstName = targetPatient.name ? targetPatient.name.trim().split(' ')[0] : 'A patient';
    const { createInAppNotification } = await import('../notifications/notification.service');
    await createInAppNotification({
      userId: input.caregiverId,
      notificationType: 'CARE_REQUEST_SUBMITTED',
      priority: 'HIGH',
      titleKey: 'notifications.careRequestReceivedTitle',
      bodyKey: 'notifications.careRequestReceivedBody',
      templateParams: { requesterName: user.name, patientFirstName },
      title: 'New Care Request Received',
      body: `${user.name} has submitted a care inquiry for ${patientFirstName}.`,
      payload: {
        requestId: newRow.id,
        patientId: input.patientId,
        action: 'care_request_submitted',
      },
    });
  } catch (err) {
    console.error('[care-requests.service] Failed to dispatch in-app notification:', err);
  }

  // WebSocket event (emitted after INSERT is committed)
  try {
    const { io } = await import('../../server');
    const eventPayload = {
      requestId: newRow.id,
      patientId: input.patientId,
      caregiverId: input.caregiverId,
      status: newRow.status,
    };
    io.to(`user:${input.caregiverId}`).emit('care_request:created', eventPayload);
    if (user.id !== input.caregiverId) {
      io.to(`user:${user.id}`).emit('care_request:created', eventPayload);
    }
  } catch (_) {}

  // Fetch full joined object for client return
  return getCareRequestById(user, newRow.id);
}

/**
 * 2. Get Incoming Care Requests (Caregiver Triage)
 */
export async function getIncomingCareRequests(
  user: User,
  status: string = 'PENDING',
): Promise<CareRequestResponse[]> {
  if (user.role !== 'CAREGIVER') {
    throw new AppError('ROLE_NOT_PERMITTED', 'Only caregivers can view incoming care requests', 403);
  }

  // Lazy expiration of stale pending requests for this caregiver
  await pool.query(
    `UPDATE care_requests
     SET status = 'EXPIRED', updated_at = NOW()
     WHERE caregiver_id = $1 AND status = 'PENDING' AND expires_at <= NOW()`,
    [user.id],
  );

  let query = `
    SELECT
      cr.*,
      pu.name AS patient_name,
      pu.photo_url AS patient_photo_url,
      pu.date_of_birth AS patient_dob,
      pu.city AS patient_city,
      pu.phone AS patient_phone,
      ru.name AS requester_name,
      COALESCE(ccm.role_in_circle, ru.role::text) AS requester_relationship_type
    FROM care_requests cr
    JOIN users pu ON pu.id = cr.patient_id
    JOIN users ru ON ru.id = cr.requester_id
    LEFT JOIN patient_circle_associations pca ON pca.patient_id = cr.patient_id
    LEFT JOIN care_circle_members ccm ON ccm.circle_id = pca.circle_id AND ccm.user_id = cr.requester_id
    WHERE cr.caregiver_id = $1
  `;
  const params: any[] = [user.id];

  if (status !== 'ALL') {
    params.push(status);
    query += ` AND cr.status = $${params.length}`;
  }

  query += ` ORDER BY cr.created_at DESC`;

  const result = await pool.query(query, params);
  return result.rows.map((row) =>
    mapCareRequestResponse(row, { isCaregiverViewer: true }),
  );
}

/**
 * 3. Get Outgoing Care Requests (Patient / Family)
 */
export async function getOutgoingCareRequests(
  user: User,
  targetPatientId?: string,
  statusFilter?: string,
): Promise<CareRequestResponse[]> {
  if (user.role === 'CAREGIVER') {
    throw new AppError('ROLE_NOT_PERMITTED', 'Caregivers cannot view outgoing care requests', 403);
  }

  let resolvedPatientId: string;

  if (user.role === 'PATIENT') {
    const canFindCaregivers = await getPatientDiscoveryCapability(user.id);
    if (!canFindCaregivers) {
      throw new AppError(
        'DISCOVERY_MANAGED_BY_FAMILY',
        'Care discovery and requests are managed by your care circle',
        403,
      );
    }
    resolvedPatientId = user.id;
  } else {
    // FAMILY role
    if (targetPatientId) {
      const auth = await hasFamilySearchRequestPermission(user.id, targetPatientId);
      if (!auth.inActiveCircle) {
        throw new AppError('TARGET_PATIENT_UNAUTHORIZED', 'Unauthorized access to this patient', 403);
      }
      if (!auth.hasPermission) {
        throw new AppError(
          'SEARCH_REQUEST_CAREGIVERS_PERMISSION_REQUIRED',
          'You require the "Search/Request Caregivers" permission in the patient\'s Care Circle to view care requests',
          403,
        );
      }
      resolvedPatientId = targetPatientId;
    } else {
      const circleFind = await pool.query(
        `SELECT pca.patient_id
         FROM patient_circle_associations pca
         JOIN care_circles c ON pca.circle_id = c.id
         WHERE c.terminated_at IS NULL
           AND (
             c.owner_id = $1
             OR EXISTS (
               SELECT 1
               FROM care_circle_members m
               JOIN circle_permissions p ON p.member_id = m.id
               WHERE m.circle_id = c.id
                 AND m.user_id = $1
                 AND m.role_in_circle <> 'CAREGIVER'
                 AND p.permission_name = 'Search/Request Caregivers'
                 AND p.patient_id IS NULL
             )
           )
         LIMIT 1`,
        [user.id],
      );
      if (circleFind.rows[0]) {
        resolvedPatientId = circleFind.rows[0].patient_id;
      } else {
        const hasAnyCircle = await pool.query(
          `SELECT 1 FROM care_circle_members m
           JOIN care_circles c ON m.circle_id = c.id
           WHERE m.user_id = $1 AND c.terminated_at IS NULL LIMIT 1`,
          [user.id],
        );
        if (hasAnyCircle.rows.length > 0) {
          throw new AppError(
            'SEARCH_REQUEST_CAREGIVERS_PERMISSION_REQUIRED',
            'You require the "Search/Request Caregivers" permission in the patient\'s Care Circle to view care requests',
            403,
          );
        }
        return [];
      }
    }
  }

  // Lazy expire
  await pool.query(
    `UPDATE care_requests
     SET status = 'EXPIRED', updated_at = NOW()
     WHERE patient_id = $1 AND status = 'PENDING' AND expires_at <= NOW()`,
    [resolvedPatientId],
  );

  let query = `
    SELECT 
      cr.*,
      cu.name AS caregiver_name,
      cu.photo_url AS caregiver_photo_url,
      cu.city AS caregiver_city,
      cu.phone AS caregiver_phone,
      cp.professional_role,
      cp.rating,
      cp.rating_count,
      pu.name AS patient_name,
      pu.photo_url AS patient_photo_url,
      pu.date_of_birth AS patient_dob,
      pu.city AS patient_city,
      ru.name AS requester_name
    FROM care_requests cr
    JOIN users cu ON cu.id = cr.caregiver_id
    LEFT JOIN caregiver_profiles cp ON cp.user_id = cr.caregiver_id
    JOIN users pu ON pu.id = cr.patient_id
    JOIN users ru ON ru.id = cr.requester_id
    WHERE cr.patient_id = $1
  `;
  const params: any[] = [resolvedPatientId];

  if (statusFilter && statusFilter !== 'ALL') {
    params.push(statusFilter);
    query += ` AND cr.status = $${params.length}`;
  }

  query += ` ORDER BY cr.created_at DESC`;

  const result = await pool.query(query, params);
  return result.rows.map((row) =>
    mapCareRequestResponse(row, { isRequesterViewer: true }),
  );
}

/**
 * 4. Get Care Request By ID
 */
export async function getCareRequestById(
  user: User,
  requestId: string,
): Promise<CareRequestResponse> {
  const result = await pool.query(
    `SELECT 
       cr.*,
       cu.name AS caregiver_name,
       cu.photo_url AS caregiver_photo_url,
       cu.city AS caregiver_city,
       cu.phone AS caregiver_phone,
       cp.professional_role,
       cp.rating,
       cp.rating_count,
       pu.name AS patient_name,
       pu.photo_url AS patient_photo_url,
       pu.date_of_birth AS patient_dob,
       pu.city AS patient_city,
       pu.phone AS patient_phone,
       ru.name AS requester_name,
       COALESCE(ccm.role_in_circle, ru.role::text) AS requester_relationship_type
     FROM care_requests cr
     JOIN users cu ON cu.id = cr.caregiver_id
     LEFT JOIN caregiver_profiles cp ON cp.user_id = cr.caregiver_id
     JOIN users pu ON pu.id = cr.patient_id
     JOIN users ru ON ru.id = cr.requester_id
     LEFT JOIN patient_circle_associations pca ON pca.patient_id = cr.patient_id
     LEFT JOIN care_circle_members ccm ON ccm.circle_id = pca.circle_id AND ccm.user_id = cr.requester_id
     WHERE cr.id = $1`,
    [requestId],
  );

  const row = result.rows[0];
  if (!row) throw new AppError('NOT_FOUND', 'Care request not found', 404);

  // Authorization check: User must hold active capability/permission for this care request
  let authorized = false;
  if (user.role === 'CAREGIVER') {
    authorized = row.caregiver_id === user.id;
  } else if (user.role === 'PATIENT') {
    if (row.patient_id === user.id) {
      authorized = await getPatientDiscoveryCapability(user.id);
    }
  } else if (user.role === 'FAMILY') {
    const auth = await hasFamilySearchRequestPermission(user.id, row.patient_id);
    authorized = auth.inActiveCircle && auth.hasPermission;
  }

  if (!authorized) {
    throw new AppError('FORBIDDEN', 'Access denied to this care request', 403);
  }

  // Lazy expiration check
  if (row.status === 'PENDING' && new Date(row.expires_at).getTime() <= Date.now()) {
    await pool.query(
      "UPDATE care_requests SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1",
      [requestId],
    );
    row.status = 'EXPIRED';
  }

  const isCaregiverViewer = row.caregiver_id === user.id;
  const isRequesterViewer = row.requester_id === user.id || row.patient_id === user.id;

  return mapCareRequestResponse(row, { isCaregiverViewer, isRequesterViewer });
}

/**
 * 5. Accept Care Request (Atomic Transaction)
 */
export async function acceptCareRequest(
  caregiverUser: User,
  requestId: string,
): Promise<{ request: CareRequestResponse; relationship: any }> {
  if (caregiverUser.role !== 'CAREGIVER') {
    throw new AppError('ROLE_NOT_PERMITTED', 'Only caregivers can accept care requests', 403);
  }

  const client = await pool.connect();
  let resultingRelRow: any = null;
  let updatedReqRow: any = null;

  try {
    await client.query('BEGIN');

    // 1. Lock and fetch care_request
    const reqRes = await client.query('SELECT * FROM care_requests WHERE id = $1 FOR UPDATE', [requestId]);
    const reqRow = reqRes.rows[0];
    if (!reqRow) throw new AppError('NOT_FOUND', 'Care request not found', 404);

    if (reqRow.caregiver_id !== caregiverUser.id) {
      throw new AppError('FORBIDDEN', 'You can only accept care requests sent to you', 403);
    }

    if (reqRow.status !== 'PENDING') {
      throw new AppError('INVALID_STATE', `Care request is already ${reqRow.status.toLowerCase()}`, 409);
    }

    if (new Date(reqRow.expires_at).getTime() <= Date.now()) {
      await client.query("UPDATE care_requests SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1", [requestId]);
      await client.query('COMMIT');
      throw new AppError('REQUEST_EXPIRED', 'This care request has expired', 409);
    }

    // 2. Verify caregiver is active
    const cgCheck = await client.query(
      'SELECT is_active, deleted_at FROM users WHERE id = $1',
      [caregiverUser.id],
    );
    if (!cgCheck.rows[0] || !cgCheck.rows[0].is_active || cgCheck.rows[0].deleted_at) {
      throw new AppError('FORBIDDEN', 'Caregiver account is inactive or disabled', 403);
    }

    // 3. Capacity Guardrail: Check active patients vs max_patients across caregiver_relationships and accepted care_requests
    const capRes = await client.query(
      'SELECT max_patients FROM caregiver_profiles WHERE user_id = $1 FOR UPDATE',
      [caregiverUser.id],
    );
    const maxPatients = capRes.rows[0]?.max_patients;
    if (maxPatients !== null && maxPatients !== undefined) {
      const countRes = await client.query(
        `SELECT (
           (SELECT COUNT(*)::int FROM caregiver_relationships cr
            JOIN care_circles cc ON cc.id = cr.circle_id
            WHERE cr.caregiver_id = $1
              AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
              AND cc.terminated_at IS NULL) +
           (SELECT COUNT(*)::int FROM care_requests req
            WHERE req.caregiver_id = $1
              AND req.status = 'ACCEPTED'
              AND NOT EXISTS (
                SELECT 1
                FROM patient_assignments pa
                JOIN caregiver_relationships cr2 ON cr2.id = pa.relationship_id
                JOIN care_circles cc2 ON cc2.id = cr2.circle_id
                WHERE cr2.caregiver_id = $1
                  AND pa.patient_id = req.patient_id
                  AND pa.is_active = TRUE
                  AND cr2.status IN ('ACTIVE', 'NOTICE_PERIOD')
                  AND cc2.terminated_at IS NULL
              ))
         ) AS active_count`,
        [caregiverUser.id],
      );
      if (countRes.rows[0]?.active_count >= maxPatients) {
        throw new AppError('CAREGIVER_CAPACITY_EXCEEDED', 'You have reached your maximum patient capacity', 409);
      }
    }

    // 4. Update care_requests status (Interest/availability expressed)
    // Invariant (05-CAREGIVER-DISCOVERY.md §8, TARGET_ARCHITECTURE.md §3.3):
    // Caregiver acceptance expresses interest only. Does NOT create patient_relationships or grant care access.
    const updateReq = await client.query(
      `UPDATE care_requests
       SET status = 'ACCEPTED',
           responded_at = NOW(),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [requestId],
    );
    updatedReqRow = updateReq.rows[0];

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // 5. Post-transaction async notifications & socket events
  try {
    const { createInAppNotification } = await import('../notifications/notification.service');
    const { io } = await import('../../server');

    // Notify requester of caregiver interest/acceptance
    await createInAppNotification({
      userId: updatedReqRow.requester_id,
      notificationType: 'CARE_REQUEST_ACCEPTED',
      priority: 'HIGH',
      titleKey: 'notifications.careRequestAcceptedTitle',
      bodyKey: 'notifications.careRequestAcceptedBody',
      templateParams: { caregiverName: caregiverUser.name },
      title: 'Care Request Accepted',
      body: `${caregiverUser.name} has accepted your care proposal and expressed interest! Confirm in Care Circle to proceed.`,
      payload: {
        requestId,
        action: 'care_request_accepted',
      },
    });

    // If requester is not the patient, notify patient as well
    if (updatedReqRow.requester_id !== updatedReqRow.patient_id) {
      await createInAppNotification({
        userId: updatedReqRow.patient_id,
        notificationType: 'CARE_REQUEST_ACCEPTED',
        priority: 'HIGH',
        titleKey: 'notifications.careRequestInterestedTitle',
        bodyKey: 'notifications.careRequestInterestedBody',
        templateParams: { caregiverName: caregiverUser.name },
        title: 'Caregiver Interested',
        body: `${caregiverUser.name} has expressed interest in your care request.`,
        payload: {
          requestId,
          action: 'care_request_accepted',
        },
      });
    }

    // Socket events
    io.to(`patient:${updatedReqRow.patient_id}`).emit('care_request:accepted', {
      requestId,
      caregiverId: caregiverUser.id,
      status: 'ACCEPTED',
    });
    io.to(`user:${updatedReqRow.requester_id}`).emit('care_request:accepted', {
      requestId,
      caregiverId: caregiverUser.id,
      status: 'ACCEPTED',
    });
  } catch (postErr) {
    console.error('[care-requests.service] Post-acceptance dispatch error:', postErr);
  }

  const formattedRequest = await getCareRequestById(caregiverUser, requestId);
  return { request: formattedRequest, relationship: resultingRelRow };
}

/**
 * 6. Decline Care Request
 */
export async function declineCareRequest(
  caregiverUser: User,
  requestId: string,
  input: DeclineCareRequestInput,
): Promise<{ request: CareRequestResponse }> {
  if (caregiverUser.role !== 'CAREGIVER') {
    throw new AppError('ROLE_NOT_PERMITTED', 'Only caregivers can decline care requests', 403);
  }

  const client = await pool.connect();
  let updatedReqRow: any = null;

  try {
    await client.query('BEGIN');

    const reqRes = await client.query('SELECT * FROM care_requests WHERE id = $1 FOR UPDATE', [requestId]);
    const reqRow = reqRes.rows[0];
    if (!reqRow) throw new AppError('NOT_FOUND', 'Care request not found', 404);

    if (reqRow.caregiver_id !== caregiverUser.id) {
      throw new AppError('FORBIDDEN', 'You can only decline care requests sent to you', 403);
    }

    if (reqRow.status !== 'PENDING') {
      throw new AppError('INVALID_STATE', `Care request is already ${reqRow.status.toLowerCase()}`, 409);
    }

    if (new Date(reqRow.expires_at).getTime() <= Date.now()) {
      await client.query("UPDATE care_requests SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1", [requestId]);
      await client.query('COMMIT');
      throw new AppError('REQUEST_EXPIRED', 'This care request has expired', 409);
    }

    const updateRes = await client.query(
      `UPDATE care_requests
       SET status = 'DECLINED',
           decline_reason = $1,
           response_notes = $2,
           responded_at = NOW(),
           updated_at = NOW()
       WHERE id = $3
       RETURNING *`,
      [input.declineReason, input.responseNotes || null, requestId],
    );
    updatedReqRow = updateRes.rows[0];

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // Post-decline notification
  try {
    const { createInAppNotification } = await import('../notifications/notification.service');
    const { io } = await import('../../server');

    await createInAppNotification({
      userId: updatedReqRow.requester_id,
      notificationType: 'CARE_REQUEST_DECLINED',
      priority: 'MEDIUM',
      titleKey: 'notifications.careRequestDeclinedTitle',
      bodyKey: 'notifications.careRequestDeclinedBody',
      templateParams: { caregiverName: caregiverUser.name },
      title: 'Care Request Declined',
      body: `${caregiverUser.name} was unable to accept your care proposal.`,
      payload: {
        requestId,
        declineReason: input.declineReason,
        action: 'care_request_declined',
      },
    });

    io.to(`user:${updatedReqRow.requester_id}`).emit('care_request:declined', {
      requestId,
      declineReason: input.declineReason,
    });
  } catch (err) {
    console.error('[care-requests.service] Post-decline dispatch error:', err);
  }

  const formattedRequest = await getCareRequestById(caregiverUser, requestId);
  return { request: formattedRequest };
}

/**
 * 7. Withdraw Care Request
 */
export async function withdrawCareRequest(
  user: User,
  requestId: string,
  input: WithdrawCareRequestInput,
): Promise<{ request: CareRequestResponse }> {
  const client = await pool.connect();
  let updatedReqRow: any = null;

  try {
    await client.query('BEGIN');

    const reqRes = await client.query('SELECT * FROM care_requests WHERE id = $1 FOR UPDATE', [requestId]);
    const reqRow = reqRes.rows[0];
    if (!reqRow) throw new AppError('NOT_FOUND', 'Care request not found', 404);

    let authorized = false;
    if (user.role === 'PATIENT' && reqRow.patient_id === user.id) {
      const canFind = await getPatientDiscoveryCapability(user.id);
      authorized = canFind;
    } else if (user.role === 'FAMILY') {
      const auth = await hasFamilySearchRequestPermission(user.id, reqRow.patient_id, client);
      authorized = auth.inActiveCircle && auth.hasPermission;
    }

    if (!authorized) {
      throw new AppError('FORBIDDEN', 'You do not have permission to withdraw this care request', 403);
    }

    if (reqRow.status !== 'PENDING') {
      throw new AppError('INVALID_STATE', `Care request is already ${reqRow.status.toLowerCase()}`, 409);
    }

    if (new Date(reqRow.expires_at).getTime() <= Date.now()) {
      await client.query("UPDATE care_requests SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1", [requestId]);
      await client.query('COMMIT');
      throw new AppError('REQUEST_EXPIRED', 'This care request has expired', 409);
    }

    const updateRes = await client.query(
      `UPDATE care_requests
       SET status = 'WITHDRAWN',
           withdraw_reason = $1,
           response_notes = $2,
           responded_at = NOW(),
           updated_at = NOW()
       WHERE id = $3
       RETURNING *`,
      [input.withdrawReason, input.responseNotes || null, requestId],
    );
    updatedReqRow = updateRes.rows[0];

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // Post-withdraw notification to caregiver
  try {
    const { createInAppNotification } = await import('../notifications/notification.service');
    const { io } = await import('../../server');

    const ptRes = await pool.query('SELECT name FROM users WHERE id = $1', [updatedReqRow.patient_id]);
    const ptFirstName = ptRes.rows[0]?.name ? ptRes.rows[0].name.trim().split(' ')[0] : 'The patient';

    await createInAppNotification({
      userId: updatedReqRow.caregiver_id,
      notificationType: 'CARE_REQUEST_WITHDRAWN',
      priority: 'LOW',
      titleKey: 'notifications.careRequestWithdrawnTitle',
      bodyKey: 'notifications.careRequestWithdrawnBody',
      templateParams: { patientFirstName: ptFirstName },
      title: 'Care Request Withdrawn',
      body: `The care proposal for ${ptFirstName} has been withdrawn by the requester.`,
      payload: {
        requestId,
        withdrawReason: input.withdrawReason,
        action: 'care_request_withdrawn',
      },
    });

    io.to(`user:${updatedReqRow.caregiver_id}`).emit('care_request:withdrawn', {
      requestId,
      withdrawReason: input.withdrawReason,
    });
  } catch (err) {
    console.error('[care-requests.service] Post-withdraw dispatch error:', err);
  }

  const formattedRequest = await getCareRequestById(user, requestId);
  return { request: formattedRequest };
}

/**
 * 8. Background Maintenance: Sweep and Mark Expired Care Requests
 * Transitions PENDING requests past expires_at to EXPIRED, and dispatches CARE_REQUEST_EXPIRED notifications.
 */
export async function sweepExpiredCareRequests(): Promise<number> {
  const expiredRes = await pool.query<CareRequestRow>(
    `UPDATE care_requests
     SET status = 'EXPIRED', updated_at = NOW()
     WHERE status = 'PENDING' AND expires_at <= NOW()
     RETURNING id, patient_id, requester_id, caregiver_id`,
  );

  const expiredRequests = expiredRes.rows;
  if (expiredRequests.length === 0) return 0;

  for (const req of expiredRequests) {
    try {
      const { createInAppNotification } = await import('../notifications/notification.service');
      const { io } = await import('../../server');

      await createInAppNotification({
        userId: req.requester_id,
        notificationType: 'CARE_REQUEST_EXPIRED',
        priority: 'LOW',
        titleKey: 'notifications.careRequestExpiredTitle',
        bodyKey: 'notifications.careRequestExpiredBody',
        templateParams: {},
        title: 'Care Request Expired',
        body: 'A submitted care inquiry has expired without a response.',
        payload: {
          requestId: req.id,
          patientId: req.patient_id,
          action: 'care_request_expired',
        },
      });

      io.to(`user:${req.requester_id}`).emit('care_request:expired', {
        requestId: req.id,
        patientId: req.patient_id,
      });
      io.to(`user:${req.caregiver_id}`).emit('care_request:expired', {
        requestId: req.id,
        patientId: req.patient_id,
      });
    } catch (dispatchErr) {
      console.error(`[care-requests.service] Failed to dispatch expiration notification for request ${req.id}:`, dispatchErr);
    }
  }

  return expiredRequests.length;
}
