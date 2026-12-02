"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const authenticate_1 = require("../../shared/middleware/authenticate");
const requireRelationship_1 = require("../../shared/middleware/requireRelationship");
const response_1 = require("../../shared/utils/response");
const AppError_1 = require("../../shared/errors/AppError");
const router = (0, express_1.Router)();
router.use(authenticate_1.authenticate);
const deprecatedCognitionHandler = (0, response_1.asyncHandler)(async (_req, _res) => {
    throw new AppError_1.AppError('ENDPOINT_DEPRECATED', 'Legacy clinical cognition endpoints are disabled. Use /api/v1/patients/:patientId/activities for non-clinical activities; historical records remain preserved.', 410);
});
router.post('/sessions', (0, authenticate_1.requireRoles)('PATIENT'), deprecatedCognitionHandler);
router.get('/sessions/patient/:patientId', (0, authenticate_1.requireRoles)('CAREGIVER'), (0, requireRelationship_1.requireRelationship)('patientId', ['CAREGIVER']), deprecatedCognitionHandler);
router.get('/assessments/patient/:patientId', (0, requireRelationship_1.requireRelationship)('patientId', ['CAREGIVER', 'GUARDIAN']), deprecatedCognitionHandler);
exports.default = router;
//# sourceMappingURL=cognition.router.js.map