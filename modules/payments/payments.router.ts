/**
 * Payments Router
 * Handles: family subscriptions (Razorpay), caregiver payments & commission,
 * ratings, and caregiver discovery search.
 *
 * POST   /api/v1/payments/subscriptions                    — FAMILY
 * GET    /api/v1/payments/subscriptions/my                 — FAMILY
 * POST   /api/v1/payments/caregiver/:caregiverId           — FAMILY
 * GET    /api/v1/payments/caregiver/my-earnings            — CAREGIVER
 * GET    /api/v1/payments/caregivers/discover              — All (public profile search)
 */

import { Router, Request, Response } from 'express';
import { authenticate, requireRoles } from '../../shared/middleware/authenticate';
import { asyncHandler } from '../../shared/utils/response';
import { AppError } from '../../shared/errors/AppError';

const router = Router();
router.use(authenticate);

const paymentsDisabled = asyncHandler(async (_req: Request, _res: Response) => {
  throw new AppError(
    'FEATURE_DISABLED',
    'Payment and subscription features are disabled in this release. Historical records remain preserved.',
    503,
  );
});

router.post('/subscriptions', requireRoles('FAMILY'), paymentsDisabled);
router.get('/subscriptions/my', requireRoles('FAMILY'), paymentsDisabled);
router.post('/caregiver/:caregiverId', requireRoles('FAMILY'), paymentsDisabled);
router.patch('/caregiver/payments/:paymentId/complete', requireRoles('FAMILY'), paymentsDisabled);
router.get('/caregiver/my-earnings', requireRoles('CAREGIVER'), paymentsDisabled);

router.get('/caregivers/discover',
  asyncHandler(async (_req: Request, _res: Response) => {
    throw new AppError(
      'ENDPOINT_DEPRECATED',
      'Legacy caregiver discovery endpoint under /payments is disabled. Use /api/v1/care/discovery/caregivers.',
      410,
    );
  }),
);

export default router;
