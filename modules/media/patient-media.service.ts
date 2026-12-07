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
import crypto from 'node:crypto';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import pool from '../../db/config';
import { AppError } from '../../shared/errors/AppError';

export const ROUTINE_MEDIA_MAX_BYTES = 5 * 1024 * 1024; // 5 MB
export const MEMORY_PHOTO_MAX_BYTES = 10 * 1024 * 1024; // 10 MB
/**
 * Short-video policy for durable private storage (S3 or PostgreSQL BYTEA):
 * up to 15 MB MP4/MOV/WebM short clips (~15-30s mobile compressed video).
 */
export const MEMORY_VIDEO_MAX_BYTES = Number(
  process.env.MEMORY_VIDEO_MAX_BYTES || 15 * 1024 * 1024,
);

export const ALLOWED_ROUTINE_IMAGE_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const ALLOWED_MEMORY_VIDEO_MIMES = [
  'video/mp4',
  'video/quicktime',
  'video/webm',
] as const;

export type AllowedRoutineImageMime = (typeof ALLOWED_ROUTINE_IMAGE_MIMES)[number];
export type AllowedMemoryVideoMime = (typeof ALLOWED_MEMORY_VIDEO_MIMES)[number];
export type AllowedMemoryMediaMime = AllowedRoutineImageMime | AllowedMemoryVideoMime;
export type MediaStorageBackend = 'POSTGRES' | 'S3';
export type PatientMediaScope = 'ROUTINE_INSTRUCTION' | 'MEMORY_PHOTO' | 'MEMORY_VIDEO';

export interface StoredRoutineMediaRecord {
  mediaId: string;
  patientId: string;
  photoUrl: string;
  mimeType: AllowedRoutineImageMime;
  sizeBytes: number;
  sha256: string;
  storageBackend: MediaStorageBackend;
}

export interface RetrievedRoutineMedia {
  mediaId: string;
  patientId: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  buffer: Buffer;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isConfiguredSecret(val: string | undefined): boolean {
  const v = (val ?? '').trim();
  if (!v || v === '...' || v.length < 8) return false;
  const upper = v.toUpperCase();
  return (
    !upper.startsWith('REPL') &&
    !upper.startsWith('YOUR_') &&
    !upper.startsWith('YOUR-') &&
    !upper.includes('PLACEHOLDER')
  );
}

export function isS3StorageConfigured(): boolean {
  if (process.env.MEDIA_STORAGE_PROVIDER?.toLowerCase() === 'postgres') {
    return false;
  }
  return (
    isConfiguredSecret(process.env.AWS_ACCESS_KEY_ID) &&
    isConfiguredSecret(process.env.AWS_SECRET_ACCESS_KEY) &&
    Boolean(process.env.AWS_REGION?.trim()) &&
    Boolean(process.env.AWS_S3_BUCKET?.trim())
  );
}

export function createS3Client(): S3Client {
  const endpoint = process.env.AWS_S3_ENDPOINT?.trim() || undefined;
  return new S3Client({
    region: process.env.AWS_REGION || 'ap-south-1',
    ...(endpoint ? { endpoint } : {}),
    ...(process.env.AWS_S3_FORCE_PATH_STYLE === 'true' ? { forcePathStyle: true } : {}),
  });
}

export function buildRoutineMediaPath(patientId: string, mediaId: string): string {
  return `/patients/${patientId}/routines/media/${mediaId}`;
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

/**
 * Verifies actual magic bytes against image MIME whitelist rather than trusting
 * multipart Content-Type or filename extension alone.
 */
export function detectValidatedImageMime(
  buffer: Buffer,
  declaredMime?: string | null,
): AllowedRoutineImageMime {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'Uploaded image file is empty', 400);
  }
  if (buffer.length > ROUTINE_MEDIA_MAX_BYTES) {
    throw new AppError('VALIDATION_ERROR', 'Image exceeds the 5 MB size limit', 400);
  }

  let detected: AllowedRoutineImageMime | null = null;

