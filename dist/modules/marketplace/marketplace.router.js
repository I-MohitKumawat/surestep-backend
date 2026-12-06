"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const authenticate_1 = require("../../shared/middleware/authenticate");
const response_1 = require("../../shared/utils/response");
const ctrl = __importStar(require("./marketplace.controller"));
const router = (0, express_1.Router)();
router.use(authenticate_1.authenticate);
// Demand side: Patient & Family Care Requirements
router.post('/requirements', (0, response_1.asyncHandler)(ctrl.createRequirement));
router.get('/requirements/my', (0, response_1.asyncHandler)(ctrl.listMyRequirements));
router.get('/requirements/:requirementId', (0, response_1.asyncHandler)(ctrl.getMyRequirement));
router.patch('/requirements/:requirementId', (0, response_1.asyncHandler)(ctrl.updateRequirement));
router.post('/requirements/:requirementId/publish', (0, response_1.asyncHandler)(ctrl.publishRequirement));
router.post('/requirements/:requirementId/pause', (0, response_1.asyncHandler)(ctrl.pauseRequirement));
router.post('/requirements/:requirementId/close', (0, response_1.asyncHandler)(ctrl.closeRequirement));
// Supply side: Caregiver Opportunities & Bookmarks
router.get('/opportunities', (0, response_1.asyncHandler)(ctrl.searchOpportunities));
router.get('/opportunities/saved', (0, response_1.asyncHandler)(ctrl.listSavedOpportunities));
router.get('/opportunities/:requirementId', (0, response_1.asyncHandler)(ctrl.getOpportunityById));
router.post('/opportunities/:requirementId/save', (0, response_1.asyncHandler)(ctrl.saveOpportunity));
router.delete('/opportunities/:requirementId/save', (0, response_1.asyncHandler)(ctrl.removeSavedOpportunity));
// Abuse reporting & publication review safeguard
router.post('/reports', (0, response_1.asyncHandler)(ctrl.createMarketplaceReport));
exports.default = router;
//# sourceMappingURL=marketplace.router.js.map