/**
 * SureStep — modules/care-circles/caregiver-relationships.service.ts
 *
 * Caregiver Contractual Relationship Lifecycle Service with 7-Day Notice Period.
 * Baselines:
 *   - docs/architecture/TARGET_ARCHITECTURE.md (Sections 3.3, 5.1)
 *   - docs/workflows/06-CAREGIVER-RELATIONSHIP.md (Sections 2, 5, 10, 11, 12, 13, 16)
 */

import pool from '../../db/config';
import { AppError } from '../../shared/errors/AppError';
import { isValidUuid } from '../../shared/middleware/validateUuid';
import { emitRelationshipAccessChange, syncUserSocketRooms } from '../../shared/realtime/socketRooms';
import { CaregiverNoticeDTO, TerminateCaregiverRelationshipDTO } from './care-circles.types';

export class CaregiverRelationshipsService {
  /**
   * Establish a formal Caregiver Relationship.
   * Actor must be Circle Owner (Family or Caregiver Owner) or Family delegate holding 'Manage Caregiver Relationships'.
   * Caregiver must already be a member of the Care Circle, OR be onboarding via an ACCEPTED CareRequest for a Patient in this Circle.
   * Self-relationship establishment by a Caregiver Owner requires explicit Patient agreement.
   */
  async establishRelationship(
    circleId: string,
    actorId: string,
    caregiverId: string,
    careRequestId?: string,
  ) {
    if (!isValidUuid(circleId) || !isValidUuid(caregiverId) || (careRequestId !== undefined && !isValidUuid(careRequestId))) {
      throw new AppError('VALIDATION_ERROR', 'Invalid UUID format', 422);
    }

    // 1. Verify Circle is active
    const circleRes = await pool.query('SELECT owner_id, terminated_at FROM care_circles WHERE id = $1', [circleId]);
    const circle = circleRes.rows[0];
    if (!circle || circle.terminated_at) {
      throw new AppError('CIRCLE_NOT_FOUND', 'Active Care Circle not found', 404);
    }

    // 2. Verify actor has 'Manage Caregiver Relationships' authority
    await this.assertCanManageCaregivers(circleId, actorId, circle.owner_id);

    // 3. Verify caregiver user role is active CAREGIVER
    const userRes = await pool.query('SELECT role, is_active FROM users WHERE id = $1', [caregiverId]);
    const user = userRes.rows[0];
    if (!user || user.role !== 'CAREGIVER' || !user.is_active) {
      throw new AppError('INVALID_CAREGIVER', 'Target user is not an active Professional Caregiver', 400);
    }

    // 4. Verify caregiver is a member of the Circle OR accepted a Care Request for a patient in this Circle
    const memberRes = await pool.query(
      `SELECT id, role_in_circle FROM care_circle_members
       WHERE circle_id = $1 AND user_id = $2`,
      [circleId, caregiverId]
    );
    let member = memberRes.rows[0];

    if (!member && careRequestId) {
      const crRes = await pool.query(
        `SELECT cr.id, cr.patient_id
         FROM care_requests cr
         JOIN patient_circle_associations pca ON pca.patient_id = cr.patient_id AND pca.circle_id = $2
         WHERE cr.id = $1 AND cr.caregiver_id = $3 AND cr.status = 'ACCEPTED'`,
        [careRequestId, circleId, caregiverId],
      );
      if (!crRes.rows[0]) {
        throw new AppError(
          'CARE_REQUEST_NOT_ELIGIBLE',
          'Accepted care request for a patient in this Care Circle is required',
          400,
        );
      }
      const insertedMember = await pool.query(
        `INSERT INTO care_circle_members (circle_id, user_id, role_in_circle)
         VALUES ($1, $2, 'CAREGIVER')
         ON CONFLICT (circle_id, user_id) DO UPDATE SET role_in_circle = care_circle_members.role_in_circle
         RETURNING id, role_in_circle`,
        [circleId, caregiverId],
      );
      member = insertedMember.rows[0];
    }

    if (!member) {
      throw new AppError('CAREGIVER_NOT_CIRCLE_MEMBER', 'Caregiver must join the Care Circle before establishing a relationship', 400);
    }

    // 5. Prevent unrestricted self-relationship creation by Caregiver Owner without Patient consent
    if (actorId === caregiverId) {
      const patientConsentRes = await pool.query(
        `SELECT 1
         FROM patient_owner_care_agreements poca
         JOIN patient_circle_associations pca
           ON pca.circle_id = poca.circle_id AND pca.patient_id = poca.patient_id
         WHERE poca.circle_id = $1
           AND poca.caregiver_owner_id = $2
           AND poca.status = 'ACCEPTED'
         UNION ALL
         SELECT 1
         FROM care_requests cr
         JOIN patient_circle_associations pca ON pca.patient_id = cr.patient_id
         WHERE pca.circle_id = $1
           AND cr.caregiver_id = $2
           AND cr.status = 'ACCEPTED'
         LIMIT 1`,
        [circleId, caregiverId],
      );
      if (patientConsentRes.rows.length === 0) {
        throw new AppError(
          'SELF_ASSIGNMENT_REQUIRES_PATIENT_AGREEMENT',
          'Explicit Patient agreement is required before establishing your own Caregiver relationship',
          403,
        );
      }
    }

    // 5. Check if an active/notice/suspended relationship already exists
    const existingRel = await pool.query(
      `SELECT id, status FROM caregiver_relationships
       WHERE circle_id = $1 AND caregiver_id = $2 AND status != 'TERMINATED'`,
      [circleId, caregiverId]
    );
    if (existingRel.rows.length > 0) {
      throw new AppError(
        'RELATIONSHIP_ALREADY_EXISTS',
        `An active caregiver relationship already exists with status: ${existingRel.rows[0].status}`,
        409
      );
    }

    // 6. Insert new relationship in ACTIVE status
    const insertRes = await pool.query(
      `INSERT INTO caregiver_relationships (circle_id, caregiver_id, status)
       VALUES ($1, $2, 'ACTIVE')
       RETURNING *`,
      [circleId, caregiverId]
    );

    await syncUserSocketRooms(caregiverId);
    try {
      const { createInAppNotification } = await import('../notifications/notification.service');
      await createInAppNotification({
        userId: caregiverId,
        notificationType: 'RELATIONSHIP_ESTABLISHED',
        priority: 'MEDIUM',
        titleKey: 'notifications.relationshipActiveTitle',
        bodyKey: 'notifications.relationshipActiveBody',
        templateParams: {},
        title: 'Caregiver Relationship Active',
        body: 'Your Care Circle caregiver relationship is now active.',
        payload: { circleId, relationshipId: insertRes.rows[0].id, route_hint: 'care_circle' },
      });
    } catch (_) {}
    return insertRes.rows[0];
  }

