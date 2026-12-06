import { Router } from 'express';
import { authenticate, requireRoles } from '../../shared/middleware/authenticate';
import { asyncHandler } from '../../shared/utils/response';
import * as ctrl from './marketplace.controller';

const router = Router();

router.use(authenticate);
router.use(requireRoles('CAREGIVER'));

// Caregiver service listings (Earn)
router.get('/services/me', asyncHandler(ctrl.listMyServices));
router.post('/services', asyncHandler(ctrl.createService));
router.get('/services/:serviceId', asyncHandler(ctrl.getMyService));
router.patch('/services/:serviceId', asyncHandler(ctrl.updateService));
router.post('/services/:serviceId/publish', asyncHandler(ctrl.publishService));
router.delete('/services/:serviceId', asyncHandler(ctrl.archiveService));

// Structured weekly availability (non-booking)
router.get('/availability/me', asyncHandler(ctrl.getMyAvailability));
router.put('/availability/me', asyncHandler(ctrl.putMyAvailability));

export default router;
