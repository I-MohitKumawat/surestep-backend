/**
 * SureStep — modules/memories/authoritative-memories.service.ts
 *
 * Authoritative Memories & Activity Subsystem Service.
 * Implements:
 *   - Familiar Memories management (photos, short videos, text memories)
 *   - Private patient-scoped media linkage & safe orphan cleanup
 *   - Per-user fresh/unread memory markers
 *   - Observational activity attempts logging (zero dementia clinical progression scoring)
 *   - Gated by canonical delegatable permission 'Manage Patient Memories'
 */

import pool from '../../db/config';
import { AppError } from '../../shared/errors/AppError';
import {
  buildMemoryMediaPath,
  extractMemoryMediaId,
  isValidUuid,
  patientMediaService,
} from '../media/patient-media.service';

export interface CreateMemoryDTO {
  title: string;
  mediaType?: 'PHOTO' | 'VIDEO' | 'TEXT';
  media_type?: 'PHOTO' | 'VIDEO' | 'TEXT';
  mediaKey?: string | null;
  media_key?: string | null;
  mediaAssetId?: string | null;
  media_asset_id?: string | null;
  caption?: string | null;
  associatedPersonId?: string | null;
  associated_person_id?: string | null;
}

export interface UpdateMemoryDTO {
  title?: string;
  mediaType?: 'PHOTO' | 'VIDEO' | 'TEXT';
  media_type?: 'PHOTO' | 'VIDEO' | 'TEXT';
  mediaKey?: string | null;
  media_key?: string | null;
  mediaAssetId?: string | null;
  media_asset_id?: string | null;
  caption?: string | null;
  associatedPersonId?: string | null;
  associated_person_id?: string | null;
}

export const ALLOWED_ACTIVITY_TYPES = [
  'PHOTO_MATCH',
  'MEMORY_MATCH',
  'WORD_GAME',
  'PUZZLE',
  'GENTLE_MOVEMENT',
  'MUSIC_LISTEN',
  'QUIET_REFLECTION',
  'BREATHING_GUIDE',
] as const;

export type CanonicalActivityType = (typeof ALLOWED_ACTIVITY_TYPES)[number];

export interface RecordActivityAttemptDTO {
  activityType?: CanonicalActivityType | string;
  activity_type?: CanonicalActivityType | string;
  activityId?: string | null;
  activity_id?: string | null;
  variant?: string | null;
  clientSessionId?: string | null;
  client_session_id?: string | null;
  durationSeconds?: number;
  duration_seconds?: number;
  completed?: boolean;
  metrics?: Record<string, any>;
}

const ALLOWED_MEMORY_TYPES = ['PHOTO', 'VIDEO', 'TEXT'] as const;

function parseMemoryCursor(rawCursor?: string | null): { createdAt: string; id: string | null } | null {
  if (!rawCursor) return null;
  const trimmed = String(rawCursor).trim();
  if (!trimmed) return null;

  const pipeIdx = trimmed.indexOf('|');
  if (pipeIdx > 0) {
    const ts = trimmed.slice(0, pipeIdx);
    const id = trimmed.slice(pipeIdx + 1);
    if (Number.isNaN(Date.parse(ts)) || !isValidUuid(id)) {
      throw new AppError('VALIDATION_ERROR', 'Invalid pagination cursor', 400);
    }
    return { createdAt: ts, id };
  }

  if (Number.isNaN(Date.parse(trimmed))) {
    throw new AppError('VALIDATION_ERROR', 'Invalid pagination cursor', 400);
  }
  return { createdAt: trimmed, id: null };
}

function hydrateMemoryRow(row: any) {
  if (!row) return row;
  const assetId = isValidUuid(row.media_asset_id) ? row.media_asset_id : null;
  const effectiveMediaKey =
    assetId && row.patient_id && !row.media_key
      ? buildMemoryMediaPath(row.patient_id, assetId)
      : row.media_key ?? null;

  return {
    ...row,
    media_key: effectiveMediaKey,
  };
}

function isDisallowedClientMediaUri(val: string): boolean {
  const lower = val.trim().toLowerCase();
  return (
    lower.startsWith('file://') ||
    lower.startsWith('content://') ||
    lower.startsWith('ph://') ||
    lower.startsWith('assets-library://') ||
    lower.startsWith('blob:') ||
    lower.startsWith('data:') ||
    lower.startsWith('//') ||
    lower.includes('/uploads/')
  );
}

