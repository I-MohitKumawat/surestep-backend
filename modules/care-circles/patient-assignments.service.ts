/**
 * SureStep — modules/care-circles/patient-assignments.service.ts
 *
 * Patient Assignment Service.
 * Scopes an active caregiver's routine, agenda, and telemetry access to specific Patient(s).
 * Baselines:
 *   - docs/architecture/TARGET_ARCHITECTURE.md (Sections 3.3, 4.3)
 *   - docs/workflows/03-CARE-CIRCLE.md (Section 8)
 *   - docs/workflows/06-CAREGIVER-RELATIONSHIP.md (Sections 6, 7)
 */

import pool from '../../db/config';
import { AppError } from '../../shared/errors/AppError';
import { isValidUuid } from '../../shared/middleware/validateUuid';
import { emitRelationshipAccessChange, syncUserSocketRooms } from '../../shared/realtime/socketRooms';

export class PatientAssignmentsService {
  /**
   * Assign an active Caregiver to a Patient.
   * Invariants:
   *   - Actor must be Circle Owner or hold 'Manage Caregiver Relationships'.
   *   - Caregiver relationship must be in ACTIVE or NOTICE_PERIOD status.
   *   - Patient must be associated with the same Care Circle.
   *   - Circle membership and caregiver relationship alone do NOT grant patient assignment.
   */
  async assignCaregiverToPatient(
    relationshipId: string,
    patientId: string,
    actorId: string,
    expectedCircleId?: string,
  ) {
    if (!isValidUuid(relationshipId) || !isValidUuid(patientId)) {
      throw new AppError('VALIDATION_ERROR', 'Invalid UUID format', 422);
    }
    // 1. Fetch relationship with Circle info
    const relRes = await pool.query(
      `SELECT cr.*, c.owner_id, c.terminated_at as circle_terminated_at
       FROM caregiver_relationships cr
       JOIN care_circles c ON cr.circle_id = c.id
       WHERE cr.id = $1`,
      [relationshipId]
    );
    const rel = relRes.rows[0];
    if (!rel || rel.circle_terminated_at || (expectedCircleId && rel.circle_id !== expectedCircleId)) {
      throw new AppError('RELATIONSHIP_NOT_FOUND', 'Caregiver relationship not found or circle terminated', 404);
    }

    // 2. Authorize actor (Circle Owner or Family delegate with Manage Caregiver Relationships)
    await this.assertCanManageCaregivers(rel.circle_id, actorId, rel.owner_id);

    // 2b. Prevent unrestricted self-assignment by a Caregiver Circle Owner:
    // Assigning the Caregiver Owner themselves requires explicit Patient agreement
    // (accepted patient_owner_care_agreements OR accepted Care Request for this patient).
    if (actorId === rel.caregiver_id) {
      const agreementRes = await pool.query(
        `SELECT 1 FROM patient_owner_care_agreements
         WHERE circle_id = $1
           AND patient_id = $2
           AND caregiver_owner_id = $3
           AND status = 'ACCEPTED'
         UNION ALL
         SELECT 1 FROM care_requests
         WHERE patient_id = $2
           AND caregiver_id = $3
           AND status = 'ACCEPTED'
         LIMIT 1`,
        [rel.circle_id, patientId, rel.caregiver_id],
      );
      if (agreementRes.rows.length === 0) {
        throw new AppError(
          'SELF_ASSIGNMENT_REQUIRES_PATIENT_AGREEMENT',
          'Explicit Patient agreement is required before a Caregiver Owner can be assigned to this Patient',
          403,
        );
      }
    }

    // 3. Verify relationship status is ACTIVE or NOTICE_PERIOD
    if (rel.status !== 'ACTIVE' && rel.status !== 'NOTICE_PERIOD') {
      throw new AppError(
        'INVALID_RELATIONSHIP_STATUS',
        `Caregiver relationship must be ACTIVE or NOTICE_PERIOD to assign a patient (current: ${rel.status})`,
        400
      );
    }

    // 4. Verify patient belongs to the same Care Circle
    const patientAssoc = await pool.query(
      `SELECT id FROM patient_circle_associations
       WHERE circle_id = $1 AND patient_id = $2`,
      [rel.circle_id, patientId]
    );
    if (patientAssoc.rows.length === 0) {
      throw new AppError(
        'PATIENT_NOT_IN_CIRCLE',
        'Target patient is not associated with this Care Circle',
        400
      );
    }

    // 5. Upsert patient assignment
    const assignRes = await pool.query(
      `INSERT INTO patient_assignments (relationship_id, patient_id, assigned_by, is_active)
       VALUES ($1, $2, $3, TRUE)
       ON CONFLICT (relationship_id, patient_id)
       DO UPDATE SET is_active = TRUE, assigned_by = EXCLUDED.assigned_by, assigned_at = NOW()
       RETURNING *`,
      [relationshipId, patientId, actorId]
    );

    await syncUserSocketRooms(rel.caregiver_id);
    await emitRelationshipAccessChange(
      [rel.caregiver_id],
      {
        type: 'ASSIGNMENT_ADDED',
        relationshipId,
        patientId,
        circleId: rel.circle_id,
        caregiverId: rel.caregiver_id,
      },
      rel.circle_id,
    );
    try {
      const { createInAppNotification } = await import('../notifications/notification.service');
      await createInAppNotification({
        userId: rel.caregiver_id,
        patientId,
        notificationType: 'ASSIGNMENT_ADDED',
        priority: 'MEDIUM',
        titleKey: 'notifications.assignmentAddedTitle',
        bodyKey: 'notifications.assignmentAddedBody',
        templateParams: {},
        title: 'New Patient Assignment',
        body: 'You have been assigned to support a patient in your Care Circle.',
        payload: {
          circleId: rel.circle_id,
          patientId,
          relationshipId,
          route_hint: 'care_circle',
        },
      });
    } catch (_) {}
    return assignRes.rows[0];
  }

