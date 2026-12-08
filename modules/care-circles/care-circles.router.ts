/**
 * SureStep — modules/care-circles/care-circles.router.ts
 *
 * Express routes for the Care Circle domain foundation.
 */

import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate } from '../../shared/middleware/authenticate';
import {
  requireCircleMembership,
  requireCircleOwner,
  requireCirclePermission,
} from '../../shared/middleware/careCircleGuards';
import { validateUuidParams } from '../../shared/middleware/validateUuid';
import { careCirclesController } from './care-circles.controller';
import { AppError } from '../../shared/errors/AppError';

const router = Router();

const invitationRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => req.user?.id || 'unauthenticated',
  message: {
    success: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many invitation lookup or redemption attempts. Please try again shortly.',
    },
  },
});

// ─── 1. Circle Lifecycle ──────────────────────────────────────────────────────
router.post(
  '/',
  authenticate,
  careCirclesController.createCircle
);

router.get(
  '/',
  authenticate,
  careCirclesController.listCircles
);

router.get(
  '/my',
  authenticate,
  careCirclesController.getMyCircle
);

router.get(
  '/list',
  authenticate,
  careCirclesController.listCircles
);

// ─── 2. Invitations Lookups & Submissions (before :circleId parameterized routes) ──
router.get(
  '/invitations/:code',
  authenticate,
  invitationRateLimiter,
  careCirclesController.getInvitation
);

router.post(
  '/invitations/:code/join',
  authenticate,
  invitationRateLimiter,
  careCirclesController.submitJoinRequest
);

router.post(
  '/invitations/redeem',
  authenticate,
  invitationRateLimiter,
  careCirclesController.redeemInvitation
);

router.get(
  '/join-requests/my-pending',
  authenticate,
  careCirclesController.getMyPendingJoinRequests
);

// Validate UUID format on all parameterized UUID segments before hitting guards/Postgres
router.param('circleId', validateUuidParams('circleId'));
router.param('memberId', validateUuidParams('memberId'));
router.param('requestId', validateUuidParams('requestId'));
router.param('relationshipId', validateUuidParams('relationshipId'));
router.param('patientId', validateUuidParams('patientId'));
router.param('zoneId', validateUuidParams('zoneId'));
router.param('agreementId', validateUuidParams('agreementId'));

// ─── 3. Specific Circle Operations ────────────────────────────────────────────
router.get(
  '/:circleId',
  authenticate,
  requireCircleMembership('circleId'),
  careCirclesController.getCircle
);

router.patch(
  '/:circleId',
  authenticate,
  requireCircleOwner('circleId'),
  careCirclesController.updateCircleName
);

router.delete(
  '/:circleId',
  authenticate,
  requireCircleOwner('circleId'),
  careCirclesController.terminateCircle
);

router.post(
  '/:circleId/transfer-ownership',
  authenticate,
  requireCircleOwner('circleId'),
  careCirclesController.transferOwnership
);

router.post(
  '/:circleId/leave',
  authenticate,
  careCirclesController.leaveCircle
);

// ─── 4. Members & Patients ────────────────────────────────────────────────────
router.get(
  '/:circleId/members',
  authenticate,
  requireCircleMembership('circleId'),
  careCirclesController.getMembers
);

router.delete(
  '/:circleId/members/:memberId',
  authenticate,
  requireCirclePermission('Manage Member Permissions', 'circleId'),
  careCirclesController.removeMember
);

router.get(
  '/:circleId/patients',
  authenticate,
  requireCircleMembership('circleId'),
  careCirclesController.getPatients
);

// ─── 5. Circle Invitations & Join Requests Management ─────────────────────────
router.post(
  '/:circleId/invitations',
  authenticate,
  requireCirclePermission('Manage Member Permissions', 'circleId'),
  careCirclesController.createInvitation
);

router.get(
  '/:circleId/invitations',
  authenticate,
  requireCirclePermission('Manage Member Permissions', 'circleId'),
  careCirclesController.getActiveInvitation
);

router.post(
  '/:circleId/invitations/revoke',
  authenticate,
  requireCirclePermission('Manage Member Permissions', 'circleId'),
  careCirclesController.revokeActiveInvitation
);

router.get(
  '/:circleId/join-requests',
  authenticate,
  requireCirclePermission('Manage Member Permissions', 'circleId'),
  careCirclesController.listJoinRequests
);

router.post(
  '/:circleId/join-requests/:requestId/review',
  authenticate,
  requireCirclePermission('Manage Member Permissions', 'circleId'),
  careCirclesController.reviewJoinRequest
);

// ─── 6. Canonical Delegated Permissions ───────────────────────────────────────
router.post(
  '/:circleId/members/:memberId/permissions',
  authenticate,
  requireCirclePermission('Manage Member Permissions', 'circleId'),
  careCirclesController.grantPermission
);

router.put(
  '/:circleId/members/:memberId/permissions',
  authenticate,
  requireCirclePermission('Manage Member Permissions', 'circleId'),
  careCirclesController.setMemberPermissions
);

router.patch(
  '/:circleId/members/:memberId/permissions',
  authenticate,
  requireCirclePermission('Manage Member Permissions', 'circleId'),
  careCirclesController.setMemberPermissions
);

router.delete(
  '/:circleId/members/:memberId/permissions/:permissionName',
  authenticate,
  requireCirclePermission('Manage Member Permissions', 'circleId'),
  careCirclesController.revokePermission
);

router.delete(
  '/:circleId/members/:memberId/permissions',
  authenticate,
  requireCirclePermission('Manage Member Permissions', 'circleId'),
  careCirclesController.revokePermission
);