  /**
   * Suspend an active Caregiver Relationship.
   * Actor must be Circle Owner or hold 'Manage Caregiver Relationships'.
   * Deactivates all patient assignments.
   */
  async suspendRelationship(relationshipId: string, actorId: string, expectedCircleId?: string) {
    const rel = await this.getRelationshipWithCircle(relationshipId, expectedCircleId);
    await this.assertCanManageCaregivers(rel.circle_id, actorId, rel.owner_id);

    if (rel.status !== 'ACTIVE') {
      throw new AppError('INVALID_STATE', `Only ACTIVE relationships can be suspended (current: ${rel.status})`, 400);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const updateRes = await client.query(
        `UPDATE caregiver_relationships
         SET status = 'SUSPENDED'
         WHERE id = $1
         RETURNING *`,
        [relationshipId]
      );

      // Deactivate active assignments
      await client.query(
        `UPDATE patient_assignments
         SET is_active = FALSE
         WHERE relationship_id = $1`,
        [relationshipId]
      );

      await client.query('COMMIT');

      await syncUserSocketRooms(rel.caregiver_id);
      await emitRelationshipAccessChange(
        [rel.caregiver_id],
        {
          type: 'RELATIONSHIP_SUSPENDED',
          relationshipId,
          circleId: rel.circle_id,
          caregiverId: rel.caregiver_id,
        },
        rel.circle_id,
      );
      try {
        const { createInAppNotification } = await import('../notifications/notification.service');
        await createInAppNotification({
          userId: rel.caregiver_id,
          notificationType: 'RELATIONSHIP_SUSPENDED',
          priority: 'MEDIUM',
          titleKey: 'notifications.relationshipUpdatedTitle',
          bodyKey: 'notifications.relationshipUpdatedBody',
          templateParams: {},
          title: 'Care Relationship Updated',
          body: 'A Care Circle relationship status changed. Open SureStep to view your active circles.',
          payload: { circleId: rel.circle_id, relationshipId, route_hint: 'care_circle' },
        });
      } catch (_) {}
      return updateRes.rows[0];
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Restore a suspended Caregiver Relationship to ACTIVE.
   * Actor must be Circle Owner or hold 'Manage Caregiver Relationships'.
   * Re-activates patient assignments.
   */
  async restoreRelationship(relationshipId: string, actorId: string, expectedCircleId?: string) {
    const rel = await this.getRelationshipWithCircle(relationshipId, expectedCircleId);
    await this.assertCanManageCaregivers(rel.circle_id, actorId, rel.owner_id);

    if (rel.status !== 'SUSPENDED') {
      throw new AppError('INVALID_STATE', `Only SUSPENDED relationships can be restored (current: ${rel.status})`, 400);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const updateRes = await client.query(
        `UPDATE caregiver_relationships
         SET status = 'ACTIVE'
         WHERE id = $1
         RETURNING *`,
        [relationshipId]
      );

      // Restore assignments strictly for patients still associated with this Circle
      await client.query(
        `UPDATE patient_assignments
         SET is_active = TRUE
         WHERE relationship_id = $1
           AND patient_id IN (
             SELECT patient_id FROM patient_circle_associations WHERE circle_id = $2
           )`,
        [relationshipId, rel.circle_id]
      );

      await client.query('COMMIT');

      await syncUserSocketRooms(rel.caregiver_id);
      await emitRelationshipAccessChange(
        [rel.caregiver_id],
        {
          type: 'RELATIONSHIP_RESTORED',
          relationshipId,
          circleId: rel.circle_id,
          caregiverId: rel.caregiver_id,
        },
        rel.circle_id,
      );
      try {
        const { createInAppNotification } = await import('../notifications/notification.service');
        await createInAppNotification({
          userId: rel.caregiver_id,
          notificationType: 'RELATIONSHIP_RESTORED',
          priority: 'MEDIUM',
          titleKey: 'notifications.relationshipRestoredTitle',
          bodyKey: 'notifications.relationshipRestoredBody',
          templateParams: {},
          title: 'Care Relationship Restored',
          body: 'Your Care Circle relationship has been restored to active status.',
          payload: { circleId: rel.circle_id, relationshipId, route_hint: 'care_circle' },
        });
      } catch (_) {}
      return updateRes.rows[0];
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Caregiver initiates departure and enters Notice Period (or immediate safety exception).
   * Rules (06-CAREGIVER-RELATIONSHIP.md §16):
   *   - Caregiver-initiated voluntary departure.
   *   - Not an interactive approval workflow; Circle cannot decline departure.
   *   - Standard notice lasts exactly 7 days (7 * 24h).
   *   - Care access remains preserved during the 7-day notice period.
   *   - If safety exception: immediately TERMINATED and access revoked.
   */
  async submitNotice(
    relationshipId: string,
    caregiverUserId: string,
    dto: CaregiverNoticeDTO,
    expectedCircleId?: string,
  ) {
    const rel = await this.getRelationshipWithCircle(relationshipId, expectedCircleId);

    if (rel.caregiver_id !== caregiverUserId) {
      throw new AppError('FORBIDDEN', 'Only the caregiver themselves can initiate departure notice', 403);
    }

    if (rel.status !== 'ACTIVE') {
      throw new AppError('INVALID_STATE', `Notice can only be submitted for ACTIVE relationships (current: ${rel.status})`, 400);
    }

    const reason = dto.reason ? dto.reason.slice(0, 64) : 'CAREGIVER_INITIATED_DEPARTURE';

    // 1. Immediate safety exception check
    if (dto.isSafetyException) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const termRes = await client.query(
          `UPDATE caregiver_relationships
           SET status = 'TERMINATED', ended_at = NOW(), termination_reason = 'SAFETY_EXCEPTION', termination_notes = $1
           WHERE id = $2
           RETURNING *`,
          [dto.reason || 'Immediate safety exception departure', relationshipId]
        );

        await client.query('UPDATE patient_assignments SET is_active = FALSE WHERE relationship_id = $1', [relationshipId]);

        await client.query('COMMIT');

        await syncUserSocketRooms(rel.caregiver_id);
        await emitRelationshipAccessChange(
          [rel.caregiver_id],
          {
            type: 'RELATIONSHIP_TERMINATED',
            relationshipId,
            circleId: rel.circle_id,
            caregiverId: rel.caregiver_id,
            reason: 'SAFETY_EXCEPTION',
          },
          rel.circle_id,
        );
        return termRes.rows[0];
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    // 2. Standard 7-day Notice Period
    const noticeStartedAt = new Date();
    const noticeExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // exactly 7 days

    const updateRes = await pool.query(
      `UPDATE caregiver_relationships
       SET status = 'NOTICE_PERIOD',
           notice_started_at = $1,
           notice_expires_at = $2,
           termination_reason = $3
       WHERE id = $4
       RETURNING *`,
      [noticeStartedAt.toISOString(), noticeExpiresAt.toISOString(), reason, relationshipId]
    );

    return updateRes.rows[0];
  }

  /**
   * Immediate termination (Family-initiated or safety reason).
   * Actor must be Circle Owner or hold 'Manage Caregiver Relationships'.
   * Can terminate an ACTIVE, SUSPENDED, or NOTICE_PERIOD relationship.
   * Immediately deactivates patient assignments.
   */
  async terminateImmediate(
    relationshipId: string,
    actorId: string,
    dto: TerminateCaregiverRelationshipDTO,
    expectedCircleId?: string,
  ) {
    const rel = await this.getRelationshipWithCircle(relationshipId, expectedCircleId);
    await this.assertCanManageCaregivers(rel.circle_id, actorId, rel.owner_id);

    if (rel.status === 'TERMINATED') {
      throw new AppError('ALREADY_TERMINATED', 'Relationship is already terminated', 400);
    }

    const reason = dto.reason ? dto.reason.slice(0, 64) : 'TERMINATED_BY_FAMILY';
    const notes = dto.notes ? dto.notes.slice(0, 1000) : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const termRes = await client.query(
        `UPDATE caregiver_relationships
         SET status = 'TERMINATED', ended_at = NOW(), termination_reason = $1, termination_notes = $2
         WHERE id = $3
         RETURNING *`,
        [reason, notes, relationshipId]
      );

      await client.query('UPDATE patient_assignments SET is_active = FALSE WHERE relationship_id = $1', [relationshipId]);

      await client.query('COMMIT');

      await syncUserSocketRooms(rel.caregiver_id);
      await emitRelationshipAccessChange(
        [rel.caregiver_id],
        {
          type: 'RELATIONSHIP_TERMINATED',
          relationshipId,
          circleId: rel.circle_id,
          caregiverId: rel.caregiver_id,
          reason,
        },
        rel.circle_id,
      );
      // Generic notification only — never disclose restricted patient details after termination.
      try {
        const { createInAppNotification } = await import('../notifications/notification.service');
        await createInAppNotification({
          userId: rel.caregiver_id,
          notificationType: 'RELATIONSHIP_TERMINATED',
          priority: 'MEDIUM',
          titleKey: 'notifications.relationshipEndedTitle',
          bodyKey: 'notifications.relationshipEndedBody',
          templateParams: {},
          title: 'Care Relationship Ended',
          body: 'A Care Circle relationship has ended. Open SureStep to view your active circles.',
          payload: { circleId: rel.circle_id, relationshipId, route_hint: 'care_circle' },
        });
      } catch (_) {}
      return termRes.rows[0];
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Periodic check / worker: Automatically transitions NOTICE_PERIOD relationships
   * past their 7-day notice_expires_at to TERMINATED and revokes assignments.
   */
  async processExpiredNotices() {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const expiredRes = await client.query(
        `UPDATE caregiver_relationships
         SET status = 'TERMINATED', ended_at = NOW(), termination_reason = 'NOTICE_PERIOD_EXPIRED'
         WHERE status = 'NOTICE_PERIOD' AND notice_expires_at <= NOW()
         RETURNING id, caregiver_id`
      );

      const expiredIds = expiredRes.rows.map((r: any) => r.id);
      const expiredCaregiverIds = [...new Set(expiredRes.rows.map((r: any) => r.caregiver_id))];

      if (expiredIds.length > 0) {
        await client.query(
          `UPDATE patient_assignments
           SET is_active = FALSE
           WHERE relationship_id = ANY($1::uuid[])`,
          [expiredIds]
        );
      }

      await client.query('COMMIT');

      for (const caregiverId of expiredCaregiverIds) {
        await syncUserSocketRooms(caregiverId);
      }
      await emitRelationshipAccessChange(
        expiredCaregiverIds,
        {
          type: 'RELATIONSHIP_TERMINATED',
          reason: 'NOTICE_PERIOD_EXPIRED',
          expiredIds,
        },
      );
      try {
        const { createInAppNotification } = await import('../notifications/notification.service');
        for (const caregiverId of expiredCaregiverIds) {
          await createInAppNotification({
            userId: caregiverId,
            notificationType: 'RELATIONSHIP_TERMINATED',
            priority: 'MEDIUM',
            titleKey: 'notifications.relationshipNoticeCompleteTitle',
            bodyKey: 'notifications.relationshipNoticeCompleteBody',
            templateParams: {},
            title: 'Care Relationship Notice Complete',
            body: 'Your notice period in a Care Circle has ended.',
            payload: { route_hint: 'care_circle' },
          }).catch(() => {});
        }
      } catch (_) {}

      return { transitionedCount: expiredIds.length, expiredIds };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * List Caregiver Relationships in a Care Circle with their assignments.
   * Non-owner Caregivers only see their own relationship record (never other Caregivers or unassigned Patients).
   */
  async listCircleCaregivers(circleId: string, actor?: { id: string; role: string }) {
    const circleRes = await pool.query('SELECT owner_id FROM care_circles WHERE id = $1', [circleId]);
    const isOwner = Boolean(actor?.id && circleRes.rows[0]?.owner_id === actor.id);

    const params: any[] = [circleId];
    let filterSql = '';
    if (actor?.role === 'CAREGIVER' && !isOwner) {
      params.push(actor.id);
      filterSql = ` AND cr.caregiver_id = $${params.length}`;
    }

    const res = await pool.query(
      `SELECT cr.*, u.name as caregiver_name, u.email as caregiver_email, u.phone as caregiver_phone, u.photo_url,
              COALESCE(
                json_agg(
                  json_build_object(
                    'assignment_id', pa.id,
                    'patient_id', pa.patient_id,
                    'patient_name', pu.name,
                    'is_active', pa.is_active,
                    'assigned_at', pa.assigned_at
                  )
                ) FILTER (WHERE pa.id IS NOT NULL),
                '[]'::json
              ) as assignments
       FROM caregiver_relationships cr
       JOIN users u ON cr.caregiver_id = u.id
       LEFT JOIN patient_assignments pa ON cr.id = pa.relationship_id
       LEFT JOIN users pu ON pa.patient_id = pu.id
       WHERE cr.circle_id = $1${filterSql}
       GROUP BY cr.id, u.id
       ORDER BY cr.created_at ASC`,
      params
    );
    return res.rows;
  }

  /**
   * Helper: Get relationship and circle owner.
   */
  async getRelationshipWithCircle(relationshipId: string, expectedCircleId?: string) {
    const res = await pool.query(
      `SELECT cr.*, c.owner_id, c.terminated_at as circle_terminated_at
       FROM caregiver_relationships cr
       JOIN care_circles c ON cr.circle_id = c.id
       WHERE cr.id = $1`,
      [relationshipId]
    );
    const row = res.rows[0];
    if (!row || row.circle_terminated_at || (expectedCircleId && row.circle_id !== expectedCircleId)) {
      throw new AppError('RELATIONSHIP_NOT_FOUND', 'Caregiver relationship not found or circle terminated', 404);
    }
    return row;
  }

  /**
   * Helper: Assert actor is Circle Owner (Family or Caregiver Owner) OR FAMILY member holding 'Manage Caregiver Relationships'.
   * Non-owner Caregivers and Patients cannot manage caregiver relationships.
   */
  private async assertCanManageCaregivers(circleId: string, actorId: string, ownerId: string) {
    const actorRes = await pool.query('SELECT role, is_active FROM users WHERE id = $1', [actorId]);
    const actor = actorRes.rows[0];
    if (!actor || !actor.is_active || actor.role === 'PATIENT') {
      throw new AppError(
        'FORBIDDEN',
        'Patients cannot manage caregiver relationships',
        403
      );
    }

    if (actorId === ownerId) {
      return; // Intrinsic Owner authority (Family or Caregiver Owner)
    }

    if (actor.role === 'CAREGIVER') {
      throw new AppError(
        'FORBIDDEN',
        'Non-owner Caregivers cannot manage caregiver relationships',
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

export const caregiverRelationshipsService = new CaregiverRelationshipsService();

