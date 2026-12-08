import { Request, Response, NextFunction } from 'express';
import { ApiResponse } from '../types';

/**
 * Standard API response helper
 */
export function ok<T>(res: Response, data: T, status = 200): void {
  const body: ApiResponse<T> = { success: true, data };
  res.status(status).json(body);
}

export function created<T>(res: Response, data: T): void {
  ok(res, data, 201);
}

/**
 * Global error handler middleware — must be last in chain
 */
export function errorHandler(err: any, req: Request, res: Response, _next: NextFunction): void {
  console.error('[Error]', err);

  if (err?.code && err?.statusCode) {
    // AppError
    res.status(err.statusCode).json({
      success: false,
      data: null,
      error: {
        code: err.code,
        message: err.message,
        ...(err.params ? { params: err.params } : {}),
        ...(err.details ? { details: err.details } : {}),
      },
    });
    return;
  }

  // Zod validation errors (Zod v4 uses .issues; support .errors as fallback)
  if (err?.name === 'ZodError') {
    const rawIssues: any[] = Array.isArray(err.issues)
      ? err.issues
      : Array.isArray(err.errors)
        ? err.errors
        : [];
    const details = rawIssues.map((issue: any) => ({
      field: Array.isArray(issue?.path) && issue.path.length > 0 ? issue.path.join('.') : undefined,
      code: issue?.code,
      message: issue?.message,
    }));
    res.status(422).json({
      success: false,
      data: null,
      error: {
        code: 'VALIDATION_ERROR',
        message: rawIssues.map((e: any) => e?.message).filter(Boolean).join(', ') || 'Validation failed',
        ...(details.length > 0 ? { details } : {}),
      },
    });
    return;
  }

  res.status(500).json({
    success: false,
    data: null,
    error: {
      code: 'INTERNAL_ERROR',
      message: err?.message || 'An unexpected error occurred',
      detail: err?.stack,
    },
  });
}

/**
 * Async wrapper — eliminates try/catch boilerplate in route handlers
 */
export function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => Promise<any>) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
