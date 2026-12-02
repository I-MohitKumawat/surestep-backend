import { Router, Request, Response } from 'express';
import { authenticate, requireRoles } from '../../shared/middleware/authenticate';
import { requireRelationship } from '../../shared/middleware/requireRelationship';
import { asyncHandler } from '../../shared/utils/response';
import { AppError } from '../../shared/errors/AppError';

const router = Router();
router.use(authenticate);

const deprecatedCognitionHandler = asyncHandler(async (_req: Request, _res: Response) => {
  throw new AppError(
    'ENDPOINT_DEPRECATED',
    'Legacy clinical cognition endpoints are disabled. Use /api/v1/patients/:patientId/activities for non-clinical activities; historical records remain preserved.',
    410,
  );
});

router.post('/sessions', requireRoles('PATIENT'), deprecatedCognitionHandler);

router.get('/sessions/patient/:patientId',
  requireRoles('CAREGIVER'),
  requireRelationship('patientId', ['CAREGIVER']),
  deprecatedCognitionHandler,
);

router.get('/assessments/patient/:patientId',
  requireRelationship('patientId', ['CAREGIVER', 'GUARDIAN']),
  deprecatedCognitionHandler,
);

export default router;
