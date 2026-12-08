/**
 * SureStep — modules/care-circles/owner-care-agreements.service.ts
 *
 * Explicit Patient-Agreed Care & Memory Management Workflow for Caregiver-Owned Circles.
 * Ensures a Caregiver Circle Owner can NEVER self-assign or access a Patient's
 * clinical, location, or memory records without explicit Patient agreement.
 */

import pool from '../../db/config';
import { AppError } from '../../shared/errors/AppError';
import { isValidUuid } from '../../shared/middleware/validateUuid';
import { emitRelationshipAccessChange, syncUserSocketRooms } from '../../shared/realtime/socketRooms';
import type { CareAgreementProposalDTO } from './care-circles.types';

export class OwnerCareAgreementsService {
  private async assertParticipant(
    circleId: string,
    patientId: string,
    actor: { id: string; role: string },
    db: any = pool,
  ) {
    if (!isValidUuid(circleId) || !isValidUuid(patientId)) {
      throw new AppError('VALIDATION_ERROR', 'Invalid UUID format', 422);
    }

    const assocRes = await db.query(
      `SELECT c.id, c.owner_id, c.name AS circle_name, c.terminated_at, u_own.role AS owner_role
       FROM patient_circle_associations pca
       JOIN care_circles c ON pca.circle_id = c.id
       JOIN users u_own ON u_own.id = c.owner_id
       WHERE pca.circle_id = $1 AND pca.patient_id = $2
       LIMIT 1`,
      [circleId, patientId],
    );
    const circle = assocRes.rows[0];
    if (!circle || circle.terminated_at) {
      throw new AppError('NOT_FOUND', 'Patient association in active Care Circle not found', 404);
    }

    if (actor.id === patientId) {
      return { circle, isPatient: true, isCaregiverOwner: false };
    }
    if (circle.owner_id === actor.id && actor.role === 'CAREGIVER') {
      return { circle, isPatient: false, isCaregiverOwner: true };
    }
    if (circle.owner_id === actor.id) {
      return { circle, isPatient: false, isCaregiverOwner: false };
    }

    throw new AppError('FORBIDDEN', 'Only the Patient or Circle Owner may access care agreements', 403);
  }

  async listAgreements(circleId: string, patientId: string, actor: { id: string; role: string }) {
    await this.assertParticipant(circleId, patientId, actor);

    const res = await pool.query(
      `SELECT poca.*, u_own.name AS owner_name, u_pt.name AS patient_name
       FROM patient_owner_care_agreements poca
       JOIN users u_own ON u_own.id = poca.caregiver_owner_id
       JOIN users u_pt ON u_pt.id = poca.patient_id
       WHERE poca.circle_id = $1 AND poca.patient_id = $2
       ORDER BY poca.created_at DESC`,
      [circleId, patientId],
    );
    return res.rows;
  }

  async proposeAgreement(
    circleId: string,
    patientId: string,
    actor: { id: string; role: string },
    dto: CareAgreementProposalDTO,
  ) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const ctx = await this.assertParticipant(circleId, patientId, actor, client);
      if (!ctx.isCaregiverOwner) {
        throw new AppError(
          'FORBIDDEN',
          'Only a Caregiver Circle Owner can propose a personal care agreement to a Patient',
          403,
        );
      }

      const insertRes = await client.query(
        `INSERT INTO patient_owner_care_agreements (
           circle_id, patient_id, caregiver_owner_id, requested_by, initiator_role,
           status, allow_memory_management, reason
         ) VALUES ($1, $2, $3, $3, 'CAREGIVER', 'PENDING', $4, $5)
         RETURNING *`,
        [
          circleId,
          patientId,
          actor.id,
          Boolean(dto.allowMemoryManagement),
          typeof dto.reason === 'string' && dto.reason.trim() ? dto.reason.trim().slice(0, 500) : null,
        ],
      );

      await client.query('COMMIT');
      const agreement = insertRes.rows[0];

