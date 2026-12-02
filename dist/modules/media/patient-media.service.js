"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.patientMediaService = exports.PatientMediaService = exports.ALLOWED_MEMORY_VIDEO_MIMES = exports.ALLOWED_ROUTINE_IMAGE_MIMES = exports.MEMORY_VIDEO_MAX_BYTES = exports.MEMORY_PHOTO_MAX_BYTES = exports.ROUTINE_MEDIA_MAX_BYTES = void 0;
exports.isS3StorageConfigured = isS3StorageConfigured;
exports.buildRoutineMediaPath = buildRoutineMediaPath;
exports.isValidUuid = isValidUuid;
exports.detectValidatedImageMime = detectValidatedImageMime;
exports.buildMemoryMediaPath = buildMemoryMediaPath;
exports.extractMemoryMediaId = extractMemoryMediaId;
exports.detectValidatedMemoryMediaMime = detectValidatedMemoryMediaMime;
/**
 * SureStep — modules/media/patient-media.service.ts
 *
 * Durable, patient-scoped, private binary media storage for routine instruction
 * reference images.
 *
 * Storage strategy:
 *   - Uses private S3 object storage when valid non-placeholder AWS S3
 *     credentials & bucket are configured (or MinIO/R2 via AWS_S3_ENDPOINT).
 *   - Otherwise persists binary bytes directly in PostgreSQL (`patient_media_assets.content_bytes`
 *     BYTEA), which survives server restarts and Render deployments without relying
 *     on ephemeral local container disk or unauthenticated /uploads URLs.
 */
const node_crypto_1 = __importDefault(require("node:crypto"));
const client_s3_1 = require("@aws-sdk/client-s3");
const config_1 = __importDefault(require("../../db/config"));
const AppError_1 = require("../../shared/errors/AppError");
exports.ROUTINE_MEDIA_MAX_BYTES = 5 * 1024 * 1024; // 5 MB
exports.MEMORY_PHOTO_MAX_BYTES = 10 * 1024 * 1024; // 10 MB
/**
 * Short-video policy for durable private storage (S3 or PostgreSQL BYTEA):
 * up to 15 MB MP4/MOV/WebM short clips (~15-30s mobile compressed video).
 */
exports.MEMORY_VIDEO_MAX_BYTES = Number(process.env.MEMORY_VIDEO_MAX_BYTES || 15 * 1024 * 1024);
exports.ALLOWED_ROUTINE_IMAGE_MIMES = [
    'image/jpeg',
    'image/png',
    'image/webp',
];
exports.ALLOWED_MEMORY_VIDEO_MIMES = [
    'video/mp4',
    'video/quicktime',
    'video/webm',
];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isConfiguredSecret(val) {
    const v = (val ?? '').trim();
    if (!v || v === '...' || v.length < 8)
        return false;
    const upper = v.toUpperCase();
    return (!upper.startsWith('REPL') &&
        !upper.startsWith('YOUR_') &&
        !upper.startsWith('YOUR-') &&
        !upper.includes('PLACEHOLDER'));
}
function isS3StorageConfigured() {
    if (process.env.MEDIA_STORAGE_PROVIDER?.toLowerCase() === 'postgres') {
        return false;
    }
    return (isConfiguredSecret(process.env.AWS_ACCESS_KEY_ID) &&
        isConfiguredSecret(process.env.AWS_SECRET_ACCESS_KEY) &&
        Boolean(process.env.AWS_REGION?.trim()) &&
        Boolean(process.env.AWS_S3_BUCKET?.trim()));
}
function createS3Client() {
    const endpoint = process.env.AWS_S3_ENDPOINT?.trim() || undefined;
    return new client_s3_1.S3Client({
        region: process.env.AWS_REGION || 'ap-south-1',
        ...(endpoint ? { endpoint } : {}),
        ...(process.env.AWS_S3_FORCE_PATH_STYLE === 'true' ? { forcePathStyle: true } : {}),
    });
}
function buildRoutineMediaPath(patientId, mediaId) {
    return `/patients/${patientId}/routines/media/${mediaId}`;
}
function isValidUuid(value) {
    return typeof value === 'string' && UUID_RE.test(value.trim());
}
/**
 * Verifies actual magic bytes against image MIME whitelist rather than trusting
 * multipart Content-Type or filename extension alone.
 */
