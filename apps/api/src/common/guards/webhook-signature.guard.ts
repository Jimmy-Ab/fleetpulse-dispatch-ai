import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { verifyActionToken } from '../crypto/idempotency.util';

/**
 * Verifies signed action tokens on inbound warehouse/client webhook replies
 * so unauthenticated callers cannot inject constraints or trigger re-planning.
 */
@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const body = request.body as { actionToken?: unknown } | undefined;
    const token =
      typeof body?.actionToken === 'string'
        ? body.actionToken
        : request.header('x-fleetpulse-action-token');

    if (!token) {
      throw new UnauthorizedException('Missing inbound action token');
    }

    const verified = verifyActionToken(token, this.config.security.webhookHmacSecret);
    if (!verified) {
      throw new UnauthorizedException('Invalid or expired inbound action token');
    }

    return true;
  }
}