  /**
   * Revoke a Caregiver-Patient assignment.
   * Actor must be Circle Owner or hold 'Manage Caregiver Relationships'.
   */
  async revokePatientAssignment(
    relationshipId: string,
    patientId: string,
    actorId: string,
    expectedCircleId?: string,
  ) {
    const relRes = await pool.query(
      `SELECT cr.*, c.owner_id, c.terminated_at as circle_terminated_at
       FROM caregiver_relationships cr
       JOIN care_circles c ON cr.circle_id = c.id
       WHERE cr.id = $1`,
      [relationshipId]
    );
    const rel = relRes.rows[0];
    if (!rel || rel.circle_terminated_at || (expectedCircleId && rel.circle_id !== expectedCircleId)) {
      throw new AppError('RELATIONSHIP_NOT_FOUND', 'Caregiver relationship not found or circle terminated', 404);
    }

    await this.assertCanManageCaregivers(rel.circle_id, actorId, rel.owner_id);

    const updateRes = await pool.query(
      `UPDATE patient_assignments
       SET is_active = FALSE
       WHERE relationship_id = $1 AND patient_id = $2
       RETURNING *`,
      [relationshipId, patientId]
    );

    if (updateRes.rows.length === 0) {
      throw new AppError('ASSIGNMENT_NOT_FOUND', 'Patient assignment not found', 404);
    }

    await syncUserSocketRooms(rel.caregiver_id);
    await emitRelationshipAccessChange(
      [rel.caregiver_id],
      {
        type: 'ASSIGNMENT_REVOKED',
        relationshipId,
        patientId,
        circleId: rel.circle_id,
        caregiverId: rel.caregiver_id,
      },
      rel.circle_id,
    );
    // Generic notification only — never include revoked patient details.
    try {
      const { createInAppNotification } = await import('../notifications/notification.service');
      await createInAppNotification({
        userId: rel.caregiver_id,
        notificationType: 'ASSIGNMENT_REVOKED',
        priority: 'MEDIUM',
        titleKey: 'notifications.assignmentUpdatedTitle',
        bodyKey: 'notifications.assignmentUpdatedBody',
        templateParams: {},
        title: 'Care Assignment Updated',
        body: 'Your Care Circle assignment status changed. Open SureStep to view your active assignments.',
        payload: {
          circleId: rel.circle_id,
          relationshipId,
          route_hint: 'care_circle',
        },
      });
    } catch (_) {}
    return updateRes.rows[0];
  }

  /**
   * Check if a Caregiver is actively assigned to a Patient.
   * Checks both relationship status (ACTIVE or NOTICE_PERIOD) and assignment (is_active = TRUE).
   */
  async isCaregiverAssignedToPatient(caregiverUserId: string, patientId: string): Promise<boolean> {
    const res = await pool.query(
      `SELECT pa.id
       FROM patient_assignments pa
       JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
       JOIN care_circles c ON cr.circle_id = c.id
       WHERE cr.caregiver_id = $1
         AND pa.patient_id = $2
         AND pa.is_active = TRUE
         AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
         AND c.terminated_at IS NULL`,
      [caregiverUserId, patientId]
    );

    return res.rows.length > 0;
  }

  /**
   * List Patients assigned to a Caregiver.
   */
  async getCaregiverAssignedPatients(caregiverUserId: string) {
    const res = await pool.query(
      `SELECT pa.*, u.name as patient_name, u.photo_url, u.date_of_birth, u.gender, cr.circle_id, cr.status as relationship_status
       FROM patient_assignments pa
       JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
       JOIN care_circles c ON cr.circle_id = c.id
       JOIN users u ON pa.patient_id = u.id
       WHERE cr.caregiver_id = $1
         AND pa.is_active = TRUE
         AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
         AND c.terminated_at IS NULL
       ORDER BY pa.assigned_at DESC`,
      [caregiverUserId]
    );

    return res.rows;
  }

  private async assertCanManageCaregivers(circleId: string, actorId: string, ownerId: string) {
    const actorRes = await pool.query('SELECT role, is_active FROM users WHERE id = $1', [actorId]);
    const actor = actorRes.rows[0];
    if (!actor || !actor.is_active || actor.role === 'PATIENT') {
      throw new AppError(
        'FORBIDDEN',
        'Patients cannot manage patient assignments',
        403
      );
    }

    if (actorId === ownerId) {
      return; // Intrinsic Circle Owner authority (Family or Caregiver Owner)
    }

    if (actor.role === 'CAREGIVER') {
      throw new AppError(
        'FORBIDDEN',
        'Non-owner Caregivers cannot manage patient assignments',
        403
      );
    }

    const permRes = await pool.query(
      `SELECT p.id FROM circle_permissions p
       JOIN care_circle_members m ON p.member_id = m.id
       JOIN users u ON u.id = m.user_id
       WHERE m.circle_id = $1 AND m.user_id = $2
         AND p.permission_name = 'Manage Caregiver Relationships'
         AND p.patient_id IS NULL
         AND u.role = 'FAMILY'
         AND m.role_in_circle <> 'CAREGIVER'`,
      [circleId, actorId]
    );

    if (permRes.rows.length === 0) {
      throw new AppError(
        'FORBIDDEN',
        'Only the Circle Owner or a Family member with "Manage Caregiver Relationships" can perform this action',
        403
      );
    }
  }
}

export const patientAssignmentsService = new PatientAssignmentsService();

