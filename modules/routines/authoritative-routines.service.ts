/**
 * SureStep — modules/routines/authoritative-routines.service.ts
 *
 * Authoritative Routine Definitions, Occurrences, and Sign-Off Service.
 * Baselines:
 *   - docs/architecture/TARGET_ARCHITECTURE.md (Sections 3.4, 4.3, 5.2)
 *   - docs/workflows/04-PATIENT-CARE.md (Sections 3, 12, 14, 26)
 *
 * Invariants:
 *   - Caregivers may perform routine definition CRUD ONLY with active assignment,
 *     active Care Circle membership, and explicit non-revoked, non-self
 *     `Manage Routines` permission scoped to that patient/Circle (otherwise 403 CAREGIVER_ROUTINE_CRUD_FORBIDDEN).
 *   - Circle ownership alone does not grant routine definition CRUD.
 *   - Assigned Caregivers with active assignment are authorized for routine occurrence sign-off.
 *   - Occurrences follow: Scheduled -> Ongoing -> Completed / Overdue.
 *   - No Skip, Missed, or Snoozed states.
 *   - Replacement Rule: when the next occurrence arrives, an unfinished ONGOING
 *     occurrence transitions to OVERDUE. Completed occurrences never change.
 *   - Historical Immutability: definition edits never rewrite Completed/Overdue
 *     occurrences. Future SCHEDULED occurrences are cancelled and regenerated.
 */

import pool from '../../db/config';
import { AppError } from '../../shared/errors/AppError';
import { User } from '../../shared/types';
import {
  buildRoutineMediaPath,
  isValidUuid,
  patientMediaService,
} from '../media/patient-media.service';
import { assertValidLinkedActivityId } from '../../shared/constants/activityRegistry';
import { assertValidTimezone } from '../marketplace/publicationSafety';

export type RoutineCategory =
  | 'MEDICATION'
  | 'MEAL'
  | 'EXERCISE'
  | 'HYGIENE'
  | 'APPOINTMENT'
  | 'ACTIVITY'
  | 'CUSTOM';

export interface RoutineSchedulePatternInput {
  frequency?: string;
  time?: string;
  times?: string[];
  daysOfWeek?: Array<number | string>;
}

export interface RoutineInstructionInput {
  id: string;
  title: string;
  description?: string;
  mediaId?: string | null;
  photoUrl?: string | null;
}

export interface CreateRoutineDefinitionInput {
  title: string;
  category: RoutineCategory;
  categoryLabel?: string | null;
  linkedActivityId?: string | null;
  isOptional?: boolean;
  scheduleTimezone?: string;
  description?: string | null;
  instructions?: RoutineInstructionInput[] | null;
  notes?: string | null;
  schedulePattern?: RoutineSchedulePatternInput;
}

export interface UpdateRoutineDefinitionInput {
  title?: string;
  category?: RoutineCategory;
  categoryLabel?: string | null;
  linkedActivityId?: string | null;
  isOptional?: boolean;
  scheduleTimezone?: string;
  description?: string | null;
  instructions?: RoutineInstructionInput[] | null;
  notes?: string | null;
  schedulePattern?: RoutineSchedulePatternInput;
  isActive?: boolean;
}

export interface NormalizedSchedulePattern {
  frequency: 'DAILY' | 'WEEKLY';
  time: string;
  times: string[];
  daysOfWeek: number[];
}

export const ROUTINE_CATEGORIES = [
  'MEDICATION',
  'MEAL',
  'EXERCISE',
  'HYGIENE',
  'APPOINTMENT',
  'ACTIVITY',
  'CUSTOM',
] as const;

/** Number of days, including today, for which occurrences are generated. */
export const OCCURRENCE_HORIZON_DAYS = 14;

const MAX_TIMES_PER_DAY = 24;
const DEFAULT_TIME = '09:00';

const RAW_APP_TIMEZONE = (process.env.APP_TIMEZONE || 'Asia/Kolkata').trim();
const APP_TIMEZONE = /^[A-Za-z0-9_/+.-]+$/.test(RAW_APP_TIMEZONE)
  ? RAW_APP_TIMEZONE
  : 'Asia/Kolkata';

const TZ_CURRENT_DATE = `(NOW() AT TIME ZONE '${APP_TIMEZONE}')::date`;
const TZ_CURRENT_TIME = `(NOW() AT TIME ZONE '${APP_TIMEZONE}')::time`;

function normalizeTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/**
 * Resolves a valid client-provided completion/correction timestamp (used for
 * offline sync replay) while bounding clock skew and retaining server receipt
 * time separately.
 */
function resolveActionTimestamp(raw?: string | null): Date {
  const nowMs = Date.now();
  if (typeof raw === 'string' && raw.trim()) {
    const parsedMs = Date.parse(raw.trim());
    if (
      Number.isFinite(parsedMs) &&
      parsedMs <= nowMs + 5 * 60 * 1000 &&
      parsedMs >= nowMs - 7 * 24 * 60 * 60 * 1000
    ) {
      return new Date(Math.min(parsedMs, nowMs));
    }
  }
  return new Date(nowMs);
}

/**
 * Strict validator & normalizer for create/update routine mutations.
 * Rejects malformed or missing times, duplicate times, unsupported frequencies,
 * and empty weekly weekday lists with 400 VALIDATION_ERROR instead of silently
 * defaulting to 09:00 or all days.
 */
