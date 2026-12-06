import { Router } from 'express';
import { authenticate } from '../../shared/middleware/authenticate';
import { asyncHandler } from '../../shared/utils/response';
import * as ctrl from './marketplace.controller';

const router = Router();

router.use(authenticate);

// Demand side: Patient & Family Care Requirements
router.post('/requirements', asyncHandler(ctrl.createRequirement));
router.get('/requirements/my', asyncHandler(ctrl.listMyRequirements));
router.get('/requirements/:requirementId', asyncHandler(ctrl.getMyRequirement));
router.patch('/requirements/:requirementId', asyncHandler(ctrl.updateRequirement));
router.post('/requirements/:requirementId/publish', asyncHandler(ctrl.publishRequirement));
router.post('/requirements/:requirementId/pause', asyncHandler(ctrl.pauseRequirement));
router.post('/requirements/:requirementId/close', asyncHandler(ctrl.closeRequirement));

// Supply side: Caregiver Opportunities & Bookmarks
router.get('/opportunities', asyncHandler(ctrl.searchOpportunities));
router.get('/opportunities/saved', asyncHandler(ctrl.listSavedOpportunities));
router.get('/opportunities/:requirementId', asyncHandler(ctrl.getOpportunityById));
router.post('/opportunities/:requirementId/save', asyncHandler(ctrl.saveOpportunity));
router.delete('/opportunities/:requirementId/save', asyncHandler(ctrl.removeSavedOpportunity));

// Abuse reporting & publication review safeguard
router.post('/reports', asyncHandler(ctrl.createMarketplaceReport));

export default router;
