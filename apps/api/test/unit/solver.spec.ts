import type {
  BayScheduleRowDto,
  BaySlot,
  CorridorRiskReport,
  MitigationCandidate,
  ShipmentRecord,
} from '@fleetpulse/shared';
import type { BayCapacityPort } from '../../src/integrations/contracts/calendar.port';
import type { MitigationPlannerPort, PlannerToolbox } from '../../src/integrations/contracts/mitigation-planner.port';
import { PolicyVerifierService } from '../../src/modules/solver/policy-verifier.service';
import { SolverService } from '../../src/modules/solver/solver.service';
import type { StreamService } from '../../src/modules/stream/stream.service';
import type { AppConfig } from '../../src/config/app.config';
import type { ResourceDiscoveryPort } from '../../src/integrations/contracts/resource-discovery.port';

function fixture() {
  const now = Date.now();
  const shipment: ShipmentRecord = {
    shipmentId: 'SHIP-1',
    version: 1,
    workflowState: 'MONITORING',
    driverId: 'DRIVER-1',
    vehicleId: 'TRUCK-1',
    waypoints: [
      { lat: 8.98, lng: 38.75, label: 'Origin' },
      { lat: 8.9, lng: 38.8, label: 'Destination' },
    ],
    coldChain: {
      isColdChain: true,
      commodityName: 'Biologics',
      minTempC: 2,
      maxTempC: 8,
      remainingExcursionMins: 100,
      cargoValueUsd: 14000,
    },
    stops: [{
      stopId: 'STOP-1',
      sequence: 1,
      hubId: 'BOLE',
      hubName: 'Bole Logistics Hub',
      location: { lat: 8.98, lng: 38.75 },
      scheduledArrivalIso: new Date(now + 60 * 60_000).toISOString(),
      windowEndIso: new Date(now + 3 * 60 * 60_000).toISOString(),
      requiresReefer: true,
      latePenaltyUsd: 500,
      status: 'PENDING',
    }],
    mitigationOptions: [],
    updatedAtIso: new Date(now).toISOString(),
  };
  const riskReport: CorridorRiskReport = {
    shipmentId: shipment.shipmentId,
    evaluatedAtIso: new Date(now).toISOString(),
    overallRisk: 'HIGH',
    projectedTotalDelayMins: 25,
    projectedExcursionDeltaMins: 20,
    projectedSlaPenaltyUsd: 500,
    requiresMitigation: true,
    waypointSamples: [],
  };
  const calendar: jest.Mocked<BayCapacityPort> = {
    checkBayCapacity: jest.fn((hubId, windowStartIso, durationMins, _requiresReefer) => Promise.resolve([{
      hubId,
      bayId: 'BAY-2',
      calendarId: 'calendar-bay-2',
      isReeferEquipped: true,
      windowStartIso,
      windowEndIso: new Date(Date.parse(windowStartIso) + durationMins * 60_000).toISOString(),
      isAvailable: true,
    }])),
    listBayBookings: jest.fn((_hubId: string, _start: string, _end: string) => Promise.resolve<BayScheduleRowDto[]>([])),
  };
  // The fake planner runs the standard discovery tools, records what it saw, then ranks with `pick`.
  const seen: MitigationCandidate[][] = [];
  const ranking = {
    pick: (candidates: MitigationCandidate[]) => candidates.slice(0, 3).map((candidate) => candidate.candidateId),
  };
  const planner: jest.Mocked<MitigationPlannerPort> = {
    planWithTools: jest.fn(async (_shipment: ShipmentRecord, _risk: CorridorRiskReport, toolbox: PlannerToolbox) => {
      await toolbox.runStandardDiscovery();
      const candidates = toolbox.candidates();
      seen.push(candidates);
      return { rankedCandidateIds: ranking.pick(candidates) };
    }),
  };
  const stream = { emit: jest.fn() } as unknown as StreamService;
  const config = { solver: { crossDockMaxDetourKm: 50 } } as AppConfig;
  const resourceDiscovery = {
    findColdStorageCrossDocks: () => Promise.resolve([]),
    queryStandbyFleetCandidates: () => Promise.resolve([]),
  } as ResourceDiscoveryPort;
  const routing = { extractCorridorWaypoints: jest.fn() };
  const service = new SolverService(
    config, calendar, planner, resourceDiscovery, routing, new PolicyVerifierService(), stream,
  );
  return { service, shipment, riskReport, calendar, planner, stream, routing, seen, ranking };
}