export function validateAndNormalizeSchedulePattern(raw: unknown): NormalizedSchedulePattern {
  let input: any = raw;
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch {
      throw new AppError('VALIDATION_ERROR', 'Invalid schedulePattern JSON payload', 400);
    }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError('VALIDATION_ERROR', 'schedulePattern must be an object', 400);
  }

  const rawFreq = String(input.frequency ?? input.type ?? 'DAILY').trim().toUpperCase();
  if (rawFreq !== 'DAILY' && rawFreq !== 'WEEKLY') {
    throw new AppError('VALIDATION_ERROR', 'Schedule frequency must be DAILY or WEEKLY', 400);
  }
  const frequency: 'DAILY' | 'WEEKLY' = rawFreq;

  let candidateTimes: unknown[];
  if (Array.isArray(input.times)) {
    candidateTimes = input.times;
  } else if (Array.isArray(input.execution_times)) {
    candidateTimes = input.execution_times.map((entry: any) =>
      typeof entry === 'string' ? entry : entry?.scheduled_time,
    );
  } else if (input.time !== undefined) {
    candidateTimes = [input.time];
  } else {
    candidateTimes = [];
  }

  if (candidateTimes.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'At least one scheduled time in HH:MM format is required', 400);
  }
  if (candidateTimes.length > MAX_TIMES_PER_DAY) {
    throw new AppError('VALIDATION_ERROR', `A routine can have at most ${MAX_TIMES_PER_DAY} times per day`, 400);
  }

  const normalizedList: string[] = [];
  for (const candidate of candidateTimes) {
    const normalized = normalizeTime(candidate);
    if (!normalized) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Invalid scheduled time. Use 24-hour HH:MM format (00:00-23:59).',
        400,
      );
    }
    normalizedList.push(normalized);
  }

  const uniqueTimes = Array.from(new Set(normalizedList)).sort();
  if (uniqueTimes.length !== normalizedList.length) {
    throw new AppError('VALIDATION_ERROR', 'Duplicate scheduled times are not allowed', 400);
  }

  let daysOfWeek: number[] = [];
  if (frequency === 'WEEKLY') {
    const rawDays = Array.isArray(input.daysOfWeek)
      ? input.daysOfWeek
      : Array.isArray(input.days)
        ? input.days
        : [];
    if (rawDays.length === 0) {
      throw new AppError('VALIDATION_ERROR', 'Weekly routines require at least one selected day of the week', 400);
    }
    const parsedDays: number[] = [];
    for (const day of rawDays) {
      const n = Number(day);
      if (!Number.isInteger(n) || n < 0 || n > 6) {
        throw new AppError('VALIDATION_ERROR', 'Weekly daysOfWeek entries must be integers from 0 (Sun) to 6 (Sat)', 400);
      }
      parsedDays.push(n);
    }
    daysOfWeek = Array.from(new Set(parsedDays)).sort((a, b) => a - b);
  }

  return {
    frequency,
    time: uniqueTimes[0]!,
    times: uniqueTimes,
    daysOfWeek,
  };
}

function extractRoutineMediaId(rawUrl: string): string | null {
  const match = rawUrl.match(/\/patients\/[0-9a-f-]{36}\/routines\/media\/([0-9a-f-]{36})(?:[?#]|$)/i);
  return match && isValidUuid(match[1]) ? match[1] : null;
}

export function normalizeInstructionsInput(
  raw: unknown,
  patientId?: string,
): RoutineInstructionInput[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    throw new AppError('VALIDATION_ERROR', 'instructions must be an array of steps', 400);
  }
  return raw.map((entry: any, idx: number) => {
    const title = typeof entry?.title === 'string' ? entry.title.trim() : '';
    if (!title) {
      throw new AppError('VALIDATION_ERROR', `Instruction step ${idx + 1} requires non-empty title text`, 400);
    }
    const description =
      typeof entry?.description === 'string' && entry.description.trim().length > 0
        ? entry.description.trim()
        : undefined;

    const rawMediaId = typeof entry?.mediaId === 'string' ? entry.mediaId.trim() : '';
    const rawPhoto = entry?.photoUrl ?? entry?.photo_url ?? null;
    if (typeof rawPhoto === 'string' && rawPhoto.trim().length > 0) {
      const trimmedPhoto = rawPhoto.trim();
      if (
        trimmedPhoto.startsWith('file://') ||
        trimmedPhoto.startsWith('content://') ||
        trimmedPhoto.startsWith('data:') ||
        trimmedPhoto.includes('/uploads/')
      ) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Local device URIs, inline base64 images, and public /uploads URLs cannot be persisted as routine photos',
          400,
        );
      }
    }

    let mediaId: string | undefined;
    if (rawMediaId) {
      if (!isValidUuid(rawMediaId)) {
        throw new AppError('VALIDATION_ERROR', `Invalid instruction mediaId on step ${idx + 1}`, 400);
      }
      mediaId = rawMediaId;
    } else if (typeof rawPhoto === 'string' && rawPhoto.trim()) {
      const parsedId = extractRoutineMediaId(rawPhoto.trim());
      if (parsedId) mediaId = parsedId;
    }

    const photoUrl = mediaId && patientId
      ? buildRoutineMediaPath(patientId, mediaId)
      : typeof rawPhoto === 'string' && rawPhoto.trim()
        ? rawPhoto.trim()
        : undefined;

    return {
      id: typeof entry?.id === 'string' && entry.id.trim() ? entry.id.trim() : `step_${idx + 1}`,
      title,
      ...(description ? { description } : {}),
      ...(mediaId ? { mediaId } : {}),
      ...(photoUrl ? { photoUrl } : {}),
    };
  });
}

function hydrateRowInstructions<T extends { patient_id?: string; instructions?: any }>(
  row: T,
  fallbackPatientId?: string,
): T {
  if (!row || !Array.isArray(row.instructions)) return row;
  const pid = row.patient_id || fallbackPatientId;
  return {
    ...row,
    instructions: row.instructions.map((step: any) => {
      const mediaId = isValidUuid(step?.mediaId) ? step.mediaId : undefined;
      if (mediaId && pid) {
        return {
          ...step,
          mediaId,
          photoUrl: buildRoutineMediaPath(pid, mediaId),
        };
      }
      return step;
    }),
  };
}

