"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const authenticate_1 = require("../../shared/middleware/authenticate");
const response_1 = require("../../shared/utils/response");
const activity_service_1 = require("./activity.service");
const AppError_1 = require("../../shared/errors/AppError");
const router = (0, express_1.Router)();
router.use(authenticate_1.authenticate);
const VALID_CATEGORIES = new Set(['SAFETY', 'ROUTINE', 'CIRCLE', 'RELATIONSHIP']);
/**
 * GET /api/v1/activity
 * Canonical read-only, permission-scoped user-facing Activity feed.
 */
router.get('/', (0, response_1.asyncHandler)(async (req, res) => {
    const patientId = typeof req.query.patientId === 'string' ? req.query.patientId : undefined;
    const rawCat = typeof req.query.category === 'string' ? req.query.category.toUpperCase() : undefined;
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : undefined;
    if (rawCat && !VALID_CATEGORIES.has(rawCat)) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'Invalid activity category', 400);
    }
    const result = await activity_service_1.activityService.getActivityFeed({ id: req.user.id, role: req.user.role }, {
        patientId,
        category: rawCat,
        cursor,
        limit,
    });
    (0, response_1.ok)(res, result);
}));
exports.default = router;
//# sourceMappingURL=activity.router.js.map