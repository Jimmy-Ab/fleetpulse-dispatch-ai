import { HttpStatus } from '@nestjs/common';

export abstract class DomainException extends Error {
  abstract readonly errorCode: string;
  abstract readonly statusCode: number;

  constructor(
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class InvalidStateTransitionError extends DomainException {
  readonly errorCode = 'INVALID_STATE_TRANSITION';
  readonly statusCode = HttpStatus.CONFLICT;
}

export class OptimisticLockConflictError extends DomainException {
  readonly errorCode = 'OPTIMISTIC_LOCK_CONFLICT';
  readonly statusCode = HttpStatus.CONFLICT;
}

export class PolicyVerificationError extends DomainException {
  readonly errorCode = 'POLICY_VERIFICATION_FAILED';
  readonly statusCode = HttpStatus.UNPROCESSABLE_ENTITY;
}

export class ExternalIntegrationError extends DomainException {
  readonly errorCode = 'EXTERNAL_INTEGRATION_ERROR';
  readonly statusCode = HttpStatus.BAD_GATEWAY;
}

export class NotImplementedFeatureError extends DomainException {
  readonly errorCode = 'FEATURE_NOT_IMPLEMENTED';
  readonly statusCode = HttpStatus.NOT_IMPLEMENTED;
}
