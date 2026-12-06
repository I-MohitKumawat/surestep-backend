import { Router } from 'express';
import { authenticate } from '../../shared/middleware/authenticate';
import { requireRelationship } from '../../shared/middleware/requireRelationship';
import { asyncHandler } from '../../shared/utils/response';
import { AppError } from '../../shared/errors/AppError';

const router = Router();
router.use(authenticate);

router.get('/patient/:patientId',
  requireRelationship(),
  asyncHandler(async () => {
    throw new AppError(
      'ENDPOINT_DEPRECATED',
      'Clinical care-plan endpoint is disabled. Historical records remain preserved in the database.',
      410,
    );
  }),
);

export default router;
