import crypto from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import pool from '../../db/config';
import { AppError } from '../../shared/errors/AppError';
import {
  createS3Client,
  detectValidatedMemoryMediaMime,
  extensionForMime,
  isS3StorageConfigured,
  isValidUuid,
  MEMORY_PHOTO_MAX_BYTES,
  readStreamToBuffer,
  type MediaStorageBackend,
} from './patient-media.service';

export interface StoredProfilePhotoRecord {
  photoId: string;
  userId: string;
  photoUrl: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  storageBackend: MediaStorageBackend;
}

export interface RetrievedProfilePhoto {
  photoId: string;
  userId: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  buffer: Buffer;
}

export function buildProfilePhotoPath(photoId: string): string {
  return `/media/profile-photos/${photoId}`;
}

async function ensureProfilePhotoTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_profile_photos (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      storage_backend VARCHAR(16) NOT NULL CHECK (storage_backend IN ('POSTGRES', 'S3')),
      storage_key TEXT NOT NULL,
      mime_type VARCHAR(64) NOT NULL,
      size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
      sha256 VARCHAR(64) NOT NULL,
      content_bytes BYTEA NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at TIMESTAMPTZ NULL
    )
  `);
}

export async function canRequesterViewUserPhoto(
  requesterId: string,
  ownerUserId: string,
): Promise<boolean> {
  if (requesterId === ownerUserId) return true;

  const authRes = await pool.query(
    `SELECT
       EXISTS(
         SELECT 1
         FROM users u_req
         JOIN users u_own ON u_own.id = $2
         JOIN care_circles c ON c.terminated_at IS NULL
         LEFT JOIN care_circle_members m_req
           ON m_req.circle_id = c.id AND m_req.user_id = $1 AND m_req.role_in_circle <> 'CAREGIVER'
         LEFT JOIN care_circle_members m_own
           ON m_own.circle_id = c.id AND m_own.user_id = $2 AND m_own.role_in_circle <> 'CAREGIVER'
         LEFT JOIN patient_circle_associations p_req ON p_req.circle_id = c.id AND p_req.patient_id = $1
         LEFT JOIN patient_circle_associations p_own ON p_own.circle_id = c.id AND p_own.patient_id = $2
         LEFT JOIN caregiver_relationships cr_req
           ON cr_req.circle_id = c.id AND cr_req.caregiver_id = $1 AND cr_req.status IN ('ACTIVE', 'NOTICE_PERIOD')
         LEFT JOIN caregiver_relationships cr_own
           ON cr_own.circle_id = c.id AND cr_own.caregiver_id = $2 AND cr_own.status IN ('ACTIVE', 'NOTICE_PERIOD')
         WHERE u_req.id = $1
           AND NOT (u_req.role = 'PATIENT' AND u_own.role = 'PATIENT')
           AND (
             (u_req.role <> 'CAREGIVER' AND (c.owner_id = $1 OR m_req.id IS NOT NULL OR p_req.id IS NOT NULL))
             OR (
               u_req.role = 'CAREGIVER'
               AND u_own.role <> 'PATIENT'
               AND (c.owner_id = $1 OR m_req.id IS NOT NULL)
             )
             OR (
               u_req.role = 'CAREGIVER'
               AND cr_req.id IS NOT NULL
               AND EXISTS (
                 SELECT 1 FROM patient_assignments pa_r
                 WHERE pa_r.relationship_id = cr_req.id AND pa_r.is_active = TRUE
               )
             )
           )
           AND (
             (u_own.role <> 'CAREGIVER' AND (c.owner_id = $2 OR m_own.id IS NOT NULL OR p_own.id IS NOT NULL))
             OR (
               u_own.role = 'CAREGIVER'
               AND u_req.role <> 'PATIENT'
               AND (c.owner_id = $2 OR m_own.id IS NOT NULL)
             )
             OR (
               u_own.role = 'CAREGIVER'
               AND cr_own.id IS NOT NULL
               AND EXISTS (
                 SELECT 1 FROM patient_assignments pa_o
                 WHERE pa_o.relationship_id = cr_own.id AND pa_o.is_active = TRUE
               )
             )
           )
       ) AS shares_circle,
       EXISTS(
         SELECT 1
         FROM caregiver_relationships cr
         JOIN patient_assignments pa ON pa.relationship_id = cr.id AND pa.is_active = TRUE
         JOIN care_circles c ON c.id = cr.circle_id AND c.terminated_at IS NULL
         WHERE cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
           AND ((cr.caregiver_id = $1 AND pa.patient_id = $2) OR (cr.caregiver_id = $2 AND pa.patient_id = $1))
       ) AS shares_assignment,
       EXISTS(
         SELECT 1
         FROM care_requests req
         LEFT JOIN patient_circle_associations pca ON pca.patient_id = req.patient_id
         LEFT JOIN care_circles c ON c.id = pca.circle_id AND c.terminated_at IS NULL
         LEFT JOIN care_circle_members m ON m.circle_id = c.id AND m.user_id = $1 AND m.role_in_circle <> 'CAREGIVER'
         LEFT JOIN circle_permissions p
           ON p.member_id = m.id AND p.permission_name = 'Search/Request Caregivers' AND p.patient_id IS NULL
         WHERE req.status IN ('PENDING', 'ACCEPTED')
           AND (req.status <> 'PENDING' OR req.expires_at > NOW())
           AND (
             (req.caregiver_id = $2 AND (req.requester_id = $1 OR req.patient_id = $1 OR c.owner_id = $1 OR p.id IS NOT NULL))
             OR (req.caregiver_id = $1 AND (req.requester_id = $2 OR req.patient_id = $2))
           )
       ) AS has_care_request,
       EXISTS(
         SELECT 1
         FROM users u
         JOIN caregiver_profiles cp ON cp.user_id = u.id
         WHERE u.id = $2
           AND u.role = 'CAREGIVER'
           AND u.is_active = TRUE
           AND u.deleted_at IS NULL
           AND cp.directory_visible_consent = TRUE
           AND cp.publication_review_status = 'ACTIVE'
           AND COALESCE(cp.availability_status, 'AVAILABLE') <> 'PAUSED'
           AND EXISTS (
             SELECT 1 FROM caregiver_services cs
             WHERE cs.caregiver_id = u.id
               AND cs.is_published = TRUE
               AND cs.archived_at IS NULL
               AND cs.publication_review_status IN ('PENDING_AUTO_CHECK', 'APPROVED')
           )
       ) AS is_public_caregiver`,
    [requesterId, ownerUserId],
  );

  const row = authRes.rows[0];
  return Boolean(
    row?.shares_circle ||
      row?.shares_assignment ||
      row?.has_care_request ||
      row?.is_public_caregiver,
  );
}

export async function uploadUserProfilePhoto(
  userId: string,
  fileBuffer: Buffer,
  declaredMime?: string | null,
): Promise<StoredProfilePhotoRecord> {
  if (!isValidUuid(userId)) {
    throw new AppError('VALIDATION_ERROR', 'Valid user id is required', 400);
  }
  if (!Buffer.isBuffer(fileBuffer) || fileBuffer.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'No photo file provided', 400);
  }
  if (fileBuffer.length > MEMORY_PHOTO_MAX_BYTES) {
    throw new AppError('VALIDATION_ERROR', 'Profile photo exceeds the 10 MB size limit', 400);
  }

  const mimeType = detectValidatedMemoryMediaMime(fileBuffer, 'PHOTO', declaredMime);
  const sizeBytes = fileBuffer.length;
  const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');
  const photoId = crypto.randomUUID();
  const ext = extensionForMime(mimeType);
  const useS3 = isS3StorageConfigured();
  const storageBackend: MediaStorageBackend = useS3 ? 'S3' : 'POSTGRES';
  const storageKey = useS3
    ? `users/${userId}/profile/${photoId}.${ext}`
    : `postgres://user_profile_photos/${photoId}`;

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
        Metadata: { userId, scope: 'PROFILE_PHOTO' },
      }),
    );
  }

  try {
    await ensureProfilePhotoTable();
    await pool.query(
      `INSERT INTO user_profile_photos (
         id, user_id, storage_backend, storage_key,
         mime_type, size_bytes, sha256, content_bytes
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        photoId,
        userId,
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
    photoId,
    userId,
    photoUrl: `/api/v1${buildProfilePhotoPath(photoId)}`,
    mimeType,
    sizeBytes,
    sha256,
    storageBackend,
  };
}

export async function getAuthorizedProfilePhoto(
  photoId: string,
  requesterId: string,
): Promise<RetrievedProfilePhoto> {
  if (!isValidUuid(photoId)) {
    throw new AppError('NOT_FOUND', 'Profile photo not found', 404);
  }

  await ensureProfilePhotoTable();
  const res = await pool.query(
    `SELECT id, user_id, storage_backend, storage_key, mime_type, size_bytes, sha256, content_bytes
     FROM user_profile_photos
     WHERE id = $1 AND deleted_at IS NULL
     LIMIT 1`,
    [photoId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError('NOT_FOUND', 'Profile photo not found', 404);
  }

  const allowed = await canRequesterViewUserPhoto(requesterId, row.user_id);
  if (!allowed) {
    throw new AppError('UNAUTHORIZED', 'Not authorized to view this profile photo', 403);
  }

  let buffer: Buffer;
  if (row.storage_backend === 'S3') {
    const bucket = process.env.AWS_S3_BUCKET?.trim();
    if (!bucket) {
      throw new AppError('SERVICE_UNAVAILABLE', 'Profile photo storage is currently unavailable', 503);
    }
    const obj = await createS3Client().send(
      new GetObjectCommand({ Bucket: bucket, Key: row.storage_key }),
    );
    buffer = await readStreamToBuffer(obj.Body);
  } else {
    if (!Buffer.isBuffer(row.content_bytes)) {
      throw new AppError('NOT_FOUND', 'Profile photo bytes missing', 404);
    }
    buffer = row.content_bytes;
  }

  return {
    photoId: row.id,
    userId: row.user_id,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    buffer,
  };
}
