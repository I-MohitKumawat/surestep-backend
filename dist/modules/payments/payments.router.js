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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const authenticate_1 = require("../../shared/middleware/authenticate");
const response_1 = require("../../shared/utils/response");
const AppError_1 = require("../../shared/errors/AppError");
const config_1 = __importDefault(require("../../db/config"));
const router = (0, express_1.Router)();
router.use(authenticate_1.authenticate);
// ─── Subscriptions ────────────────────────────────────────────────────────────
/** POST /subscriptions — Disabled pending signed payment gateway webhook verification */
router.post('/subscriptions', (0, authenticate_1.requireRoles)('FAMILY'), (0, response_1.asyncHandler)(async (req, res) => {
    if (process.env.ALLOW_DIRECT_PAYMENT_COMPLETION !== 'true') {
        throw new AppError_1.AppError('FEATURE_DISABLED', 'Direct subscription activation is disabled pending signed gateway webhook verification.', 503);
    }
    const { patient_user_id, tier, razorpay_sub_id } = req.body;
    if (!patient_user_id || !tier) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'patient_user_id and tier are required', 422);
    }
    const result = await config_1.default.query(`INSERT INTO subscriptions (family_user_id, patient_user_id, tier, razorpay_sub_id, status)
       VALUES ($1, $2, $3, $4, 'ACTIVE')
       ON CONFLICT (family_user_id, patient_user_id)
         DO UPDATE SET tier = EXCLUDED.tier,
                       razorpay_sub_id = EXCLUDED.razorpay_sub_id,
                       status = 'ACTIVE'
       RETURNING *`, [req.user.id, patient_user_id, tier, razorpay_sub_id ?? null]);
    (0, response_1.created)(res, { subscription: result.rows[0] });
}));
/** GET /subscriptions/my — Family lists their active subscriptions */
router.get('/subscriptions/my', (0, authenticate_1.requireRoles)('FAMILY'), (0, response_1.asyncHandler)(async (req, res) => {
    const result = await config_1.default.query(`SELECT s.*, u.name as patient_name, u.photo_url as patient_photo
       FROM subscriptions s JOIN users u ON u.id = s.patient_user_id
       WHERE s.family_user_id = $1 ORDER BY s.created_at DESC`, [req.user.id]);
    (0, response_1.ok)(res, { subscriptions: result.rows });
}));
// ─── Caregiver Payments ───────────────────────────────────────────────────────
/** POST /caregiver/:caregiverId — Disabled pending signed payment gateway webhook verification */
router.post('/caregiver/:caregiverId', (0, authenticate_1.requireRoles)('FAMILY'), (0, response_1.asyncHandler)(async (req, res) => {
    if (process.env.ALLOW_DIRECT_PAYMENT_COMPLETION !== 'true') {
        throw new AppError_1.AppError('FEATURE_DISABLED', 'Direct caregiver payment initiation is disabled pending signed gateway webhook verification.', 503);
    }
    const { patient_id, amount, razorpay_order_id } = req.body;
    if (!patient_id || !amount) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'patient_id and amount are required', 422);
    }
    // Platform commission: 10%
    const commission = parseFloat((amount * 0.10).toFixed(2));
    const result = await config_1.default.query(`INSERT INTO caregiver_payments
         (from_family_id, to_caregiver_id, patient_id, amount, commission_amount,
          razorpay_order_id, status)
       VALUES ($1,$2,$3,$4,$5,$6,'PENDING') RETURNING *`, [req.user.id, req.params.caregiverId, patient_id, amount, commission, razorpay_order_id ?? null]);
    (0, response_1.created)(res, { payment: result.rows[0] });
}));
/** PATCH /caregiver/payments/:paymentId/complete — Disabled unless direct payment completion is explicitly enabled with owner check */
router.patch('/caregiver/payments/:paymentId/complete', (0, authenticate_1.requireRoles)('FAMILY'), (0, response_1.asyncHandler)(async (req, res) => {
    if (process.env.ALLOW_DIRECT_PAYMENT_COMPLETION !== 'true') {
        throw new AppError_1.AppError('FEATURE_DISABLED', 'Direct caregiver payment completion is disabled pending signed gateway webhook verification.', 503);
    }
    const result = await config_1.default.query(`UPDATE caregiver_payments SET status = 'COMPLETED', paid_at = NOW()
       WHERE id = $1 AND from_family_id = $2 RETURNING *`, [req.params.paymentId, req.user.id]);
    if (!result.rows[0])
        throw new AppError_1.AppError('NOT_FOUND', 'Payment not found', 404);
    (0, response_1.ok)(res, { payment: result.rows[0] });
}));
/** GET /caregiver/my-earnings — Caregiver views their payment history */
router.get('/caregiver/my-earnings', (0, authenticate_1.requireRoles)('CAREGIVER'), (0, response_1.asyncHandler)(async (req, res) => {
    const result = await config_1.default.query(`SELECT cp.*, u.name as family_name, p.name as patient_name
       FROM caregiver_payments cp
       JOIN users u ON u.id = cp.from_family_id
       JOIN users p ON p.id  = cp.patient_id
       WHERE cp.to_caregiver_id = $1 ORDER BY cp.created_at DESC`, [req.user.id]);
    (0, response_1.ok)(res, { payments: result.rows });
}));
// ─── Caregiver Discovery ──────────────────────────────────────────────────────
/**
 * GET /caregivers/discover — Disabled legacy alias (use /api/v1/care/discovery/caregivers)
 */
router.get('/caregivers/discover', (0, response_1.asyncHandler)(async (_req, _res) => {
    throw new AppError_1.AppError('ENDPOINT_DEPRECATED', 'Legacy caregiver discovery endpoint under /payments is disabled. Use /api/v1/care/discovery/caregivers.', 410);
}));
exports.default = router;
//# sourceMappingURL=payments.router.js.map