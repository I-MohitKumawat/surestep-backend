import { Router, Request, Response, NextFunction } from 'express';
import { authenticate, requireRoles } from '../../shared/middleware/authenticate';
import { requireRelationship } from '../../shared/middleware/requireRelationship';
import { requireActivePatientAssignment } from '../../shared/middleware/careCircleGuards';
import { asyncHandler } from '../../shared/utils/response';
import { AppError } from '../../shared/errors/AppError';
import pool from '../../db/config';

const router = Router();
router.use(authenticate);

const deprecatedAssessmentHandler = (_req: Request, _res: Response, next: NextFunction): void => {
  next(
    new AppError(
      'ENDPOINT_DEPRECATED',
      'Clinical care assessment endpoints are disabled. Historical records remain preserved in the database.',
      410,
    ),
  );
};

async function requireAssessmentPatientAccess(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { rows } = await pool.query(
      'SELECT patient_id FROM care_assessments WHERE id = $1',
      [req.params.id],
    );
    if (!rows[0]) {
      throw new AppError('NOT_FOUND', 'Assessment not found', 404);
    }

    req.params.patientId = rows[0].patient_id;
    next();
  } catch (err) {
    next(err);
  }
}

router.post('/patient/:patientId', requireRoles('CAREGIVER'), requireRelationship(), deprecatedAssessmentHandler);
router.get('/patient/:patientId', requireRelationship(), deprecatedAssessmentHandler);
router.get('/patient/:patientId/history', requireRelationship(), deprecatedAssessmentHandler);
router.get('/:id', requireAssessmentPatientAccess, requireActivePatientAssignment('patientId'), asyncHandler(async (_req: Request, _res: Response) => {
  throw new AppError(
    'ENDPOINT_DEPRECATED',
    'Clinical care assessment endpoints are disabled. Historical records remain preserved in the database.',
    410,
  );
}));

export default router;
