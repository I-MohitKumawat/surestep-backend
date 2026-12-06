/**
 * SureStep Backend — modules/routines/routines.router.ts
 *
 * Canonical routine surface only:
 *   - Routine definitions scoped to a Patient.
 *   - Materialized routine occurrences.
 *   - Occurrence sign-off.
 *
 * Legacy routine-template, task-instance, attachment, and adherence endpoints
 * are retired and fail closed with 410 Gone.
 */
import { NextFunction, Request, Response, Router } from 'express';
import multer from 'multer';
import { authenticate } from '../../shared/middleware/authenticate';
import { asyncHandler } from '../../shared/utils/response';
import * as ctrl from './routines.controller';
import { ROUTINE_MEDIA_MAX_BYTES } from '../media/patient-media.service';

import {
  requireRoutineDefinitionCRUDAuthority,
  requireRoutineSignOffAuthority,
  requireOccurrenceSignOffAuthority,
  requireActivePatientAssignment,
} from '../../shared/middleware/careCircleGuards';
import { AppError } from '../../shared/errors/AppError';

const router = Router();
router.use(authenticate);

const deprecatedRoutineHandler = (_req: any, _res: any, next: any) => {
  next(new AppError(
    'ENDPOINT_DEPRECATED',
    'This legacy routine/task endpoint is retired. Use /patients/:patientId/routines and /patients/:patientId/routines/occurrences; sign off with /routines/occurrences/:occurrenceId/sign-off.',
    410,
  ));
};

// ─── Authoritative Patient Care & Routine Routes (TARGET_ARCHITECTURE.md §8.1) ─

const routineImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: ROUTINE_MEDIA_MAX_BYTES,
    files: 1,
  },
}).single('photo');

function handleRoutineImageUploadMiddleware(req: Request, res: Response, next: NextFunction) {
  routineImageUpload(req, res, (err: any) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return next(new AppError('VALIDATION_ERROR', 'Image exceeds the 5 MB size limit', 400));
    }
    return next(new AppError('VALIDATION_ERROR', err?.message || 'Invalid image upload payload', 400));
  });
}

// POST   /patients/:patientId/routines/media — upload private routine step reference image
router.post('/patients/:patientId/routines/media',
  requireRoutineDefinitionCRUDAuthority('patientId'),
  handleRoutineImageUploadMiddleware,
  asyncHandler(ctrl.uploadInstructionMedia),
);

// GET    /patients/:patientId/routines/media/:mediaId — retrieve private routine step image
router.get('/patients/:patientId/routines/media/:mediaId',
  requireActivePatientAssignment('patientId'),
  asyncHandler(ctrl.getInstructionMedia),
);

// POST   /patients/:patientId/routines — create routine definition (care-plan admin only)
router.post('/patients/:patientId/routines',
  requireRoutineDefinitionCRUDAuthority('patientId'),
  asyncHandler(ctrl.createDefinition),
);

// GET    /patients/:patientId/routines — list routine definitions
router.get('/patients/:patientId/routines',
  requireActivePatientAssignment('patientId'),
  asyncHandler(ctrl.getDefinitions),
);

// GET    /patients/:patientId/routines/occurrences — list occurrences for agenda
// Must be declared before /:routineId so the literal "occurrences" segment is
// not captured as a routine definition id.
router.get('/patients/:patientId/routines/occurrences',
  requireActivePatientAssignment('patientId'),
  asyncHandler(ctrl.listOccurrences),
);

// GET    /patients/:patientId/routines/:routineId — get single routine definition
router.get('/patients/:patientId/routines/:routineId',
  requireActivePatientAssignment('patientId'),
  asyncHandler(ctrl.getDefinitionById),
);

// PATCH  /patients/:patientId/routines/:routineId — update routine definition (care-plan admin only)
router.patch('/patients/:patientId/routines/:routineId',
  requireRoutineDefinitionCRUDAuthority('patientId'),
  asyncHandler(ctrl.updateDefinition),
);

// DELETE /patients/:patientId/routines/:routineId — deactivate routine definition (care-plan admin only)
router.delete('/patients/:patientId/routines/:routineId',
  requireRoutineDefinitionCRUDAuthority('patientId'),
  asyncHandler(ctrl.deleteDefinition),
);

// POST   /patients/:patientId/routines/:routineId/occurrences/:occurrenceId/sign-off
router.post('/patients/:patientId/routines/:routineId/occurrences/:occurrenceId/sign-off',
  requireRoutineSignOffAuthority('patientId'),
  asyncHandler(ctrl.signOffOccurrence),
);

// POST   /routines/occurrences/:occurrenceId/sign-off (direct occurrence route — resource-aware guarded)
router.post('/routines/occurrences/:occurrenceId/sign-off',
  requireOccurrenceSignOffAuthority('occurrenceId'),
  asyncHandler(ctrl.signOffOccurrence),
);

// POST   /patients/:patientId/routines/:routineId/occurrences/:occurrenceId/undo
router.post('/patients/:patientId/routines/:routineId/occurrences/:occurrenceId/undo',
  requireRoutineSignOffAuthority('patientId'),
  asyncHandler(ctrl.undoOccurrence),
);

// POST   /routines/occurrences/:occurrenceId/undo
router.post('/routines/occurrences/:occurrenceId/undo',
  requireOccurrenceSignOffAuthority('occurrenceId'),
  asyncHandler(ctrl.undoOccurrence),
);

// GET    /routines/occurrences/:occurrenceId/history
router.get('/routines/occurrences/:occurrenceId/history',
  requireOccurrenceSignOffAuthority('occurrenceId'),
  asyncHandler(ctrl.getOccurrenceHistory),
);

// GET    /patients/:patientId/routines/occurrences/:occurrenceId/history
router.get('/patients/:patientId/routines/occurrences/:occurrenceId/history',
  requireActivePatientAssignment('patientId'),
  asyncHandler(ctrl.getOccurrenceHistory),
);

// ─── Retired routine/task surfaces (410 GONE) ────────────────────────────────
router.all('/routines/patient/:patientId', deprecatedRoutineHandler);
router.all('/routines/templates', deprecatedRoutineHandler);
router.all('/routines/:id', deprecatedRoutineHandler);
router.all('/routines/:id/attachments', deprecatedRoutineHandler);
router.all('/routines/:id/attachments/:attachmentId', deprecatedRoutineHandler);
router.all('/tasks/patient/:patientId', deprecatedRoutineHandler);
router.all('/tasks/patient/:patientId/today', deprecatedRoutineHandler);
router.all('/tasks/patient/:patientId/adherence', deprecatedRoutineHandler);
router.all('/tasks/:id', deprecatedRoutineHandler);
router.all('/tasks/:id/status', deprecatedRoutineHandler);
router.all('/tasks/:id/complete', deprecatedRoutineHandler);
router.all('/tasks/:id/unsure', deprecatedRoutineHandler);

export default router;
