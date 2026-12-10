import type { AppConfig } from '../../src/config/app.config';
import { GeminiPlannerAdapter } from '../../src/integrations/adapters/gemini-planner.adapter';
import { GoogleCalendarAdapter } from '../../src/integrations/adapters/google-calendar.adapter';
import type { MitigationCandidate, ShipmentRecord, CorridorRiskReport } from '@fleetpulse/shared';

jest.mock('google-auth-library', () => ({
  GoogleAuth: jest.fn().mockImplementation(() => ({
    getClient: () => Promise.resolve({ getAccessToken: () => Promise.resolve('mock-access-token') }),
  })),
}));

function baseConfig(): AppConfig {
  return {
    nodeEnv: 'test',
    port: 3001,
    logLevel: 'error',
    corsOrigins: [],
    demo: { seedShipment: false },
    security: { webhookHmacSecret: 'test-secret-at-least-16-chars' },
    firestore: { mode: 'memory', projectId: 'test-project' },
    ai: { geminiApiKey: 'test-gemini-key', geminiModel: 'gemini-2.5-flash' },
    telemetry: { weatherCacheTtlMinutes: 30 },
    solver: { crossDockMaxDetourKm: 50 },
    calendar: {
      enabled: true,
      bayCalendarMap: {
        'BOLE:BAY_1': 'calendar-standard',
        'BOLE:BAY_2': 'calendar-reefer',
      },
      reeferBayIds: new Set(['BOLE:BAY_2']),
    },
    messaging: { provider: 'console', fromAddress: 'dispatch@example.com' },
  };
}

const shipment: ShipmentRecord = {
  shipmentId: 'SHIP-1',
  version: 1,
  workflowState: 'MONITORING',
  driverId: 'DRIVER-1',
  vehicleId: 'TRUCK-1',
  waypoints: [],
  coldChain: {
    isColdChain: true,
    commodityName: 'Biologics',
    minTempC: 2,
    maxTempC: 8,
    remainingExcursionMins: 90,
    cargoValueUsd: 12000,
  },
  stops: [],
  mitigationOptions: [],
  updatedAtIso: '2026-12-09T00:00:00.000Z',
};

const risk: CorridorRiskReport = {
  shipmentId: shipment.shipmentId,
  evaluatedAtIso: '2026-12-09T00:00:00.000Z',
  overallRisk: 'HIGH',
  projectedTotalDelayMins: 45,
  projectedExcursionDeltaMins: 30,
  projectedSlaPenaltyUsd: 200,
  requiresMitigation: true,
  waypointSamples: [],
};

const candidate: MitigationCandidate = {
  candidateId: 'STOP-1|BAY-2|2026-12-09T01:00:00.000Z',
  stopId: 'STOP-1',
  hubId: 'BOLE',
  hubName: 'Bole',
  bayId: 'BAY-2',
  calendarId: 'calendar-reefer',
  etaIso: '2026-12-09T01:00:00.000Z',
  windowEndIso: '2026-12-09T02:00:00.000Z',
  shiftMins: 0,
  strategyType: 'BAY_SHIFT',
  estimatedCostUsd: 0,
  projectedExcursionMins: 30,
  estimatedDelayMins: 45,
  isReeferEquipped: true,
  requiresReefer: true,
  baySlot: {
    hubId: 'BOLE',
    bayId: 'BAY-2',
    calendarId: 'calendar-reefer',
    isReeferEquipped: true,
    windowStartIso: '2026-12-09T01:00:00.000Z',
    windowEndIso: '2026-12-09T02:00:00.000Z',
    isAvailable: true,
  },
};

describe('Phase 2 planning integrations', () => {
  afterEach(() => jest.restoreAllMocks());

  it('checks only reefer-compatible bay calendars and reports an occupied bay', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ items: [{ status: 'confirmed' }] }),
    } as Response);
    const adapter = new GoogleCalendarAdapter(baseConfig());

    const result = await adapter.checkBayCapacity('BOLE', '2026-12-09T01:00:00.000Z', 60, true);

    expect(result).toHaveLength(2);
    expect(result.find((slot) => slot.bayId === 'BAY_1')).toMatchObject({
      isReeferEquipped: false,
      isAvailable: false,
    });
    expect(result.find((slot) => slot.bayId === 'BAY_2')).toMatchObject({
      isReeferEquipped: true,
      isAvailable: false,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const requestedUrl = fetchSpy.mock.calls[0][0];
    const requestedUrlString = typeof requestedUrl === 'string'
      ? requestedUrl
      : requestedUrl instanceof URL
        ? requestedUrl.href
        : requestedUrl.url;
    expect(requestedUrlString).toContain('calendar-reefer');
  });

  it('fails closed when the Google Calendar response is paginated', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ items: [], nextPageToken: 'next-page' }),
    } as Response);
    const adapter = new GoogleCalendarAdapter(baseConfig());

    await expect(adapter.checkBayCapacity('BOLE', '2026-12-09T01:00:00.000Z', 60, false))
      .rejects.toThrow('availability is ambiguous');
  });

  it('sends constrained structured output and accepts only supplied Gemini candidate IDs', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ rankedCandidateIds: [candidate.candidateId] }) }] } }],
      }),
    } as Response);
    const adapter = new GeminiPlannerAdapter(baseConfig());

    await expect(adapter.rankCandidates(shipment, risk, [candidate])).resolves.toEqual({
      rankedCandidateIds: [candidate.candidateId],
    });
    const body = fetchSpy.mock.calls[0][1]?.body;
    if (typeof body !== 'string') throw new Error('Expected serialized Gemini request body');
    const request = JSON.parse(body) as {
      generationConfig?: { responseMimeType?: string; responseSchema?: unknown };
    };
    expect(request.generationConfig?.responseMimeType).toBe('application/json');
    expect(request.generationConfig?.responseSchema).toBeDefined();
  });

  it('rejects a Gemini response that invents candidate IDs', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ rankedCandidateIds: ['made-up'] }) }] } }],
      }),
    } as Response);
    const adapter = new GeminiPlannerAdapter(baseConfig());

    await expect(adapter.rankCandidates(shipment, risk, [candidate]))
      .rejects.toThrow('failed schema or candidate validation');
  });
});
