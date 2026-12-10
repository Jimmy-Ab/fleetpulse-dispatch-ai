import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { ApiErrorEnvelope } from '@fleetpulse/shared';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import { DomainException } from './domain.exception';
import { StructuredLoggerService } from '../logging/structured-logger.service';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(private readonly logger: StructuredLoggerService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const correlationIdHeader = request.headers['x-correlation-id'];
    const correlationId = Array.isArray(correlationIdHeader)
      ? correlationIdHeader[0]
      : correlationIdHeader;

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let errorCode = 'INTERNAL_SERVER_ERROR';
    let message = 'An unexpected internal error occurred';
    let details: Record<string, unknown> | undefined;

    if (exception instanceof DomainException) {
      statusCode = exception.statusCode;
      errorCode = exception.errorCode;
      message = exception.message;
      details = exception.details;
    } else if (exception instanceof ZodError) {
      statusCode = HttpStatus.BAD_REQUEST;
      errorCode = 'VALIDATION_ERROR';
      message = 'Request validation failed';
      details = {
        issues: exception.issues.map((issue) => ({
          path: issue.path.map(String).join('.'),
          code: issue.code,
        })),
      };
      this.logger.warn('Request validation failed', {
        correlationId,
        path: request.url,
        issueCount: exception.issues.length,
      });
    } else if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      errorCode = `HTTP_${statusCode}`;
      const resBody = exception.getResponse();
      message =
        typeof resBody === 'string'
          ? resBody
          : typeof resBody === 'object' && resBody !== null && 'message' in resBody
            ? String(resBody.message)
            : exception.message;
    } else if (exception instanceof Error) {
      this.logger.error('Unhandled exception', {
        correlationId,
        path: request.url,
        errorName: exception.name,
        errorMessage: exception.message,
      });
    }

    const envelope: ApiErrorEnvelope = {
      statusCode,
      errorCode,
      message,
      correlationId,
      timestampIso: new Date().toISOString(),
      ...(details ? { details } : {}),
    };

    response.status(statusCode).json(envelope);
  }
}