export class AuthoritativeMemoriesService {
  private async emitMemoryEvent(
    patientId: string,
    event: 'memory:created' | 'memory:updated' | 'memory:deleted',
    payload: Record<string, any>,
  ) {
    try {
      const { io } = await import('../../server');
      io.to(`patient:${patientId}`).emit(event, { patientId, ...payload });
    } catch {
      // Socket fan-out is best-effort; DB state is authoritative.
    }
  }

  private async assertAssociatedPersonConnected(
    patientId: string,
    personId: string,
    client: any = pool,
  ): Promise<void> {
    if (!isValidUuid(personId)) {
      throw new AppError('VALIDATION_ERROR', 'associated_person_id must be a valid user UUID', 400);
    }
    if (personId === patientId) return;

    const res = await client.query(
      `SELECT 1 FROM users u
       WHERE u.id = $2
         AND u.deleted_at IS NULL
         AND (
           EXISTS (
             SELECT 1
             FROM patient_circle_associations pca
             JOIN care_circles c ON pca.circle_id = c.id AND c.terminated_at IS NULL
             WHERE pca.patient_id = $1
               AND (
                 c.owner_id = $2
                 OR EXISTS (
                   SELECT 1 FROM care_circle_members m
                   WHERE m.circle_id = c.id AND m.user_id = $2
                 )
               )
           )
           OR EXISTS (
             SELECT 1
             FROM patient_assignments pa
             JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
             JOIN care_circles c ON cr.circle_id = c.id
             WHERE pa.patient_id = $1
               AND pa.is_active = TRUE
               AND cr.caregiver_id = $2
               AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
               AND c.terminated_at IS NULL
           )
         )
       LIMIT 1`,
      [patientId, personId],
    );

    if (!res.rows[0]) {
      throw new AppError(
        'VALIDATION_ERROR',
        'associated_person_id must reference an active connected person for this patient',
        400,
      );
    }
  }

