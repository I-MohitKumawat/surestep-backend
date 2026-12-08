/**
 * SureStep — Durable Routine & Medication Reminder Scheduler
 *
 * Uses PostgreSQL (`notification_dispatch_jobs` + `FOR UPDATE SKIP LOCKED` + `dedup_key`)
 * as the authoritative outbox so reminders survive worker restarts, work identically
 * with or without Redis/BullMQ, prevent duplicate sends under concurrent workers,
 * respect definition timezone & reschedules/cancellations, suppress overdue
 * medication encouragement for patients, and revalidate access & settings at dispatch time.
 */

import pool from '../../db/config';
import { authoritativeRoutinesService } from '../routines/authoritative-routines.service';
import { createInAppNotification } from './notification.service';

const RAW_APP_TIMEZONE = (process.env.APP_TIMEZONE || 'Asia/Kolkata').trim();
const APP_TIMEZONE = /^[A-Za-z0-9_/+.-]+$/.test(RAW_APP_TIMEZONE)
  ? RAW_APP_TIMEZONE
  : 'Asia/Kolkata';

export interface RoutineSweepResult {
  ranAt: string;
  enqueuedDue: number;
  enqueuedOverdue: number;
  suppressedStale: number;
  dispatched: number;
  failed: number;
}

interface SchedulerHeartbeatState {
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastResult: RoutineSweepResult | null;
  isRunning: boolean;
}

const heartbeat: SchedulerHeartbeatState = {
  lastRunAt: null,
  lastSuccessAt: null,
  lastError: null,
  lastResult: null,
  isRunning: false,
};

