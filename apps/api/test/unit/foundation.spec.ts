import { Test } from '@nestjs/testing';
import { z } from 'zod';
import { AllExceptionsFilter } from '../../src/common/errors/all-exceptions.filter';
import { AppModule } from '../../src/app.module';
import { loadAppConfig } from '../../src/config/app.config';
import {
  buildIdempotencyKey,
  signActionToken,
  verifyActionToken,
} from '../../src/common/crypto/idempotency.util';
import { HealthController } from '../../src/health/health.controller';
import { FsmService } from '../../src/modules/fsm/fsm.service';
import {
  InvalidStateTransitionError,
  OptimisticLockConflictError,
} from '../../src/common/errors/domain.exception';
import { InMemoryShipmentRepository } from '../../src/common/persistence/in-memory.repositories';
import { hashPassword } from '../../src/common/auth/password.util';

const PROD_USERS = JSON.stringify([{ username: 'amina', displayName: 'Amina T.', role: 'DISPATCHER', passwordHash: hashPassword('correct horse battery') }]);

describe('Backend architectural foundation', () => {
  it('validates environment configuration with safe development defaults', () => {
    const config = loadAppConfig({ NODE_ENV: 'test', FIRESTORE_MODE: 'memory' });
    expect(config.port).toBe(3001);
    expect(config.firestore.mode).toBe('memory');
    expect(config.ai.geminiModel).toBe('gemini-3.5-flash-lite');
  });

  it('rejects insecure production configuration at startup', () => {
    expect(() =>
      loadAppConfig({
        NODE_ENV: 'production',
        WEBHOOK_HMAC_SECRET: 'dev-only-insecure-hmac-secret-change-in-prod',
      }),
    ).toThrow(/Environment validation failed/);
    expect(() =>
      loadAppConfig({
        NODE_ENV: 'production',
        WEBHOOK_HMAC_SECRET: 'replace-with-32-plus-char-random-secret',
        DISPATCHER_API_KEY: 'replace-with-dispatcher-api-key',
      }),
    ).toThrow(/WEBHOOK_HMAC_SECRET must be replaced/);
    expect(() =>
      loadAppConfig({
        NODE_ENV: 'production',
        WEBHOOK_HMAC_SECRET: 'secure-hmac-secret-that-is-long-enough',
        DISPATCHER_API_KEY: 'dev-dispatcher-key',
      }),
    ).toThrow(/DISPATCHER_API_KEY must be a non-development secret/);
    expect(() =>
      loadAppConfig({
        NODE_ENV: 'production',
        WEBHOOK_HMAC_SECRET: 'secure-hmac-secret-that-is-long-enough',
        DISPATCHER_API_KEY: 'a'.repeat(32),
        CORS_ORIGINS: '*',
      }),
    ).toThrow(/Wildcard CORS origins are not allowed/);
  });

  it('accepts secure production persistence and credentials', () => {
    const config = loadAppConfig({
      NODE_ENV: 'production',
      FIRESTORE_MODE: 'firestore',
      GCP_PROJECT_ID: 'fleetpulse-production',
      OPENROUTESERVICE_API_KEY: 'ors-production-key',
      OPENWEATHERMAP_API_KEY: 'weather-production-key',
      GEMINI_API_KEY: 'gemini-production-key',
      GOOGLE_CALENDAR_ENABLED: 'true',
      GOOGLE_CALENDAR_BAY_MAP: '{"BOLE:BAY_2":"calendar-bay-2"}',
      GOOGLE_CALENDAR_REEFER_BAY_IDS: 'BOLE:BAY_2',
      WEBHOOK_HMAC_SECRET: 'secure-hmac-secret-that-is-long-enough',
      DISPATCHER_API_KEY: 'a'.repeat(32),
      DISPATCHER_USERS: PROD_USERS,
      CORS_ORIGINS: 'https://dispatch.example.com',
    });
    expect(config.firestore.mode).toBe('firestore');
    expect(config.auth.users.map((user) => user.username)).toEqual(['amina']);
    expect(config.calendar.reeferBayIds.has('BOLE:BAY_2')).toBe(true);
  });

  it('rejects placeholder provider credentials in production', () => {
    expect(() => loadAppConfig({
      NODE_ENV: 'production',
      GEMINI_API_KEY: 'replace-with-gemini-api-key',
    })).toThrow(/GEMINI_API_KEY is required for production mitigation planning/);
  });

  it('requires bay calendars when calendar integration is enabled', () => {
    expect(() => loadAppConfig({ GOOGLE_CALENDAR_ENABLED: 'true' })).toThrow(
      /GOOGLE_CALENDAR_BAY_MAP is required/,
    );
    expect(() =>
      loadAppConfig({ GOOGLE_CALENDAR_ENABLED: 'true', GOOGLE_CALENDAR_BAY_MAP: '{bad json}' }),
    ).toThrow(/GOOGLE_CALENDAR_BAY_MAP must be a JSON object/);
  });

  it('produces deterministic SHA-256 idempotency keys and verifiable HMAC tokens', () => {
    const k1 = buildIdempotencyKey({
      shipmentId: 'SHP-101',
      stateTransitionId: 'TR-1',
      actionType: 'reserveHubDockBay',
      targetWindow: '2026-12-10T15:30:00Z',
    });
    const k2 = buildIdempotencyKey({
      shipmentId: 'SHP-101',
      stateTransitionId: 'TR-1',
      actionType: 'reserveHubDockBay',
      targetWindow: '2026-12-10T15:30:00Z',
    });
    expect(k1).toBe(k2);
    expect(k1).toHaveLength(64);

    const secret = 'test-hmac-secret-at-least-16-chars';
    const token = signActionToken({ shipmentId: 'SHP-101', expEpochSec: 2_000_000_000 }, secret);
    const verified = verifyActionToken(token, secret, 1_700_000_000);
    expect(verified?.shipmentId).toBe('SHP-101');
    expect(verifyActionToken(`${token}tampered`, secret, 1_700_000_000)).toBeNull();
  });

  it('enforces optimistic versions for creates and updates in memory persistence', async () => {
    const repository = new InMemoryShipmentRepository();
    const shipment = {
      shipmentId: 'SHP-101',
      version: 0,
      workflowState: 'MONITORING' as const,
      driverId: 'DRV-1',
      vehicleId: 'TRK-1',
      waypoints: [],
      coldChain: {
        isColdChain: false,
        commodityName: 'General cargo',
        minTempC: 0,
        maxTempC: 0,
        remainingExcursionMins: 0,
        cargoValueUsd: 0,
      },
      stops: [],
      mitigationOptions: [],
      updatedAtIso: '2026-12-09T00:00:00.000Z',
    };

    await expect(repository.saveWithOptimisticLock(shipment, 1)).rejects.toBeInstanceOf(
      OptimisticLockConflictError,
    );
    const created = await repository.saveWithOptimisticLock(shipment, 0);
    expect(created.version).toBe(1);
    await expect(repository.saveWithOptimisticLock(shipment, 0)).rejects.toBeInstanceOf(
      OptimisticLockConflictError,
    );
  });

  it('compiles AppModule cleanly with no circular dependencies', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    const health = moduleRef.get(HealthController);
    expect(health.getHealth().status).toBe('ok');

    const fsm = moduleRef.get(FsmService);
    expect(() => fsm.assertValidTransition('MONITORING', 'EXECUTING')).toThrow(
      InvalidStateTransitionError,
    );

    await moduleRef.close();
  });

  it('returns validation failures as a 400 envelope without the rejected input', () => {
    const parsed = z.object({ optionId: z.string() }).safeParse({});
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const json = jest.fn();
    const filter = new AllExceptionsFilter({ warn: jest.fn(), error: jest.fn() } as never);
    filter.catch(parsed.error, {
      switchToHttp: () => ({
        getResponse: () => ({ status: () => ({ json }) }),
        getRequest: () => ({ headers: {}, url: '/api/shipments/SHIP-1/plan' }),
      }),
    } as never);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({
      statusCode: 400,
      errorCode: 'VALIDATION_ERROR',
      message: 'Request validation failed',
    }));
    expect(JSON.stringify(json.mock.calls[0][0])).not.toContain('received');
  });
});