  // JPEG: FF D8 FF
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    detected = 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  else if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    detected = 'image/png';
  }
  // WEBP: RIFF....WEBP
  else if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    detected = 'image/webp';
  }

  if (!detected) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Unsupported image format. Only JPEG, PNG, and WebP images are allowed.',
      400,
    );
  }

  if (declaredMime) {
    const normalized = declaredMime.trim().toLowerCase().replace('image/jpg', 'image/jpeg');
    if (
      normalized.startsWith('image/') &&
      !ALLOWED_ROUTINE_IMAGE_MIMES.includes(normalized as AllowedRoutineImageMime)
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Unsupported image MIME type. Use JPEG, PNG, or WebP.',
        400,
      );
    }
  }

  return detected;
}

export function extensionForMime(mime: AllowedMemoryMediaMime): string {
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

export function buildMemoryMediaPath(patientId: string, mediaId: string): string {
  return `/patients/${patientId}/memories/media/${mediaId}`;
}

export function extractMemoryMediaId(rawUrl: string): string | null {
  const match = rawUrl.match(/\/patients\/[0-9a-f-]{36}\/memories\/media\/([0-9a-f-]{36})(?:[?#]|$)/i);
  return match && isValidUuid(match[1]) ? match[1] : null;
}

/**
 * Validates memory photo (JPEG/PNG/WebP <= 10 MB) or short video (MP4/MOV/WebM <= 15 MB)
 * by inspecting binary file signatures rather than trusting headers or filenames.
 */
export function detectValidatedMemoryMediaMime(
  buffer: Buffer,
  expectedType: 'PHOTO' | 'VIDEO',
  declaredMime?: string | null,
): AllowedMemoryMediaMime {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'Uploaded media file is empty', 400);
  }

  if (expectedType === 'PHOTO') {
    if (buffer.length > MEMORY_PHOTO_MAX_BYTES) {
      throw new AppError('VALIDATION_ERROR', 'Memory photo exceeds the 10 MB size limit', 400);
    }
    return detectValidatedImageMime(
      buffer.subarray(0, Math.min(buffer.length, ROUTINE_MEDIA_MAX_BYTES)),
      declaredMime,
    );
  }

  if (buffer.length > MEMORY_VIDEO_MAX_BYTES) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Short video exceeds the ${Math.round(MEMORY_VIDEO_MAX_BYTES / (1024 * 1024))} MB size limit`,
      400,
    );
  }

  let detected: AllowedMemoryVideoMime | null = null;
  // ISO Base Media File Format (MP4 / MOV): size + "ftyp" at offset 4..8
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const majorBrand = buffer.subarray(8, 12).toString('ascii').toLowerCase();
    detected = majorBrand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  } else if (
    // EBML / WebM header: 1A 45 DF A3
    buffer.length >= 4 &&
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  ) {
    detected = 'video/webm';
  }

  if (!detected) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Unsupported video format. Only MP4, MOV, and WebM short videos are allowed.',
      400,
    );
  }

  if (declaredMime) {
    const normalized = declaredMime.trim().toLowerCase().split(';')[0];
    if (normalized.startsWith('image/')) {
      throw new AppError('VALIDATION_ERROR', 'Uploaded file is an image, expected VIDEO.', 400);
    }
    if (
      normalized.startsWith('video/') &&
      !ALLOWED_MEMORY_VIDEO_MIMES.includes(normalized as AllowedMemoryVideoMime)
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Unsupported video MIME type. Use MP4, MOV, or WebM.',
        400,
      );
    }
  }

  return detected;
}

export async function readStreamToBuffer(body: any): Promise<Buffer> {
  if (!body) throw new Error('Empty S3 response body');
  if (typeof body.transformToByteArray === 'function') {
    return Buffer.from(await body.transformToByteArray());
  }
  const chunks: Buffer[] = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export class PatientMediaService {
  async uploadRoutineInstructionImage(
    patientId: string,
    uploadedByUserId: string,
    fileBuffer: Buffer,
    declaredMime?: string | null,
  ): Promise<StoredRoutineMediaRecord> {
    if (!isValidUuid(patientId) || !isValidUuid(uploadedByUserId)) {
      throw new AppError('VALIDATION_ERROR', 'Valid patient and uploader identifiers are required', 400);
    }

    const mimeType = detectValidatedImageMime(fileBuffer, declaredMime);
    const sizeBytes = fileBuffer.length;
    const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');
    const mediaId = crypto.randomUUID();
    const ext = extensionForMime(mimeType);
    const useS3 = isS3StorageConfigured();
    const storageBackend: MediaStorageBackend = useS3 ? 'S3' : 'POSTGRES';
    const storageKey = useS3
      ? `patients/${patientId}/routines/${mediaId}.${ext}`
      : `postgres://patient_media_assets/${mediaId}`;

    if (useS3) {
      const bucket = process.env.AWS_S3_BUCKET!.trim();
      const s3 = createS3Client();
      await s3.send(
        new PutObjectCommand({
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
        }),
      );
    }

    try {
      await pool.query(
        `INSERT INTO patient_media_assets (
           id, patient_id, uploaded_by, scope, storage_backend, storage_key,
           mime_type, size_bytes, sha256, content_bytes
         ) VALUES ($1, $2, $3, 'ROUTINE_INSTRUCTION', $4, $5, $6, $7, $8, $9)`,
        [
          mediaId,
          patientId,
          uploadedByUserId,
          storageBackend,
          storageKey,
          mimeType,
          sizeBytes,
          sha256,
          useS3 ? null : fileBuffer,
        ],
      );
    } catch (err) {
      if (useS3) {
        const bucket = process.env.AWS_S3_BUCKET!.trim();
        await createS3Client()
          .send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }))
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

  async getRoutineInstructionImage(
    patientId: string,
    mediaId: string,
  ): Promise<RetrievedRoutineMedia> {
    if (!isValidUuid(patientId) || !isValidUuid(mediaId)) {
      throw new AppError('NOT_FOUND', 'Routine instruction image not found', 404);
    }

    const res = await pool.query(
      `SELECT id, patient_id, storage_backend, storage_key, mime_type, size_bytes, sha256, content_bytes
       FROM patient_media_assets
       WHERE id = $1
         AND patient_id = $2
         AND scope = 'ROUTINE_INSTRUCTION'
         AND deleted_at IS NULL`,
      [mediaId, patientId],
    );

    const row = res.rows[0];
    if (!row) {
      throw new AppError('NOT_FOUND', 'Routine instruction image not found', 404);
    }

    let buffer: Buffer;
    if (row.storage_backend === 'S3') {
      if (!isS3StorageConfigured()) {
        throw new AppError(
          'SERVICE_UNAVAILABLE',
          'Media object storage is not configured in this environment',
          503,
        );
      }
      const bucket = process.env.AWS_S3_BUCKET!.trim();
      const s3Res = await createS3Client().send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: row.storage_key,
        }),
      );
      buffer = await readStreamToBuffer(s3Res.Body);
    } else {
      if (!row.content_bytes) {
        throw new AppError('NOT_FOUND', 'Routine instruction image content is missing', 404);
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
  async assertMediaOwnedByPatient(
    patientId: string,
    mediaIds: string[],
    client: any = pool,
  ): Promise<void> {
    const unique = Array.from(new Set(mediaIds.filter(Boolean)));
    if (unique.length === 0) return;

    for (const id of unique) {
      if (!isValidUuid(id)) {
        throw new AppError('VALIDATION_ERROR', `Invalid media reference: ${id}`, 400);
      }
    }

    const res = await client.query(
      `SELECT id
       FROM patient_media_assets
       WHERE patient_id = $1
         AND id = ANY($2::uuid[])
         AND deleted_at IS NULL`,
      [patientId, unique],
    );

    const found = new Set(res.rows.map((r: any) => r.id));
    for (const id of unique) {
      if (!found.has(id)) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Referenced instruction image does not exist or is not authorized for this patient.',
          400,
        );
      }
    }
  }

  /**
   * Marks removed/replaced media IDs deleted (and deletes S3 objects) when they
   * are no longer referenced by any active instruction step of this patient.
   */
  async cleanupUnreferencedMedia(
    patientId: string,
    candidateMediaIds: string[],
    client: any = pool,
  ): Promise<void> {
    const unique = Array.from(new Set(candidateMediaIds.filter(isValidUuid)));
    if (unique.length === 0) return;

    const refsRes = await client.query(
      `SELECT instructions
       FROM routine_definitions
       WHERE patient_id = $1 AND instructions IS NOT NULL`,
      [patientId],
    );

    const stillReferenced = new Set<string>();
    for (const row of refsRes.rows) {
      const list = Array.isArray(row.instructions) ? row.instructions : [];
      for (const step of list) {
        if (isValidUuid(step?.mediaId)) {
          stillReferenced.add(step.mediaId);
        }
      }
    }

    const toDelete = unique.filter((id) => !stillReferenced.has(id));
    if (toDelete.length === 0) return;

    const delRes = await client.query(
      `UPDATE patient_media_assets
       SET deleted_at = NOW(), content_bytes = NULL
       WHERE patient_id = $1
         AND id = ANY($2::uuid[])
         AND deleted_at IS NULL
       RETURNING id, storage_backend, storage_key`,
      [patientId, toDelete],
    );

    if (isS3StorageConfigured()) {
      const bucket = process.env.AWS_S3_BUCKET!.trim();
      const s3 = createS3Client();
      for (const row of delRes.rows) {
        if (row.storage_backend === 'S3' && row.storage_key) {
          await s3
            .send(new DeleteObjectCommand({ Bucket: bucket, Key: row.storage_key }))
            .catch(() => undefined);
        }
      }
    }
  }

  // ─── Private Memory Photo & Short-Video Media ──────────────────────────────

  async uploadMemoryMedia(
    patientId: string,
    uploadedByUserId: string,
    mediaType: 'PHOTO' | 'VIDEO',
    fileBuffer: Buffer,
    declaredMime?: string | null,
  ): Promise<{
    mediaId: string;
    patientId: string;
    mediaType: 'PHOTO' | 'VIDEO';
    mediaKey: string;
    mimeType: AllowedMemoryMediaMime;
    sizeBytes: number;
    sha256: string;
    storageBackend: MediaStorageBackend;
  }> {
    if (!isValidUuid(patientId) || !isValidUuid(uploadedByUserId)) {
      throw new AppError('VALIDATION_ERROR', 'Valid patient and uploader identifiers are required', 400);
    }
    if (mediaType !== 'PHOTO' && mediaType !== 'VIDEO') {
      throw new AppError('VALIDATION_ERROR', 'mediaType must be PHOTO or VIDEO', 400);
    }

    const mimeType = detectValidatedMemoryMediaMime(fileBuffer, mediaType, declaredMime);
    const sizeBytes = fileBuffer.length;
    const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');
    const mediaId = crypto.randomUUID();
    const ext = extensionForMime(mimeType);
    const scope: PatientMediaScope = mediaType === 'VIDEO' ? 'MEMORY_VIDEO' : 'MEMORY_PHOTO';
    const useS3 = isS3StorageConfigured();
    const storageBackend: MediaStorageBackend = useS3 ? 'S3' : 'POSTGRES';
    const storageKey = useS3
      ? `patients/${patientId}/memories/${mediaId}.${ext}`
      : `postgres://patient_media_assets/${mediaId}`;

    if (useS3) {
      const bucket = process.env.AWS_S3_BUCKET!.trim();
      const s3 = createS3Client();
      await s3.send(
        new PutObjectCommand({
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
        }),
      );
    }

    try {
      await pool.query(
        `INSERT INTO patient_media_assets (
           id, patient_id, uploaded_by, scope, storage_backend, storage_key,
           mime_type, size_bytes, sha256, content_bytes
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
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
        ],
      );
    } catch (err) {
      if (useS3) {
        const bucket = process.env.AWS_S3_BUCKET!.trim();
        await createS3Client()
          .send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }))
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

  async getMemoryMediaInfo(
    patientId: string,
    mediaId: string,
  ): Promise<{
    mediaId: string;
    patientId: string;
    scope: string;
    storageBackend: string;
    storageKey: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    contentBytes: Buffer | null;
  }> {
    if (!isValidUuid(patientId) || !isValidUuid(mediaId)) {
      throw new AppError('NOT_FOUND', 'Memory media not found', 404);
    }

    const res = await pool.query(
      `SELECT id, patient_id, scope, storage_backend, storage_key, mime_type, size_bytes, sha256, content_bytes
       FROM patient_media_assets
       WHERE id = $1
         AND patient_id = $2
         AND scope IN ('MEMORY_PHOTO', 'MEMORY_VIDEO')
         AND deleted_at IS NULL`,
      [mediaId, patientId],
    );

    const row = res.rows[0];
    if (!row) {
      throw new AppError('NOT_FOUND', 'Memory media not found', 404);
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

  async readMemoryMediaBytes(
    info: Awaited<ReturnType<PatientMediaService['getMemoryMediaInfo']>>,
    range?: { start: number; end: number },
  ): Promise<Buffer> {
    if (info.storageBackend === 'S3') {
      if (!isS3StorageConfigured()) {
        throw new AppError(
          'SERVICE_UNAVAILABLE',
          'Media object storage is not configured in this environment',
          503,
        );
      }
      const bucket = process.env.AWS_S3_BUCKET!.trim();
      const s3Res = await createS3Client().send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: info.storageKey,
          ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
        }),
      );
      return await readStreamToBuffer(s3Res.Body);
    }

    if (!info.contentBytes) {
      throw new AppError('NOT_FOUND', 'Memory media content is missing', 404);
    }
    return range
      ? info.contentBytes.subarray(range.start, range.end + 1)
      : info.contentBytes;
  }

  async getMemoryMedia(
    patientId: string,
    mediaId: string,
    range?: { start: number; end: number },
  ): Promise<RetrievedRoutineMedia & { scope: string; totalSize: number }> {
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

  async assertMemoryMediaOwnedByPatient(
    patientId: string,
    mediaId: string,
    expectedMediaType: 'PHOTO' | 'VIDEO',
    client: any = pool,
  ): Promise<void> {
    if (!isValidUuid(mediaId)) {
      throw new AppError('VALIDATION_ERROR', `Invalid memory media reference: ${mediaId}`, 400);
    }
    const expectedScope: PatientMediaScope =
      expectedMediaType === 'VIDEO' ? 'MEMORY_VIDEO' : 'MEMORY_PHOTO';

    const res = await client.query(
      `SELECT id
       FROM patient_media_assets
       WHERE patient_id = $1
         AND id = $2
         AND scope = $3
         AND deleted_at IS NULL`,
      [patientId, mediaId, expectedScope],
    );
    if (!res.rows[0]) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Referenced memory media does not exist or is not authorized for this patient.',
        400,
      );
    }
  }

  /**
   * Deletes candidate memory media assets only if no memory record in `memories`
   * still references them (either via `media_asset_id` or `media_key`).
   */
  async cleanupUnreferencedMemoryMedia(
    patientId: string,
    candidateMediaIds: string[],
    client: any = pool,
  ): Promise<{ deletedCount: number }> {
    const unique = Array.from(new Set(candidateMediaIds.filter(isValidUuid)));
    if (unique.length === 0) return { deletedCount: 0 };

    const expectedPaths = unique.map((id) => buildMemoryMediaPath(patientId, id));
    const refsRes = await client.query(
      `SELECT media_asset_id, media_key
       FROM memories
       WHERE patient_id = $1
         AND (media_asset_id = ANY($2::uuid[]) OR media_key = ANY($3::text[]))`,
      [patientId, unique, expectedPaths],
    );

    const stillReferenced = new Set<string>();
    for (const row of refsRes.rows) {
      if (isValidUuid(row.media_asset_id)) {
        stillReferenced.add(row.media_asset_id);
      }
      if (typeof row.media_key === 'string') {
        const extracted = extractMemoryMediaId(row.media_key);
        if (extracted) stillReferenced.add(extracted);
      }
    }

    const toDelete = unique.filter((id) => !stillReferenced.has(id));
    if (toDelete.length === 0) return { deletedCount: 0 };

    const delRes = await client.query(
      `UPDATE patient_media_assets
       SET deleted_at = NOW(), content_bytes = NULL
       WHERE patient_id = $1
         AND id = ANY($2::uuid[])
         AND scope IN ('MEMORY_PHOTO', 'MEMORY_VIDEO')
         AND deleted_at IS NULL
       RETURNING id, storage_backend, storage_key`,
      [patientId, toDelete],
    );

    if (isS3StorageConfigured()) {
      const bucket = process.env.AWS_S3_BUCKET!.trim();
      const s3 = createS3Client();
      for (const row of delRes.rows) {
        if (row.storage_backend === 'S3' && row.storage_key) {
          await s3
            .send(new DeleteObjectCommand({ Bucket: bucket, Key: row.storage_key }))
            .catch(() => undefined);
        }
      }
    }

    return { deletedCount: delRes.rowCount ?? 0 };
  }
}

export const patientMediaService = new PatientMediaService();