async function runWithTransaction<T>(
  fn: (queryFn: (sql: string, params?: any[]) => Promise<any>) => Promise<T>,
): Promise<T> {
  const anyPool = pool as any;
  if (typeof anyPool.connect === 'function') {
    const client = await anyPool.connect();
    try {
      await client.query('BEGIN');
      const res = await fn((sql, params = []) => client.query(sql, params));
      await client.query('COMMIT');
      return res;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  return fn((sql, params = []) => pool.query(sql, params));
}

/**
 * Enqueue idempotent DUE and OVERDUE notification jobs from authoritative
 * `routine_occurrences` & `routine_definitions`, and claim/dispatch due jobs safely.
 */
export async function runRoutineReminderSweep(
  now: Date = new Date(),
  options: { skipOccurrenceStateSweep?: boolean; batchLimit?: number } = {},
): Promise<RoutineSweepResult> {
  heartbeat.isRunning = true;
  heartbeat.lastRunAt = now.toISOString();

  try {
    if (!options.skipOccurrenceStateSweep) {
      await authoritativeRoutinesService.sweepRoutineOccurrences().catch((err) => {
        console.warn('[RoutineReminderScheduler] sweepRoutineOccurrences failed:', err);
      });
    }

    const nowIso = now.toISOString();

    // 1. Suppress queued jobs whose occurrences completed, were cancelled, deactivated,
    //    or aged out of due state before dispatch.
    const suppressRes = await pool.query(
      `UPDATE notification_dispatch_jobs j
       SET status = 'SUPPRESSED',
           last_error = COALESCE(j.last_error, 'occurrence_no_longer_eligible'),
           updated_at = NOW()
       FROM routine_occurrences o
       JOIN routine_definitions d ON d.id = o.routine_id
       WHERE j.occurrence_id = o.id
         AND j.status IN ('PENDING', 'FAILED')
         AND (
           d.is_active = FALSE
           OR o.status IN ('COMPLETED', 'CANCELLED')
           OR (j.job_kind IN ('ROUTINE_DUE', 'MEDICATION_DUE') AND o.status = 'OVERDUE')
         )`,
    );
    const suppressedStale = suppressRes.rowCount ?? 0;

    // 2. Enqueue due reminders for Patient (SCHEDULED or ONGOING in [scheduled_ts, scheduled_ts + 15m])
    const enqueueDueRes = await pool.query(
      `INSERT INTO notification_dispatch_jobs (
         dedup_key, job_kind, occurrence_id, patient_id, recipient_id,
         notification_type, scheduled_for, next_attempt_at
       )
       SELECT
         CONCAT(
           CASE WHEN d.category = 'MEDICATION' THEN 'med_due' ELSE 'routine_due' END,
           ':', o.id::text, ':', o.patient_id::text, ':', o.scheduled_date::text, ':', o.scheduled_time::text
         ),
         CASE WHEN d.category = 'MEDICATION' THEN 'MEDICATION_DUE' ELSE 'ROUTINE_DUE' END,
         o.id,
         o.patient_id,
         o.patient_id,
         CASE WHEN d.category = 'MEDICATION' THEN 'MEDICATION_DUE' ELSE 'ROUTINE_DUE' END,
         ((o.scheduled_date + o.scheduled_time) AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $1)),
         NOW()
       FROM routine_occurrences o
       JOIN routine_definitions d ON d.id = o.routine_id
       JOIN users u ON u.id = o.patient_id AND u.is_active = TRUE AND u.deleted_at IS NULL
       WHERE d.is_active = TRUE
         AND o.status IN ('SCHEDULED', 'ONGOING')
         AND $2::timestamptz >= ((o.scheduled_date + o.scheduled_time) AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $1))
         AND $2::timestamptz <= ((o.scheduled_date + o.scheduled_time) AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $1)) + INTERVAL '15 minutes'
       ON CONFLICT (dedup_key) DO NOTHING`,
      [APP_TIMEZONE, nowIso],
    );
    const enqueuedDue = enqueueDueRes.rowCount ?? 0;

    // 3. Enqueue OVERDUE alerts for non-optional OVERDUE routines (60m..240m window after scheduled time)
    //    Policy:
    //    - MEDICATION overdue: Notify ONLY authorized CAREGIVER + FAMILY (NEVER encourage late medication dose to Patient)
    //    - Non-MEDICATION required overdue: Notify PATIENT + authorized CAREGIVER + FAMILY
    const overdueSql = `
      WITH overdue_occs AS (
        SELECT o.id AS occurrence_id,
               o.patient_id,
               o.scheduled_date,
               o.scheduled_time,
               d.category,
               ((o.scheduled_date + o.scheduled_time) AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $1)) AS scheduled_ts
        FROM routine_occurrences o
        JOIN routine_definitions d ON d.id = o.routine_id
        JOIN users pu ON pu.id = o.patient_id AND pu.is_active = TRUE AND pu.deleted_at IS NULL
        WHERE d.is_active = TRUE
          AND d.is_optional = FALSE
          AND o.status = 'OVERDUE'
          AND $2::timestamptz >= ((o.scheduled_date + o.scheduled_time) AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $1)) + INTERVAL '60 minutes'
          AND $2::timestamptz <= ((o.scheduled_date + o.scheduled_time) AT TIME ZONE COALESCE(NULLIF(d.schedule_timezone, ''), $1)) + INTERVAL '240 minutes'
      ),
      eligible_recipients AS (
        -- Non-medication overdue reminder to Patient (safe)
        SELECT oo.occurrence_id, oo.patient_id, oo.patient_id AS recipient_id,
               oo.scheduled_date, oo.scheduled_time, oo.scheduled_ts
        FROM overdue_occs oo
        WHERE oo.category <> 'MEDICATION'
        UNION
        -- Circle Owner
        SELECT oo.occurrence_id, oo.patient_id, c.owner_id AS recipient_id,
               oo.scheduled_date, oo.scheduled_time, oo.scheduled_ts
        FROM overdue_occs oo
        JOIN patient_circle_associations pca ON pca.patient_id = oo.patient_id
        JOIN care_circles c ON c.id = pca.circle_id AND c.terminated_at IS NULL
        JOIN users u ON u.id = c.owner_id AND u.is_active = TRUE AND u.deleted_at IS NULL AND u.role = 'FAMILY'
        WHERE c.owner_id <> oo.patient_id
        UNION
        -- Active Family Members
        SELECT oo.occurrence_id, oo.patient_id, ccm.user_id AS recipient_id,
               oo.scheduled_date, oo.scheduled_time, oo.scheduled_ts
        FROM overdue_occs oo
        JOIN patient_circle_associations pca ON pca.patient_id = oo.patient_id
        JOIN care_circles c ON c.id = pca.circle_id AND c.terminated_at IS NULL
        JOIN care_circle_members ccm ON ccm.circle_id = c.id AND ccm.role_in_circle <> 'CAREGIVER'
        JOIN users u ON u.id = ccm.user_id AND u.is_active = TRUE AND u.deleted_at IS NULL AND u.role = 'FAMILY'
        WHERE ccm.user_id <> oo.patient_id
        UNION
        -- Assigned Active / Notice-Period Caregivers
        SELECT oo.occurrence_id, oo.patient_id, cr.caregiver_id AS recipient_id,
               oo.scheduled_date, oo.scheduled_time, oo.scheduled_ts
        FROM overdue_occs oo
        JOIN patient_assignments pa ON pa.patient_id = oo.patient_id AND pa.is_active = TRUE
        JOIN caregiver_relationships cr ON cr.id = pa.relationship_id AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
        JOIN care_circles c ON c.id = cr.circle_id AND c.terminated_at IS NULL
        JOIN users u ON u.id = cr.caregiver_id AND u.is_active = TRUE AND u.deleted_at IS NULL
        WHERE cr.caregiver_id <> oo.patient_id
      )
      INSERT INTO notification_dispatch_jobs (
        dedup_key, job_kind, occurrence_id, patient_id, recipient_id,
        notification_type, scheduled_for, next_attempt_at
      )
      SELECT
        CONCAT('overdue:', er.occurrence_id::text, ':', er.recipient_id::text, ':', er.scheduled_date::text, ':', er.scheduled_time::text),
        'ROUTINE_OVERDUE',
        er.occurrence_id,
        er.patient_id,
        er.recipient_id,
        'ROUTINE_OVERDUE',
        er.scheduled_ts + INTERVAL '60 minutes',
        NOW()
      FROM eligible_recipients er
      ON CONFLICT (dedup_key) DO NOTHING`;
    const enqueueOverdueRes = await pool.query(overdueSql, [APP_TIMEZONE, nowIso]);
    const enqueuedOverdue = enqueueOverdueRes.rowCount ?? 0;

    // 4. Atomically claim due PENDING / retryable FAILED jobs using FOR UPDATE SKIP LOCKED
    const limit = Math.min(Math.max(Number(options.batchLimit || 50), 1), 200);
    const claimedJobs = await runWithTransaction(async (q) => {
      const sel = await q(
        `SELECT j.*
         FROM notification_dispatch_jobs j
         WHERE (
           (j.status = 'PENDING' AND j.next_attempt_at <= NOW())
           OR (j.status = 'FAILED' AND j.attempt_count < j.max_attempts AND j.next_attempt_at <= NOW())
         )
         ORDER BY j.next_attempt_at ASC, j.created_at ASC
         LIMIT $1
         FOR UPDATE OF j SKIP LOCKED`,
        [limit],
      );
      if (!sel.rows.length) return [] as any[];
      const ids = sel.rows.map((r: any) => r.id);
      const upd = await q(
        `UPDATE notification_dispatch_jobs
         SET status = 'PROCESSING',
             attempt_count = attempt_count + 1,
             updated_at = NOW()
         WHERE id = ANY($1::uuid[])
         RETURNING *`,
        [ids],
      );
      return upd.rows as any[];
    });

    let dispatched = 0;
    let failed = 0;
    let suppressedNow = 0;

    for (const job of claimedJobs) {
      try {
        const occRes = await pool.query(
          `SELECT o.id AS occurrence_id, o.patient_id, o.scheduled_date, o.scheduled_time, o.status AS occ_status,
                  d.id AS routine_id, d.title, d.category, d.is_optional, d.is_active, d.schedule_timezone,
                  pu.name AS patient_name,
                  ru.role AS recipient_role, ru.is_active AS recipient_active, ru.deleted_at AS recipient_deleted
           FROM routine_occurrences o
           JOIN routine_definitions d ON d.id = o.routine_id
           JOIN users pu ON pu.id = o.patient_id
           JOIN users ru ON ru.id = $2
           WHERE o.id = $1
           LIMIT 1`,
          [job.occurrence_id, job.recipient_id],
        );

        const row = occRes.rows[0];
        const isEligibleState = Boolean(
          row &&
          row.is_active === true &&
          row.recipient_active === true &&
          row.recipient_deleted == null &&
          row.occ_status !== 'COMPLETED' &&
          row.occ_status !== 'CANCELLED' &&
          !(job.job_kind !== 'ROUTINE_OVERDUE' && row.occ_status === 'OVERDUE') &&
          !(job.job_kind === 'ROUTINE_OVERDUE' && row.category === 'MEDICATION' && job.recipient_id === row.patient_id),
        );

        if (!isEligibleState) {
          await pool.query(
            `UPDATE notification_dispatch_jobs
             SET status = 'SUPPRESSED', last_error = 'occurrence_or_recipient_ineligible', updated_at = NOW()
             WHERE id = $1`,
            [job.id],
          );
          suppressedNow += 1;
          continue;
        }

        // Revalidate non-patient authorization at dispatch time
        if (job.recipient_id !== row.patient_id) {
          const authRes = await pool.query(
            `SELECT 1 FROM (
               SELECT c.owner_id AS uid
               FROM patient_circle_associations pca
               JOIN care_circles c ON c.id = pca.circle_id AND c.terminated_at IS NULL
               JOIN users u ON u.id = c.owner_id AND u.role = 'FAMILY' AND u.is_active = TRUE AND u.deleted_at IS NULL
               WHERE pca.patient_id = $1 AND c.owner_id = $2
               UNION ALL
               SELECT ccm.user_id AS uid
               FROM patient_circle_associations pca
               JOIN care_circles c ON c.id = pca.circle_id AND c.terminated_at IS NULL
               JOIN care_circle_members ccm ON ccm.circle_id = c.id AND ccm.role_in_circle <> 'CAREGIVER'
               JOIN users u ON u.id = ccm.user_id AND u.role = 'FAMILY' AND u.is_active = TRUE AND u.deleted_at IS NULL
               WHERE pca.patient_id = $1 AND ccm.user_id = $2
               UNION ALL
               SELECT cr.caregiver_id AS uid
               FROM patient_assignments pa
               JOIN caregiver_relationships cr ON cr.id = pa.relationship_id AND cr.status IN ('ACTIVE', 'NOTICE_PERIOD')
               JOIN care_circles c ON c.id = cr.circle_id AND c.terminated_at IS NULL
               WHERE pa.patient_id = $1 AND pa.is_active = TRUE AND cr.caregiver_id = $2
             ) auth_check LIMIT 1`,
            [row.patient_id, job.recipient_id],
          );
          if (!authRes.rows.length) {
            await pool.query(
              `UPDATE notification_dispatch_jobs
               SET status = 'SUPPRESSED', last_error = 'recipient_access_revoked', updated_at = NOW()
               WHERE id = $1`,
              [job.id],
            );
            suppressedNow += 1;
            continue;
          }
        }

        const timeLabel = String(row.scheduled_time || '').slice(0, 5);
        let titleKey = 'notifications.routineDueTitle';
        let bodyKey = 'notifications.routineDueBody';
        let title = `Routine Reminder: ${row.title}`;
        let body = `${row.title} is scheduled for ${timeLabel}.`;
        let priority = 'MEDIUM';

        if (job.job_kind === 'MEDICATION_DUE') {
          titleKey = 'notifications.medicationDueTitle';
          bodyKey = 'notifications.medicationDueBody';
          title = `Medication Reminder: ${row.title}`;
          body = `Scheduled medication "${row.title}" is due at ${timeLabel}.`;
          priority = 'HIGH';
        } else if (job.job_kind === 'ROUTINE_OVERDUE') {
          priority = row.category === 'MEDICATION' ? 'HIGH' : 'MEDIUM';
          if (row.category === 'MEDICATION') {
            // Only Caregiver / Family reach this branch; neutral wording never encourages a late dose.
            titleKey = 'notifications.medicationMissedTitle';
            bodyKey = 'notifications.medicationMissedBody';
            title = `Medication Window Missed · ${row.patient_name || 'Patient'}`;
            body = `Scheduled medication "${row.title}" (${timeLabel}) was not completed within the 60-minute window. Review the care plan before taking action.`;
          } else if (job.recipient_id === row.patient_id) {
            titleKey = 'notifications.routinePendingPatientTitle';
            bodyKey = 'notifications.routinePendingPatientBody';
            title = `Routine Still Pending: ${row.title}`;
            body = `"${row.title}" (${timeLabel}) is still waiting to be completed.`;
          } else {
            titleKey = 'notifications.routineOverdueTitle';
            bodyKey = 'notifications.routineOverdueBody';
            title = `Overdue Routine · ${row.patient_name || 'Patient'}`;
            body = `"${row.title}" (${timeLabel}) is overdue by more than 60 minutes.`;
          }
        }

        const notif = await createInAppNotification({
          userId: job.recipient_id,
          recipientRole: row.recipient_role,
          patientId: row.patient_id,
          notificationType: job.notification_type,
          priority,
          actionLink: `/patients/${row.patient_id}/routines`,
          titleKey,
          bodyKey,
          templateParams: {
            title: row.title,
            timeLabel,
            patientName: row.patient_name || 'Patient',
          },
          title,
          body,
          payload: {
            occurrence_id: String(row.occurrence_id),
            routine_id: String(row.routine_id),
            patient_id: String(row.patient_id),
            scheduled_date: String(row.scheduled_date),
            scheduled_time: timeLabel,
            category: String(row.category),
            route_hint: 'routine',
          },
        });

        await pool.query(
          `UPDATE notification_dispatch_jobs
           SET status = 'DISPATCHED',
               notification_id = $2,
               dispatched_at = NOW(),
               last_error = NULL,
               updated_at = NOW()
           WHERE id = $1`,
          [job.id, notif?.id ?? null],
        );
        dispatched += 1;
      } catch (err: any) {
        failed += 1;
        const attempts = Number(job.attempt_count || 1);
        const maxAttempts = Number(job.max_attempts || 3);
        const delayMinutes = Math.min(Math.pow(2, attempts), 30);
        await pool.query(
          `UPDATE notification_dispatch_jobs
           SET status = 'FAILED',
               last_error = $2,
               next_attempt_at = CASE WHEN $3 < $4 THEN NOW() + ($5::text || ' minutes')::interval ELSE next_attempt_at END,
               updated_at = NOW()
           WHERE id = $1`,
          [job.id, String(err?.message || 'dispatch_error').slice(0, 500), attempts, maxAttempts, String(delayMinutes)],
        ).catch(() => {});
      }
    }

    const result: RoutineSweepResult = {
      ranAt: nowIso,
      enqueuedDue,
      enqueuedOverdue,
      suppressedStale: suppressedStale + suppressedNow,
      dispatched,
      failed,
    };
    heartbeat.lastSuccessAt = new Date().toISOString();
    heartbeat.lastError = null;
    heartbeat.lastResult = result;
    return result;
  } catch (err: any) {
    heartbeat.lastError = String(err?.message || 'sweep_failed');
    throw err;
  } finally {
    heartbeat.isRunning = false;
  }
}

export async function getSchedulerHealth(options: { redisBullEnabled?: boolean } = {}) {
  let queueCounts = {
    pending: 0,
    processing: 0,
    failed: 0,
    suppressed: 0,
    dispatched_last_hour: 0,
  };
  try {
    const res = await pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'PENDING')::int AS pending,
         COUNT(*) FILTER (WHERE status = 'PROCESSING')::int AS processing,
         COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed,
         COUNT(*) FILTER (WHERE status = 'SUPPRESSED')::int AS suppressed,
         COUNT(*) FILTER (WHERE status = 'DISPATCHED' AND dispatched_at >= NOW() - INTERVAL '1 hour')::int AS dispatched_last_hour
       FROM notification_dispatch_jobs`,
    );
    if (res.rows[0]) {
      queueCounts = {
        pending: Number(res.rows[0].pending ?? 0),
        processing: Number(res.rows[0].processing ?? 0),
        failed: Number(res.rows[0].failed ?? 0),
        suppressed: Number(res.rows[0].suppressed ?? 0),
        dispatched_last_hour: Number(res.rows[0].dispatched_last_hour ?? 0),
      };
    }
  } catch {
    // Table may not exist in lightweight mocked contexts
  }

  return {
    healthy: !heartbeat.lastError,
    durable_outbox_backed: true,
    redis_bull_enabled: Boolean(options.redisBullEnabled),
    ...heartbeat,
    jobs: queueCounts,
  };
}
