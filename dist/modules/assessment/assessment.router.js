"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const authenticate_1 = require("../../shared/middleware/authenticate");
const requireRelationship_1 = require("../../shared/middleware/requireRelationship");
const careCircleGuards_1 = require("../../shared/middleware/careCircleGuards");
const response_1 = require("../../shared/utils/response");
const AppError_1 = require("../../shared/errors/AppError");
const config_1 = __importDefault(require("../../db/config"));
const router = (0, express_1.Router)();
router.use(authenticate_1.authenticate);
const deprecatedAssessmentHandler = (_req, _res, next) => {
    next(new AppError_1.AppError('ENDPOINT_DEPRECATED', 'Clinical care assessment endpoints are disabled. Historical records remain preserved in the database.', 410));
};
async function requireAssessmentPatientAccess(req, _res, next) {
    try {
        const { rows } = await config_1.default.query('SELECT patient_id FROM care_assessments WHERE id = $1', [req.params.id]);
        if (!rows[0]) {
            throw new AppError_1.AppError('NOT_FOUND', 'Assessment not found', 404);
        }
        req.params.patientId = rows[0].patient_id;
        next();
    }
    catch (err) {
        next(err);
    }
}
router.post('/patient/:patientId', (0, authenticate_1.requireRoles)('CAREGIVER'), (0, requireRelationship_1.requireRelationship)(), deprecatedAssessmentHandler);
router.get('/patient/:patientId', (0, requireRelationship_1.requireRelationship)(), deprecatedAssessmentHandler);
router.get('/patient/:patientId/history', (0, requireRelationship_1.requireRelationship)(), deprecatedAssessmentHandler);
router.get('/:id', requireAssessmentPatientAccess, (0, careCircleGuards_1.requireActivePatientAssignment)('patientId'), (0, response_1.asyncHandler)(async (_req, _res) => {
    throw new AppError_1.AppError('ENDPOINT_DEPRECATED', 'Clinical care assessment endpoints are disabled. Historical records remain preserved in the database.', 410);
}));
exports.default = router;
//# sourceMappingURL=assessment.router.js.map