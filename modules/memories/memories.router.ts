/**
 * SureStep — modules/memories/memories.router.ts
 *
 * Mounts:
 *   - /patients/:patientId/memories/media (private photo/short-video upload, streaming GET w/ Range, orphan delete)
 *   - /patients/:patientId/memories/unread-status & /viewed (per-user view marker)
 *   - /patients/:patientId/memories (CRUD + person filtering + cursor pagination)
 *   - /patients/:patientId/activities (observational engagement logs)
 */

import { NextFunction, Request, Response, Router } from 'express';
import multer from 'multer';
import { authenticate } from '../../shared/middleware/authenticate';
import {
  requireActivePatientAssignment,
  requirePatientActivityOwner,
  requirePatientMemoryManagementAuthority,
} from '../../shared/middleware/careCircleGuards';
import { asyncHandler } from '../../shared/utils/response';
import { AppError } from '../../shared/errors/AppError';
import { MEMORY_VIDEO_MAX_BYTES } from '../media/patient-media.service';
import * as ctrl from './memories.controller';

const router = Router();
router.use(authenticate);

const memoryMediaUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MEMORY_VIDEO_MAX_BYTES,
    files: 1,
  },
}).fields([
  { name: 'file', maxCount: 1 },
  { name: 'media', maxCount: 1 },
  { name: 'photo', maxCount: 1 },
]);

function handleMemoryMediaUploadMiddleware(req: Request, res: Response, next: NextFunction) {
  memoryMediaUpload(req, res, (err: any) => {
    if (!err) {
      const files = req.files as Record<string, Express.Multer.File[]> | undefined;
      req.file = files?.file?.[0] ?? files?.media?.[0] ?? files?.photo?.[0] ?? req.file;
      return next();
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return next(
        new AppError(
          'VALIDATION_ERROR',
          `Memory media exceeds the maximum ${Math.round(MEMORY_VIDEO_MAX_BYTES / (1024 * 1024))} MB limit`,
          400,
        ),
      );
    }
    return next(
      new AppError('VALIDATION_ERROR', err?.message || 'Invalid memory media upload payload', 400),
    );
  });
}

// ─── Private Memory Media (must precede /:memoryId) ───────────────────────────
router.post(
  '/patients/:patientId/memories/media',
  requirePatientMemoryManagementAuthority('patientId'),
  handleMemoryMediaUploadMiddleware,
  asyncHandler(ctrl.uploadMemoryMedia),
);

router.get(
  '/patients/:patientId/memories/media/:mediaId',
  requireActivePatientAssignment('patientId'),
  asyncHandler(ctrl.getMemoryMedia),
);

router.delete(
  '/patients/:patientId/memories/media/:mediaId',
  requirePatientMemoryManagementAuthority('patientId'),
  asyncHandler(ctrl.deleteOrphanedMemoryMedia),
);

// ─── Fresh / Unread Memory Markers (must precede /:memoryId) ─────────────────
router.get(
  '/patients/:patientId/memories/unread-status',
  requireActivePatientAssignment('patientId'),
  asyncHandler(ctrl.getUnreadStatus),
);

router.post(
  '/patients/:patientId/memories/viewed',
  requireActivePatientAssignment('patientId'),
  asyncHandler(ctrl.markViewed),
);

// ─── Memories ────────────────────────────────────────────────────────────────
router.post(
  '/patients/:patientId/memories',
  requirePatientMemoryManagementAuthority('patientId'),
  asyncHandler(ctrl.createMemory),
);

router.get(
  '/patients/:patientId/memories',
  requireActivePatientAssignment('patientId'),
  asyncHandler(ctrl.listMemories),
);

router.get(
  '/patients/:patientId/memories/:memoryId',
  requireActivePatientAssignment('patientId'),
  asyncHandler(ctrl.getMemoryById),
);

router.patch(
  '/patients/:patientId/memories/:memoryId',
  requirePatientMemoryManagementAuthority('patientId'),
  asyncHandler(ctrl.updateMemory),
);

router.delete(
  '/patients/:patientId/memories/:memoryId',
  requirePatientMemoryManagementAuthority('patientId'),
  asyncHandler(ctrl.deleteMemory),
);

// ─── Activities (Voluntary Engagement / Observational Only) ───────────────────
router.post(
  '/patients/:patientId/activities',
  requirePatientActivityOwner('patientId'),
  asyncHandler(ctrl.recordActivity),
);

router.get(
  '/patients/:patientId/activities',
  requireActivePatientAssignment('patientId'),
  asyncHandler(ctrl.listActivities),
);

export default router;