function configureTwoStopScenario(state: ReturnType<typeof fixture>): void {
  const now = Date.now();
  state.shipment.currentLocation = { lat: 8.54, lng: 39.27 };
  state.shipment.currentLocationObservedAtIso = new Date(now - 1_000).toISOString();
  state.shipment.remainingRouteDurationMins = 100;
  Object.assign(state.shipment.stops[0], {
    stopId: 'STOP-1', sequence: 1, hubId: 'HUB-1', hubName: 'Hub One',
    location: { lat: 8.98, lng: 38.79 }, serviceDurationMins: 20,
    scheduledArrivalIso: new Date(now + 60 * 60_000).toISOString(),
    windowEndIso: new Date(now + 5 * 60 * 60_000).toISOString(),
  });
  state.shipment.stops.push({
    stopId: 'STOP-2', sequence: 2, hubId: 'HUB-2', hubName: 'Hub Two',
    location: { lat: 8.65, lng: 39.12 }, serviceDurationMins: 20,
    scheduledArrivalIso: new Date(now + 60 * 60_000).toISOString(),
    windowEndIso: new Date(now + 5 * 60 * 60_000).toISOString(),
    requiresReefer: true, latePenaltyUsd: 500, status: 'PENDING',
  });
  state.routing.extractCorridorWaypoints.mockImplementation((origin, destination) => {
    let durationMins = 20;
    if (origin.lng === 39.27 && destination.lng === 38.79) durationMins = 130;
    if (origin.lng === 39.27 && destination.lng === 39.12) durationMins = 60;
    if (origin.lng === 38.79 && destination.lng === 39.12) durationMins = 75;
    if (origin.lng === 39.12 && destination.lng === 38.79) durationMins = 75;
    return Promise.resolve({ polyline: '', waypoints: [], durationMins });
  });
}