function collectMediaIds(instructions: unknown): string[] {
  if (!Array.isArray(instructions)) return [];
  return instructions
    .map((s: any) => (isValidUuid(s?.mediaId) ? s.mediaId : null))
    .filter((id: string | null): id is string => id !== null);
}

/**
 * Legacy-compatible read/materialization normalizer for existing stored rows.
 */
export function normalizeSchedulePattern(raw: unknown): NormalizedSchedulePattern {
  let input: any = raw;
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch {
      input = {};
    }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    input = {};
  }

  const frequency: 'DAILY' | 'WEEKLY' =
    String(input.frequency ?? input.type ?? '').toUpperCase() === 'WEEKLY'
      ? 'WEEKLY'
      : 'DAILY';

  const candidateTimes: unknown[] = Array.isArray(input.times)
    ? input.times
    : Array.isArray(input.execution_times)
      ? input.execution_times.map((entry: any) =>
          typeof entry === 'string' ? entry : entry?.scheduled_time,
        )
      : [];
  if (candidateTimes.length === 0) {
    candidateTimes.push(input.time ?? DEFAULT_TIME);
  }

  const times = Array.from(
    new Set<string>(
      candidateTimes
        .map(normalizeTime)
        .filter((value): value is string => value !== null),
    ),
  )
    .sort()
    .slice(0, MAX_TIMES_PER_DAY);

  if (times.length === 0) times.push(DEFAULT_TIME);

  const rawDays = Array.isArray(input.daysOfWeek)
    ? input.daysOfWeek
    : Array.isArray(input.days)
      ? input.days
      : [];
  const daysOfWeek: number[] = Array.from(
    new Set<number>(
      rawDays
        .map((day: any) => Number(day))
        .filter((day: number) => Number.isInteger(day) && day >= 0 && day <= 6),
    ),
  ).sort((a, b) => a - b);

  return {
    frequency,
    time: times[0]!,
    times,
    daysOfWeek: frequency === 'WEEKLY'
      ? (daysOfWeek.length > 0 ? daysOfWeek : [0, 1, 2, 3, 4, 5, 6])
      : [],
  };
}

interface OccurrenceWindowSlot {
  scheduled_date: string;
  dow: number;
}

