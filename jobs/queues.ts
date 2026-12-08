/**
 * Bull Job Queue — Background Workers
 *
 * Active Queues:
 *  1. dailyOrientationCheck  — fires at 7:00am IST for each patient
 *  2. routineStateSweep      — every 15 min: materializes routine occurrence
 *                              horizons, advances Scheduled/Ongoing/Overdue,
 *                              and expires caregiver notice periods
 *  3. careRequestExpirySweep — every 15 min: expires stale PENDING care requests
 */

import Bull from 'bull';
import pool from '../db/config';

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const JOB_TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Kolkata';

function getLocalDateYYYYMMDD(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: JOB_TIMEZONE }).format(date);
}

const opts = { redis: REDIS_URL };

// ─── Queue Definitions ────────────────────────────────────────────────────────

export const orientationQueue       = new Bull('daily-orientation',   opts);
export const routineSweepQueue      = new Bull('routine-sweep',       opts);
export const routineReminderQueue   = new Bull('routine-reminder',    opts);
export const careRequestExpiryQueue = new Bull('care-request-expiry', opts);
export const digestDailyQueue       = new Bull('family-digest-daily', opts);
export const digestWeeklyQueue      = new Bull('family-digest-weekly', opts);

// ─── Processors ───────────────────────────────────────────────────────────────

/** Daily orientation: queue a SCHEDULED voice message for each active patient */
orientationQueue.process(async (job) => {
  const { patientId } = job.data;
  console.log(`[orientation] Processing patient ${patientId}`);

  // Check: hasn't had orientation today yet
  const today = getLocalDateYYYYMMDD();
  const alreadySent = await pool.query(
    `SELECT id FROM voice_messages
     WHERE patient_id = $1 AND trigger_type = 'SCHEDULED'
       AND created_at::date = $2 LIMIT 1`,
    [patientId, today],
  );
  if (alreadySent.rows[0]) return { skipped: true };

  // Fetch patient name and app_locale for script
  const user = await pool.query('SELECT name, preferred_language, app_locale FROM users WHERE id = $1', [patientId]);
  if (!user.rows[0]) return;

  const { name, app_locale, preferred_language } = user.rows[0];
  const { getOrientationScript } = await import('../shared/i18n/notifications');
  const script = getOrientationScript(app_locale || preferred_language, name, new Date());

  await pool.query(
    `INSERT INTO voice_messages (patient_id, trigger_type, script, status)
     VALUES ($1, 'SCHEDULED', $2, 'QUEUED')`,
    [patientId, script],
  );

  return { queued: true };
});

/** Routine sweep: canonical occurrence materialization + lifecycle + notice expiry */
routineSweepQueue.process(async (_job) => {
  const { authoritativeRoutinesService } = await import('../modules/routines/authoritative-routines.service');
  const routineResult = await authoritativeRoutinesService.sweepRoutineOccurrences();

  const { caregiverRelationshipsService } = await import('../modules/care-circles/caregiver-relationships.service');
  const noticeResult = await caregiverRelationshipsService.processExpiredNotices();

  return {
    ...routineResult,
    noticesTransitioned: noticeResult.transitionedCount,
  };
});

/** Routine & medication reminder scheduler (durable PG outbox dispatch) */
routineReminderQueue.process(async (_job) => {
  const { runRoutineReminderSweep } = await import('../modules/notifications/routine-reminder.scheduler');
  return runRoutineReminderSweep(new Date());
});

/** Care Request Expiry sweep: marks expired PENDING requests and notifies requesters every 15 min */
careRequestExpiryQueue.process(async (_job) => {
  try {
    const { sweepExpiredCareRequests } = await import('../modules/care-requests/care-requests.service');
    const expiredCount = await sweepExpiredCareRequests();
    if (expiredCount > 0) {
      console.log(`[careRequestExpiryQueue] Automatically expired ${expiredCount} care requests`);
    }
    return { expiredCount };
  } catch (err) {
    console.error('[careRequestExpiryQueue] Failed in care request expiry sweep:', err);
    throw err;
  }
});

/** Digest queues: non-clinical daily and weekly family summary updates */
digestDailyQueue.process(async () => {
  const { runDigestSweep } = await import('../modules/notifications/notification.service');
  return runDigestSweep('DAILY');
});

digestWeeklyQueue.process(async () => {
  const { runDigestSweep } = await import('../modules/notifications/notification.service');
  return runDigestSweep('WEEKLY');
});

// ─── Schedule Jobs ────────────────────────────────────────────────────────────

export async function scheduleJobs() {
  // Clear previous repeatable schedules before re-registering
  await Promise.all([
    routineSweepQueue.removeRepeatable({ cron: '*/15 * * * *', tz: JOB_TIMEZONE }),
    routineReminderQueue.removeRepeatable({ cron: '* * * * *', tz: JOB_TIMEZONE }),
    careRequestExpiryQueue.removeRepeatable({ cron: '*/15 * * * *', tz: JOB_TIMEZONE }),
    digestDailyQueue.removeRepeatable({ cron: '0 20 * * *', tz: JOB_TIMEZONE }),
    digestWeeklyQueue.removeRepeatable({ cron: '0 20 * * 0', tz: JOB_TIMEZONE }),
  ]).catch(() => {});

  // In V1 authoritative architecture: routine occurrence materialization runs every 15 min,
  // durable reminder/overdue dispatch sweeps every 1 min, and care requests expire after 48h.
  await Promise.all([
    careRequestExpiryQueue.add({}, {
      repeat: { cron: '*/15 * * * *', tz: JOB_TIMEZONE },
      jobId: 'care-request-expiry-repeat',
    }),
    routineSweepQueue.add({}, {
      repeat: { cron: '*/15 * * * *', tz: JOB_TIMEZONE },
      jobId: 'routine-sweep-repeat',
    }),
    routineReminderQueue.add({}, {
      repeat: { cron: '* * * * *', tz: JOB_TIMEZONE },
      jobId: 'routine-reminder-repeat',
    }),
    digestDailyQueue.add({}, {
      repeat: { cron: '0 20 * * *', tz: JOB_TIMEZONE },
      jobId: 'family-digest-daily-repeat',
    }),
    digestWeeklyQueue.add({}, {
      repeat: { cron: '0 20 * * 0', tz: JOB_TIMEZONE },
      jobId: 'family-digest-weekly-repeat',
    }),
  ]);

  console.log('[Jobs] Canonical background job queues scheduled (routine sweep, routine reminder outbox, care request expiry, daily/weekly digests)');
}

/**
 * Queue morning orientation for a specific patient.
 * Called by the awareness engine on first app open of the day.
 */
export async function queueOrientationForPatient(patientId: string) {
  await orientationQueue.add({ patientId }, {
    jobId: `orientation:${patientId}:${getLocalDateYYYYMMDD()}`,
    removeOnComplete: true,
    removeOnFail: false,
  });
}

// Error handlers
orientationQueue.on('failed', (job, err) => console.error(`[orientation:failed] ${job.id}`, err));
routineSweepQueue.on('failed', (job, err) => console.error(`[routineSweep:failed] ${job.id}`, err));
routineReminderQueue.on('failed', (job, err) => console.error(`[routineReminder:failed] ${job.id}`, err));
careRequestExpiryQueue.on('failed', (job, err) => console.error(`[careRequestExpiry:failed] ${job.id}`, err));
digestDailyQueue.on('failed', (job, err) => console.error(`[digestDaily:failed] ${job.id}`, err));
digestWeeklyQueue.on('failed', (job, err) => console.error(`[digestWeekly:failed] ${job.id}`, err));