describe('SolverService', () => {
  it('returns only calendar-backed, policy-verified reefer bay options', async () => {
    const { service, shipment, riskReport, calendar, planner, stream } = fixture();

    const options = await service.generateMitigationOptions(shipment, riskReport);

    expect(calendar.checkBayCapacity.mock.calls.length).toBeGreaterThan(0);
    expect(calendar.checkBayCapacity.mock.calls[0]).toEqual([
      'BOLE',
      expect.any(String),
      60,
      true,
    ]);
    expect(planner.planWithTools.mock.calls.length).toBe(1);
    expect(options.length).toBeGreaterThan(0);
    expect(options.length).toBeLessThanOrEqual(3);
    expect(options.every((option) => option.verifierPassed)).toBe(true);
    expect(options.every((option) => option.assignedBayId === 'BAY-2')).toBe(true);
    expect(options.every((option) => option.strategyType === 'BAY_SHIFT')).toBe(true);
    expect((stream.emit as jest.Mock).mock.calls.length).toBeGreaterThan(0);
  });

  it('resequences stops using measured travel times when every bay and delivery window is feasible', async () => {
    const state = fixture();
    configureTwoStopScenario(state);
    state.ranking.pick = (candidates) => [
      candidates.find((candidate) => candidate.strategyType === 'BAY_SHIFT_RESEQUENCE')?.candidateId ?? 'missing',
    ];

    const options = await state.service.generateMitigationOptions(state.shipment, state.riskReport);

    expect(options).toHaveLength(1);
    expect(options[0].strategyType).toBe('BAY_SHIFT_RESEQUENCE');
    expect(options[0].plannedStopSequence).toEqual(['STOP-2', 'STOP-1']);
    expect(options[0].plannedStopAppointments).toHaveLength(2);
    expect(options[0].verifierPassed).toBe(true);
    expect(state.routing.extractCorridorWaypoints).toHaveBeenCalledTimes(4);
  });

  it('does not resequence when any required stop bay is unavailable', async () => {
    const state = fixture();
    configureTwoStopScenario(state);
    state.calendar.checkBayCapacity.mockImplementation((hubId, windowStartIso, durationMins) => Promise.resolve(
      hubId === 'HUB-2' ? [] : [{
        hubId, bayId: 'BAY-2', calendarId: `calendar-${hubId}`, isReeferEquipped: true,
        windowStartIso, windowEndIso: new Date(Date.parse(windowStartIso) + durationMins * 60_000).toISOString(),
        isAvailable: true,
      }],
    ));

    await state.service.generateMitigationOptions(state.shipment, state.riskReport);

    const candidates = state.seen[0] ?? [];
    expect(candidates.some((candidate) => candidate.strategyType === 'BAY_SHIFT_RESEQUENCE')).toBe(false);
  });

  it('does not resequence when a changed order breaches any delivery window', async () => {
    const state = fixture();
    configureTwoStopScenario(state);
    state.shipment.stops[1].windowEndIso = new Date(Date.now() + 30 * 60_000).toISOString();

    await state.service.generateMitigationOptions(state.shipment, state.riskReport);

    const candidates = state.seen[0] ?? [];
    expect(candidates.some((candidate) => candidate.strategyType === 'BAY_SHIFT_RESEQUENCE')).toBe(false);
  });

  it('does not resequence when the changed route exceeds the remaining cold-chain buffer', async () => {
    const state = fixture();
    configureTwoStopScenario(state);
    state.shipment.remainingRouteDurationMins = 30;
    state.riskReport.projectedExcursionDeltaMins = 90;

    await state.service.generateMitigationOptions(state.shipment, state.riskReport);

    const candidates = state.seen[0] ?? [];
    expect(candidates.some((candidate) => candidate.strategyType === 'BAY_SHIFT_RESEQUENCE')).toBe(false);
  });

  it('does not propose a bay shift when the cold-chain buffer is already exhausted', async () => {
    const { service, shipment, riskReport, calendar, seen } = fixture();
    riskReport.projectedExcursionDeltaMins = shipment.coldChain.remainingExcursionMins;

    const options = await service.generateMitigationOptions(shipment, riskReport);

    expect(options).toEqual([]);
    expect(calendar.checkBayCapacity.mock.calls.length).toBe(0);
    expect(seen[0]).toEqual([]);
  });

  it('rejects planner rankings that reference candidates it was not given', async () => {
    const { service, shipment, riskReport, planner } = fixture();
    planner.planWithTools.mockResolvedValue({ rankedCandidateIds: ['hallucinated-id'] });

    await expect(service.generateMitigationOptions(shipment, riskReport)).rejects.toThrow(
      'unknown or duplicate candidate IDs',
    );
  });

  it('returns no options when the calendar reports every bay occupied', async () => {
    const { service, shipment, riskReport, calendar, seen } = fixture();
    calendar.checkBayCapacity.mockResolvedValue([{
      hubId: 'BOLE',
      bayId: 'BAY-2',
      calendarId: 'calendar-bay-2',
      isReeferEquipped: true,
      windowStartIso: new Date().toISOString(),
      windowEndIso: new Date(Date.now() + 60 * 60_000).toISOString(),
      isAvailable: false,
    } satisfies BaySlot]);

    await expect(service.generateMitigationOptions(shipment, riskReport)).resolves.toEqual([]);
    expect(seen[0]).toEqual([]);
  });
});