// ─── 7. Caregiver Contractual Relationships ───────────────────────────────────
router.get(
  '/:circleId/caregivers',
  authenticate,
  requireCircleMembership('circleId'),
  careCirclesController.listCaregivers
);

router.post(
  '/:circleId/caregivers',
  authenticate,
  requireCirclePermission('Manage Caregiver Relationships', 'circleId'),
  careCirclesController.establishCaregiverRelationship
);

router.post(
  '/:circleId/caregivers/:relationshipId/suspend',
  authenticate,
  requireCirclePermission('Manage Caregiver Relationships', 'circleId'),
  careCirclesController.suspendCaregiverRelationship
);

router.post(
  '/:circleId/caregivers/:relationshipId/restore',
  authenticate,
  requireCirclePermission('Manage Caregiver Relationships', 'circleId'),
  careCirclesController.restoreCaregiverRelationship
);

router.post(
  '/:circleId/caregivers/:relationshipId/notice',
  authenticate,
  careCirclesController.submitCaregiverNotice
);

router.post(
  '/:circleId/caregivers/:relationshipId/terminate',
  authenticate,
  requireCirclePermission('Manage Caregiver Relationships', 'circleId'),
  careCirclesController.terminateCaregiverRelationship
);

// ─── 8. Patient Assignments ───────────────────────────────────────────────────
router.post(
  '/:circleId/caregivers/:relationshipId/assignments',
  authenticate,
  requireCirclePermission('Manage Caregiver Relationships', 'circleId'),
  careCirclesController.assignCaregiverToPatient
);

router.delete(
  '/:circleId/caregivers/:relationshipId/assignments/:patientId',
  authenticate,
  requireCirclePermission('Manage Caregiver Relationships', 'circleId'),
  careCirclesController.revokeCaregiverAssignment
);

// ─── 9. Safe Zones (Circle Owner only CRUD - TARGET_ARCHITECTURE.md §3.5) ─────
router.post(
  '/:circleId/safe-zones',
  authenticate,
  requireCircleOwner('circleId'),
  careCirclesController.createSafeZone
);

router.get(
  '/:circleId/safe-zones',
  authenticate,
  requireCircleMembership('circleId'),
  careCirclesController.listSafeZones
);

router.patch(
  '/:circleId/safe-zones/:zoneId',
  authenticate,
  requireCircleOwner('circleId'),
  careCirclesController.updateSafeZone
);

router.delete(
  '/:circleId/safe-zones/:zoneId',
  authenticate,
  requireCircleOwner('circleId'),
  careCirclesController.deleteSafeZone
);

router.post(
  '/:circleId/safe-zones/:zoneId/patients/:patientId',
  authenticate,
  requireCircleOwner('circleId'),
  careCirclesController.attachPatientToSafeZone
);

router.delete(
  '/:circleId/safe-zones/:zoneId/patients/:patientId',
  authenticate,
  requireCircleOwner('circleId'),
  careCirclesController.detachPatientFromSafeZone
);

// ─── 10. Safety Alerts (Decoupled Responder & Owner-Only Resolution) ──────────
router.get(
  '/:circleId/alerts',
  authenticate,
  requireCircleMembership('circleId'),
  careCirclesController.listAlerts
);

// Alert actions are top-level resources: POST /alerts/:alertId/respond and
// POST /alerts/:alertId/resolve. Circle-scoped action aliases are retired.
const deprecatedCircleAlertAction = (_req: any, _res: any, next: any) => {
  next(new AppError(
    'ENDPOINT_DEPRECATED',
    'Circle-scoped alert actions are retired. Use POST /api/v1/alerts/:alertId/respond or POST /api/v1/alerts/:alertId/resolve.',
    410,
  ));
};

router.all('/:circleId/alerts/:alertId/respond', deprecatedCircleAlertAction);
router.all('/:circleId/alerts/:alertId/resolve', deprecatedCircleAlertAction);

// ─── 11. Agreed Patient Capability Change Workflow ───────────────────────────
router.get(
  '/:circleId/patients/:patientId/capability-requests',
  authenticate,
  requireCircleMembership('circleId'),
  careCirclesController.listCapabilityRequests
);

router.post(
  '/:circleId/patients/:patientId/capability-requests',
  authenticate,
  requireCircleMembership('circleId'),
  careCirclesController.createCapabilityRequest
);

router.post(
  '/:circleId/patients/:patientId/capability-requests/:requestId/respond',
  authenticate,
  requireCircleMembership('circleId'),
  careCirclesController.respondCapabilityRequest
);

// ─── 12. Patient-Approved Caregiver Owner Care Agreements ─────────────────────
router.get(
  '/:circleId/patients/:patientId/owner-care-agreements',
  authenticate,
  requireCircleMembership('circleId'),
  careCirclesController.listOwnerCareAgreements
);

router.post(
  '/:circleId/patients/:patientId/owner-care-agreements',
  authenticate,
  requireCircleMembership('circleId'),
  careCirclesController.proposeOwnerCareAgreement
);

router.post(
  '/:circleId/patients/:patientId/owner-care-agreements/:agreementId/respond',
  authenticate,
  requireCircleMembership('circleId'),
  careCirclesController.respondOwnerCareAgreement
);

router.post(
  '/:circleId/patients/:patientId/owner-care-agreements/:agreementId/revoke',
  authenticate,
  requireCircleMembership('circleId'),
  careCirclesController.revokeOwnerCareAgreement
);

export default router;