function detectValidatedImageMime(buffer, declaredMime) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'Uploaded image file is empty', 400);
    }
    if (buffer.length > exports.ROUTINE_MEDIA_MAX_BYTES) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'Image exceeds the 5 MB size limit', 400);
    }
    let detected = null;
    // JPEG: FF D8 FF
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        detected = 'image/jpeg';
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    else if (buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a) {
        detected = 'image/png';
    }
    // WEBP: RIFF....WEBP
    else if (buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
        detected = 'image/webp';
    }
    if (!detected) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'Unsupported image format. Only JPEG, PNG, and WebP images are allowed.', 400);
    }
    if (declaredMime) {
        const normalized = declaredMime.trim().toLowerCase().replace('image/jpg', 'image/jpeg');
        if (normalized.startsWith('image/') &&
            !exports.ALLOWED_ROUTINE_IMAGE_MIMES.includes(normalized)) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'Unsupported image MIME type. Use JPEG, PNG, or WebP.', 400);
        }
    }
    return detected;
}
function extensionForMime(mime) {
    switch (mime) {
        case 'image/png':
            return 'png';
        case 'image/webp':
            return 'webp';
        case 'video/mp4':
            return 'mp4';
        case 'video/quicktime':
            return 'mov';
        case 'video/webm':
            return 'webm';
        default:
            return 'jpg';
    }
}
function buildMemoryMediaPath(patientId, mediaId) {
    return `/patients/${patientId}/memories/media/${mediaId}`;
}
function extractMemoryMediaId(rawUrl) {
    const match = rawUrl.match(/\/patients\/[0-9a-f-]{36}\/memories\/media\/([0-9a-f-]{36})(?:[?#]|$)/i);
    return match && isValidUuid(match[1]) ? match[1] : null;
}
/**
 * Validates memory photo (JPEG/PNG/WebP <= 10 MB) or short video (MP4/MOV/WebM <= 15 MB)
 * by inspecting binary file signatures rather than trusting headers or filenames.
 */
function detectValidatedMemoryMediaMime(buffer, expectedType, declaredMime) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'Uploaded media file is empty', 400);
    }
    if (expectedType === 'PHOTO') {
        if (buffer.length > exports.MEMORY_PHOTO_MAX_BYTES) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'Memory photo exceeds the 10 MB size limit', 400);
        }
        return detectValidatedImageMime(buffer.subarray(0, Math.min(buffer.length, exports.ROUTINE_MEDIA_MAX_BYTES)), declaredMime);
    }
    if (buffer.length > exports.MEMORY_VIDEO_MAX_BYTES) {
        throw new AppError_1.AppError('VALIDATION_ERROR', `Short video exceeds the ${Math.round(exports.MEMORY_VIDEO_MAX_BYTES / (1024 * 1024))} MB size limit`, 400);
    }
    let detected = null;
    // ISO Base Media File Format (MP4 / MOV): size + "ftyp" at offset 4..8
    if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
        const majorBrand = buffer.subarray(8, 12).toString('ascii').toLowerCase();
        detected = majorBrand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
    }
    else if (
    // EBML / WebM header: 1A 45 DF A3
    buffer.length >= 4 &&
        buffer[0] === 0x1a &&
        buffer[1] === 0x45 &&
        buffer[2] === 0xdf &&
        buffer[3] === 0xa3) {
        detected = 'video/webm';
    }
    if (!detected) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'Unsupported video format. Only MP4, MOV, and WebM short videos are allowed.', 400);
    }
    if (declaredMime) {
        const normalized = declaredMime.trim().toLowerCase().split(';')[0];
        if (normalized.startsWith('image/')) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'Uploaded file is an image, expected VIDEO.', 400);
        }
        if (normalized.startsWith('video/') &&
            !exports.ALLOWED_MEMORY_VIDEO_MIMES.includes(normalized)) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'Unsupported video MIME type. Use MP4, MOV, or WebM.', 400);
        }
    }
    return detected;
}
async function readStreamToBuffer(body) {
    if (!body)
        throw new Error('Empty S3 response body');
    if (typeof body.transformToByteArray === 'function') {
        return Buffer.from(await body.transformToByteArray());
    }
    const chunks = [];
    for await (const chunk of body) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
}
class PatientMediaService {
    async uploadRoutineInstructionImage(patientId, uploadedByUserId, fileBuffer, declaredMime) {
        if (!isValidUuid(patientId) || !isValidUuid(uploadedByUserId)) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'Valid patient and uploader identifiers are required', 400);
        }
        const mimeType = detectValidatedImageMime(fileBuffer, declaredMime);
        const sizeBytes = fileBuffer.length;
        const sha256 = node_crypto_1.default.createHash('sha256').update(fileBuffer).digest('hex');
        const mediaId = node_crypto_1.default.randomUUID();
        const ext = extensionForMime(mimeType);
        const useS3 = isS3StorageConfigured();
        const storageBackend = useS3 ? 'S3' : 'POSTGRES';
        const storageKey = useS3
            ? `patients/${patientId}/routines/${mediaId}.${ext}`
            : `postgres://patient_media_assets/${mediaId}`;
        if (useS3) {
            const bucket = process.env.AWS_S3_BUCKET.trim();
            const s3 = createS3Client();
            await s3.send(new client_s3_1.PutObjectCommand({
                Bucket: bucket,
                Key: storageKey,
                Body: fileBuffer,
                ContentType: mimeType,
                ServerSideEncryption: process.env.AWS_S3_ENDPOINT ? undefined : 'AES256',
                Metadata: {
                    patientId,
                    uploadedBy: uploadedByUserId,
                    scope: 'ROUTINE_INSTRUCTION',
                },
            }));
        }
        try {
            await config_1.default.query(`INSERT INTO patient_media_assets (
           id, patient_id, uploaded_by, scope, storage_backend, storage_key,
           mime_type, size_bytes, sha256, content_bytes
         ) VALUES ($1, $2, $3, 'ROUTINE_INSTRUCTION', $4, $5, $6, $7, $8, $9)`, [
                mediaId,
                patientId,
                uploadedByUserId,
                storageBackend,
                storageKey,
                mimeType,
                sizeBytes,
                sha256,
                useS3 ? null : fileBuffer,
            ]);
        }
        catch (err) {
            if (useS3) {
                const bucket = process.env.AWS_S3_BUCKET.trim();
                await createS3Client()
                    .send(new client_s3_1.DeleteObjectCommand({ Bucket: bucket, Key: storageKey }))
                    .catch(() => undefined);
            }
            throw err;
        }
        return {
            mediaId,
            patientId,
            photoUrl: buildRoutineMediaPath(patientId, mediaId),
            mimeType,
            sizeBytes,
            sha256,
            storageBackend,
        };
    }
    async getRoutineInstructionImage(patientId, mediaId) {
        if (!isValidUuid(patientId) || !isValidUuid(mediaId)) {
            throw new AppError_1.AppError('NOT_FOUND', 'Routine instruction image not found', 404);
        }
        const res = await config_1.default.query(`SELECT id, patient_id, storage_backend, storage_key, mime_type, size_bytes, sha256, content_bytes
       FROM patient_media_assets
       WHERE id = $1
         AND patient_id = $2
         AND scope = 'ROUTINE_INSTRUCTION'
         AND deleted_at IS NULL`, [mediaId, patientId]);
        const row = res.rows[0];
        if (!row) {
            throw new AppError_1.AppError('NOT_FOUND', 'Routine instruction image not found', 404);
        }
        let buffer;
        if (row.storage_backend === 'S3') {
            if (!isS3StorageConfigured()) {
                throw new AppError_1.AppError('SERVICE_UNAVAILABLE', 'Media object storage is not configured in this environment', 503);
            }
            const bucket = process.env.AWS_S3_BUCKET.trim();
            const s3Res = await createS3Client().send(new client_s3_1.GetObjectCommand({
                Bucket: bucket,
                Key: row.storage_key,
            }));
            buffer = await readStreamToBuffer(s3Res.Body);
        }
        else {
            if (!row.content_bytes) {
                throw new AppError_1.AppError('NOT_FOUND', 'Routine instruction image content is missing', 404);
            }
            buffer = Buffer.isBuffer(row.content_bytes)
                ? row.content_bytes
                : Buffer.from(row.content_bytes);
        }
        return {
            mediaId: row.id,
            patientId: row.patient_id,
            mimeType: row.mime_type,
            sizeBytes: row.size_bytes,
            sha256: row.sha256,
            buffer,
        };
    }
    /**
     * Verifies every referenced `mediaId` belongs to `patientId` and is active.
     */
    async assertMediaOwnedByPatient(patientId, mediaIds, client = config_1.default) {
        const unique = Array.from(new Set(mediaIds.filter(Boolean)));
        if (unique.length === 0)
            return;
        for (const id of unique) {
            if (!isValidUuid(id)) {
                throw new AppError_1.AppError('VALIDATION_ERROR', `Invalid media reference: ${id}`, 400);
            }
        }
        const res = await client.query(`SELECT id
       FROM patient_media_assets
       WHERE patient_id = $1
         AND id = ANY($2::uuid[])
         AND deleted_at IS NULL`, [patientId, unique]);
        const found = new Set(res.rows.map((r) => r.id));
        for (const id of unique) {
            if (!found.has(id)) {
                throw new AppError_1.AppError('VALIDATION_ERROR', 'Referenced instruction image does not exist or is not authorized for this patient.', 400);
            }
        }
    }
    /**
     * Marks removed/replaced media IDs deleted (and deletes S3 objects) when they
     * are no longer referenced by any active instruction step of this patient.
     */
    async cleanupUnreferencedMedia(patientId, candidateMediaIds, client = config_1.default) {
        const unique = Array.from(new Set(candidateMediaIds.filter(isValidUuid)));
        if (unique.length === 0)
            return;
        const refsRes = await client.query(`SELECT instructions
       FROM routine_definitions
       WHERE patient_id = $1 AND instructions IS NOT NULL`, [patientId]);
        const stillReferenced = new Set();
        for (const row of refsRes.rows) {
            const list = Array.isArray(row.instructions) ? row.instructions : [];
            for (const step of list) {
                if (isValidUuid(step?.mediaId)) {
                    stillReferenced.add(step.mediaId);
                }
            }
        }
        const toDelete = unique.filter((id) => !stillReferenced.has(id));
        if (toDelete.length === 0)
            return;
        const delRes = await client.query(`UPDATE patient_media_assets
       SET deleted_at = NOW(), content_bytes = NULL
       WHERE patient_id = $1
         AND id = ANY($2::uuid[])
         AND deleted_at IS NULL
       RETURNING id, storage_backend, storage_key`, [patientId, toDelete]);
        if (isS3StorageConfigured()) {
            const bucket = process.env.AWS_S3_BUCKET.trim();
            const s3 = createS3Client();
            for (const row of delRes.rows) {
                if (row.storage_backend === 'S3' && row.storage_key) {
                    await s3
                        .send(new client_s3_1.DeleteObjectCommand({ Bucket: bucket, Key: row.storage_key }))
                        .catch(() => undefined);
                }
            }
        }
    }
    // ─── Private Memory Photo & Short-Video Media ──────────────────────────────
    async uploadMemoryMedia(patientId, uploadedByUserId, mediaType, fileBuffer, declaredMime) {
        if (!isValidUuid(patientId) || !isValidUuid(uploadedByUserId)) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'Valid patient and uploader identifiers are required', 400);
        }
        if (mediaType !== 'PHOTO' && mediaType !== 'VIDEO') {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'mediaType must be PHOTO or VIDEO', 400);
        }
        const mimeType = detectValidatedMemoryMediaMime(fileBuffer, mediaType, declaredMime);
        const sizeBytes = fileBuffer.length;
        const sha256 = node_crypto_1.default.createHash('sha256').update(fileBuffer).digest('hex');
        const mediaId = node_crypto_1.default.randomUUID();
        const ext = extensionForMime(mimeType);
        const scope = mediaType === 'VIDEO' ? 'MEMORY_VIDEO' : 'MEMORY_PHOTO';
        const useS3 = isS3StorageConfigured();
        const storageBackend = useS3 ? 'S3' : 'POSTGRES';
        const storageKey = useS3
            ? `patients/${patientId}/memories/${mediaId}.${ext}`
            : `postgres://patient_media_assets/${mediaId}`;
        if (useS3) {
            const bucket = process.env.AWS_S3_BUCKET.trim();
            const s3 = createS3Client();
            await s3.send(new client_s3_1.PutObjectCommand({
                Bucket: bucket,
                Key: storageKey,
                Body: fileBuffer,
                ContentType: mimeType,
                ServerSideEncryption: process.env.AWS_S3_ENDPOINT ? undefined : 'AES256',
                Metadata: {
                    patientId,
                    uploadedBy: uploadedByUserId,
                    scope,
                },
            }));
        }
        try {
            await config_1.default.query(`INSERT INTO patient_media_assets (
           id, patient_id, uploaded_by, scope, storage_backend, storage_key,
           mime_type, size_bytes, sha256, content_bytes
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [
                mediaId,
                patientId,
                uploadedByUserId,
                scope,
                storageBackend,
                storageKey,
                mimeType,
                sizeBytes,
                sha256,
                useS3 ? null : fileBuffer,
            ]);
        }
        catch (err) {
            if (useS3) {
                const bucket = process.env.AWS_S3_BUCKET.trim();
                await createS3Client()
                    .send(new client_s3_1.DeleteObjectCommand({ Bucket: bucket, Key: storageKey }))
                    .catch(() => undefined);
            }
            throw err;
        }
        return {
            mediaId,
            patientId,
            mediaType,
            mediaKey: buildMemoryMediaPath(patientId, mediaId),
            mimeType,
            sizeBytes,
            sha256,
            storageBackend,
        };
    }
    async getMemoryMediaInfo(patientId, mediaId) {
        if (!isValidUuid(patientId) || !isValidUuid(mediaId)) {
            throw new AppError_1.AppError('NOT_FOUND', 'Memory media not found', 404);
        }
        const res = await config_1.default.query(`SELECT id, patient_id, scope, storage_backend, storage_key, mime_type, size_bytes, sha256, content_bytes
       FROM patient_media_assets
       WHERE id = $1
         AND patient_id = $2
         AND scope IN ('MEMORY_PHOTO', 'MEMORY_VIDEO')
         AND deleted_at IS NULL`, [mediaId, patientId]);
        const row = res.rows[0];
        if (!row) {
            throw new AppError_1.AppError('NOT_FOUND', 'Memory media not found', 404);
        }
        const contentBytes = row.content_bytes
            ? Buffer.isBuffer(row.content_bytes)
                ? row.content_bytes
                : Buffer.from(row.content_bytes)
            : null;
        return {
            mediaId: row.id,
            patientId: row.patient_id,
            scope: row.scope,
            storageBackend: row.storage_backend,
            storageKey: row.storage_key,
            mimeType: row.mime_type,
            sizeBytes: Number(row.size_bytes ?? contentBytes?.length ?? 0),
            sha256: row.sha256,
            contentBytes,
        };
    }
    async readMemoryMediaBytes(info, range) {
        if (info.storageBackend === 'S3') {
            if (!isS3StorageConfigured()) {
                throw new AppError_1.AppError('SERVICE_UNAVAILABLE', 'Media object storage is not configured in this environment', 503);
            }
            const bucket = process.env.AWS_S3_BUCKET.trim();
            const s3Res = await createS3Client().send(new client_s3_1.GetObjectCommand({
                Bucket: bucket,
                Key: info.storageKey,
                ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
            }));
            return await readStreamToBuffer(s3Res.Body);
        }
        if (!info.contentBytes) {
            throw new AppError_1.AppError('NOT_FOUND', 'Memory media content is missing', 404);
        }
        return range
            ? info.contentBytes.subarray(range.start, range.end + 1)
            : info.contentBytes;
    }
    async getMemoryMedia(patientId, mediaId, range) {
        const info = await this.getMemoryMediaInfo(patientId, mediaId);
        const buffer = await this.readMemoryMediaBytes(info, range);
        return {
            mediaId: info.mediaId,
            patientId: info.patientId,
            scope: info.scope,
            mimeType: info.mimeType,
            sizeBytes: buffer.length,
            totalSize: info.sizeBytes > 0 ? info.sizeBytes : buffer.length,
            sha256: info.sha256,
            buffer,
        };
    }
    async assertMemoryMediaOwnedByPatient(patientId, mediaId, expectedMediaType, client = config_1.default) {
        if (!isValidUuid(mediaId)) {
            throw new AppError_1.AppError('VALIDATION_ERROR', `Invalid memory media reference: ${mediaId}`, 400);
        }
        const expectedScope = expectedMediaType === 'VIDEO' ? 'MEMORY_VIDEO' : 'MEMORY_PHOTO';
        const res = await client.query(`SELECT id
       FROM patient_media_assets
       WHERE patient_id = $1
         AND id = $2
         AND scope = $3
         AND deleted_at IS NULL`, [patientId, mediaId, expectedScope]);
        if (!res.rows[0]) {
            throw new AppError_1.AppError('VALIDATION_ERROR', 'Referenced memory media does not exist or is not authorized for this patient.', 400);
        }
    }
    /**
     * Deletes candidate memory media assets only if no memory record in `memories`
     * still references them (either via `media_asset_id` or `media_key`).
     */
    async cleanupUnreferencedMemoryMedia(patientId, candidateMediaIds, client = config_1.default) {
        const unique = Array.from(new Set(candidateMediaIds.filter(isValidUuid)));
        if (unique.length === 0)
            return { deletedCount: 0 };
        const expectedPaths = unique.map((id) => buildMemoryMediaPath(patientId, id));
        const refsRes = await client.query(`SELECT media_asset_id, media_key
       FROM memories
       WHERE patient_id = $1
         AND (media_asset_id = ANY($2::uuid[]) OR media_key = ANY($3::text[]))`, [patientId, unique, expectedPaths]);
        const stillReferenced = new Set();
        for (const row of refsRes.rows) {
            if (isValidUuid(row.media_asset_id)) {
                stillReferenced.add(row.media_asset_id);
            }
            if (typeof row.media_key === 'string') {
                const extracted = extractMemoryMediaId(row.media_key);
                if (extracted)
                    stillReferenced.add(extracted);
            }
        }
        const toDelete = unique.filter((id) => !stillReferenced.has(id));
        if (toDelete.length === 0)
            return { deletedCount: 0 };
        const delRes = await client.query(`UPDATE patient_media_assets
       SET deleted_at = NOW(), content_bytes = NULL
       WHERE patient_id = $1
         AND id = ANY($2::uuid[])
         AND scope IN ('MEMORY_PHOTO', 'MEMORY_VIDEO')
         AND deleted_at IS NULL
       RETURNING id, storage_backend, storage_key`, [patientId, toDelete]);
        if (isS3StorageConfigured()) {
            const bucket = process.env.AWS_S3_BUCKET.trim();
            const s3 = createS3Client();
            for (const row of delRes.rows) {
                if (row.storage_backend === 'S3' && row.storage_key) {
                    await s3
                        .send(new client_s3_1.DeleteObjectCommand({ Bucket: bucket, Key: row.storage_key }))
                        .catch(() => undefined);
                }
            }
        }
        return { deletedCount: delRes.rowCount ?? 0 };
    }
}
exports.PatientMediaService = PatientMediaService;
exports.patientMediaService = new PatientMediaService();
//# sourceMappingURL=patient-media.service.js.map