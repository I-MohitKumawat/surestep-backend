import { Router } from 'express';
import { authenticate, requireRoles } from '../../shared/middleware/authenticate';
import { requireRelationship } from '../../shared/middleware/requireRelationship';
import { asyncHandler, ok } from '../../shared/utils/response';
import pool from '../../db/config';
import { Request, Response } from 'express';

const router = Router();
router.use(authenticate);

// ─── Family Digest ────────────────────────────────────────────────────────────

router.get('/family-digest/patient/:patientId',
  requireRoles('FAMILY'),
  requireRelationship('patientId'),
  asyncHandler(async (req: Request, res: Response) => {
    const { patientId } = req.params;

    const [state, occurrences, lastAlert, recentSession] = await Promise.all([
      pool.query('SELECT * FROM patient_states WHERE patient_id = $1', [patientId]),
      pool.query(
        `SELECT status, COUNT(*) as count FROM routine_occurrences
         WHERE patient_id = $1 AND scheduled_date = CURRENT_DATE GROUP BY status`,
        [patientId],
      ),
      pool.query(
        `SELECT sa.*, sz.name AS zone_name
         FROM safety_alerts sa
         LEFT JOIN safe_zones sz ON sz.id = sa.safe_zone_id
         WHERE sa.patient_id = $1
         ORDER BY sa.triggered_at DESC LIMIT 1`,
        [patientId],
      ),
      pool.query(
        `SELECT ca.* FROM cognitive_assessments ca WHERE patient_id = $1 ORDER BY period_start DESC LIMIT 1`,
        [patientId],
      ),
    ]);

    const taskSummary = Object.fromEntries(
      occurrences.rows.map((r: any) => [r.status.toLowerCase(), parseInt(r.count)]),
    );

    const rawLastAlert = lastAlert.rows[0] ?? null;
    let safeLastAlert = rawLastAlert;
    if (rawLastAlert) {
      const { authoritativeSafetyService } = await import('../alerts/authoritative-safety.service');
      const [sanitized] = await authoritativeSafetyService.sanitizeAlertsForActor([rawLastAlert], {
        id: req.user!.id,
        role: req.user!.role,
      });
      safeLastAlert = sanitized ?? null;
    }

    ok(res, {
      digest: {
        patient_state: state.rows[0] ?? null,
        today_tasks: taskSummary,
        last_alert: safeLastAlert,
        latest_assessment: recentSession.rows[0] ?? null,
      },
    });
  }),
);

// ─── Caregiver Weekly Summary ─────────────────────────────────────────────────

router.get('/caregiver-summary/patient/:patientId',
  requireRoles('CAREGIVER'),
  requireRelationship('patientId', ['CAREGIVER']),
  asyncHandler(async (req: Request, res: Response) => {
    const { patientId } = req.params;
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    const since = sevenDaysAgo.toISOString().split('T')[0];

    const [occurrences, alerts, sessions] = await Promise.all([
      pool.query(
        `SELECT status, COUNT(*) as count FROM routine_occurrences
         WHERE patient_id = $1 AND scheduled_date >= $2 GROUP BY status`,
        [patientId, since],
      ),
      pool.query(
        `SELECT alert_type, status, COUNT(*) as count FROM safety_alerts
         WHERE patient_id = $1 AND triggered_at::date >= $2 GROUP BY alert_type, status`,
        [patientId, since],
      ),
      pool.query(
        `SELECT game_type, AVG(score) as avg_score, COUNT(*) as count
         FROM game_sessions WHERE patient_id = $1 AND played_at >= $2 GROUP BY game_type`,
        [patientId, since],
      ),
    ]);

    ok(res, {
      summary: {
        period: { from: since, to: new Date().toISOString().split('T')[0] },
        task_completion: Object.fromEntries(occurrences.rows.map((r: any) => [r.status, parseInt(r.count)])),
        alerts: alerts.rows,
        cognitive_sessions: sessions.rows,
      },
    });
  }),
);

// ─── Clinical Export (Doctor) ─────────────────────────────────────────────────

router.get('/clinical-export/patient/:patientId',
  requireRoles('FAMILY'),
  requireRelationship('patientId', ['GUARDIAN']),
  asyncHandler(async (req: Request, res: Response) => {
    const { patientId } = req.params;

    const [patient, assessments, sessions] = await Promise.all([
      pool.query('SELECT u.*, pp.* FROM users u JOIN patient_profiles pp ON pp.user_id = u.id WHERE u.id = $1', [patientId]),
      pool.query('SELECT * FROM cognitive_assessments WHERE patient_id = $1 ORDER BY period_start', [patientId]),
      pool.query(
        `SELECT gs.*, array_agg(json_build_object('metric_type', gm.metric_type, 'value', gm.value) ORDER BY gm.recorded_at) as metrics
         FROM game_sessions gs LEFT JOIN game_metrics gm ON gm.session_id = gs.id
         WHERE gs.patient_id = $1 GROUP BY gs.id ORDER BY gs.played_at DESC LIMIT 50`,
        [patientId],
      ),
    ]);

    ok(res, {
      clinical_export: {
        patient: patient.rows[0] ?? null,
        assessments: assessments.rows,
        game_sessions: sessions.rows,
        exported_at: new Date().toISOString(),
      },
    });
  }),
);

export default router;
