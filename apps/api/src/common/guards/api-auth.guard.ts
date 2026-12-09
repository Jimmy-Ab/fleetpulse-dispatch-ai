import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';

/**
 * Enforces API key authentication on protected dispatcher mutation endpoints.
 * In development without DISPATCHER_API_KEY configured, allows requests so local UI evaluation
 * remains frictionless unless a key is set. Production startup requires DISPATCHER_API_KEY.
 */
@Injectable()
export class ApiAuthGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const expectedKey = this.config.security.dispatcherApiKey;
    if (!expectedKey) {
      return this.config.nodeEnv !== 'production';
    }

    const request = context.switchToHttp().getRequest<Request>();
    const provided = request.header('x-api-key');
    if (!provided) {
      throw new UnauthorizedException('Missing x-api-key header');
    }

    const providedBuf = Buffer.from(provided, 'utf8');
    const expectedBuf = Buffer.from(expectedKey, 'utf8');
    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
      throw new UnauthorizedException('Invalid API key');
    }

    return true;
  }
}
