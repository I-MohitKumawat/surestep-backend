"use strict";
/**
 * SureStep — modules/memories/memories.router.ts
 *
 * Mounts:
 *   - /patients/:patientId/memories/media (private photo/short-video upload, streaming GET w/ Range, orphan delete)
 *   - /patients/:patientId/memories/unread-status & /viewed (per-user view marker)
 *   - /patients/:patientId/memories (CRUD + person filtering + cursor pagination)
 *   - /patients/:patientId/activities (observational engagement logs)
 */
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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const multer_1 = __importDefault(require("multer"));
const authenticate_1 = require("../../shared/middleware/authenticate");
const careCircleGuards_1 = require("../../shared/middleware/careCircleGuards");
const response_1 = require("../../shared/utils/response");
const AppError_1 = require("../../shared/errors/AppError");
const patient_media_service_1 = require("../media/patient-media.service");
const ctrl = __importStar(require("./memories.controller"));
const router = (0, express_1.Router)();
router.use(authenticate_1.authenticate);
const memoryMediaUpload = (0, multer_1.default)({
    storage: multer_1.default.memoryStorage(),
    limits: {
        fileSize: patient_media_service_1.MEMORY_VIDEO_MAX_BYTES,
        files: 1,
    },
}).fields([
    { name: 'file', maxCount: 1 },
    { name: 'media', maxCount: 1 },
    { name: 'photo', maxCount: 1 },
]);
function handleMemoryMediaUploadMiddleware(req, res, next) {
    memoryMediaUpload(req, res, (err) => {
        if (!err) {
            const files = req.files;
            req.file = files?.file?.[0] ?? files?.media?.[0] ?? files?.photo?.[0] ?? req.file;
            return next();
        }
        if (err instanceof multer_1.default.MulterError && err.code === 'LIMIT_FILE_SIZE') {
            return next(new AppError_1.AppError('VALIDATION_ERROR', `Memory media exceeds the maximum ${Math.round(patient_media_service_1.MEMORY_VIDEO_MAX_BYTES / (1024 * 1024))} MB limit`, 400));
        }
        return next(new AppError_1.AppError('VALIDATION_ERROR', err?.message || 'Invalid memory media upload payload', 400));
    });
}
// ─── Private Memory Media (must precede /:memoryId) ───────────────────────────
router.post('/patients/:patientId/memories/media', (0, careCircleGuards_1.requirePatientMemoryManagementAuthority)('patientId'), handleMemoryMediaUploadMiddleware, (0, response_1.asyncHandler)(ctrl.uploadMemoryMedia));
router.get('/patients/:patientId/memories/media/:mediaId', (0, careCircleGuards_1.requireActivePatientAssignment)('patientId'), (0, response_1.asyncHandler)(ctrl.getMemoryMedia));
router.delete('/patients/:patientId/memories/media/:mediaId', (0, careCircleGuards_1.requirePatientMemoryManagementAuthority)('patientId'), (0, response_1.asyncHandler)(ctrl.deleteOrphanedMemoryMedia));
// ─── Fresh / Unread Memory Markers (must precede /:memoryId) ─────────────────
router.get('/patients/:patientId/memories/unread-status', (0, careCircleGuards_1.requireActivePatientAssignment)('patientId'), (0, response_1.asyncHandler)(ctrl.getUnreadStatus));
router.post('/patients/:patientId/memories/viewed', (0, careCircleGuards_1.requireActivePatientAssignment)('patientId'), (0, response_1.asyncHandler)(ctrl.markViewed));
// ─── Memories ────────────────────────────────────────────────────────────────
router.post('/patients/:patientId/memories', (0, careCircleGuards_1.requirePatientMemoryManagementAuthority)('patientId'), (0, response_1.asyncHandler)(ctrl.createMemory));
router.get('/patients/:patientId/memories', (0, careCircleGuards_1.requireActivePatientAssignment)('patientId'), (0, response_1.asyncHandler)(ctrl.listMemories));
router.get('/patients/:patientId/memories/:memoryId', (0, careCircleGuards_1.requireActivePatientAssignment)('patientId'), (0, response_1.asyncHandler)(ctrl.getMemoryById));
router.patch('/patients/:patientId/memories/:memoryId', (0, careCircleGuards_1.requirePatientMemoryManagementAuthority)('patientId'), (0, response_1.asyncHandler)(ctrl.updateMemory));
router.delete('/patients/:patientId/memories/:memoryId', (0, careCircleGuards_1.requirePatientMemoryManagementAuthority)('patientId'), (0, response_1.asyncHandler)(ctrl.deleteMemory));
// ─── Activities (Voluntary Engagement / Observational Only) ───────────────────
router.post('/patients/:patientId/activities', (0, careCircleGuards_1.requirePatientActivityOwner)('patientId'), (0, response_1.asyncHandler)(ctrl.recordActivity));
router.get('/patients/:patientId/activities', (0, careCircleGuards_1.requireActivePatientAssignment)('patientId'), (0, response_1.asyncHandler)(ctrl.listActivities));
exports.default = router;
//# sourceMappingURL=memories.router.js.map