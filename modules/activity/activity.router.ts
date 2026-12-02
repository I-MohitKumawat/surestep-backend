import { Router, Request, Response } from 'express';
import { authenticate } from '../../shared/middleware/authenticate';
import { asyncHandler, ok } from '../../shared/utils/response';
import { activityService, type ActivityCategory } from './activity.service';
import { AppError } from '../../shared/errors/AppError';

const router = Router();
router.use(authenticate);

const VALID_CATEGORIES = new Set<ActivityCategory>(['SAFETY', 'ROUTINE', 'CIRCLE', 'RELATIONSHIP']);

/**
 * GET /api/v1/activity
 * Canonical read-only, permission-scoped user-facing Activity feed.
 */
router.get(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const patientId = typeof req.query.patientId === 'string' ? req.query.patientId : undefined;
    const rawCat = typeof req.query.category === 'string' ? req.query.category.toUpperCase() : undefined;
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : undefined;

    if (rawCat && !VALID_CATEGORIES.has(rawCat as ActivityCategory)) {
      throw new AppError('VALIDATION_ERROR', 'Invalid activity category', 400);
    }

    const result = await activityService.getActivityFeed(
      { id: req.user!.id, role: req.user!.role },
      {
        patientId,
        category: rawCat as ActivityCategory | undefined,
        cursor,
        limit,
      },
    );

    ok(res, result);
  }),
);

export default router;
