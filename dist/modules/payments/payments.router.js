"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const authenticate_1 = require("../../shared/middleware/authenticate");
const response_1 = require("../../shared/utils/response");
const AppError_1 = require("../../shared/errors/AppError");
const router = (0, express_1.Router)();
router.use(authenticate_1.authenticate);
const paymentsDisabled = (0, response_1.asyncHandler)(async (_req, _res) => {
    throw new AppError_1.AppError('FEATURE_DISABLED', 'Payment and subscription features are disabled in this release. Historical records remain preserved.', 503);
});
router.post('/subscriptions', (0, authenticate_1.requireRoles)('FAMILY'), paymentsDisabled);
router.get('/subscriptions/my', (0, authenticate_1.requireRoles)('FAMILY'), paymentsDisabled);
router.post('/caregiver/:caregiverId', (0, authenticate_1.requireRoles)('FAMILY'), paymentsDisabled);
router.patch('/caregiver/payments/:paymentId/complete', (0, authenticate_1.requireRoles)('FAMILY'), paymentsDisabled);
router.get('/caregiver/my-earnings', (0, authenticate_1.requireRoles)('CAREGIVER'), paymentsDisabled);
router.get('/caregivers/discover', (0, response_1.asyncHandler)(async (_req, _res) => {
    throw new AppError_1.AppError('ENDPOINT_DEPRECATED', 'Legacy caregiver discovery endpoint under /payments is disabled. Use /api/v1/care/discovery/caregivers.', 410);
}));
exports.default = router;
//# sourceMappingURL=payments.router.js.map