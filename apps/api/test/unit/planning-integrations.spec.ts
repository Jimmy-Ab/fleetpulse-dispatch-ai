import type { AppConfig } from '../../src/config/app.config';
import { GeminiPlannerAdapter } from '../../src/integrations/adapters/gemini-planner.adapter';
import { GoogleCalendarAdapter } from '../../src/integrations/adapters/google-calendar.adapter';
import type { PlannerToolbox } from '../../src/integrations/contracts/mitigation-planner.port';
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
    autopilot: { minorChanges: false },
    monitoring: { scanIntervalMinutes: 0 },
    security: { webhookHmacSecret: 'test-secret-at-least-16-chars' },
    auth: { users: [] },
    firestore: { mode: 'memory', projectId: 'test-project' },
    ai: { geminiApiKey: 'test-gemini-key', geminiModel: 'gemini-3.5-flash-lite' },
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

  function geminiReplies(...bodies: unknown[]): jest.SpyInstance {
    const queue = [...bodies];
    return jest.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response(
      JSON.stringify(queue.shift()),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )));
  }
  const textReply = (text: string) => ({ candidates: [{ content: { role: 'model', parts: [{ text }] } }] });
  function fakeToolbox(found: MitigationCandidate[]): PlannerToolbox & { calls: string[] } {
    const calls: string[] = [];
    let discovered: MitigationCandidate[] = [];
    return {
      calls,
      stopWindows: [],
      execute: (name: string) => {
        calls.push(name);
        discovered = found;
        return Promise.resolve({ ok: true, summary: `${found.length} candidates`, candidates: [] });
      },
      runStandardDiscovery: () => {
        calls.push('standard');
        discovered = found;
        return Promise.resolve();
      },
      candidates: () => discovered,
    };
  }
  function requestBody(spy: jest.SpyInstance, index: number): Record<string, unknown> {
    const init = (spy.mock.calls[index] as [unknown, RequestInit | undefined])[1];
    if (typeof init?.body !== 'string') throw new Error('Expected serialized Gemini request body');
    return JSON.parse(init.body) as Record<string, unknown>;
  }

  it('lets Gemini call discovery tools, then ranks only the discovered candidate IDs', async () => {
    const fetchSpy = geminiReplies(
      { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'checkHubBayCapacity', args: { hubId: 'BOLE' } } }] } }] },
      textReply('Discovery complete.'),
      textReply(JSON.stringify({ ranked: [{ candidateId: candidate.candidateId, reason: 'Reefer bay keeps the SLA.' }] })),
    );
    const toolbox = fakeToolbox([candidate]);

    const ranking = await new GeminiPlannerAdapter(baseConfig()).planWithTools(shipment, risk, toolbox);

    expect(ranking).toEqual({
      rankedCandidateIds: [candidate.candidateId],
      rationales: { [candidate.candidateId]: 'Reefer bay keeps the SLA.' },
      toolCalls: ['checkHubBayCapacity'],
    });
    expect(toolbox.calls).toEqual(['checkHubBayCapacity']);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(requestBody(fetchSpy, 0))).toContain('functionDeclarations');
    expect(JSON.stringify(requestBody(fetchSpy, 2))).toContain('application/json');
  });

  it('falls back to standard discovery when Gemini calls no tools', async () => {
    geminiReplies(
      textReply('No tools needed.'),
      textReply(JSON.stringify({ ranked: [{ candidateId: candidate.candidateId, reason: 'Only option.' }] })),
    );
    const toolbox = fakeToolbox([candidate]);

    const ranking = await new GeminiPlannerAdapter(baseConfig()).planWithTools(shipment, risk, toolbox);

    expect(toolbox.calls).toEqual(['standard']);
    expect(ranking.toolCalls).toEqual(['standardDiscovery']);
    expect(ranking.rankedCandidateIds).toEqual([candidate.candidateId]);
  });

  it('rejects a Gemini ranking that invents candidate IDs', async () => {
    geminiReplies(
      textReply('Done.'),
      textReply(JSON.stringify({ ranked: [{ candidateId: 'made-up', reason: 'x' }] })),
    );

    await expect(new GeminiPlannerAdapter(baseConfig()).planWithTools(shipment, risk, fakeToolbox([candidate])))
      .rejects.toThrow('failed schema or candidate validation');
  });

  it('fails clearly without a Gemini API key', async () => {
    const config = baseConfig();
    config.ai.geminiApiKey = undefined;

    await expect(new GeminiPlannerAdapter(config).planWithTools(shipment, risk, fakeToolbox([candidate])))
      .rejects.toThrow('GEMINI_API_KEY is required');
  });

  describe('dock reservation exclusivity', () => {
    const booking = {
      shipmentId: 'SHIP-1', hubId: 'BOLE', bayId: 'BAY_2', eventId: 'key-own', requiresReefer: true,
      startIso: '2026-12-09T01:00:00.000Z', endIso: '2026-12-09T02:00:00.000Z',
    };
    const fp = (id: string, created: string) => ({
      id, status: 'confirmed', created, extendedProperties: { private: { fleetpulseIdempotencyKey: id } },
    });

    function routeFetch(listed: unknown[]): { methods: string[] } {
      const methods: string[] = [];
      jest.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const method = init?.method ?? 'GET';
        methods.push(`${method} ${url.includes('/events/') ? 'event' : 'events'}`);
        const body = method === 'POST' ? fp('key-own', '2026-12-09T00:00:02.000Z')
          : url.includes('/events/') ? fp('key-own', '2026-12-09T00:00:02.000Z')
            : { items: listed };
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response);
      });
      return { methods };
    }

    it('keeps the booking when it is the earliest overlapping reservation', async () => {
      const { methods } = routeFetch([fp('key-own', '2026-12-09T00:00:02.000Z'), fp('key-later', '2026-12-09T00:00:05.000Z')]);
      const result = await new GoogleCalendarAdapter(baseConfig()).reserveDockBay('key-own', 'calendar-reefer', booking);
      expect(result).toMatchObject({ status: 'SUCCEEDED', externalReferenceId: 'key-own' });
      expect(methods).not.toContain('DELETE event');
    });

    it('withdraws its own event when an earlier FleetPulse booking holds the bay', async () => {
      const { methods } = routeFetch([fp('key-earlier', '2026-12-09T00:00:01.000Z'), fp('key-own', '2026-12-09T00:00:02.000Z')]);
      await expect(new GoogleCalendarAdapter(baseConfig()).reserveDockBay('key-own', 'calendar-reefer', booking))
        .rejects.toThrow('booked concurrently');
      expect(methods).toContain('DELETE event');
    });

    it('treats a non-FleetPulse event in the window as blocking', async () => {
      const { methods } = routeFetch([{ id: 'manual', status: 'confirmed', created: '2026-12-09T00:00:09.000Z' },
        fp('key-own', '2026-12-09T00:00:02.000Z')]);
      await expect(new GoogleCalendarAdapter(baseConfig()).reserveDockBay('key-own', 'calendar-reefer', booking))
        .rejects.toThrow('booked concurrently');
      expect(methods).toContain('DELETE event');
    });
  });
});
