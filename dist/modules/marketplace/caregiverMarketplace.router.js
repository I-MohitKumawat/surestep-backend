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
router.use((0, authenticate_1.requireRoles)('CAREGIVER'));
// Caregiver service listings (Earn)
router.get('/services/me', (0, response_1.asyncHandler)(ctrl.listMyServices));
router.post('/services', (0, response_1.asyncHandler)(ctrl.createService));
router.get('/services/:serviceId', (0, response_1.asyncHandler)(ctrl.getMyService));
router.patch('/services/:serviceId', (0, response_1.asyncHandler)(ctrl.updateService));
router.post('/services/:serviceId/publish', (0, response_1.asyncHandler)(ctrl.publishService));
router.delete('/services/:serviceId', (0, response_1.asyncHandler)(ctrl.archiveService));
// Structured weekly availability (non-booking)
router.get('/availability/me', (0, response_1.asyncHandler)(ctrl.getMyAvailability));
router.put('/availability/me', (0, response_1.asyncHandler)(ctrl.putMyAvailability));
exports.default = router;
//# sourceMappingURL=caregiverMarketplace.router.js.map