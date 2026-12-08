export type ErrorParams = Record<string, string | number | boolean>;

export class AppError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly params?: ErrorParams;
  public readonly details?: unknown[];

  constructor(
    code: string,
    message: string,
    statusCode = 400,
    extra?: { params?: ErrorParams; details?: unknown[] },
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    this.params = extra?.params;
    this.details = extra?.details;
    Object.setPrototypeOf(this, AppError.prototype);
  }

  toJSON() {
    return {
      success: false,
      data: null,
      error: {
        code: this.code,
        message: this.message,
        ...(this.params ? { params: this.params } : {}),
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

// Common errors
export const Errors = {
  UNAUTHORIZED:     new AppError('UNAUTHORIZED', 'Authentication required', 401),
  FORBIDDEN:        new AppError('ROLE_NOT_PERMITTED', 'You do not have permission to perform this action', 403),
  RELATIONSHIP_REQUIRED: new AppError('RELATIONSHIP_REQUIRED', 'No active relationship with this patient', 403),
  INSUFFICIENT_TIER: new AppError('INSUFFICIENT_RELATIONSHIP_TIER', 'Your relationship tier does not permit this action', 403),
  NOT_FOUND:        new AppError('NOT_FOUND', 'Resource not found', 404),
  CONFLICT:         new AppError('CONFLICT', 'Resource already exists', 409),
  VALIDATION:       (msg: string) => new AppError('VALIDATION_ERROR', msg, 422),
  INTERNAL:         new AppError('INTERNAL_ERROR', 'An unexpected error occurred', 500),
};
