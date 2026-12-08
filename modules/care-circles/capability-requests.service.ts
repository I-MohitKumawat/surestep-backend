/**
 * SureStep — modules/care-circles/capability-requests.service.ts
 *
 * Explicit Agreed Workflow for ASSISTED Patient Capability Changes.
 * Preserves Patient independence & dignity: Family cannot silently restrict
 * Patient independence without explicit agreement from the Patient, and Assisted
 * Patients cannot unilaterally escalate routine/discovery permissions without Circle review.
 */

import pool from '../../db/config';
import { AppError } from '../../shared/errors/AppError';

export interface CapabilityChangeProposalDTO {
  can_manage_own_routines?: boolean;
  can_find_caregivers?: boolean;
  reason?: string;
}

export class CapabilityRequestsService {
  private async isCircleCapabilityReviewer(
    circleId: string,
    actorId: string,
    ownerId: string,
    db: any = pool,
  ): Promise<boolean> {
    if (ownerId === actorId) {
      const ownerRes = await db.query('SELECT role, is_active FROM users WHERE id = $1', [actorId]);
      return Boolean(
        ownerRes.rows[0]?.is_active &&
        (ownerRes.rows[0]?.role === 'FAMILY' || ownerRes.rows[0]?.role === 'CAREGIVER')
      );
    }

    const permRes = await db.query(
      `SELECT 1
       FROM circle_permissions p
       JOIN care_circle_members m ON p.member_id = m.id
       JOIN users u ON u.id = m.user_id
       WHERE m.circle_id = $1
         AND m.user_id = $2
         AND m.role_in_circle <> 'CAREGIVER'
         AND u.role = 'FAMILY'
         AND u.is_active = TRUE
         AND p.permission_name = 'Manage Member Permissions'
         AND p.patient_id IS NULL
       LIMIT 1`,
      [circleId, actorId]
    );
    return permRes.rows.length > 0;
  }

  private async assertParticipant(
    circleId: string,
    patientId: string,
    actor: { id: string; role: string },
    db: any = pool,
  ) {
    const assocRes = await db.query(
      `SELECT c.id, c.owner_id, c.terminated_at
       FROM patient_circle_associations pca
       JOIN care_circles c ON pca.circle_id = c.id
       WHERE pca.circle_id = $1 AND pca.patient_id = $2
       LIMIT 1`,
      [circleId, patientId]
    );
    const circle = assocRes.rows[0];
    if (!circle || circle.terminated_at) {
      throw new AppError('NOT_FOUND', 'Patient association in active Care Circle not found', 404);
    }

    if (actor.id === patientId) {
      return {
        circle,
        isPatient: true,
        isCoordinator: false,
        isCoordinatorReviewer: false,
        actorRole: 'PATIENT' as const,
      };
    }

    if (actor.role === 'PATIENT') {
      throw new AppError('FORBIDDEN', 'Patients cannot view or modify another Patient\'s capability requests', 403);
    }

    if (actor.role === 'CAREGIVER' && circle.owner_id !== actor.id) {
      throw new AppError('FORBIDDEN', 'Non-owner Caregivers cannot access or modify Patient capability agreements', 403);
    }

    const memberRes = await db.query(
      `SELECT 1
       FROM care_circles c
       WHERE c.id = $1
         AND (
           c.owner_id = $2
           OR EXISTS (
             SELECT 1 FROM care_circle_members m
             WHERE m.circle_id = c.id AND m.user_id = $2 AND m.role_in_circle <> 'CAREGIVER'
           )
         )
       LIMIT 1`,
      [circleId, actor.id]
    );
    if (memberRes.rows.length === 0) {
      throw new AppError('FORBIDDEN', 'Access denied for this Care Circle patient', 403);
    }

    const isCoordinatorReviewer = await this.isCircleCapabilityReviewer(circleId, actor.id, circle.owner_id, db);
    return {
      circle,
      isPatient: false,
      isCoordinator: true,
      isCoordinatorReviewer,
      actorRole: (actor.role === 'CAREGIVER' ? 'CAREGIVER' : 'FAMILY') as 'CAREGIVER' | 'FAMILY',
    };
  }

