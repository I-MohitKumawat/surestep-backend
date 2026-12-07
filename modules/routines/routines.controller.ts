/**
 * SureStep Backend — modules/routines/routines.controller.ts
 * HTTP handlers for canonical routine definitions, occurrences, and sign-off.
 */
import { Request, Response } from 'express';
import { ok, created } from '../../shared/utils/response';
import { authoritativeRoutinesService } from './authoritative-routines.service';
import { AppError } from '../../shared/errors/AppError';
import pool from '../../db/config';
import { patientMediaService } from '../media/patient-media.service';

// ─── Authoritative Routine Handlers ──────────────────────────────────────────

export async function createDefinition(req: Request, res: Response) {
  const definition = await authoritativeRoutinesService.createDefinition(
    req.params.patientId,
    req.user!.id,
    req.body,
  );
  created(res, { routine: definition });
}

export async function updateDefinition(req: Request, res: Response) {
  const definition = await authoritativeRoutinesService.updateDefinition(
    req.params.patientId,
    req.params.routineId,
    req.body,
  );
  ok(res, { routine: definition });
}

export async function getDefinitions(req: Request, res: Response) {
  const includeInactive = req.query.includeInactive === 'true';
  const routines = await authoritativeRoutinesService.getDefinitions(
    req.params.patientId,
    !includeInactive,
  );
  ok(res, { routines });
}

export async function getDefinitionById(req: Request, res: Response) {
  const routine = await authoritativeRoutinesService.getDefinitionById(
    req.params.patientId,
    req.params.routineId,
  );
  ok(res, { routine });
}

export async function deleteDefinition(req: Request, res: Response) {
  const routine = await authoritativeRoutinesService.deleteDefinition(
    req.params.patientId,
    req.params.routineId,
  );
  ok(res, { message: 'Routine definition deactivated', routine });
}

export async function listOccurrences(req: Request, res: Response) {
  const rawDate = req.query.date;
  let validatedDate: string | undefined;
  if (rawDate !== undefined) {
    const strDate = String(rawDate).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(strDate) || Number.isNaN(Date.parse(`${strDate}T00:00:00Z`))) {
      throw new AppError('VALIDATION_ERROR', 'Query parameter date must use YYYY-MM-DD format', 400);
    }
    validatedDate = strDate;
  }
  const occurrences = await authoritativeRoutinesService.listOccurrences(
    req.params.patientId,
    validatedDate,
  );
  ok(res, { occurrences });
}

export async function uploadInstructionMedia(req: Request, res: Response) {
  if (!req.file || !req.file.buffer) {
    throw new AppError('VALIDATION_ERROR', 'No photo file provided', 400);
  }
  const stored = await patientMediaService.uploadRoutineInstructionImage(
    req.params.patientId,
    req.user!.id,
    req.file.buffer,
    req.file.mimetype,
  );
  created(res, {
    mediaId: stored.mediaId,
    photoUrl: stored.photoUrl,
    mimeType: stored.mimeType,
    sizeBytes: stored.sizeBytes,
    storageBackend: stored.storageBackend,
  });
}

export async function getInstructionMedia(req: Request, res: Response) {
  const media = await patientMediaService.getRoutineInstructionImage(
    req.params.patientId,
    req.params.mediaId,
  );
  res.setHeader('Content-Type', media.mimeType);
  res.setHeader('Content-Length', String(media.sizeBytes));
  res.setHeader('ETag', `"${media.sha256}"`);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(200).send(media.buffer);
}

export async function signOffOccurrence(req: Request, res: Response) {
  let { patientId, routineId, occurrenceId } = req.params;

  // Unscoped route fallback: lookup occurrence to get patientId and routineId
  if (!patientId || !routineId) {
    occurrenceId = occurrenceId || req.params.id;
    const occCheck = await pool.query(
      `SELECT routine_id, patient_id FROM routine_occurrences WHERE id = $1`,
      [occurrenceId],
    );
    if (!occCheck.rows[0]) {
      throw new AppError('NOT_FOUND', 'Routine occurrence not found', 404);
    }
    patientId = occCheck.rows[0].patient_id;
    routineId = occCheck.rows[0].routine_id;
  }

  const clientOpId =
    typeof req.body?.clientOpId === 'string' && req.body.clientOpId.trim()
      ? req.body.clientOpId.trim().slice(0, 128)
      : undefined;
  const clientCompletedAt =
    typeof req.body?.clientCompletedAt === 'string' && req.body.clientCompletedAt.trim()
      ? req.body.clientCompletedAt.trim().slice(0, 64)
      : undefined;

  const result = await authoritativeRoutinesService.signOffOccurrence(
    patientId,
    routineId,
    occurrenceId,
    req.user!,
    req.body?.notes,
    { clientOpId, clientCompletedAt },
  );
  ok(res, result);
}

export async function undoOccurrence(req: Request, res: Response) {
  let { patientId, routineId, occurrenceId } = req.params;

  if (!patientId || !routineId) {
    occurrenceId = occurrenceId || req.params.id;
    const occCheck = await pool.query(
      `SELECT routine_id, patient_id FROM routine_occurrences WHERE id = $1`,
      [occurrenceId],
    );
    if (!occCheck.rows[0]) {
      throw new AppError('NOT_FOUND', 'Routine occurrence not found', 404);
    }
    patientId = occCheck.rows[0].patient_id;
    routineId = occCheck.rows[0].routine_id;
  }

  const clientOpId =
    typeof req.body?.clientOpId === 'string' && req.body.clientOpId.trim()
      ? req.body.clientOpId.trim().slice(0, 128)
      : undefined;
  const clientOccurredAt =
    typeof req.body?.clientOccurredAt === 'string' && req.body.clientOccurredAt.trim()
      ? req.body.clientOccurredAt.trim().slice(0, 64)
      : undefined;

  const result = await authoritativeRoutinesService.undoOccurrence(
    patientId,
    routineId,
    occurrenceId,
    req.user!,
    req.body?.reason ?? req.body?.notes,
    { clientOpId, clientOccurredAt },
  );
  ok(res, result);
}

export async function getOccurrenceHistory(req: Request, res: Response) {
  let { patientId, occurrenceId } = req.params;
  if (!patientId) {
    const occCheck = await pool.query(
      `SELECT patient_id FROM routine_occurrences WHERE id = $1`,
      [occurrenceId],
    );
    if (!occCheck.rows[0]) {
      throw new AppError('NOT_FOUND', 'Routine occurrence not found', 404);
    }
    patientId = occCheck.rows[0].patient_id;
  }

  const events = await authoritativeRoutinesService.getOccurrenceHistory(patientId, occurrenceId);
  ok(res, { events });
}