      try {
        const { createInAppNotification } = await import('../notifications/notification.service');
        await createInAppNotification({
          userId: patientId,
          patientId,
          notificationType: 'OWNER_CARE_AGREEMENT_PROPOSED',
          priority: 'HIGH',
          titleKey: 'notifications.ownerAgreementProposedTitle',
          bodyKey: 'notifications.ownerAgreementProposedBody',
          templateParams: {},
          title: 'Care Agreement Request',
          body: 'Your Care Circle coordinator requested permission to serve as your assigned caregiver.',
          payload: {
            circleId,
            patientId,
            agreementId: agreement.id,
            route_hint: 'care_circle',
          },
        }).catch(() => {});
      } catch (_) {}

      try {
        const { io } = await import('../../server');
        io.to(`user:${patientId}`).emit('patient:owner_agreement_created', agreement);
      } catch (_) {}

      return agreement;
    } catch (err: any) {
      await client.query('ROLLBACK');
      if (err?.code === '23505') {
        throw new AppError(
          'PENDING_AGREEMENT_EXISTS',
          'A pending care agreement request already exists for this patient',
          409,
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async respondAgreement(
    circleId: string,
    patientId: string,
    agreementId: string,
    actor: { id: string; role: string },
    decision: 'ACCEPT' | 'DECLINE' | 'CANCEL',
    allowMemoryManagement?: boolean,
  ) {
    if (!isValidUuid(agreementId)) {
      throw new AppError('VALIDATION_ERROR', 'Invalid agreementId UUID format', 422);
    }
    if (!['ACCEPT', 'DECLINE', 'CANCEL'].includes(decision)) {
      throw new AppError('VALIDATION_ERROR', 'Decision must be ACCEPT, DECLINE, or CANCEL', 400);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await this.assertParticipant(circleId, patientId, actor, client);

      const agRes = await client.query(
        `SELECT * FROM patient_owner_care_agreements
         WHERE id = $1 AND circle_id = $2 AND patient_id = $3
         FOR UPDATE`,
        [agreementId, circleId, patientId],
      );
      const ag = agRes.rows[0];
      if (!ag) {
        throw new AppError('NOT_FOUND', 'Care agreement request not found', 404);
      }
      if (ag.status !== 'PENDING') {
        throw new AppError('INVALID_STATE', `Care agreement is already ${ag.status.toLowerCase()}`, 400);
      }

      if (decision === 'CANCEL') {
        if (ag.requested_by !== actor.id) {
          throw new AppError('FORBIDDEN', 'Only the initiator can cancel a pending agreement', 403);
        }
        const cancelRes = await client.query(
          `UPDATE patient_owner_care_agreements
           SET status = 'CANCELLED', responded_by = $2, responded_at = NOW(), updated_at = NOW()
           WHERE id = $1 RETURNING *`,
          [agreementId, actor.id],
        );
        await client.query('COMMIT');
        return { agreement: cancelRes.rows[0], assignment: null };
      }

      // Only the Patient themselves can ACCEPT or DECLINE a Caregiver-Owner agreement
      if (actor.id !== patientId) {
        throw new AppError(
          'PATIENT_CONSENT_REQUIRED',
          'Caregiver Owner care assignments require explicit Patient agreement',
          403,
        );
      }

      const nextStatus = decision === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED';
      const effectiveMemory =
        decision === 'ACCEPT'
          ? (typeof allowMemoryManagement === 'boolean' ? allowMemoryManagement : Boolean(ag.allow_memory_management))
          : false;

      const updatedRes = await client.query(
        `UPDATE patient_owner_care_agreements
         SET status = $2,
             allow_memory_management = $3,
             responded_by = $4,
             responded_at = NOW(),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [agreementId, nextStatus, effectiveMemory, actor.id],
      );

      let assignmentRow: any = null;
      if (decision === 'ACCEPT') {
        // Ensure membership row exists
        await client.query(
          `INSERT INTO care_circle_members (circle_id, user_id, role_in_circle)
           VALUES ($1, $2, 'OWNER')
           ON CONFLICT (circle_id, user_id) DO NOTHING`,
          [circleId, ag.caregiver_owner_id],
        );

        let relRes = await client.query(
          `SELECT id, status FROM caregiver_relationships
           WHERE circle_id = $1 AND caregiver_id = $2 AND status <> 'TERMINATED'
           LIMIT 1`,
          [circleId, ag.caregiver_owner_id],
        );
        if (relRes.rows.length === 0) {
          relRes = await client.query(
            `INSERT INTO caregiver_relationships (circle_id, caregiver_id, status)
             VALUES ($1, $2, 'ACTIVE')
             RETURNING id, status`,
            [circleId, ag.caregiver_owner_id],
          );
        }
        const rel = relRes.rows[0];
        if (rel.status === 'ACTIVE' || rel.status === 'NOTICE_PERIOD') {
          const assignRes = await client.query(
            `INSERT INTO patient_assignments (relationship_id, patient_id, assigned_by, is_active)
             VALUES ($1, $2, $3, TRUE)
             ON CONFLICT (relationship_id, patient_id)
             DO UPDATE SET is_active = TRUE, assigned_by = EXCLUDED.assigned_by, assigned_at = NOW()
             RETURNING *`,
            [rel.id, patientId, patientId],
          );
          assignmentRow = assignRes.rows[0];
        }
      }

      await client.query('COMMIT');

      if (decision === 'ACCEPT') {
        await syncUserSocketRooms(ag.caregiver_owner_id);
        await emitRelationshipAccessChange(
          [ag.caregiver_owner_id],
          {
            type: 'ASSIGNMENT_ADDED',
            patientId,
            circleId,
            caregiverId: ag.caregiver_owner_id,
          },
          circleId,
        );
      }

      return { agreement: updatedRes.rows[0], assignment: assignmentRow };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async revokeAgreement(
    circleId: string,
    patientId: string,
    agreementId: string,
    actor: { id: string; role: string },
  ) {
    if (!isValidUuid(agreementId)) {
      throw new AppError('VALIDATION_ERROR', 'Invalid agreementId UUID format', 422);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await this.assertParticipant(circleId, patientId, actor, client);

      const agRes = await client.query(
        `SELECT * FROM patient_owner_care_agreements
         WHERE id = $1 AND circle_id = $2 AND patient_id = $3
         FOR UPDATE`,
        [agreementId, circleId, patientId],
      );
      const ag = agRes.rows[0];
      if (!ag) {
        throw new AppError('NOT_FOUND', 'Care agreement not found', 404);
      }
      if (ag.status !== 'ACCEPTED') {
        throw new AppError('INVALID_STATE', 'Only ACCEPTED agreements can be revoked', 400);
      }

      const revRes = await client.query(
        `UPDATE patient_owner_care_agreements
         SET status = 'REVOKED', revoked_at = NOW(), allow_memory_management = FALSE, updated_at = NOW()
         WHERE id = $1 RETURNING *`,
        [agreementId],
      );

      await client.query(
        `UPDATE patient_assignments pa
         SET is_active = FALSE
         FROM caregiver_relationships cr
         WHERE pa.relationship_id = cr.id
           AND cr.circle_id = $1
           AND cr.caregiver_id = $2
           AND pa.patient_id = $3`,
        [circleId, ag.caregiver_owner_id, patientId],
      );

      await client.query('COMMIT');

      await syncUserSocketRooms(ag.caregiver_owner_id);
      await emitRelationshipAccessChange(
        [ag.caregiver_owner_id],
        {
          type: 'ASSIGNMENT_REVOKED',
          patientId,
          circleId,
          caregiverId: ag.caregiver_owner_id,
        },
        circleId,
      );

      return { agreement: revRes.rows[0] };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}

export const ownerCareAgreementsService = new OwnerCareAgreementsService();
