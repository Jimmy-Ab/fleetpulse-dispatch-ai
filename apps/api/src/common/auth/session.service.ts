import { HttpException, HttpStatus, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { LoginResponseDto, SessionUser } from '@fleetpulse/shared';
import { APP_CONFIG, type AppConfig, type ConfiguredUser } from '../../config/app.config';
import { StructuredLoggerService } from '../logging/structured-logger.service';
import { hashPassword, verifyPassword } from './password.util';

const SESSION_TTL_MS = 12 * 60 * 60_000;
const MAX_FAILURES = 5;
const LOCKOUT_MS = 15 * 60_000;
/** Shared by the local-only demo accounts; never accepted in production. */
export const DEMO_PASSWORD = 'fleetpulse-demo';

/** Signed, stateless dispatcher sessions for the console (`Authorization: Bearer <token>`). */
@Injectable()
export class SessionService {
  private readonly users: ConfiguredUser[];
  private readonly key: Buffer;
  private readonly dummyHash = hashPassword('timing-equalizer');
  // shortcut: lockouts are per instance and reset on restart; move to Firestore if brute force across instances matters.
  private readonly failures = new Map<string, { count: number; until: number }>();

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig, logger: StructuredLoggerService) {
    // A label-derived key keeps session tokens and webhook action tokens from ever validating as each other.
    this.key = createHmac('sha256', config.security.webhookHmacSecret).update('fleetpulse-session-v1').digest();
    if (config.auth.users.length > 0 || config.nodeEnv === 'production') {
      this.users = config.auth.users;
    } else {
      const passwordHash = hashPassword(DEMO_PASSWORD);
      this.users = [
        { username: 'dispatcher', displayName: 'Demo Dispatcher', role: 'DISPATCHER', passwordHash },
        { username: 'viewer', displayName: 'Demo Viewer', role: 'VIEWER', passwordHash },
      ];
      if (config.nodeEnv !== 'test') logger.warn('DISPATCHER_USERS is empty; local demo accounts "dispatcher" and "viewer" are enabled');
    }
  }

  usesDemoAccounts(): boolean {
    return this.config.auth.users.length === 0 && this.config.nodeEnv !== 'production';
  }

  login(username: string, password: string, nowMs = Date.now()): LoginResponseDto {
    const name = username.trim().toLowerCase();
    const lock = this.failures.get(name);
    if (lock && lock.until > nowMs) {
      throw new HttpException('Too many failed sign-ins. Try again in 15 minutes.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const user = this.users.find((item) => item.username.toLowerCase() === name);
    // Hash even for unknown users so response time does not reveal which usernames exist.
    const valid = verifyPassword(password, user?.passwordHash ?? this.dummyHash) && user !== undefined;
    if (!valid || !user) {
      // until = 0 means not locked yet; an expired lock starts a fresh count.
      const count = (lock?.until && lock.until <= nowMs ? 0 : lock?.count ?? 0) + 1;
      this.failures.set(name, { count, until: count >= MAX_FAILURES ? nowMs + LOCKOUT_MS : 0 });
      throw new UnauthorizedException('Username or password is incorrect.');
    }
    this.failures.delete(name);
    const session: SessionUser = { username: user.username, displayName: user.displayName, role: user.role };
    const expiresAtMs = nowMs + SESSION_TTL_MS;
    return { token: this.sign({ ...session, exp: expiresAtMs }), expiresAtIso: new Date(expiresAtMs).toISOString(), user: session };
  }

  verify(token: string, nowMs = Date.now()): SessionUser | null {
    const [encoded, signature] = token.split('.');
    if (!encoded || !signature) return null;
    const expected = createHmac('sha256', this.key).update(encoded).digest();
    const provided = Buffer.from(signature, 'base64url');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;
    try {
      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionUser & { exp: number };
      if (typeof payload.exp !== 'number' || payload.exp <= nowMs) return null;
      // Revoked or demoted accounts lose access on the next request, not when the token expires.
      const current = this.users.find((item) => item.username === payload.username);
      if (!current || current.role !== payload.role) return null;
      return { username: current.username, displayName: current.displayName, role: current.role };
    } catch {
      return null;
    }
  }

  private sign(payload: SessionUser & { exp: number }): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    return `${encoded}.${createHmac('sha256', this.key).update(encoded).digest('base64url')}`;
  }
}
