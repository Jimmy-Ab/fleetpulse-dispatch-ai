import type {
  BaySlot,
  CorridorRiskReport,
  MitigationCandidate,
  ShipmentRecord,
} from '@fleetpulse/shared';
import type { BayCapacityPort } from '../../src/integrations/contracts/calendar.port';
import type { MitigationPlannerPort } from '../../src/integrations/contracts/mitigation-planner.port';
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
  };
  const planner: jest.Mocked<MitigationPlannerPort> = {
    rankCandidates: jest.fn((
      _shipment: ShipmentRecord,
      _risk: CorridorRiskReport,
      candidates: MitigationCandidate[],
    ) => Promise.resolve({ rankedCandidateIds: candidates.slice(0, 3).map((candidate) => candidate.candidateId) })),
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
  return { service, shipment, riskReport, calendar, planner, stream };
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
    expect(planner.rankCandidates.mock.calls.length).toBe(1);
    expect(options.length).toBeGreaterThan(0);
    expect(options.length).toBeLessThanOrEqual(3);
    expect(options.every((option) => option.verifierPassed)).toBe(true);
    expect(options.every((option) => option.assignedBayId === 'BAY-2')).toBe(true);
    expect(options.every((option) => option.strategyType === 'BAY_SHIFT')).toBe(true);
    expect((stream.emit as jest.Mock).mock.calls.length).toBeGreaterThan(0);
  });

  it('does not propose a bay shift when the cold-chain buffer is already exhausted', async () => {
    const { service, shipment, riskReport, calendar, planner } = fixture();
    riskReport.projectedExcursionDeltaMins = shipment.coldChain.remainingExcursionMins;

    const options = await service.generateMitigationOptions(shipment, riskReport);

    expect(options).toEqual([]);
    expect(calendar.checkBayCapacity.mock.calls.length).toBe(0);
    expect(planner.rankCandidates.mock.calls.length).toBe(0);
  });

  it('rejects planner rankings that reference candidates it was not given', async () => {
    const { service, shipment, riskReport, planner } = fixture();
    planner.rankCandidates.mockResolvedValue({ rankedCandidateIds: ['hallucinated-id'] });

    await expect(service.generateMitigationOptions(shipment, riskReport)).rejects.toThrow(
      'unknown or duplicate candidate IDs',
    );
  });

  it('returns no options when the calendar reports every bay occupied', async () => {
    const { service, shipment, riskReport, calendar, planner } = fixture();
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
    expect(planner.rankCandidates.mock.calls.length).toBe(0);
  });
});
