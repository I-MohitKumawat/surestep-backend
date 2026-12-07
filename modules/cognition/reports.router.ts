import { Router } from 'express';
import { authenticate, requireRoles } from '../../shared/middleware/authenticate';
import { requireRelationship } from '../../shared/middleware/requireRelationship';
import { asyncHandler, ok } from '../../shared/utils/response';
import { AppError } from '../../shared/errors/AppError';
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

    const [stateRes, sharingRes, occurrences, lastAlert] = await Promise.all([
      pool.query('SELECT * FROM patient_states WHERE patient_id = $1', [patientId]),
      pool.query('SELECT location_sharing_enabled FROM patient_profiles WHERE user_id = $1 LIMIT 1', [patientId]),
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
    ]);

    const taskSummary = Object.fromEntries(
      occurrences.rows.map((r: any) => [r.status.toLowerCase(), parseInt(r.count)]),
    );

    const rawState = stateRes.rows[0] ?? null;
    const sharingVal = sharingRes.rows[0]?.location_sharing_enabled;
    const sharingEnabled = sharingVal === undefined || sharingVal === null ? true : Boolean(sharingVal);
    let safePatientState = rawState;
    if (rawState) {
      if (!sharingEnabled) {
        safePatientState = {
          ...rawState,
          location_sharing_enabled: false,
          location_access_allowed: false,
          location_state: 'NO_SIGNAL',
          location_freshness: 'DISABLED',
          freshness_tier: 'UNAVAILABLE',
          last_known_lat: null,
          last_known_lng: null,
          last_known_zone_id: null,
          current_zone_name: null,
          last_ping_at: null,
        };
      } else {
        safePatientState = {
          ...rawState,
          location_sharing_enabled: true,
          location_access_allowed: true,
        };
      }
    }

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
        patient_state: safePatientState,
        today_tasks: taskSummary,
        last_alert: safeLastAlert,
        latest_assessment: null,
      },
    });
  }),
);

// ─── Caregiver Weekly Summary (Deprecated legacy clinical telemetry route) ─────

router.get('/caregiver-summary/patient/:patientId',
  requireRoles('CAREGIVER'),
  requireRelationship('patientId', ['CAREGIVER']),
  asyncHandler(async (_req: Request, _res: Response) => {
    throw new AppError(
      'ENDPOINT_DEPRECATED',
      'Legacy cognitive/clinical caregiver summary endpoint is disabled. Historical data remains preserved.',
      410,
    );
  }),
);

// ─── Clinical Export (Disabled — exposed raw PII and retired clinical scores) ─

router.get('/clinical-export/patient/:patientId',
  requireRoles('FAMILY'),
  requireRelationship('patientId', ['GUARDIAN']),
  asyncHandler(async (_req: Request, _res: Response) => {
    throw new AppError(
      'ENDPOINT_DEPRECATED',
      'Legacy clinical export endpoint is disabled. Historical data remains preserved.',
      410,
    );
  }),
);

export default router;