  async listCapabilityChangeRequests(
    circleId: string,
    patientId: string,
    actor: { id: string; role: string },
  ) {
    await this.assertParticipant(circleId, patientId, actor);

    const res = await pool.query(
      `SELECT pccr.*, req_u.name AS requested_by_name, rev_u.name AS reviewed_by_name
       FROM patient_capability_change_requests pccr
       LEFT JOIN users req_u ON pccr.requested_by = req_u.id
       LEFT JOIN users rev_u ON pccr.reviewed_by = rev_u.id
       WHERE pccr.circle_id = $1 AND pccr.patient_id = $2
       ORDER BY pccr.created_at DESC`,
      [circleId, patientId]
    );
    return res.rows;
  }

  async createCapabilityChangeRequest(
    circleId: string,
    patientId: string,
    actor: { id: string; role: string },
    dto: CapabilityChangeProposalDTO,
  ) {
    if (
      typeof dto.can_manage_own_routines !== 'boolean' &&
      typeof dto.can_find_caregivers !== 'boolean'
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        'At least one capability proposal (can_manage_own_routines or can_find_caregivers) must be provided',
        400
      );
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const ctx = await this.assertParticipant(circleId, patientId, actor, client);
      if (ctx.isCoordinator && !ctx.isCoordinatorReviewer) {
        throw new AppError(
          'FORBIDDEN',
          'Only the Circle Owner or a Family member with "Manage Member Permissions" can propose capability changes',
          403
        );
      }

      const initiatorRole = ctx.isPatient ? 'PATIENT' : ctx.actorRole;
      const cleanReason = typeof dto.reason === 'string' ? dto.reason.trim().slice(0, 500) : null;

      const insertRes = await client.query(
        `INSERT INTO patient_capability_change_requests (
           circle_id, patient_id, requested_by, initiator_role,
           proposed_manage_own_routines, proposed_find_caregivers, reason, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING')
         RETURNING *`,
        [
          circleId,
          patientId,
          actor.id,
          initiatorRole,
          typeof dto.can_manage_own_routines === 'boolean' ? dto.can_manage_own_routines : null,
          typeof dto.can_find_caregivers === 'boolean' ? dto.can_find_caregivers : null,
          cleanReason || null,
        ]
      );

      await client.query('COMMIT');
      const created = insertRes.rows[0];

      try {
        const { createInAppNotification } = await import('../notifications/notification.service');
        if (created.initiator_role === 'PATIENT') {
          const revRes = await pool.query(
            `SELECT c.owner_id AS uid
             FROM care_circles c
             JOIN users u ON u.id = c.owner_id AND u.role IN ('FAMILY', 'CAREGIVER') AND u.is_active = TRUE AND u.deleted_at IS NULL
             WHERE c.id = $1
             UNION
             SELECT m.user_id AS uid
             FROM care_circle_members m
             JOIN circle_permissions p ON p.member_id = m.id AND p.permission_name = 'Manage Member Permissions'
             JOIN users u ON u.id = m.user_id AND u.role = 'FAMILY' AND u.is_active = TRUE AND u.deleted_at IS NULL
             WHERE m.circle_id = $1`,
            [circleId],
          );
          for (const rev of revRes.rows) {
            if (rev.uid === actor.id) continue;
            await createInAppNotification({
              userId: rev.uid,
              patientId,
              notificationType: 'CAPABILITY_REQUEST_CREATED',
              priority: 'MEDIUM',
              titleKey: 'notifications.capabilityPatientTitle',
              bodyKey: 'notifications.capabilityPatientBody',
              templateParams: {},
              title: 'Patient Setting Request',
              body: 'A Care Circle patient requested a care mode or capability review.',
              payload: { circleId, patientId, requestId: created.id, route_hint: 'care_circle' },
            }).catch(() => {});
          }
        } else {
          await createInAppNotification({
            userId: patientId,
            patientId,
            notificationType: 'CAPABILITY_REQUEST_CREATED',
            priority: 'MEDIUM',
            titleKey: 'notifications.capabilityProposalTitle',
            bodyKey: 'notifications.capabilityProposalBody',
            templateParams: {},
            title: 'Care Setting Proposal',
            body: 'Your Care Circle proposed an update to your care settings. Open SureStep to review.',
            payload: { circleId, patientId, requestId: created.id, route_hint: 'care_circle' },
          }).catch(() => {});
        }
      } catch (_) {}

      try {
        const { io } = await import('../../server');
        io.to(`circle:${circleId}`).emit('patient:capability_request_created', created);
        io.to(`user:${patientId}`).emit('patient:capability_request_created', created);
      } catch (_) {}

      return created;
    } catch (err: any) {
      await client.query('ROLLBACK');
      if (err?.code === '23505') {
        throw new AppError(
          'PENDING_CAPABILITY_REQUEST_EXISTS',
          'A pending capability change request already exists for this patient in this Care Circle',
          409
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async respondToCapabilityChangeRequest(
    circleId: string,
    patientId: string,
    requestId: string,
    actor: { id: string; role: string },
    decision: 'ACCEPT' | 'DECLINE' | 'CANCEL',
  ) {
    if (!['ACCEPT', 'DECLINE', 'CANCEL'].includes(decision)) {
      throw new AppError('VALIDATION_ERROR', 'Decision must be ACCEPT, DECLINE, or CANCEL', 400);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const ctx = await this.assertParticipant(circleId, patientId, actor, client);

      const reqRes = await client.query(
        `SELECT * FROM patient_capability_change_requests
         WHERE id = $1 AND circle_id = $2 AND patient_id = $3
         FOR UPDATE`,
        [requestId, circleId, patientId]
      );
      const reqRow = reqRes.rows[0];
      if (!reqRow) {
        throw new AppError('NOT_FOUND', 'Capability change request not found', 404);
      }
      if (reqRow.status !== 'PENDING') {
        throw new AppError('INVALID_STATE', `Capability change request is already ${reqRow.status.toLowerCase()}`, 400);
      }

      if (decision === 'CANCEL') {
        if (reqRow.requested_by !== actor.id) {
          throw new AppError('FORBIDDEN', 'Only the initiator can cancel a pending capability change request', 403);
        }
        const cancelRes = await client.query(
          `UPDATE patient_capability_change_requests
           SET status = 'CANCELLED', reviewed_by = $2, reviewed_at = NOW()
           WHERE id = $1
           RETURNING *`,
          [requestId, actor.id]
        );
        await client.query('COMMIT');
        return cancelRes.rows[0];
      }

      if (reqRow.requested_by === actor.id) {
        throw new AppError('SELF_APPROVAL_FORBIDDEN', 'You cannot approve or decline your own capability proposal', 403);
      }

      if (reqRow.initiator_role === 'PATIENT') {
        if (!ctx.isCoordinator || !ctx.isCoordinatorReviewer) {
          throw new AppError(
            'FORBIDDEN',
            'Only the Circle Owner or an authorized Family member can review a Patient-initiated capability request',
            403
          );
        }
      } else {
        // Circle-initiated change (Family or Caregiver Owner) requires explicit agreement from the Patient themselves.
        if (actor.id !== patientId) {
          throw new AppError(
            'PATIENT_CONSENT_REQUIRED',
            'Care Circle capability proposals require explicit confirmation from the Patient',
            403
          );
        }
      }

      const nextStatus = decision === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED';
      const updatedReqRes = await client.query(
        `UPDATE patient_capability_change_requests
         SET status = $2, reviewed_by = $3, reviewed_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [requestId, nextStatus, actor.id]
      );

      let updatedCapabilities: any = null;
      if (decision === 'ACCEPT') {
        const profRes = await client.query(
          'SELECT * FROM patient_profiles WHERE user_id = $1 FOR UPDATE',
          [patientId]
        );
        const prof = profRes.rows[0];
        if (!prof) {
          throw new AppError('NOT_FOUND', 'Patient profile not found', 404);
        }

        const prevManage = Boolean(prof.can_manage_own_routines);
        const prevFind = Boolean(prof.can_find_caregivers);
        const nextManage =
          reqRow.proposed_manage_own_routines !== null
            ? Boolean(reqRow.proposed_manage_own_routines)
            : prevManage;
        const nextFind =
          reqRow.proposed_find_caregivers !== null
            ? Boolean(reqRow.proposed_find_caregivers)
            : prevFind;
        const careMode = prof.care_mode || 'ASSISTED';
        const locationSharing =
          prof.location_sharing_enabled === undefined || prof.location_sharing_enabled === null
            ? true
            : Boolean(prof.location_sharing_enabled);

        await client.query(
          `UPDATE patient_profiles
           SET can_manage_own_routines = $2,
               can_find_caregivers = $3,
               updated_at = NOW()
           WHERE user_id = $1`,
          [patientId, nextManage, nextFind]
        );

        await client.query(
          `INSERT INTO patient_capability_audit_logs (
             patient_id, changed_by, source, circle_id,
             care_mode, can_manage_own_routines, can_find_caregivers, location_sharing_enabled
           ) VALUES ($1, $2, 'AGREED_CAPABILITY_CHANGE', $3, $4, $5, $6, $7)`,
          [patientId, actor.id, circleId, careMode, nextManage, nextFind, locationSharing]
        );

        await client.query(
          `INSERT INTO circle_permission_audit_logs (
             circle_id, target_user_id, actor_id, action, patient_id,
             previous_state, new_state, reason
           ) VALUES ($1, $2, $3, 'CAPABILITY_CHANGE', $2, $4::jsonb, $5::jsonb, $6)`,
          [
            circleId,
            patientId,
            actor.id,
            JSON.stringify({ can_manage_own_routines: prevManage, can_find_caregivers: prevFind }),
            JSON.stringify({ can_manage_own_routines: nextManage, can_find_caregivers: nextFind }),
            reqRow.reason || 'Agreed Care Circle patient capability change',
          ]
        );

        updatedCapabilities = {
          care_mode: careMode,
          can_manage_own_routines: nextManage,
          can_find_caregivers: nextFind,
          location_sharing_enabled: locationSharing,
        };
      }

      await client.query('COMMIT');

      const result = {
        request: updatedReqRes.rows[0],
        capabilities: updatedCapabilities,
      };

      try {
        const { createInAppNotification } = await import('../notifications/notification.service');
        const decisionWord = nextStatus === 'ACCEPTED' ? 'accepted' : 'declined';
        const recipients = new Set<string>();
        if (reqRow.requested_by && reqRow.requested_by !== actor.id) {
          recipients.add(String(reqRow.requested_by));
        }
        if (patientId !== actor.id && patientId !== reqRow.requested_by) {
          recipients.add(patientId);
        }
        for (const uid of recipients) {
          await createInAppNotification({
            userId: uid,
            patientId,
            notificationType: 'CAPABILITY_REQUEST_DECISION',
            priority: 'MEDIUM',
            titleKey:
              nextStatus === 'ACCEPTED'
                ? 'notifications.capabilityApprovedTitle'
                : 'notifications.capabilityDeclinedTitle',
            bodyKey:
              nextStatus === 'ACCEPTED'
                ? 'notifications.capabilityApprovedBody'
                : 'notifications.capabilityDeclinedBody',
            templateParams: {},
            title: `Care Setting Request ${nextStatus === 'ACCEPTED' ? 'Approved' : 'Declined'}`,
            body: `A proposed Care Circle setting change was ${decisionWord}.`,
            payload: { circleId, patientId, requestId, decision: nextStatus, route_hint: 'care_circle' },
          }).catch(() => {});
        }
      } catch (_) {}

      try {
        const { io } = await import('../../server');
        io.to(`circle:${circleId}`).emit('patient:capability_request_reviewed', result);
        io.to(`user:${patientId}`).emit('patient:capability_request_reviewed', result);
        if (updatedCapabilities) {
          io.to(`user:${patientId}`).emit('patient:capabilities_updated', updatedCapabilities);
          io.to(`circle:${circleId}`).emit('patient:capabilities_updated', {
            patientId,
            ...updatedCapabilities,
          });
        }
      } catch (_) {}

      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}

export const capabilityRequestsService = new CapabilityRequestsService();
