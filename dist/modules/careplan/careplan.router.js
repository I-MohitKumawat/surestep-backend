"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const authenticate_1 = require("../../shared/middleware/authenticate");
const requireRelationship_1 = require("../../shared/middleware/requireRelationship");
const response_1 = require("../../shared/utils/response");
const AppError_1 = require("../../shared/errors/AppError");
const router = (0, express_1.Router)();
router.use(authenticate_1.authenticate);
router.get('/patient/:patientId', (0, requireRelationship_1.requireRelationship)(), (0, response_1.asyncHandler)(async () => {
    throw new AppError_1.AppError('ENDPOINT_DEPRECATED', 'Clinical care-plan endpoint is disabled. Historical records remain preserved in the database.', 410);
}));
exports.default = router;
//# sourceMappingURL=careplan.router.js.map