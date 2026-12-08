import { Request, Response, NextFunction } from 'express';
import { AppError } from '../errors/AppError';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

/**
 * Validates that named route parameters (when present) are well-formed UUIDs so malformed IDs
 * fail cleanly with HTTP 422 VALIDATION_ERROR instead of triggering Postgres 22P02 500 errors.
 */
export function validateUuidParams(...paramNames: string[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    for (const name of paramNames) {
      const raw = req.params[name];
      if (raw !== undefined && !isValidUuid(raw)) {
        next(new AppError('VALIDATION_ERROR', `Invalid UUID parameter "${name}"`, 422));
        return;
      }
    }
    next();
  };
}
