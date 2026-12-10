import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import type { SessionUser, UserRole } from '@fleetpulse/shared';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { SessionService } from '../auth/session.service';

const ROLES_KEY = 'fleetpulse:roles';
export const ANY_SIGNED_IN: UserRole[] = ['VIEWER', 'DISPATCHER', 'SERVICE'];

/** Roles allowed on a guarded route. Without it, ApiAuthGuard allows DISPATCHER and SERVICE. */
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);

/** The authenticated principal that ApiAuthGuard attached to the request. */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext): SessionUser =>
  context.switchToHttp().getRequest<Request & { user: SessionUser }>().user);

/**
 * Authenticates a signed-in person (`Authorization: Bearer <session>`) or the machine key (`x-api-key`,
 * role SERVICE, for telematics feeds and Cloud Scheduler), then checks the route's roles.
 */
@Injectable()
export class ApiAuthGuard implements CanActivate {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly sessions: SessionService,
    private readonly reflector: Reflector,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request & { user?: SessionUser }>();
    const user = this.authenticate(request);
    const allowed = this.reflector.getAllAndOverride<UserRole[] | undefined>(ROLES_KEY, [context.getHandler(), context.getClass()])
      ?? ['DISPATCHER', 'SERVICE'];
    if (!allowed.includes(user.role)) {
      throw new ForbiddenException(`${user.role === 'VIEWER' ? 'Viewer accounts' : 'This account'} cannot do this. Ask a dispatcher.`);
    }
    request.user = user;
    return true;
  }

  private authenticate(request: Request): SessionUser {
    const bearer = /^Bearer\s+(.+)$/i.exec(request.header('authorization') ?? '')?.[1];
    if (bearer) {
      const user = this.sessions.verify(bearer.trim());
      if (!user) throw new UnauthorizedException('Your session has expired. Sign in again.');
      return user;
    }
    const provided = request.header('x-api-key');
    const expected = this.config.security.dispatcherApiKey;
    if (provided && expected) {
      const providedBuf = Buffer.from(provided, 'utf8');
      const expectedBuf = Buffer.from(expected, 'utf8');
      if (providedBuf.length === expectedBuf.length && timingSafeEqual(providedBuf, expectedBuf)) {
        return { username: 'service', displayName: 'Service key', role: 'SERVICE' };
      }
      throw new UnauthorizedException('Invalid API key');
    }
    throw new UnauthorizedException('Sign in to continue.');
  }
}