  private async resolveMemoryMediaReference(
    patientId: string,
    mediaType: 'PHOTO' | 'VIDEO' | 'TEXT',
    rawMediaKey: string | null | undefined,
    rawMediaAssetId: string | null | undefined,
    client: any,
    preserveExistingLegacy = false,
  ): Promise<{ mediaKey: string | null; mediaAssetId: string | null }> {
    if (mediaType === 'TEXT') {
      return { mediaKey: null, mediaAssetId: null };
    }

    const trimmedKey = typeof rawMediaKey === 'string' ? rawMediaKey.trim() : '';
    const trimmedAssetId = typeof rawMediaAssetId === 'string' ? rawMediaAssetId.trim() : '';

    if (trimmedKey && isDisallowedClientMediaUri(trimmedKey)) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Local device URIs, inline base64 strings, and public /uploads paths cannot be stored as memory media',
        400,
      );
    }

    let assetId: string | null = trimmedAssetId || (trimmedKey ? extractMemoryMediaId(trimmedKey) : null);

    if (assetId) {
      await patientMediaService.assertMemoryMediaOwnedByPatient(
        patientId,
        assetId,
        mediaType,
        client,
      );
      return {
        mediaKey: buildMemoryMediaPath(patientId, assetId),
        mediaAssetId: assetId,
      };
    }

    // Legacy preserve-only path for pre-existing HTTP(S) records during metadata-only edits
    if (preserveExistingLegacy && trimmedKey && /^https?:\/\//i.test(trimmedKey)) {
      return {
        mediaKey: trimmedKey,
        mediaAssetId: null,
      };
    }

    throw new AppError(
      'VALIDATION_ERROR',
      `${mediaType} memories require a valid uploaded media asset reference`,
      400,
    );
  }

  /**
   * 1. createMemory
   * Creates a familiar memory for a patient.
   * Gated by Circle Owner or canonical permission 'Manage Patient Memories'.
   */
  async createMemory(patientId: string, creatorId: string, dto: CreateMemoryDTO) {
    const title = typeof dto.title === 'string' ? dto.title.trim() : '';
    if (!title) {
      throw new AppError('VALIDATION_ERROR', 'Title is required for memory', 400);
    }

    const mediaType = (dto.mediaType ?? dto.media_type) as 'PHOTO' | 'VIDEO' | 'TEXT';
    if (!ALLOWED_MEMORY_TYPES.includes(mediaType)) {
      throw new AppError(
        'INVALID_MEDIA_TYPE',
        `mediaType must be one of ${ALLOWED_MEMORY_TYPES.join(', ')}`,
        400,
      );
    }

    const rawMediaKey = dto.mediaKey !== undefined ? dto.mediaKey : dto.media_key;
    const rawMediaAssetId = dto.mediaAssetId !== undefined ? dto.mediaAssetId : dto.media_asset_id;
    const rawAssocPerson =
      dto.associatedPersonId !== undefined ? dto.associatedPersonId : dto.associated_person_id;
    const associatedPersonId =
      typeof rawAssocPerson === 'string' && rawAssocPerson.trim()
        ? rawAssocPerson.trim()
        : null;
    const caption = typeof dto.caption === 'string' && dto.caption.trim() ? dto.caption.trim() : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (associatedPersonId) {
        await this.assertAssociatedPersonConnected(patientId, associatedPersonId, client);
      }

      const resolvedMedia = await this.resolveMemoryMediaReference(
        patientId,
        mediaType,
        rawMediaKey,
        rawMediaAssetId,
        client,
        false,
      );

      const insRes = await client.query(
        `INSERT INTO memories (
          patient_id, creator_id, title, media_type, media_key, media_asset_id, caption, associated_person_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id`,
        [
          patientId,
          creatorId,
          title,
          mediaType,
          resolvedMedia.mediaKey,
          resolvedMedia.mediaAssetId,
          caption,
          associatedPersonId,
        ],
      );

      await client.query('COMMIT');
      const hydrated = await this.getMemoryById(patientId, insRes.rows[0].id);
      await this.emitMemoryEvent(patientId, 'memory:created', { memory: hydrated });
      void this.notifyMemoryCreated(patientId, creatorId, hydrated);
      return hydrated;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 2. getMemories
   * Returns memories for a patient, joined with creator and associated person details.
   * Paginated with limit and lossless cursor (`created_at|id` or ISO timestamp).
   */
  async getMemories(patientId: string, limit = 20, cursor?: string, personId?: string) {
    const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(1, limit), 100) : 20;

    if (personId !== undefined && personId !== '' && !isValidUuid(personId)) {
      throw new AppError('VALIDATION_ERROR', 'Invalid personId filter UUID', 400);
    }
    const parsedCursor = parseMemoryCursor(cursor);

    const params: any[] = [patientId];
    let query = `
      SELECT
        m.*,
        u_creator.name as creator_name,
        u_creator.photo_url as creator_photo_url,
        u_assoc.name as associated_person_name,
        u_assoc.photo_url as associated_person_photo_url
      FROM memories m
      JOIN users u_creator ON m.creator_id = u_creator.id
      LEFT JOIN users u_assoc ON m.associated_person_id = u_assoc.id
      WHERE m.patient_id = $1
    `;

    if (personId) {
      params.push(personId);
      query += ` AND (m.creator_id = $${params.length} OR m.associated_person_id = $${params.length})`;
    }

    if (parsedCursor) {
      if (parsedCursor.id) {
        params.push(parsedCursor.createdAt, parsedCursor.id);
        query += ` AND (m.created_at, m.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
      } else {
        params.push(parsedCursor.createdAt);
        query += ` AND m.created_at < $${params.length}::timestamptz`;
      }
    }

    params.push(safeLimit + 1);
    query += ` ORDER BY m.created_at DESC, m.id DESC LIMIT $${params.length}`;

    const res = await pool.query(query, params);
    const hasMore = res.rows.length > safeLimit;
    const rawItems = hasMore ? res.rows.slice(0, safeLimit) : res.rows;
    const items = rawItems.map(hydrateMemoryRow);
    const last = items[items.length - 1];
    const nextCursor = hasMore && last
      ? `${new Date(last.created_at).toISOString()}|${last.id}`
      : null;

    return {
      memories: items,
      has_more: hasMore,
      next_cursor: nextCursor,
    };
  }

  /**
   * 3. getMemoryById
   */
  async getMemoryById(patientId: string, memoryId: string) {
    if (!isValidUuid(memoryId)) {
      throw new AppError('NOT_FOUND', 'Memory not found for this patient', 404);
    }

    const res = await pool.query(
      `SELECT
        m.*,
        u_creator.name as creator_name,
        u_creator.photo_url as creator_photo_url,
        u_assoc.name as associated_person_name,
        u_assoc.photo_url as associated_person_photo_url
      FROM memories m
      JOIN users u_creator ON m.creator_id = u_creator.id
      LEFT JOIN users u_assoc ON m.associated_person_id = u_assoc.id
      WHERE m.id = $1 AND m.patient_id = $2`,
      [memoryId, patientId],
    );

    if (res.rows.length === 0) {
      throw new AppError('NOT_FOUND', 'Memory not found for this patient', 404);
    }

    return hydrateMemoryRow(res.rows[0]);
  }

  /**
   * 4. updateMemory
   * Updates an existing memory cleanly, preserving existing media on metadata-only
   * updates and safely cleaning up replaced media assets if unreferenced.
   */
  async updateMemory(patientId: string, memoryId: string, dto: UpdateMemoryDTO) {
    if (!isValidUuid(memoryId)) {
      throw new AppError('NOT_FOUND', 'Memory not found for this patient', 404);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const existingRes = await client.query(
        `SELECT * FROM memories WHERE id = $1 AND patient_id = $2 FOR UPDATE`,
        [memoryId, patientId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Memory not found for this patient', 404);
      }

      const title = dto.title !== undefined ? dto.title.trim() : existing.title;
      if (!title || title.length === 0) {
        throw new AppError('VALIDATION_ERROR', 'Title cannot be empty', 400);
      }

      const rawMediaType = dto.mediaType !== undefined ? dto.mediaType : dto.media_type;
      const mediaType = (rawMediaType ?? existing.media_type) as 'PHOTO' | 'VIDEO' | 'TEXT';
      if (!ALLOWED_MEMORY_TYPES.includes(mediaType)) {
        throw new AppError(
          'INVALID_MEDIA_TYPE',
          `mediaType must be one of ${ALLOWED_MEMORY_TYPES.join(', ')}`,
          400,
        );
      }

      const hasMediaKeyPatch = dto.mediaKey !== undefined || dto.media_key !== undefined;
      const hasMediaAssetPatch = dto.mediaAssetId !== undefined || dto.media_asset_id !== undefined;
      const candidateMediaKey = hasMediaKeyPatch
        ? (dto.mediaKey !== undefined ? dto.mediaKey : dto.media_key)
        : existing.media_key;
      const candidateMediaAssetId = hasMediaAssetPatch
        ? (dto.mediaAssetId !== undefined ? dto.mediaAssetId : dto.media_asset_id)
        : existing.media_asset_id;

      const mediaChanged = hasMediaKeyPatch || hasMediaAssetPatch || mediaType !== existing.media_type;

      let resolvedMedia: { mediaKey: string | null; mediaAssetId: string | null };
      if (!mediaChanged && mediaType === existing.media_type) {
        resolvedMedia = {
          mediaKey: existing.media_key ?? null,
          mediaAssetId: existing.media_asset_id ?? null,
        };
      } else {
        resolvedMedia = await this.resolveMemoryMediaReference(
          patientId,
          mediaType,
          candidateMediaKey,
          candidateMediaAssetId,
          client,
          !mediaChanged || candidateMediaKey === existing.media_key,
        );
      }

      const caption =
        dto.caption !== undefined
          ? dto.caption && dto.caption.trim()
            ? dto.caption.trim()
            : null
          : existing.caption;

      const hasAssocPatch =
        dto.associatedPersonId !== undefined || dto.associated_person_id !== undefined;
      const rawAssoc =
        dto.associatedPersonId !== undefined
          ? dto.associatedPersonId
          : dto.associated_person_id;
      const associatedPersonId = hasAssocPatch
        ? typeof rawAssoc === 'string' && rawAssoc.trim()
          ? rawAssoc.trim()
          : null
        : existing.associated_person_id;

      if (hasAssocPatch && associatedPersonId) {
        await this.assertAssociatedPersonConnected(patientId, associatedPersonId, client);
      }

      await client.query(
        `UPDATE memories
         SET title = $1,
             media_type = $2,
             media_key = $3,
             media_asset_id = $4,
             caption = $5,
             associated_person_id = $6,
             updated_at = NOW()
         WHERE id = $7 AND patient_id = $8`,
        [
          title,
          mediaType,
          resolvedMedia.mediaKey,
          resolvedMedia.mediaAssetId,
          caption,
          associatedPersonId,
          memoryId,
          patientId,
        ],
      );

      const prevAssetId =
        existing.media_asset_id ??
        (typeof existing.media_key === 'string' ? extractMemoryMediaId(existing.media_key) : null);
      if (prevAssetId && prevAssetId !== resolvedMedia.mediaAssetId) {
        await patientMediaService.cleanupUnreferencedMemoryMedia(patientId, [prevAssetId], client);
      }

      await client.query('COMMIT');
      const hydrated = await this.getMemoryById(patientId, memoryId);
      await this.emitMemoryEvent(patientId, 'memory:updated', { memory: hydrated });
      return hydrated;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 5. deleteMemory
   * Deletes a memory record.
   * Authorization: Circle Owner or a member holding 'Manage Patient Memories'.
   * Being the original creator does not preserve management authority after revocation.
   */
  async deleteMemory(patientId: string, memoryId: string, actorUserId: string) {
    const existing = await this.getMemoryById(patientId, memoryId);

    const circleRes = await pool.query(
      `SELECT c.id, c.owner_id
       FROM patient_circle_associations pca
       JOIN care_circles c ON pca.circle_id = c.id
       WHERE pca.patient_id = $1 AND c.terminated_at IS NULL`,
      [patientId],
    );

    let authorized = false;
    if (circleRes.rows.length > 0) {
      const circle = circleRes.rows[0];
      if (circle.owner_id === actorUserId) {
        authorized = true;
      } else {
        const permRes = await pool.query(
          `SELECT 1 FROM circle_permissions p
           JOIN care_circle_members m ON p.member_id = m.id
           JOIN users u ON u.id = m.user_id
           WHERE m.circle_id = $1 AND m.user_id = $2 AND p.permission_name = 'Manage Patient Memories'
             AND u.role NOT IN ('PATIENT', 'CAREGIVER')`,
          [circle.id, actorUserId],
        );
        if (permRes.rows.length > 0) {
          authorized = true;
        }
      }
    }

    if (!authorized) {
      throw new AppError(
        'MEMORY_MANAGEMENT_FORBIDDEN',
        'Only the Circle Owner or a member holding "Manage Patient Memories" can delete this memory',
        403,
      );
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM memories WHERE id = $1 AND patient_id = $2', [
        memoryId,
        patientId,
      ]);

      const assetId =
        existing.media_asset_id ??
        (typeof existing.media_key === 'string' ? extractMemoryMediaId(existing.media_key) : null);
      if (assetId) {
        await patientMediaService.cleanupUnreferencedMemoryMedia(patientId, [assetId], client);
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    await this.emitMemoryEvent(patientId, 'memory:deleted', { memoryId });
    return { id: memoryId, deleted: true };
  }

  // ─── Per-User Fresh / Unread Memory Tracking ──────────────────────────────

  async getUnreadStatus(patientId: string, viewerUserId: string) {
    const res = await pool.query(
      `SELECT
         mvm.last_viewed_at,
         COUNT(m.id)::int AS unread_count,
         MAX(m.created_at) AS latest_memory_at
       FROM (SELECT $1::uuid AS patient_id, $2::uuid AS user_id) ctx
       LEFT JOIN memory_view_markers mvm
         ON mvm.patient_id = ctx.patient_id AND mvm.user_id = ctx.user_id
       LEFT JOIN memories m
         ON m.patient_id = ctx.patient_id
        AND m.creator_id <> ctx.user_id
        AND (mvm.last_viewed_at IS NULL OR m.created_at > mvm.last_viewed_at)
       GROUP BY mvm.last_viewed_at`,
      [patientId, viewerUserId],
    );

    const row = res.rows[0] ?? {
      last_viewed_at: null,
      unread_count: 0,
      latest_memory_at: null,
    };
    const unreadCount = Number(row.unread_count ?? 0);
    return {
      hasUnread: unreadCount > 0,
      unreadCount,
      latestMemoryAt: row.latest_memory_at ?? null,
      lastViewedAt: row.last_viewed_at ?? null,
    };
  }

  async markViewed(patientId: string, viewerUserId: string) {
    const res = await pool.query(
      `INSERT INTO memory_view_markers (user_id, patient_id, last_viewed_at, updated_at)
       VALUES ($1, $2, NOW(), NOW())
       ON CONFLICT (user_id, patient_id)
       DO UPDATE SET last_viewed_at = NOW(), updated_at = NOW()
       RETURNING last_viewed_at`,
      [viewerUserId, patientId],
    );
    return {
      lastViewedAt: res.rows[0]?.last_viewed_at ?? new Date().toISOString(),
    };
  }

  // ─── Activity Subsystem (Voluntary Engagement / Observational Only) ─────────

  async recordActivityAttempt(patientId: string, dto: RecordActivityAttemptDTO) {
    const res = await this.recordActivityAttemptWithStatus(patientId, patientId, dto);
    return res.activity;
  }

  async recordActivityAttemptWithStatus(
    patientId: string,
    actorUserId: string,
    dto: RecordActivityAttemptDTO,
  ) {
    if (!isValidUuid(patientId)) {
      throw new AppError('VALIDATION_ERROR', 'Invalid patientId UUID', 400);
    }

    const rawType = String(dto?.activityType ?? dto?.activity_type ?? '')
      .trim()
      .toUpperCase();
    if (!ALLOWED_ACTIVITY_TYPES.includes(rawType as CanonicalActivityType)) {
      throw new AppError(
        'INVALID_ACTIVITY_TYPE',
        `activityType must be one of ${ALLOWED_ACTIVITY_TYPES.join(', ')}`,
        400,
      );
    }
    const activityType = rawType as CanonicalActivityType;

    const rawDuration = dto?.durationSeconds ?? dto?.duration_seconds;
    let duration = 0;
    if (rawDuration !== undefined && rawDuration !== null) {
      if (typeof rawDuration !== 'number' || !Number.isFinite(rawDuration) || rawDuration < 0 || rawDuration > 86400) {
        throw new AppError(
          'VALIDATION_ERROR',
          'durationSeconds must be a non-negative number within 24 hours',
          400,
        );
      }
      duration = Math.round(rawDuration);
    }

    if (dto?.completed !== undefined && typeof dto.completed !== 'boolean') {
      throw new AppError('VALIDATION_ERROR', 'completed must be a boolean', 400);
    }
    const completed = Boolean(dto?.completed);

    const rawActivityId = dto?.activityId ?? dto?.activity_id;
    let activityId: string | null = null;
    if (rawActivityId !== undefined && rawActivityId !== null && rawActivityId !== '') {
      if (typeof rawActivityId !== 'string' || rawActivityId.trim().length > 64 || !/^[a-z0-9-]+$/i.test(rawActivityId.trim())) {
        throw new AppError('VALIDATION_ERROR', 'Invalid activityId identifier', 400);
      }
      activityId = rawActivityId.trim();
    }

    const rawVariant = dto?.variant;
    let variant: string | null = null;
    if (rawVariant !== undefined && rawVariant !== null && rawVariant !== '') {
      if (typeof rawVariant !== 'string' || rawVariant.trim().length > 64) {
        throw new AppError('VALIDATION_ERROR', 'variant must be a string up to 64 characters', 400);
      }
      variant = rawVariant.trim();
    }

    const rawSessionId = dto?.clientSessionId ?? dto?.client_session_id;
    let clientSessionId: string | null = null;
    if (rawSessionId !== undefined && rawSessionId !== null && rawSessionId !== '') {
      if (
        typeof rawSessionId !== 'string' ||
        rawSessionId.trim().length > 128 ||
        !/^[a-zA-Z0-9._:-]+$/.test(rawSessionId.trim())
      ) {
        throw new AppError('VALIDATION_ERROR', 'Invalid clientSessionId format', 400);
      }
      clientSessionId = rawSessionId.trim();
    }

    const rawMetrics = dto?.metrics;
    if (rawMetrics !== undefined && rawMetrics !== null && (typeof rawMetrics !== 'object' || Array.isArray(rawMetrics))) {
      throw new AppError('VALIDATION_ERROR', 'metrics must be a JSON object', 400);
    }
    const sanitizedMetrics: Record<string, any> = {};
    for (const [key, val] of Object.entries(rawMetrics || {})) {
      const lowerKey = key.toLowerCase();
      if (
        lowerKey.includes('score') ||
        lowerKey.includes('diagnosis') ||
        lowerKey.includes('decline') ||
        lowerKey.includes('progression') ||
        lowerKey.includes('clinical') ||
        lowerKey.includes('trend') ||
        lowerKey.includes('assessment') ||
        lowerKey.includes('cognitive') ||
        lowerKey.includes('severity') ||
        lowerKey.includes('impairment') ||
        lowerKey.includes('ranking') ||
        lowerKey === 'xp' ||
        lowerKey === 'xpearned' ||
        lowerKey === 'streak' ||
        lowerKey === 'level'
      ) {
        continue;
      }
      if (val !== undefined && typeof val !== 'function') {
        sanitizedMetrics[key] = val;
      }
    }
    const metricsJson = JSON.stringify(sanitizedMetrics);
    if (metricsJson.length > 4096) {
      throw new AppError('VALIDATION_ERROR', 'metrics payload is too large', 400);
    }

    if (clientSessionId) {
      const existing = await pool.query(
        `SELECT id, patient_id, activity_type, activity_id, variant, client_session_id,
                duration_seconds, completed, completed_at, recorded_by, metrics, created_at
         FROM activity_attempts
         WHERE patient_id = $1 AND client_session_id = $2
         LIMIT 1`,
        [patientId, clientSessionId],
      );
      if (existing.rows[0]) {
        return { activity: existing.rows[0], deduplicated: true };
      }

      const insRes = await pool.query(
        `INSERT INTO activity_attempts (
          patient_id, activity_type, activity_id, variant, client_session_id,
          duration_seconds, completed, completed_at, recorded_by, metrics
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          CASE WHEN $7::boolean THEN NOW() ELSE NULL END,
          $8, $9
        )
        ON CONFLICT (patient_id, client_session_id) WHERE client_session_id IS NOT NULL DO NOTHING
        RETURNING *`,
        [
          patientId,
          activityType,
          activityId,
          variant,
          clientSessionId,
          duration,
          completed,
          actorUserId,
          metricsJson,
        ],
      );
      if (insRes.rows[0]) {
        return { activity: insRes.rows[0], deduplicated: false };
      }
      const raced = await pool.query(
        `SELECT id, patient_id, activity_type, activity_id, variant, client_session_id,
                duration_seconds, completed, completed_at, recorded_by, metrics, created_at
         FROM activity_attempts
         WHERE patient_id = $1 AND client_session_id = $2
         LIMIT 1`,
        [patientId, clientSessionId],
      );
      return { activity: raced.rows[0], deduplicated: true };
    }

    const res = await pool.query(
      `INSERT INTO activity_attempts (
        patient_id, activity_type, activity_id, variant, client_session_id,
        duration_seconds, completed, completed_at, recorded_by, metrics
      ) VALUES (
        $1, $2, $3, $4, NULL, $5, $6,
        CASE WHEN $6::boolean THEN NOW() ELSE NULL END,
        $7, $8
      )
      RETURNING *`,
      [
        patientId,
        activityType,
        activityId,
        variant,
        duration,
        completed,
        actorUserId,
        metricsJson,
      ],
    );

    return { activity: res.rows[0], deduplicated: false };
  }

  async getActivityAttempts(patientId: string, limit = 20, cursor?: string) {
    if (!isValidUuid(patientId)) {
      throw new AppError('VALIDATION_ERROR', 'Invalid patientId UUID', 400);
    }
    const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(1, limit), 100) : 20;
    const parsedCursor = parseMemoryCursor(cursor);

    const params: any[] = [patientId];
    let query = `
      SELECT
        id, patient_id, activity_type, activity_id, variant, client_session_id,
        duration_seconds, completed, completed_at, metrics, created_at
      FROM activity_attempts
      WHERE patient_id = $1
    `;

    if (parsedCursor) {
      if (parsedCursor.id) {
        params.push(parsedCursor.createdAt, parsedCursor.id);
        query += ` AND (created_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
      } else {
        params.push(parsedCursor.createdAt);
        query += ` AND created_at < $${params.length}::timestamptz`;
      }
    }

    params.push(safeLimit + 1);
    query += ` ORDER BY created_at DESC, id DESC LIMIT $${params.length}`;

    const res = await pool.query(query, params);
    const hasMore = res.rows.length > safeLimit;
    const items = hasMore ? res.rows.slice(0, safeLimit) : res.rows;
    const last = items[items.length - 1];
    const nextCursor = hasMore && last
      ? `${new Date(last.created_at).toISOString()}|${last.id}`
      : null;

    return {
      activities: items,
      has_more: hasMore,
      next_cursor: nextCursor,
      clinical_disclaimer:
        'Voluntary familiarity and engagement activities. Not a clinical assessment or medical diagnostic tool.',
    };
  }

  private async notifyMemoryCreated(patientId: string, creatorId: string, memory: any) {
    try {
      const { createInAppNotification } = await import('../notifications/notification.service');
      const recRes = await pool.query(
        `SELECT DISTINCT uid, role FROM (
           SELECT u.id AS uid, u.role
           FROM users u
           WHERE u.id = $1 AND u.is_active = TRUE AND u.deleted_at IS NULL
           UNION ALL
           SELECT c.owner_id AS uid, u.role
           FROM patient_circle_associations pca
           JOIN care_circles c ON c.id = pca.circle_id AND c.terminated_at IS NULL
           JOIN users u ON u.id = c.owner_id AND u.role = 'FAMILY' AND u.is_active = TRUE AND u.deleted_at IS NULL
           WHERE pca.patient_id = $1
           UNION ALL
           SELECT ccm.user_id AS uid, u.role
           FROM patient_circle_associations pca
           JOIN care_circles c ON c.id = pca.circle_id AND c.terminated_at IS NULL
           JOIN care_circle_members ccm ON ccm.circle_id = c.id AND ccm.role_in_circle <> 'CAREGIVER'
           JOIN users u ON u.id = ccm.user_id AND u.role = 'FAMILY' AND u.is_active = TRUE AND u.deleted_at IS NULL
           WHERE pca.patient_id = $1
           UNION ALL
           SELECT cr.caregiver_id AS uid, u.role
           FROM patient_assignments pa
           JOIN caregiver_relationships cr ON cr.id = pa.relationship_id AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
           JOIN care_circles c ON c.id = cr.circle_id AND c.terminated_at IS NULL
           JOIN users u ON u.id = cr.caregiver_id AND u.is_active = TRUE AND u.deleted_at IS NULL
           WHERE pa.patient_id = $1 AND pa.is_active = TRUE
         ) rec
         WHERE uid <> $2`,
        [patientId, creatorId],
      );

      for (const rec of recRes.rows) {
        await createInAppNotification({
          userId: rec.uid,
          recipientRole: rec.role,
          patientId,
          notificationType: 'MEMORY_CREATED',
          priority: 'MEDIUM',
          actionLink: `/patients/${patientId}/memories`,
          titleKey: 'notifications.memoryAddedTitle',
          bodyKey: 'notifications.memoryAddedBody',
          templateParams: {
            creatorName: memory?.creator_name || 'Care Circle',
            memoryTitle: memory?.title || 'Memory',
          },
          title: 'New Memory Added',
          body: `${memory?.creator_name || 'A Care Circle member'} shared a new memory: ${memory?.title || 'Memory'}.`,
          payload: {
            memoryId: memory?.id ? String(memory.id) : '',
            patientId,
            route_hint: 'memory',
          },
        }).catch(() => {});
      }
    } catch (err) {
      console.warn('[AuthoritativeMemoriesService] notifyMemoryCreated failed:', err);
    }
  }
}

export const authoritativeMemoriesService = new AuthoritativeMemoriesService();
