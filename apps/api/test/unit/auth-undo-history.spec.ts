import { ConflictException, ForbiddenException, HttpException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { estimateDecisionValue, type ShipmentRecord } from '@fleetpulse/shared';
import { hashPassword, verifyPassword } from '../../src/common/auth/password.util';
import { DEMO_PASSWORD, SessionService } from '../../src/common/auth/session.service';
import { ANY_SIGNED_IN, ApiAuthGuard, Roles } from '../../src/common/guards/api-auth.guard';
import type { StructuredLoggerService } from '../../src/common/logging/structured-logger.service';
import type { AppConfig } from '../../src/config/app.config';
import { buildStack, EVAL_DISPATCHER, evalShipment } from '../../src/eval/eval-harness';

const logger = { warn: jest.fn() } as unknown as StructuredLoggerService;
const MINOR_RAIN = { precipitationMmPerHr: 5.5, windSpeedKph: 0, ambientTempC: 8 };

function authConfig(patch: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: 'test',
    security: { webhookHmacSecret: 'test-secret-at-least-16-chars', dispatcherApiKey: 'k'.repeat(32) },
    auth: { users: [] },
    ...patch,
  } as AppConfig;
}

describe('Passwords and sessions', () => {
  it('verifies scrypt hashes and rejects wrong or malformed ones', () => {
    const stored = hashPassword('a long passphrase');
    expect(stored).toMatch(/^scrypt\$/);
    expect(verifyPassword('a long passphrase', stored)).toBe(true);
    expect(verifyPassword('a long passphrasf', stored)).toBe(false);
    expect(verifyPassword('anything', 'not-a-hash')).toBe(false);
  });

  it('signs in demo accounts outside production and returns a verifiable session', () => {
    const sessions = new SessionService(authConfig(), logger);
    const login = sessions.login('Dispatcher', DEMO_PASSWORD);
    expect(login.user).toEqual({ username: 'dispatcher', displayName: 'Demo Dispatcher', role: 'DISPATCHER' });
    expect(sessions.verify(login.token)).toEqual(login.user);
    expect(sessions.verify(login.token.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')))).toBeNull();
    expect(sessions.verify(login.token, Date.now() + 13 * 60 * 60_000)).toBeNull();
  });

  it('never offers demo accounts in production', () => {
    const sessions = new SessionService(authConfig({ nodeEnv: 'production' }), logger);
    expect(sessions.usesDemoAccounts()).toBe(false);
    expect(() => sessions.login('dispatcher', DEMO_PASSWORD)).toThrow(UnauthorizedException);
  });

  it('locks a username for 15 minutes after five wrong passwords', () => {
    const sessions = new SessionService(authConfig(), logger);
    const now = Date.now();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(() => sessions.login('viewer', 'wrong', now)).toThrow(UnauthorizedException);
    }
    const locked = (() => { try { sessions.login('viewer', DEMO_PASSWORD, now); } catch (error) { return error; } })();
    expect(locked).toBeInstanceOf(HttpException);
    expect((locked as HttpException).getStatus()).toBe(429);
    expect(sessions.login('viewer', DEMO_PASSWORD, now + 16 * 60_000).user.role).toBe('VIEWER');
  });

  it('drops a session when its account is removed from DISPATCHER_USERS', () => {
    const user = { username: 'amina', displayName: 'Amina', role: 'DISPATCHER' as const, passwordHash: hashPassword('correct horse battery') };
    const token = new SessionService(authConfig({ auth: { users: [user] } }), logger).login('amina', 'correct horse battery').token;
    const other = { ...user, username: 'bekele' };
    expect(new SessionService(authConfig({ auth: { users: [other] } }), logger).verify(token)).toBeNull();
  });
});

class Routes {
  defaultRoute() {}
  @Roles(...ANY_SIGNED_IN) readRoute() {}
  @Roles('DISPATCHER') approveRoute() {}
}

describe('ApiAuthGuard roles', () => {
  const config = authConfig();
  const sessions = new SessionService(config, logger);
  const guard = new ApiAuthGuard(config, sessions, new Reflector());
  const viewer = `Bearer ${sessions.login('viewer', DEMO_PASSWORD).token}`;
  const dispatcher = `Bearer ${sessions.login('dispatcher', DEMO_PASSWORD).token}`;

  function context(route: keyof Routes, headers: Record<string, string>): ExecutionContext {
    const request = { header: (name: string) => headers[name.toLowerCase()] };
    return {
      getHandler: () => Object.getOwnPropertyDescriptor(Routes.prototype, route)?.value as () => void,
      getClass: () => Routes,
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  }

  it('lets viewers read but not change anything', () => {
    expect(guard.canActivate(context('readRoute', { authorization: viewer }))).toBe(true);
    expect(() => guard.canActivate(context('defaultRoute', { authorization: viewer }))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(context('approveRoute', { authorization: viewer }))).toThrow(ForbiddenException);
  });

  it('accepts the service key for automation but never for approvals', () => {
    const key = { 'x-api-key': 'k'.repeat(32) };
    expect(guard.canActivate(context('defaultRoute', key))).toBe(true);
    expect(() => guard.canActivate(context('approveRoute', key))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(context('defaultRoute', { 'x-api-key': 'wrong' }))).toThrow(UnauthorizedException);
  });

  it('requires sign-in and accepts dispatchers everywhere', () => {
    expect(() => guard.canActivate(context('readRoute', {}))).toThrow(UnauthorizedException);
    expect(guard.canActivate(context('approveRoute', { authorization: dispatcher }))).toBe(true);
  });
});

describe('Autopilot undo and shipment history', () => {
  async function autopilotRun() {
    const stack = buildStack({ weather: MINOR_RAIN, autopilot: true });
    await stack.seed(evalShipment('SHIP-UNDO', 50));
    const plan = await stack.workflow.planMitigation('SHIP-UNDO');
    expect(plan.autoExecuted).toBe(true);
    return stack;
  }
  const decisions = (stack: Awaited<ReturnType<typeof autopilotRun>>) => stack.stream.events
    .filter((event) => event.type === 'DECISION_RECORDED')
    .map((event) => event.payload);

  it('reverses every autopilot action inside the window and records who undid it', async () => {
    const stack = await autopilotRun();
    expect(stack.calendar.bookings.some((booking) => !booking.cancelled)).toBe(true);

    const undone = await stack.dispatch.undoAutopilot('SHIP-UNDO', EVAL_DISPATCHER);

    expect(undone).toMatchObject({ workflowState: 'COMPENSATED_FAILURE', undoneBy: 'Eval Dispatcher' });
    expect(stack.calendar.bookings.every((booking) => booking.cancelled)).toBe(true);
    expect(decisions(stack).map((item) => [item.kind, item.mode, item.decidedBy])).toEqual([
      ['EXECUTED', 'AUTOPILOT', 'FleetPulse autopilot (minor-change policy)'],
      ['UNDONE', 'DISPATCHER', 'Eval Dispatcher'],
    ]);
    await expect(stack.dispatch.undoAutopilot('SHIP-UNDO', EVAL_DISPATCHER)).rejects.toBeInstanceOf(ConflictException);
    // A fresh plan can start after an undo.
    await expect(stack.dispatch.planMitigation('SHIP-UNDO')).resolves.toBeDefined();
  });

  it('refuses an undo after the window closes', async () => {
    const stack = await autopilotRun();
    const done = await stack.load('SHIP-UNDO');
    await stack.repo.saveWithOptimisticLock({ ...done, executionCompletedAtIso: new Date(Date.now() - 16 * 60_000).toISOString() }, done.version);
    await expect(stack.dispatch.undoAutopilot('SHIP-UNDO', EVAL_DISPATCHER)).rejects.toThrow(/undo window has closed/);
    expect(stack.calendar.bookings.some((booking) => !booking.cancelled)).toBe(true);
  });

  it('refuses to undo a dispatcher-approved plan', async () => {
    const stack = buildStack({ weather: MINOR_RAIN });
    await stack.seed(evalShipment('SHIP-MANUAL', 50));
    await stack.dispatch.planMitigation('SHIP-MANUAL');
    await stack.dispatch.approveMitigation('SHIP-MANUAL', { optionId: 'OPTION_A' }, EVAL_DISPATCHER);
    expect((await stack.load('SHIP-MANUAL')).approvedBy).toBe('Eval Dispatcher');
    await expect(stack.dispatch.undoAutopilot('SHIP-MANUAL', EVAL_DISPATCHER)).rejects.toThrow(/Only a completed autopilot action/);
  });

  it('serves the stored activity oldest first, including decisions', async () => {
    const stack = await autopilotRun();
    await new Promise((resolve) => setImmediate(resolve));
    const history = await stack.dispatch.getHistory('SHIP-UNDO');
    expect(history.events.length).toBe(stack.stream.events.length);
    expect(history.events.map((event) => event.type)).toContain('DECISION_RECORDED');
    expect((await stack.dispatch.getHistory('SHIP-UNDO', '2')).events).toEqual(history.events.slice(-2));
    await expect(stack.dispatch.getHistory('NOPE')).rejects.toThrow(/not found/);
  });
});

describe('estimateDecisionValue', () => {
  const shipment = { coldChain: { isColdChain: true, remainingExcursionMins: 60, cargoValueUsd: 50_000 } } as ShipmentRecord;
  const risk = { projectedTotalDelayMins: 90, projectedExcursionDeltaMins: 70, projectedSlaPenaltyUsd: 2_000 };

  it('counts avoided penalty and spoilage minus the option cost', () => {
    expect(estimateDecisionValue(shipment, { slaPreserved: true, estimatedCostUsd: 300, projectedExcursionMins: 20 }, risk))
      .toEqual({ penaltyAvoidedUsd: 2_000, spoilageAvoidedUsd: 50_000, netSavingUsd: 51_700 });
  });

  it('claims nothing the option does not actually prevent', () => {
    expect(estimateDecisionValue(shipment, { slaPreserved: false, estimatedCostUsd: 300, projectedExcursionMins: 65 }, risk))
      .toEqual({ penaltyAvoidedUsd: 0, spoilageAvoidedUsd: 0, netSavingUsd: -300 });
  });
});
