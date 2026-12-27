export type DomainErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'CONFLICT'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNPROCESSABLE'
  | 'INTERNAL';

/** Base class for every expected (domain) error. Maps to an HTTP status. */
export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly status: number;

  constructor(
    code: DomainErrorCode,
    status: number,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
    this.status = status;
  }
}

export class BadRequestError extends DomainError {
  constructor(message = 'The request is invalid.') {
    super('BAD_REQUEST', 400, message);
  }
}

export class UnauthorizedError extends DomainError {
  constructor(message = 'You must be signed in.') {
    super('UNAUTHORIZED', 401, message);
  }
}

export class NotFoundError extends DomainError {
  constructor(entity: string) {
    super('NOT_FOUND', 404, `${entity} not found.`);
  }
}

export class ForbiddenError extends DomainError {
  constructor(message = 'You do not have access to this resource.') {
    super('FORBIDDEN', 403, message);
  }
}

/**
 * Missing and foreign records must look identical, so an attacker cannot
 * probe for existing IDs of other users.
 */
export class OwnershipError extends NotFoundError {
  constructor(entity: string) {
    super(entity);
  }
}

export class ConflictError extends DomainError {
  constructor(message: string) {
    super('CONFLICT', 409, message);
  }
}

export class InvalidOperationError extends DomainError {
  constructor(message: string) {
    super('UNPROCESSABLE', 422, message);
  }
}

export class ValidationError extends DomainError {
  readonly issues: { path: string; message: string }[];

  constructor(message: string, issues: { path: string; message: string }[]) {
    super('BAD_REQUEST', 400, message);
    this.issues = issues;
  }
}

export class PayloadTooLargeError extends DomainError {
  constructor(limitMb: number) {
    super('PAYLOAD_TOO_LARGE', 413, `The file exceeds the ${limitMb} MB limit.`);
  }
}

/**
 * Structural check, not only instanceof: the bundler may duplicate this
 * module across chunks, which would break cross-chunk instanceof checks.
 */
export const isDomainError = (value: unknown): value is DomainError => {
  if (value instanceof DomainError) return true;
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as DomainError).code === 'string' &&
    typeof (value as DomainError).status === 'number' &&
    typeof (value as DomainError).message === 'string'
  );
};
