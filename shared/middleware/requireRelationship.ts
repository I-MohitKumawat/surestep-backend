import { Request, Response, NextFunction } from 'express';
import { AppError } from '../errors/AppError';
import { RelationshipType } from '../types';
import { resolvePatientAccessContext } from './careCircleGuards';

/**
 * requireRelationship — verifies the authenticated user has an active
 * canonical relationship with the patient identified by req.params.patientId
 * (or a custom param name), delegating to `resolvePatientAccessContext`.
 */
export function requireRelationship(
  paramName = 'patientId',
  allowedTypes?: RelationshipType[],
) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const patientId = req.params[paramName];
      const userId = req.user!.id;
      const userRole = req.user!.role;

      if (!patientId) {
        throw new AppError(
          'PATIENT_CONTEXT_REQUIRED',
          'A patient context is required for this operation',
          400,
        );
      }

      const access = await resolvePatientAccessContext(patientId, { id: userId, role: userRole });

      if (userRole === 'PATIENT') {
        if (access.authorized) {
          return next();
        }
        throw new AppError(
          'NOT_AUTHORIZED_FOR_PATIENT',
          'You are not authorized to access this patient',
          403,
        );
      }

      if (!access.authorized || access.relationshipTypes.length === 0) {
        throw new AppError(
          'RELATIONSHIP_REQUIRED',
          'No active Care Circle relationship or assignment for this patient',
          403,
        );
      }

      if (
        allowedTypes &&
        allowedTypes.length > 0 &&
        !access.relationshipTypes.some((type) => allowedTypes.includes(type))
      ) {
        throw new AppError(
          'INSUFFICIENT_RELATIONSHIP_TIER',
          'Your relationship tier does not permit this action',
          403,
        );
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
