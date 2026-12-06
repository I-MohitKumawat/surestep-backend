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
exports.listMyServices = listMyServices;
exports.getMyService = getMyService;
exports.createService = createService;
exports.updateService = updateService;
exports.publishService = publishService;
exports.archiveService = archiveService;
exports.getMyAvailability = getMyAvailability;
exports.putMyAvailability = putMyAvailability;
exports.createRequirement = createRequirement;
exports.listMyRequirements = listMyRequirements;
exports.getMyRequirement = getMyRequirement;
exports.updateRequirement = updateRequirement;
exports.publishRequirement = publishRequirement;
exports.pauseRequirement = pauseRequirement;
exports.closeRequirement = closeRequirement;
exports.searchOpportunities = searchOpportunities;
exports.listSavedOpportunities = listSavedOpportunities;
exports.getOpportunityById = getOpportunityById;
exports.saveOpportunity = saveOpportunity;
exports.removeSavedOpportunity = removeSavedOpportunity;
exports.createMarketplaceReport = createMarketplaceReport;
const zod_1 = require("zod");
const response_1 = require("../../shared/utils/response");
const AppError_1 = require("../../shared/errors/AppError");
const saSvc = __importStar(require("./servicesAndAvailability.service"));
const reqOppSvc = __importStar(require("./requirementsAndOpportunities.service"));
const UuidSchema = zod_1.z.string().uuid({ message: 'Invalid UUID format' });
function parseUuidParam(raw, label) {
    const res = UuidSchema.safeParse(raw);
    if (!res.success) {
        throw new AppError_1.AppError('VALIDATION_ERROR', `Invalid ${label} UUID format`, 422);
    }
    return res.data;
}
// ─── Caregiver Services (/api/v1/caregiver/services/*) ────────────────────────
async function listMyServices(req, res) {
    const includeArchived = req.query.includeArchived === 'true' || req.query.includeArchived === '1';
    const services = await saSvc.listMyServices(req.user.id, includeArchived);
    (0, response_1.ok)(res, { services });
}
async function getMyService(req, res) {
    const serviceId = parseUuidParam(req.params.serviceId, 'serviceId');
    const service = await saSvc.getMyServiceById(req.user.id, serviceId);
    (0, response_1.ok)(res, { service });
}
async function createService(req, res) {
    const service = await saSvc.createCaregiverService(req.user.id, req.body);
    (0, response_1.created)(res, { service });
}
async function updateService(req, res) {
    const serviceId = parseUuidParam(req.params.serviceId, 'serviceId');
    const service = await saSvc.updateCaregiverService(req.user.id, serviceId, req.body);
    (0, response_1.ok)(res, { service });
}
async function publishService(req, res) {
    const serviceId = parseUuidParam(req.params.serviceId, 'serviceId');
    const service = await saSvc.publishCaregiverService(req.user.id, serviceId, req.body);
    (0, response_1.ok)(res, { service });
}
async function archiveService(req, res) {
    const serviceId = parseUuidParam(req.params.serviceId, 'serviceId');
    const result = await saSvc.archiveCaregiverService(req.user.id, serviceId);
    (0, response_1.ok)(res, result);
}
// ─── Caregiver Availability (/api/v1/caregiver/availability/*) ───────────────
async function getMyAvailability(req, res) {
    const availability = await saSvc.getCaregiverAvailability(req.user.id);
    (0, response_1.ok)(res, { availability });
}
async function putMyAvailability(req, res) {
    const availability = await saSvc.putCaregiverAvailability(req.user.id, req.body);
    (0, response_1.ok)(res, { availability });
}
// ─── Care Requirements (/api/v1/marketplace/requirements/*) ───────────────────
async function createRequirement(req, res) {
    const requirement = await reqOppSvc.createCareRequirement(req.user, req.body);
    (0, response_1.created)(res, { requirement });
}
async function listMyRequirements(req, res) {
    const result = await reqOppSvc.listMyCareRequirements(req.user, req.query);
    (0, response_1.ok)(res, result);
}
async function getMyRequirement(req, res) {
    const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
    const requirement = await reqOppSvc.getMyCareRequirementById(req.user, requirementId);
    (0, response_1.ok)(res, { requirement });
}
async function updateRequirement(req, res) {
    const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
    const requirement = await reqOppSvc.updateCareRequirement(req.user, requirementId, req.body);
    (0, response_1.ok)(res, { requirement });
}
async function publishRequirement(req, res) {
    const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
    const requirement = await reqOppSvc.publishCareRequirement(req.user, requirementId, req.body);
    (0, response_1.ok)(res, { requirement });
}
async function pauseRequirement(req, res) {
    const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
    const requirement = await reqOppSvc.pauseCareRequirement(req.user, requirementId);
    (0, response_1.ok)(res, { requirement });
}
async function closeRequirement(req, res) {
    const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
    const requirement = await reqOppSvc.closeCareRequirement(req.user, requirementId, req.body);
    (0, response_1.ok)(res, { requirement });
}
// ─── Opportunities & Saved Bookmarks (/api/v1/marketplace/opportunities/*) ────
async function searchOpportunities(req, res) {
    const result = await reqOppSvc.searchOpportunities(req.user, req.query);
    (0, response_1.ok)(res, result);
}
async function listSavedOpportunities(req, res) {
    const result = await reqOppSvc.listSavedOpportunities(req.user, req.query);
    (0, response_1.ok)(res, result);
}
async function getOpportunityById(req, res) {
    const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
    const opportunity = await reqOppSvc.getOpportunityById(req.user, requirementId);
    (0, response_1.ok)(res, { opportunity });
}
async function saveOpportunity(req, res) {
    const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
    const result = await reqOppSvc.saveOpportunity(req.user, requirementId);
    (0, response_1.ok)(res, result);
}
async function removeSavedOpportunity(req, res) {
    const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
    const result = await reqOppSvc.removeSavedOpportunity(req.user, requirementId);
    (0, response_1.ok)(res, result);
}
// ─── Marketplace Reporting (/api/v1/marketplace/reports) ──────────────────────
async function createMarketplaceReport(req, res) {
    const result = await reqOppSvc.createMarketplaceReport(req.user, req.body);
    (0, response_1.created)(res, result);
}
//# sourceMappingURL=marketplace.controller.js.map