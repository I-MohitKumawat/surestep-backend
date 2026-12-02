"use strict";
/**
 * SureStep — modules/memories/memories.controller.ts
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.uploadMemoryMedia = uploadMemoryMedia;
exports.getMemoryMedia = getMemoryMedia;
exports.deleteOrphanedMemoryMedia = deleteOrphanedMemoryMedia;
exports.getUnreadStatus = getUnreadStatus;
exports.markViewed = markViewed;
exports.createMemory = createMemory;
exports.listMemories = listMemories;
exports.getMemoryById = getMemoryById;
exports.updateMemory = updateMemory;
exports.deleteMemory = deleteMemory;
exports.recordActivity = recordActivity;
exports.listActivities = listActivities;
const authoritative_memories_service_1 = require("./authoritative-memories.service");
const response_1 = require("../../shared/utils/response");
const AppError_1 = require("../../shared/errors/AppError");
const patient_media_service_1 = require("../media/patient-media.service");
async function uploadMemoryMedia(req, res) {
    if (!req.file || !req.file.buffer) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'No media file provided', 400);
    }
    const rawType = String(req.body?.mediaType ?? req.body?.media_type ?? '')
        .trim()
        .toUpperCase();
    let expectedType;
    if (rawType === 'PHOTO' || rawType === 'VIDEO') {
        expectedType = rawType;
    }
    else if (req.file.mimetype?.toLowerCase().startsWith('video/')) {
        expectedType = 'VIDEO';
    }
    else {
        expectedType = 'PHOTO';
    }
    const stored = await patient_media_service_1.patientMediaService.uploadMemoryMedia(req.params.patientId, req.user.id, expectedType, req.file.buffer, req.file.mimetype);
    (0, response_1.created)(res, stored);
}
async function getMemoryMedia(req, res) {
    const info = await patient_media_service_1.patientMediaService.getMemoryMediaInfo(req.params.patientId, req.params.mediaId);
    const totalSize = info.sizeBytes;
    const rangeHeader = req.headers.range;
    res.setHeader('Content-Type', info.mimeType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('ETag', `"${info.sha256}"`);
    if (rangeHeader && totalSize > 0) {
        const match = /^bytes=(\d*)-(\d*)$/i.exec(String(rangeHeader).trim());
        if (!match) {
            res.setHeader('Content-Range', `bytes */${totalSize}`);
            res.status(416).end();
            return;
        }
        let start = match[1] ? parseInt(match[1], 10) : 0;
        let end = match[2] ? parseInt(match[2], 10) : totalSize - 1;
        if (!match[1] && match[2]) {
            // Suffix range: bytes=-500
            const suffixLen = parseInt(match[2], 10);
            start = Math.max(0, totalSize - suffixLen);
            end = totalSize - 1;
        }
        if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= totalSize || end < start) {
            res.setHeader('Content-Range', `bytes */${totalSize}`);
            res.status(416).end();
            return;
        }
        end = Math.min(end, totalSize - 1);
        const chunk = await patient_media_service_1.patientMediaService.readMemoryMediaBytes(info, { start, end });
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
        res.setHeader('Content-Length', String(chunk.length));
        res.status(206).send(chunk);
        return;
    }
    const fullBuffer = await patient_media_service_1.patientMediaService.readMemoryMediaBytes(info);
    res.setHeader('Content-Length', String(fullBuffer.length));
    res.status(200).send(fullBuffer);
}
async function deleteOrphanedMemoryMedia(req, res) {
    const result = await patient_media_service_1.patientMediaService.cleanupUnreferencedMemoryMedia(req.params.patientId, [req.params.mediaId]);
    (0, response_1.ok)(res, { mediaId: req.params.mediaId, deleted: result.deletedCount > 0 });
}
async function getUnreadStatus(req, res) {
    const status = await authoritative_memories_service_1.authoritativeMemoriesService.getUnreadStatus(req.params.patientId, req.user.id);
    (0, response_1.ok)(res, status);
}
async function markViewed(req, res) {
    const result = await authoritative_memories_service_1.authoritativeMemoriesService.markViewed(req.params.patientId, req.user.id);
    (0, response_1.ok)(res, result);
}
async function createMemory(req, res) {
    const { patientId } = req.params;
    const memory = await authoritative_memories_service_1.authoritativeMemoriesService.createMemory(patientId, req.user.id, req.body);
    (0, response_1.created)(res, { memory });
}
async function listMemories(req, res) {
    const { patientId } = req.params;
    const limitRaw = req.query.limit !== undefined ? Number(req.query.limit) : 20;
    if (req.query.limit !== undefined && (!Number.isInteger(limitRaw) || limitRaw < 1)) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'limit must be a positive integer', 400);
    }
    const cursor = req.query.cursor;
    const personId = req.query.personId;
    const result = await authoritative_memories_service_1.authoritativeMemoriesService.getMemories(patientId, limitRaw, cursor, personId);
    (0, response_1.ok)(res, result);
}
async function getMemoryById(req, res) {
    const { patientId, memoryId } = req.params;
    const memory = await authoritative_memories_service_1.authoritativeMemoriesService.getMemoryById(patientId, memoryId);
    (0, response_1.ok)(res, { memory });
}
async function updateMemory(req, res) {
    const { patientId, memoryId } = req.params;
    const memory = await authoritative_memories_service_1.authoritativeMemoriesService.updateMemory(patientId, memoryId, req.body);
    (0, response_1.ok)(res, { memory });
}
async function deleteMemory(req, res) {
    const { patientId, memoryId } = req.params;
    const result = await authoritative_memories_service_1.authoritativeMemoriesService.deleteMemory(patientId, memoryId, req.user.id);
    (0, response_1.ok)(res, result);
}
async function recordActivity(req, res) {
    const { patientId } = req.params;
    const { activity, deduplicated } = await authoritative_memories_service_1.authoritativeMemoriesService.recordActivityAttemptWithStatus(patientId, req.user.id, req.body);
    if (deduplicated) {
        (0, response_1.ok)(res, { activity, deduplicated: true });
        return;
    }
    (0, response_1.created)(res, { activity, deduplicated: false });
}
async function listActivities(req, res) {
    const { patientId } = req.params;
    const limitRaw = req.query.limit !== undefined ? Number(req.query.limit) : 20;
    if (req.query.limit !== undefined && (!Number.isInteger(limitRaw) || limitRaw < 1)) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'limit must be a positive integer', 400);
    }
    const cursor = req.query.cursor;
    const result = await authoritative_memories_service_1.authoritativeMemoriesService.getActivityAttempts(patientId, limitRaw, cursor);
    (0, response_1.ok)(res, result);
}
//# sourceMappingURL=memories.controller.js.map