function resolveRoutineMetadata(input: {
  category: RoutineCategory;
  categoryLabel?: string | null;
  linkedActivityId?: string | null;
  isOptional?: boolean;
  scheduleTimezone?: string | null;
}): {
  category: RoutineCategory;
  categoryLabel: string | null;
  linkedActivityId: string | null;
  isOptional: boolean;
  scheduleTimezone: string;
} {
  if (!ROUTINE_CATEGORIES.includes(input.category)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Category must be one of: ${ROUTINE_CATEGORIES.join(', ')}`,
      400,
    );
  }

  let categoryLabel: string | null = null;
  if (input.category === 'CUSTOM') {
    const cleanLabel = typeof input.categoryLabel === 'string' ? input.categoryLabel.trim() : '';
    if (cleanLabel.length < 2 || cleanLabel.length > 60) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Custom routine category requires a label between 2 and 60 characters',
        400,
      );
    }
    categoryLabel = cleanLabel;
  }

  let linkedActivityId: string | null = null;
  if (input.category === 'ACTIVITY') {
    linkedActivityId = assertValidLinkedActivityId(input.linkedActivityId);
  } else if (
    input.linkedActivityId !== undefined &&
    input.linkedActivityId !== null &&
    String(input.linkedActivityId).trim() !== ''
  ) {
    throw new AppError(
      'VALIDATION_ERROR',
      'linkedActivityId may only be specified when category is ACTIVITY',
      400,
    );
  }

  const isOptional = Boolean(input.isOptional);
  if (input.category === 'MEDICATION' && isOptional) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Medication routines cannot be marked optional',
      400,
    );
  }

  let scheduleTimezone = APP_TIMEZONE;
  if (input.scheduleTimezone !== undefined && input.scheduleTimezone !== null) {
    try {
      scheduleTimezone = assertValidTimezone(String(input.scheduleTimezone));
    } catch {
      throw new AppError(
        'VALIDATION_ERROR',
        `Invalid IANA scheduleTimezone "${input.scheduleTimezone}"`,
        400,
      );
    }
  }

  return {
    category: input.category,
    categoryLabel,
    linkedActivityId,
    isOptional,
    scheduleTimezone,
  };
}

export class AuthoritativeRoutinesService {
  private async notifyRoutineDefinitionChanged(
    patientId: string,
    routineId: string,
    action: 'created' | 'updated' | 'deleted',
  ) {
    try {
      const { io } = await import('../../server');
      const payload = { patientId, routineId, action };
      io.to(`patient:${patientId}`).emit('routine:definition:updated', payload);
      io.to(`patient:${patientId}`).emit('routine:update', payload);
    } catch (_) {
      // Socket fan-out is best-effort; definition mutation is already durable.
    }
  }

  private async emitOccurrenceUpdated(
    patientId: string,
    payload: {
      occurrenceId: string;
      patientId: string;
      routineId: string;
      status: string;
      updatedBy: string;
      completedBy?: string | null;
      completedAt?: string | null;
      isLateCompletion?: boolean;
      undoneBy?: string | null;
      undoneAt?: string | null;
    },
  ) {
    try {
      const { io } = await import('../../server');
      io.to(`patient:${patientId}`).emit('routine:occurrence:updated', payload);
      io.to(`patient:${patientId}`).emit('routine:update', payload);
    } catch (_) {
      // Socket fan-out is best-effort; occurrence mutation is already durable.
    }
  }

  private async assertOccurrenceActionAuthorized(
    client: any,
    occ: any,
    patientId: string,
    routineId: string,
    actorUser: User,
  ): Promise<void> {
    if ((patientId && occ.patient_id !== patientId) || (routineId && occ.routine_id !== routineId)) {
      throw new AppError('NOT_FOUND', 'Routine occurrence not found for this patient and routine', 404);
    }

    const targetPatientId = occ.patient_id;
    let isAuthorized = false;

    if (actorUser.role === 'PATIENT') {
      if (actorUser.id !== targetPatientId) {
        throw new AppError(
          'FORBIDDEN',
          'Not authorized to sign off routine occurrences for this patient',
          403,
        );
      }
      isAuthorized = true;
    }

    if (!isAuthorized && actorUser.role === 'CAREGIVER') {
      const assignCheck = await client.query(
        `SELECT pa.id
         FROM patient_assignments pa
         JOIN caregiver_relationships cr ON pa.relationship_id = cr.id
         JOIN care_circles c ON cr.circle_id = c.id
         WHERE cr.caregiver_id = $1
           AND pa.patient_id = $2
           AND pa.is_active = TRUE
           AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
           AND c.terminated_at IS NULL`,
        [actorUser.id, targetPatientId],
      );
      if (assignCheck.rows.length > 0) {
        isAuthorized = true;
      } else {
        throw new AppError('CAREGIVER_NOT_ASSIGNED', 'Caregiver is not assigned to this patient', 403);
      }
    }

    if (!isAuthorized) {
      const familyCheck = await client.query(
        `SELECT c.id
         FROM patient_circle_associations pca
         JOIN care_circles c ON pca.circle_id = c.id
         WHERE pca.patient_id = $1 AND c.terminated_at IS NULL
           AND (
             c.owner_id = $2
             OR EXISTS (
               SELECT 1 FROM care_circle_members m
               WHERE m.circle_id = c.id AND m.user_id = $2
             )
           )`,
        [targetPatientId, actorUser.id],
      );
      if (familyCheck.rows.length > 0) {
        isAuthorized = true;
      }
    }

    if (!isAuthorized) {
      throw new AppError(
        'FORBIDDEN',
        'Not authorized to sign off routine occurrences for this patient',
        403,
      );
    }
  }

  /**
   * 1. Create a Routine Definition and materialize its occurrence horizon.
   */
  async createDefinition(patientId: string, actorId: string, input: CreateRoutineDefinitionInput) {
    if (!input.title || input.title.trim().length < 2) {
      throw new AppError('VALIDATION_ERROR', 'Title must be at least 2 characters long', 400);
    }

    const meta = resolveRoutineMetadata({
      category: input.category,
      categoryLabel: input.categoryLabel,
      linkedActivityId: input.linkedActivityId,
      isOptional: input.isOptional,
      scheduleTimezone: input.scheduleTimezone,
    });

    const pattern = validateAndNormalizeSchedulePattern(input.schedulePattern);
    const instructions = normalizeInstructionsInput(input.instructions, patientId);
    const notes = typeof input.notes === 'string' && input.notes.trim() ? input.notes.trim() : null;
    const mediaIds = collectMediaIds(instructions);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (mediaIds.length > 0) {
        await patientMediaService.assertMediaOwnedByPatient(patientId, mediaIds, client);
      }
      const res = await client.query(
        `INSERT INTO routine_definitions (
           patient_id, title, category, category_label, linked_activity_id,
           is_optional, schedule_timezone, description, instructions, notes,
           schedule_pattern, is_active, created_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE, $12)
         RETURNING *`,
        [
          patientId,
          input.title.trim(),
          meta.category,
          meta.categoryLabel,
          meta.linkedActivityId,
          meta.isOptional,
          meta.scheduleTimezone,
          input.description || null,
          instructions ? JSON.stringify(instructions) : null,
          notes,
          JSON.stringify(pattern),
          actorId,
        ],
      );

      const definition = hydrateRowInstructions(res.rows[0], patientId);
      await this.materializeDefinition(definition, client);
      await client.query('COMMIT');
      await this.notifyRoutineDefinitionChanged(patientId, definition.id, 'created');
      return definition;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 2. Update a Routine Definition.
   *
   * Future SCHEDULED occurrences are cancelled before regenerating the new
   * schedule. Completed, Ongoing, and Overdue history is never rewritten.
   */
  async updateDefinition(patientId: string, routineId: string, input: UpdateRoutineDefinitionInput) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const check = await client.query(
        `SELECT * FROM routine_definitions WHERE id = $1 AND patient_id = $2 FOR UPDATE`,
        [routineId, patientId],
      );
      if (!check.rows[0]) {
        throw new AppError('NOT_FOUND', 'Routine definition not found for this patient', 404);
      }

      const current = check.rows[0];
      const newTitle = input.title !== undefined ? input.title.trim() : current.title;
      const newCategory: RoutineCategory =
        input.category !== undefined ? input.category : current.category;
      const newCategoryLabel =
        input.categoryLabel !== undefined ? input.categoryLabel : current.category_label;
      const newLinkedActivityId =
        input.linkedActivityId !== undefined
          ? input.linkedActivityId
          : newCategory === 'ACTIVITY'
            ? current.linked_activity_id
            : null;
      const newIsOptional =
        input.isOptional !== undefined ? input.isOptional : Boolean(current.is_optional);
      const newTimezone =
        input.scheduleTimezone !== undefined
          ? input.scheduleTimezone
          : current.schedule_timezone || APP_TIMEZONE;

      if (newTitle.length < 2) {
        throw new AppError('VALIDATION_ERROR', 'Title must be at least 2 characters long', 400);
      }

      const meta = resolveRoutineMetadata({
        category: newCategory,
        categoryLabel: newCategoryLabel,
        linkedActivityId: newLinkedActivityId,
        isOptional: newIsOptional,
        scheduleTimezone: newTimezone,
      });

      const newDesc = input.description !== undefined ? input.description : current.description;
      const newInstructions =
        input.instructions !== undefined
          ? normalizeInstructionsInput(input.instructions, patientId)
          : current.instructions;
      const previousMediaIds = collectMediaIds(current.instructions);
      const nextMediaIds = collectMediaIds(newInstructions);
      const newNotes =
        input.notes !== undefined
          ? (typeof input.notes === 'string' && input.notes.trim() ? input.notes.trim() : null)
          : current.notes;
      const newActive = input.isActive !== undefined ? input.isActive : current.is_active;
      const newPattern = input.schedulePattern !== undefined
        ? validateAndNormalizeSchedulePattern(input.schedulePattern)
        : normalizeSchedulePattern(current.schedule_pattern);

      if (input.instructions !== undefined && nextMediaIds.length > 0) {
        await patientMediaService.assertMediaOwnedByPatient(patientId, nextMediaIds, client);
      }

      const res = await client.query(
        `UPDATE routine_definitions
         SET title = $1, category = $2, category_label = $3, linked_activity_id = $4,
             is_optional = $5, schedule_timezone = $6, description = $7,
             instructions = $8, notes = $9, schedule_pattern = $10, is_active = $11,
             updated_at = NOW()
         WHERE id = $12 AND patient_id = $13
         RETURNING *`,
        [
          newTitle,
          meta.category,
          meta.categoryLabel,
          meta.linkedActivityId,
          meta.isOptional,
          meta.scheduleTimezone,
          newDesc,
          newInstructions ? JSON.stringify(newInstructions) : null,
          newNotes,
          JSON.stringify(newPattern),
          newActive,
          routineId,
          patientId,
        ],
      );

      if (input.instructions !== undefined) {
        const nextSet = new Set(nextMediaIds);
        const removedMediaIds = previousMediaIds.filter((id) => !nextSet.has(id));
        if (removedMediaIds.length > 0) {
          await patientMediaService.cleanupUnreferencedMedia(patientId, removedMediaIds, client);
        }
      }

      await client.query(
        `UPDATE routine_occurrences
         SET status = 'CANCELLED'
         WHERE routine_id = $1
           AND status = 'SCHEDULED'
           AND scheduled_date >= (NOW() AT TIME ZONE $2)::date`,
        [routineId, meta.scheduleTimezone],
      );

      const definition = hydrateRowInstructions(res.rows[0], patientId);
      if (definition.is_active) {
        await this.materializeDefinition(definition, client);
      }

      await client.query('COMMIT');
      await this.notifyRoutineDefinitionChanged(patientId, definition.id, 'updated');
      return definition;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 3. Get Routine Definitions for a Patient (materializes the horizon first).
   */
  async getDefinitions(patientId: string, onlyActive = true) {
    await this.materializePatient(patientId);

    let sql = `SELECT * FROM routine_definitions WHERE patient_id = $1`;
    if (onlyActive) {
      sql += ` AND is_active = TRUE`;
    }
    sql += ` ORDER BY created_at DESC`;

    const res = await pool.query(sql, [patientId]);
    return res.rows.map((row) => hydrateRowInstructions(row, patientId));
  }

  /**
   * 4. Get a single Routine Definition.
   */
  async getDefinitionById(patientId: string, routineId: string) {
    const res = await pool.query(
      `SELECT * FROM routine_definitions WHERE id = $1 AND patient_id = $2`,
      [routineId, patientId],
    );
    if (!res.rows[0]) {
      throw new AppError('NOT_FOUND', 'Routine definition not found for this patient', 404);
    }
    return hydrateRowInstructions(res.rows[0], patientId);
  }

  /**
   * 5. Delete (deactivate) a Routine Definition.
   */
  async deleteDefinition(patientId: string, routineId: string) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const res = await client.query(
        `UPDATE routine_definitions
         SET is_active = FALSE, updated_at = NOW()
         WHERE id = $1 AND patient_id = $2
         RETURNING *`,
        [routineId, patientId],
      );
      if (!res.rows[0]) {
        throw new AppError('NOT_FOUND', 'Routine definition not found for this patient', 404);
      }

      await client.query(
        `UPDATE routine_occurrences
         SET status = 'CANCELLED'
         WHERE routine_id = $1
           AND status = 'SCHEDULED'
           AND scheduled_date >= ${TZ_CURRENT_DATE}`,
        [routineId],
      );

      await client.query('COMMIT');
      await this.notifyRoutineDefinitionChanged(patientId, routineId, 'deleted');
      return res.rows[0];
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 6. List Routine Occurrences for a Patient with Replacement Overdue Evaluation.
   */
  async listOccurrences(patientId: string, date?: string) {
    await this.materializePatient(patientId);
    await this.sweepOccurrenceStates(patientId);

    const res = await pool.query(
      `SELECT o.*,
              d.title,
              d.category,
              d.category_label,
              d.linked_activity_id,
              d.is_optional,
              COALESCE(NULLIF(d.schedule_timezone, ''), $3) AS schedule_timezone,
              d.description,
              d.instructions,
              d.notes,
              c.completed_by,
              cu.name AS completed_by_name,
              cu.role AS completed_by_role,
              c.completion_source,
              c.notes as completion_notes,
              c.completed_at as signed_off_at,
              c.server_received_at as completion_server_received_at,
              COALESCE(c.is_late_completion, FALSE) AS is_late_completion,
              (SELECT COUNT(*)::int FROM routine_completion_events e WHERE e.occurrence_id = o.id) AS completion_event_count
       FROM routine_occurrences o
       JOIN routine_definitions d ON o.routine_id = d.id
       LEFT JOIN routine_completions c ON o.id = c.occurrence_id
       LEFT JOIN users cu ON cu.id = c.completed_by
       WHERE o.patient_id = $1
         AND o.scheduled_date = COALESCE(
           $2::date,
           (NOW() AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $3))::date
         )
       ORDER BY o.scheduled_time ASC`,
      [patientId, date || null, APP_TIMEZONE],
    );

    return res.rows.map((row) => hydrateRowInstructions(row, patientId));
  }

  /**
   * 7. Sign off a Routine Occurrence.
   * Transactional and idempotent when clientOpId matches a prior completion event.
   * Preserves append-only history in routine_completion_events.
   */
  async signOffOccurrence(
    patientId: string,
    routineId: string,
    occurrenceId: string,
    actorUser: User,
    notes?: string,
    options?: { clientOpId?: string; clientCompletedAt?: string },
  ) {
    const clientOpId =
      typeof options?.clientOpId === 'string' && options.clientOpId.trim()
        ? options.clientOpId.trim().slice(0, 128)
        : null;
    const completedAtIso = resolveActionTimestamp(options?.clientCompletedAt).toISOString();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const occRes = await client.query(
        `SELECT * FROM routine_occurrences WHERE id = $1 FOR UPDATE`,
        [occurrenceId],
      );
      const occ = occRes.rows[0];
      if (!occ) {
        throw new AppError('NOT_FOUND', 'Routine occurrence not found', 404);
      }

      await this.assertOccurrenceActionAuthorized(client, occ, patientId, routineId, actorUser);

      if (clientOpId) {
        const existingOp = await client.query(
          `SELECT * FROM routine_completion_events
           WHERE patient_id = $1 AND event_type = 'COMPLETED' AND client_op_id = $2
           LIMIT 1`,
          [occ.patient_id, clientOpId],
        );
        if (existingOp.rows[0]) {
          const existingComp = await client.query(
            `SELECT * FROM routine_completions WHERE occurrence_id = $1 LIMIT 1`,
            [occurrenceId],
          );
          await client.query('COMMIT');
          return {
            occurrence: occ,
            completion: existingComp.rows[0] ?? null,
            event: existingOp.rows[0],
            idempotentReplay: true,
          };
        }
      }

      if (occ.status === 'COMPLETED') {
        throw new AppError('ALREADY_COMPLETED', 'This routine occurrence is already marked completed', 400);
      }
      if (occ.status === 'CANCELLED') {
        throw new AppError('INVALID_STATE', 'Cannot complete a cancelled routine occurrence', 400);
      }

      let isLateCompletion = false;
      if (occ.status === 'OVERDUE') {
        let allowOfflineRetroactive = false;
        if (clientOpId && options?.clientCompletedAt) {
          const graceCheck = await client.query(
            `SELECT
               (
                 ($2::timestamptz AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $3))
                 < (o.scheduled_date + o.scheduled_time + INTERVAL '60 minutes')
               )
               AND NOT EXISTS (
                 SELECT 1 FROM routine_occurrences n
                 WHERE n.routine_id = o.routine_id
                   AND n.status <> 'CANCELLED'
                   AND (
                     n.scheduled_date > o.scheduled_date
                     OR (n.scheduled_date = o.scheduled_date AND n.scheduled_time > o.scheduled_time)
                   )
                   AND (n.scheduled_date + n.scheduled_time) <= ($2::timestamptz AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $3))
               ) AS completed_before_overdue
             FROM routine_occurrences o
             JOIN routine_definitions d ON d.id = o.routine_id
             WHERE o.id = $1`,
            [occurrenceId, completedAtIso, APP_TIMEZONE],
          );
          allowOfflineRetroactive = Boolean(graceCheck.rows[0]?.completed_before_overdue);
        }
        if (!allowOfflineRetroactive) {
          const defRes = await client.query(
            `SELECT category FROM routine_definitions WHERE id = $1`,
            [occ.routine_id],
          );
          const routineCategory = defRes.rows[0]?.category;
          if (routineCategory && routineCategory !== 'MEDICATION') {
            isLateCompletion = true;
          } else {
            throw new AppError(
              'INVALID_STATE',
              'This overdue medication routine cannot be signed off late without care guidance',
              400,
            );
          }
        }
      }

      let completionSource: 'PATIENT_SELF' | 'CAREGIVER_ASSISTED' | 'FAMILY';
      if (actorUser.role === 'PATIENT') {
        completionSource = 'PATIENT_SELF';
      } else if (actorUser.role === 'CAREGIVER') {
        completionSource = 'CAREGIVER_ASSISTED';
      } else {
        completionSource = 'FAMILY';
      }

      const updatedOccRes = await client.query(
        `UPDATE routine_occurrences
         SET status = 'COMPLETED', completed_at = $2::timestamptz
         WHERE id = $1
         RETURNING *`,
        [occurrenceId, completedAtIso],
      );

      const compRes = await client.query(
        `INSERT INTO routine_completions (
           occurrence_id, completed_by, completion_source, notes, completed_at, server_received_at, is_late_completion
         ) VALUES ($1, $2, $3, $4, $5::timestamptz, NOW(), $6)
         ON CONFLICT (occurrence_id)
         DO UPDATE SET completed_by = EXCLUDED.completed_by,
                       completion_source = EXCLUDED.completion_source,
                       notes = EXCLUDED.notes,
                       completed_at = EXCLUDED.completed_at,
                       server_received_at = NOW(),
                       is_late_completion = EXCLUDED.is_late_completion
         RETURNING *`,
        [occurrenceId, actorUser.id, completionSource, notes || null, completedAtIso, isLateCompletion],
      );

      const eventRes = await client.query(
        `INSERT INTO routine_completion_events (
           occurrence_id, routine_id, patient_id, event_type,
           actor_id, actor_role, completion_source, reason, client_op_id, occurred_at, server_received_at, is_late_completion
         ) VALUES ($1, $2, $3, 'COMPLETED', $4, $5, $6, $7, $8, $9::timestamptz, NOW(), $10)
         RETURNING *`,
        [
          occurrenceId,
          occ.routine_id,
          occ.patient_id,
          actorUser.id,
          actorUser.role,
          completionSource,
          notes || null,
          clientOpId,
          completedAtIso,
          isLateCompletion,
        ],
      );

      await client.query('COMMIT');

      await this.emitOccurrenceUpdated(occ.patient_id, {
        occurrenceId,
        patientId: occ.patient_id,
        routineId: occ.routine_id,
        status: 'COMPLETED',
        updatedBy: actorUser.id,
        completedBy: actorUser.id,
        completedAt: compRes.rows[0].completed_at,
        isLateCompletion,
      });

      return {
        occurrence: updatedOccRes.rows[0],
        completion: compRes.rows[0],
        event: eventRes.rows[0],
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 8. Undo a completed Routine Occurrence.
   * Authorized, transactional, idempotent, and preserves full completion + correction history.
   */
  async undoOccurrence(
    patientId: string,
    routineId: string,
    occurrenceId: string,
    actorUser: User,
    reason?: string,
    options?: { clientOpId?: string; clientOccurredAt?: string },
  ) {
    const clientOpId =
      typeof options?.clientOpId === 'string' && options.clientOpId.trim()
        ? options.clientOpId.trim().slice(0, 128)
        : null;
    const cleanReason =
      typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 500) : null;
    const occurredAtIso = resolveActionTimestamp(options?.clientOccurredAt).toISOString();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const occRes = await client.query(
        `SELECT
           o.*,
           COALESCE(NULLIF(d.schedule_timezone, ''), $2) AS schedule_timezone,
           (
             o.scheduled_date < (NOW() AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $2))::date
             OR (
               o.scheduled_date = (NOW() AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $2))::date
               AND o.scheduled_time <= (NOW() AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $2))::time
             )
           ) AS slot_arrived
         FROM routine_occurrences o
         JOIN routine_definitions d ON d.id = o.routine_id
         WHERE o.id = $1
         FOR UPDATE OF o`,
        [occurrenceId, APP_TIMEZONE],
      );
      const occ = occRes.rows[0];
      if (!occ) {
        throw new AppError('NOT_FOUND', 'Routine occurrence not found', 404);
      }

      await this.assertOccurrenceActionAuthorized(client, occ, patientId, routineId, actorUser);

      if (clientOpId) {
        const existingOp = await client.query(
          `SELECT * FROM routine_completion_events
           WHERE patient_id = $1 AND event_type = 'UNDONE' AND client_op_id = $2
           LIMIT 1`,
          [occ.patient_id, clientOpId],
        );
        if (existingOp.rows[0]) {
          await client.query('COMMIT');
          return {
            occurrence: occ,
            event: existingOp.rows[0],
            undone: true,
            idempotentReplay: true,
          };
        }
      }

      if (occ.status === 'CANCELLED') {
        throw new AppError('INVALID_STATE', 'Cannot undo a cancelled routine occurrence', 400);
      }
      if (occ.status === 'OVERDUE') {
        throw new AppError('INVALID_STATE', 'Cannot undo an overdue routine occurrence', 400);
      }

      if (occ.status === 'SCHEDULED' || occ.status === 'ONGOING') {
        const prevUndo = await client.query(
          `SELECT * FROM routine_completion_events
           WHERE occurrence_id = $1 AND event_type = 'UNDONE'
           ORDER BY occurred_at DESC
           LIMIT 1`,
          [occurrenceId],
        );
        if (prevUndo.rows[0]) {
          await client.query('COMMIT');
          return {
            occurrence: occ,
            event: prevUndo.rows[0],
            undone: true,
            alreadyUndone: true,
          };
        }
        throw new AppError(
          'INVALID_STATE',
          'Cannot undo a routine occurrence that has not been completed',
          400,
        );
      }

      const restoredStatus: 'SCHEDULED' | 'ONGOING' = occ.slot_arrived ? 'ONGOING' : 'SCHEDULED';

      const eventRes = await client.query(
        `INSERT INTO routine_completion_events (
           occurrence_id, routine_id, patient_id, event_type,
           actor_id, actor_role, completion_source, reason, client_op_id, occurred_at, server_received_at
         ) VALUES ($1, $2, $3, 'UNDONE', $4, $5, NULL, $6, $7, $8::timestamptz, NOW())
         RETURNING *`,
        [
          occurrenceId,
          occ.routine_id,
          occ.patient_id,
          actorUser.id,
          actorUser.role,
          cleanReason,
          clientOpId,
          occurredAtIso,
        ],
      );

      await client.query(`DELETE FROM routine_completions WHERE occurrence_id = $1`, [occurrenceId]);

      const updatedOccRes = await client.query(
        `UPDATE routine_occurrences
         SET status = $2, completed_at = NULL
         WHERE id = $1
         RETURNING *`,
        [occurrenceId, restoredStatus],
      );

      await client.query('COMMIT');

      await this.emitOccurrenceUpdated(occ.patient_id, {
        occurrenceId,
        patientId: occ.patient_id,
        routineId: occ.routine_id,
        status: restoredStatus,
        updatedBy: actorUser.id,
        undoneBy: actorUser.id,
        undoneAt: eventRes.rows[0].occurred_at,
      });

      return {
        occurrence: updatedOccRes.rows[0],
        event: eventRes.rows[0],
        undone: true,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 9. Read chronological completion & correction audit trail for an occurrence.
   */
  async getOccurrenceHistory(patientId: string, occurrenceId: string) {
    const res = await pool.query(
      `SELECT e.*, u.name AS actor_name
       FROM routine_completion_events e
       LEFT JOIN users u ON u.id = e.actor_id
       WHERE e.occurrence_id = $1 AND e.patient_id = $2
       ORDER BY e.occurred_at ASC, e.id ASC`,
      [occurrenceId, patientId],
    );
    return res.rows;
  }

  // ─── Materialization & State Sweeps ────────────────────────────────────────

  private async getOccurrenceWindow(
    client: { query: (text: string, params?: any[]) => Promise<any> },
    horizonDays = OCCURRENCE_HORIZON_DAYS,
    timezone = APP_TIMEZONE,
  ): Promise<OccurrenceWindowSlot[]> {
    const res = await client.query(
      `SELECT to_char(d, 'YYYY-MM-DD') AS scheduled_date,
              EXTRACT(DOW FROM d)::int AS dow
       FROM generate_series(
         (NOW() AT TIME ZONE $2)::date::timestamp,
         ((NOW() AT TIME ZONE $2)::date + ($1::int - 1))::timestamp,
         interval '1 day'
       ) AS d`,
      [horizonDays, timezone],
    );
    return res.rows;
  }

  /**
   * Idempotently generate all occurrence slots for one definition over the
   * current horizon. No-op for inactive definitions.
   */
  private async materializeDefinition(definition: any, client: any = pool, horizonDays = OCCURRENCE_HORIZON_DAYS) {
    if (!definition?.is_active) return 0;

    const pattern = normalizeSchedulePattern(definition.schedule_pattern);
    const tz =
      typeof definition.schedule_timezone === 'string' && definition.schedule_timezone.trim()
        ? definition.schedule_timezone.trim()
        : APP_TIMEZONE;
    const window = await this.getOccurrenceWindow(client, horizonDays, tz);
    const dates: string[] = [];
    const times: string[] = [];

    for (const slot of window) {
      if (pattern.frequency === 'WEEKLY' && !pattern.daysOfWeek.includes(slot.dow)) {
        continue;
      }
      for (const time of pattern.times) {
        dates.push(slot.scheduled_date);
        times.push(time);
      }
    }

    if (dates.length === 0) return 0;

    const res = await client.query(
      `INSERT INTO routine_occurrences (
         routine_id, patient_id, scheduled_date, scheduled_time, status
       )
       SELECT $1::uuid, $2::uuid, slot_date::date, slot_time::time, 'SCHEDULED'
       FROM UNNEST($3::text[], $4::text[]) AS slot(slot_date, slot_time)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [definition.id, definition.patient_id, dates, times],
    );

    return res.rowCount ?? 0;
  }

  /** Materialize the occurrence horizon for every active definition of a patient. */
  async materializePatient(patientId: string, client: any = pool) {
    const defs = await client.query(
      `SELECT * FROM routine_definitions WHERE patient_id = $1 AND is_active = TRUE`,
      [patientId],
    );
    if (defs.rows.length === 0) return 0;

    let created = 0;
    for (const definition of defs.rows) {
      created += await this.materializeDefinition(definition, client);
    }
    return created;
  }

  /** Materialize the occurrence horizon for every active definition. */
  async materializeAllActive(client: any = pool) {
    const defs = await client.query(
      `SELECT * FROM routine_definitions WHERE is_active = TRUE ORDER BY patient_id`,
    );

    let created = 0;
    for (const definition of defs.rows) {
      created += await this.materializeDefinition(definition, client);
    }
    return created;
  }

  /**
   * Advance the canonical occurrence lifecycle:
   *   SCHEDULED -> ONGOING once the scheduled slot arrives.
   *   ONGOING -> OVERDUE when a later occurrence slot has arrived.
   * Completed occurrences are never touched.
   */
  async sweepOccurrenceStates(patientId?: string, client: any = pool) {
    const params: any[] = patientId ? [APP_TIMEZONE, patientId] : [APP_TIMEZONE];
    const patientFilter = patientId ? ' AND o.patient_id = $2' : '';

    const startedRes = await client.query(
      `UPDATE routine_occurrences o
       SET status = 'ONGOING', started_at = COALESCE(o.started_at, NOW())
       FROM routine_definitions d
       WHERE o.routine_id = d.id
         AND o.status = 'SCHEDULED'
         AND (
           o.scheduled_date < (NOW() AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $1))::date
           OR (
             o.scheduled_date = (NOW() AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $1))::date
             AND o.scheduled_time <= (NOW() AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $1))::time
           )
         )${patientFilter}`,
      params,
    );

    const overdueRes = await client.query(
      `UPDATE routine_occurrences o
       SET status = 'OVERDUE'
       FROM routine_definitions d
       WHERE o.routine_id = d.id
         AND o.status = 'ONGOING'
         ${patientFilter}
         AND (
           EXISTS (
             SELECT 1
             FROM routine_occurrences n
             WHERE n.routine_id = o.routine_id
               AND n.status <> 'CANCELLED'
               AND (
                 n.scheduled_date > o.scheduled_date
                 OR (n.scheduled_date = o.scheduled_date AND n.scheduled_time > o.scheduled_time)
               )
               AND (
                 n.scheduled_date < (NOW() AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $1))::date
                 OR (
                   n.scheduled_date = (NOW() AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $1))::date
                   AND n.scheduled_time <= (NOW() AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $1))::time
                 )
               )
           )
           OR (
             (o.scheduled_date + o.scheduled_time + INTERVAL '60 minutes')
             <= (NOW() AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $1))
           )
         )`,
      params,
    );

    return {
      started: startedRes.rowCount ?? 0,
      overdue: overdueRes.rowCount ?? 0,
    };
  }

  /** Cancel future SCHEDULED occurrences belonging to inactive definitions. */
  async cancelInactiveScheduled(client: any = pool) {
    const res = await client.query(
      `UPDATE routine_occurrences o
       SET status = 'CANCELLED'
       FROM routine_definitions d
       WHERE o.routine_id = d.id
         AND d.is_active = FALSE
         AND o.status = 'SCHEDULED'
         AND o.scheduled_date >= (NOW() AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $1))::date`,
      [APP_TIMEZONE],
    );
    return res.rowCount ?? 0;
  }

  /**
   * Periodic sweep: extend the horizon, cancel orphaned future slots, and
   * advance Scheduled -> Ongoing -> Overdue states.
   */
  async sweepRoutineOccurrences() {
    const materialized = await this.materializeAllActive();
    const cancelled = await this.cancelInactiveScheduled();
    const states = await this.sweepOccurrenceStates();
    return { materialized, cancelled, ...states };
  }
}

export const authoritativeRoutinesService = new AuthoritativeRoutinesService();
