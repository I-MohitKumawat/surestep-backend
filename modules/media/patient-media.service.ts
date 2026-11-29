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
export const ALLOWED_ROUTINE_IMAGE_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export type AllowedRoutineImageMime = (typeof ALLOWED_ROUTINE_IMAGE_MIMES)[number];
export type MediaStorageBackend = 'POSTGRES' | 'S3';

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

function createS3Client(): S3Client {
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

function extensionForMime(mime: AllowedRoutineImageMime): string {
  switch (mime) {
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    default:
      return 'jpg';
  }
}

async function readStreamToBuffer(body: any): Promise<Buffer> {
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
}

export const patientMediaService = new PatientMediaService();
