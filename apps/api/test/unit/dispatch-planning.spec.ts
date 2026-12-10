import type { CorridorRiskReport, MitigationOption, ShipmentRecord, WorkflowState } from '@fleetpulse/shared';
import type { ShipmentRepository } from '../../src/common/persistence/shipment.repository';
import type { FsmService } from '../../src/modules/fsm/fsm.service';
import type { SolverService } from '../../src/modules/solver/solver.service';
import type { TelemetryService } from '../../src/modules/telemetry/telemetry.service';
import { DispatchController } from '../../src/modules/dispatch/dispatch.controller';

const shipmentFixture: ShipmentRecord = {
  shipmentId: 'SHIP-1',
  version: 4,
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
    remainingExcursionMins: 90,
    cargoValueUsd: 10000,
  },
  stops: [],
  mitigationOptions: [],
  updatedAtIso: '2026-12-09T00:00:00.000Z',
};

const riskReport: CorridorRiskReport = {
  shipmentId: shipmentFixture.shipmentId,
  evaluatedAtIso: '2026-12-09T00:00:00.000Z',
  overallRisk: 'HIGH',
  projectedTotalDelayMins: 50,
  projectedExcursionDeltaMins: 35,
  projectedSlaPenaltyUsd: 400,
  requiresMitigation: true,
  waypointSamples: [],
};

const verifiedOption: MitigationOption = {
  optionId: 'OPTION_A',
  strategyType: 'BAY_SHIFT',
  title: 'Move to Bay 2',
  targetHubId: 'BOLE',
  assignedBayId: 'BAY_2',
  proposedEtaIso: '2026-12-09T01:00:00.000Z',
  projectedSpoilageRiskPct: 39,
  estimatedCostUsd: 0,
  slaPreserved: true,
  verifierPassed: true,
  verifierNotes: [],
  targetStopId: 'STOP-1',
  projectedExcursionMins: 35,
  estimatedDelayMins: 50,
  sagaSteps: [],
};

describe('Dispatch planning workflow', () => {
  it('runs risk, plan, verifier, and approval states through the FSM', async () => {
    let stored: ShipmentRecord = { ...shipmentFixture };
    const repository = {
      findById: jest.fn(() => Promise.resolve(stored)),
      listAll: jest.fn(() => Promise.resolve([stored])),
    } as unknown as ShipmentRepository;
    const transitions: WorkflowState[] = [];
    const fsm = {
      transitionState: jest.fn((
        _id: string,
        targetState: WorkflowState,
        _reason: string,
        mutate?: (current: ShipmentRecord) => Partial<ShipmentRecord>,
      ) => {
        const patch = mutate?.(stored) ?? {};
        stored = { ...stored, ...patch, workflowState: targetState, version: stored.version + 1 };
        transitions.push(targetState);
        return Promise.resolve(stored);
      }),
    } as unknown as FsmService;
    const telemetry = {
      evaluateCorridorRisk: jest.fn(() => Promise.resolve(riskReport)),
    } as unknown as TelemetryService;
    const generateOptions = jest.fn(() => Promise.resolve([verifiedOption]));
    const solver = { generateMitigationOptions: generateOptions } as unknown as SolverService;
    const saga = { executeMitigation: jest.fn() };
    const controller = new DispatchController(repository, fsm, telemetry, solver, saga as never);

    const result = await controller.planMitigation(shipmentFixture.shipmentId);

    expect(result.workflowState).toBe('AWAITING_APPROVAL');
    expect(result.options).toEqual([verifiedOption]);
    expect(stored.mitigationOptions).toEqual([verifiedOption]);
    expect(transitions).toEqual([
      'RISK_EVALUATED',
      'MITIGATION_PLANNED',
      'VERIFIED',
      'AWAITING_APPROVAL',
    ]);
    expect(generateOptions.mock.calls[0]).toEqual([
      expect.objectContaining({ workflowState: 'MITIGATION_PLANNED' }),
      riskReport,
    ]);
  });
});
