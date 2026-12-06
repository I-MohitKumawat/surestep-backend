"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createDefinition = createDefinition;
exports.updateDefinition = updateDefinition;
exports.getDefinitions = getDefinitions;
exports.getDefinitionById = getDefinitionById;
exports.deleteDefinition = deleteDefinition;
exports.listOccurrences = listOccurrences;
exports.uploadInstructionMedia = uploadInstructionMedia;
exports.getInstructionMedia = getInstructionMedia;
exports.signOffOccurrence = signOffOccurrence;
exports.undoOccurrence = undoOccurrence;
exports.getOccurrenceHistory = getOccurrenceHistory;
const response_1 = require("../../shared/utils/response");
const authoritative_routines_service_1 = require("./authoritative-routines.service");
const AppError_1 = require("../../shared/errors/AppError");
const config_1 = __importDefault(require("../../db/config"));
const patient_media_service_1 = require("../media/patient-media.service");
// ─── Authoritative Routine Handlers ──────────────────────────────────────────
async function createDefinition(req, res) {
    const definition = await authoritative_routines_service_1.authoritativeRoutinesService.createDefinition(req.params.patientId, req.user.id, req.body);
    (0, response_1.created)(res, { routine: definition });
}
async function updateDefinition(req, res) {
    const definition = await authoritative_routines_service_1.authoritativeRoutinesService.updateDefinition(req.params.patientId, req.params.routineId, req.body);
    (0, response_1.ok)(res, { routine: definition });
}
async function getDefinitions(req, res) {
    const includeInactive = req.query.includeInactive === 'true';
    const routines = await authoritative_routines_service_1.authoritativeRoutinesService.getDefinitions(req.params.patientId, !includeInactive);
    (0, response_1.ok)(res, { routines });
}
async function getDefinitionById(req, res) {
    const routine = await authoritative_routines_service_1.authoritativeRoutinesService.getDefinitionById(req.params.patientId, req.params.routineId);
    (0, response_1.ok)(res, { routine });
}
async function deleteDefinition(req, res) {
    const routine = await authoritative_routines_service_1.authoritativeRoutinesService.deleteDefinition(req.params.patientId, req.params.routineId);
    (0, response_1.ok)(res, { message: 'Routine definition deactivated', routine });
}
async function listOccurrences(req, res) {
    const rawDate = req.query.date;
    let validatedDate;
    if (rawDate !== undefined) {
        const strDate = String(rawDate).trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(strDate) || Number.isNaN(Date.parse(`${strDate}T00:00:00Z`))) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'Query parameter date must use YYYY-MM-DD format', 400);
        }
        validatedDate = strDate;
    }
    const occurrences = await authoritative_routines_service_1.authoritativeRoutinesService.listOccurrences(req.params.patientId, validatedDate);
    (0, response_1.ok)(res, { occurrences });
}
async function uploadInstructionMedia(req, res) {
    if (!req.file || !req.file.buffer) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'No photo file provided', 400);
    }
    const stored = await patient_media_service_1.patientMediaService.uploadRoutineInstructionImage(req.params.patientId, req.user.id, req.file.buffer, req.file.mimetype);
    (0, response_1.created)(res, {
        mediaId: stored.mediaId,
        photoUrl: stored.photoUrl,
        mimeType: stored.mimeType,
        sizeBytes: stored.sizeBytes,
        storageBackend: stored.storageBackend,
    });
}
async function getInstructionMedia(req, res) {
    const media = await patient_media_service_1.patientMediaService.getRoutineInstructionImage(req.params.patientId, req.params.mediaId);
    res.setHeader('Content-Type', media.mimeType);
    res.setHeader('Content-Length', String(media.sizeBytes));
    res.setHeader('ETag', `"${media.sha256}"`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).send(media.buffer);
}
async function signOffOccurrence(req, res) {
    let { patientId, routineId, occurrenceId } = req.params;
    // Unscoped route fallback: lookup occurrence to get patientId and routineId
    if (!patientId || !routineId) {
        occurrenceId = occurrenceId || req.params.id;
        const occCheck = await config_1.default.query(`SELECT routine_id, patient_id FROM routine_occurrences WHERE id = $1`, [occurrenceId]);
        if (!occCheck.rows[0]) {
            throw new AppError_1.AppError('NOT_FOUND', 'Routine occurrence not found', 404);
        }
        patientId = occCheck.rows[0].patient_id;
        routineId = occCheck.rows[0].routine_id;
    }
    const clientOpId = typeof req.body?.clientOpId === 'string' && req.body.clientOpId.trim()
        ? req.body.clientOpId.trim().slice(0, 128)
        : undefined;
    const result = await authoritative_routines_service_1.authoritativeRoutinesService.signOffOccurrence(patientId, routineId, occurrenceId, req.user, req.body?.notes, { clientOpId });
    (0, response_1.ok)(res, result);
}
async function undoOccurrence(req, res) {
    let { patientId, routineId, occurrenceId } = req.params;
    if (!patientId || !routineId) {
        occurrenceId = occurrenceId || req.params.id;
        const occCheck = await config_1.default.query(`SELECT routine_id, patient_id FROM routine_occurrences WHERE id = $1`, [occurrenceId]);
        if (!occCheck.rows[0]) {
            throw new AppError_1.AppError('NOT_FOUND', 'Routine occurrence not found', 404);
        }
        patientId = occCheck.rows[0].patient_id;
        routineId = occCheck.rows[0].routine_id;
    }
    const clientOpId = typeof req.body?.clientOpId === 'string' && req.body.clientOpId.trim()
        ? req.body.clientOpId.trim().slice(0, 128)
        : undefined;
    const result = await authoritative_routines_service_1.authoritativeRoutinesService.undoOccurrence(patientId, routineId, occurrenceId, req.user, req.body?.reason ?? req.body?.notes, { clientOpId });
    (0, response_1.ok)(res, result);
}
async function getOccurrenceHistory(req, res) {
    let { patientId, occurrenceId } = req.params;
    if (!patientId) {
        const occCheck = await config_1.default.query(`SELECT patient_id FROM routine_occurrences WHERE id = $1`, [occurrenceId]);
        if (!occCheck.rows[0]) {
            throw new AppError_1.AppError('NOT_FOUND', 'Routine occurrence not found', 404);
        }
        patientId = occCheck.rows[0].patient_id;
    }
    const events = await authoritative_routines_service_1.authoritativeRoutinesService.getOccurrenceHistory(patientId, occurrenceId);
    (0, response_1.ok)(res, { events });
}
//# sourceMappingURL=routines.controller.js.map