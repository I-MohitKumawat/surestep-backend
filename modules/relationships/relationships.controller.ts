import { Request, Response } from 'express';
import { z } from 'zod';
import { ok } from '../../shared/utils/response';
import { AppError } from '../../shared/errors/AppError';
import * as svc from './relationships.service';
import pool from '../../db/config';

const UuidSchema = z.string().uuid();

export async function myPatients(req: Request, res: Response) {
  const patients = await svc.getMyPatients(req.user!.id);
  ok(res, { patients });
}

export async function myCaregivers(req: Request, res: Response) {
  if (req.user!.role === 'FAMILY') {
    const qPatientId = typeof req.query.patientId === 'string' && req.query.patientId.trim()
      ? req.query.patientId.trim()
      : undefined;

    if (qPatientId) {
      if (!UuidSchema.safeParse(qPatientId).success) {
        throw new AppError('VALIDATION_ERROR', 'patientId must be a valid UUID', 422);
      }
      const membership = await pool.query(
        `SELECT pca.patient_id
         FROM patient_circle_associations pca
         JOIN care_circles c ON c.id = pca.circle_id AND c.terminated_at IS NULL
         LEFT JOIN care_circle_members m ON m.circle_id = c.id AND m.user_id = $2
         WHERE pca.patient_id = $1
           AND (c.owner_id = $2 OR m.id IS NOT NULL)
         LIMIT 1`,
        [qPatientId, req.user!.id],
      );
      if (!membership.rows[0]) {
        throw new AppError(
          'UNAUTHORIZED',
          'You are not a member of the Circle associated with this Patient',
          403,
        );
      }
      const caregivers = await svc.getMyCaregivers(qPatientId);
      ok(res, { caregivers });
      return;
    }

    const caregivers = await svc.getMyCircleCaregivers(req.user!.id);
    ok(res, { caregivers });
    return;
  }

  const caregivers = await svc.getMyCaregivers(req.user!.id);
  ok(res, { caregivers });
}

export async function myFamily(req: Request, res: Response) {
  const qPatientId = typeof req.query.patientId === 'string' && req.query.patientId.trim()
    ? req.query.patientId.trim()
    : undefined;

  if (qPatientId && req.user!.role === 'PATIENT' && qPatientId !== req.user!.id) {
    throw new AppError('UNAUTHORIZED', 'Not authorized to view family for another patient', 403);
  }

  if (qPatientId && req.user!.role !== 'PATIENT') {
    const membership = await pool.query(
      `SELECT pca.patient_id
       FROM patient_circle_associations pca
       JOIN care_circles c ON c.id = pca.circle_id AND c.terminated_at IS NULL
       LEFT JOIN care_circle_members m ON m.circle_id = c.id AND m.user_id = $2
       WHERE pca.patient_id = $1
         AND (c.owner_id = $2 OR m.id IS NOT NULL)
       LIMIT 1`,
      [qPatientId, req.user!.id],
    );
    if (!membership.rows[0]) {
      throw new AppError(
        'UNAUTHORIZED',
        'You are not a member of the Circle associated with this Patient',
        403,
      );
    }
  }

  const family = await svc.getMyFamily(req.user!.id, req.user!.role, qPatientId);
  ok(res, { family });
}

export async function searchCaregivers(req: Request, res: Response) {
  const query = typeof req.query.query === 'string' ? req.query.query : '';
  const targetPatientId =
    typeof req.query.targetPatientId === 'string' && req.query.targetPatientId.trim()
      ? req.query.targetPatientId.trim()
      : undefined;
  if (targetPatientId && !UuidSchema.safeParse(targetPatientId).success) {
    throw new AppError('VALIDATION_ERROR', 'targetPatientId must be a valid UUID', 422);
  }
  const caregivers = await svc.searchCaregivers(req.user!.id, query, targetPatientId);
  ok(res, { caregivers });
}
