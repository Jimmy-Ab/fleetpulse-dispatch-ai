import type { CorridorRiskReport, MitigationOption, ShipmentRecord, WorkflowState } from '@fleetpulse/shared';
import type { ShipmentRepository } from '../../src/common/persistence/shipment.repository';
import type { FsmService } from '../../src/modules/fsm/fsm.service';
import type { SolverService } from '../../src/modules/solver/solver.service';
import type { TelemetryService } from '../../src/modules/telemetry/telemetry.service';
import type { SagaService } from '../../src/modules/saga/saga.service';
import type { StreamService } from '../../src/modules/stream/stream.service';
import type { AppConfig } from '../../src/config/app.config';
import { buildStack, evalShipment } from '../../src/eval/eval-harness';
import { MitigationWorkflowService } from '../../src/modules/dispatch/mitigation-workflow.service';
import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DispatchController } from '../../src/modules/dispatch/dispatch.controller';
import { FsmService as RealFsmService } from '../../src/modules/fsm/fsm.service';
import { ApiAuthGuard } from '../../src/common/guards/api-auth.guard';
import { InMemoryEventLogRepository } from '../../src/common/persistence/event-log.repository';
import { InvalidStateTransitionError, OptimisticLockConflictError } from '../../src/common/errors/domain.exception';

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

/** Builds the controller over the real workflow service with the given collaborators. */
function dispatchController(
  repository: ShipmentRepository,
  fsm: FsmService,
  telemetry: TelemetryService,
  solver: SolverService,
  saga: SagaService,
  config: { nodeEnv: string },
): DispatchController {
  const appConfig = { ...config, autopilot: { minorChanges: false } } as unknown as AppConfig;
  const workflow = new MitigationWorkflowService(repository, appConfig, fsm, telemetry, solver, saga, { emit: jest.fn() } as unknown as StreamService);
  return new DispatchController(repository, telemetry, workflow, solver, appConfig, new InMemoryEventLogRepository());
}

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
    const controller = dispatchController(repository, fsm, telemetry, solver, saga as never, { nodeEnv: 'test' });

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

  it('returns a compensated shipment to monitoring before planning again', async () => {
    let stored: ShipmentRecord = {
      ...shipmentFixture,
      workflowState: 'COMPENSATED_FAILURE',
      selectedOptionId: 'OPTION_A',
      activeExecutionId: 'exec-1',
      mitigationOptions: [verifiedOption],
    };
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
    const telemetry = { evaluateCorridorRisk: jest.fn(() => Promise.resolve(riskReport)) } as unknown as TelemetryService;
    const solver = { generateMitigationOptions: jest.fn(() => Promise.resolve([verifiedOption])) } as unknown as SolverService;
    const controller = dispatchController(repository, fsm, telemetry, solver, { executeMitigation: jest.fn() } as never, { nodeEnv: 'test' });

    const result = await controller.planMitigation(shipmentFixture.shipmentId);

    expect(result.workflowState).toBe('AWAITING_APPROVAL');
    expect(transitions[0]).toBe('MONITORING');
    expect(stored.selectedOptionId).toBeUndefined();
    expect(stored.activeExecutionId).toBeUndefined();
  });

  it('summarizes live shipment KPIs instead of returning placeholders', async () => {
    const stored: ShipmentRecord = { ...shipmentFixture, workflowState: 'AWAITING_APPROVAL' };
    const repository = {
      findById: jest.fn(),
      listAll: jest.fn(() => Promise.resolve([stored])),
    } as unknown as ShipmentRepository;
    const controller = dispatchController(
      repository,
      {} as FsmService,
      {} as TelemetryService,
      {} as SolverService,
      { executeMitigation: jest.fn() } as never,
      { nodeEnv: 'test' },
    );

    await expect(controller.getKpiSummary()).resolves.toEqual({
      activeShipments: 1,
      atRiskColdChainValueUsd: 10000,
      bayConflictsPrevented: 0,
      slaPreservationRatePct: 100,
    });
  });

  it('registers every dispatcher mutation as a guarded POST route', () => {
    const routes: Array<[keyof DispatchController, string]> = [
      ['recordVehiclePosition', ':id/telemetry'],
      ['planMitigation', ':id/plan'],
      ['simulateDisruption', ':id/simulate-disruption'],
      ['approveMitigation', ':id/approve'],
      ['simulateReplyToken', ':id/simulate-reply-token'],
    ];
    for (const [method, path] of routes) {
      const handler = Object.getOwnPropertyDescriptor(DispatchController.prototype, method)?.value as object;
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([ApiAuthGuard]);
    }
  });

  it('returns a read-only bay timeline for each remaining hub, including FleetPulse bookings', async () => {
    const stack = buildStack();
    const shipment = await stack.seed(evalShipment('SHIP-BAYS'));
    const stop = shipment.stops[0];
    await stack.calendar.reserveDockBay('key-1', 'cal', {
      shipmentId: 'OTHER', hubId: stop.hubId, bayId: 'BAY_1', requiresReefer: true,
      startIso: new Date(Date.now() + 30 * 60_000).toISOString(), endIso: new Date(Date.now() + 90 * 60_000).toISOString(),
    });

    const schedule = await stack.dispatch.getBaySchedule(shipment.shipmentId);

    const hub = schedule.hubs.find((item) => item.hubId === stop.hubId);
    expect(hub?.bays.map((bay) => bay.bayId)).toEqual(expect.arrayContaining(['BAY_1', 'BAY_2']));
    expect(hub?.bays.find((bay) => bay.bayId === 'BAY_1')?.bookings).toEqual([expect.objectContaining({ shipmentId: 'OTHER', source: 'FLEETPULSE' })]);
    expect(Reflect.getMetadata(GUARDS_METADATA, Object.getOwnPropertyDescriptor(DispatchController.prototype, 'getBaySchedule')?.value as object)).toEqual([ApiAuthGuard]);
  });

  it('refuses to mint simulator reply tokens in production', async () => {
    const controller = dispatchController(
      { findById: jest.fn() } as unknown as ShipmentRepository,
      {} as FsmService, {} as TelemetryService, {} as SolverService, {} as never,
      { nodeEnv: 'production' },
    );
    await expect(controller.simulateReplyToken('SHIP-1')).rejects.toThrow('disabled in production');
  });
});

describe('FsmService optimistic lock retry', () => {
  it('retries a conflicting write against fresh data and re-validates the transition', async () => {
    let stored: ShipmentRecord = { ...shipmentFixture, workflowState: 'MONITORING' };
    let conflicts = 1;
    const save = jest.fn((record: ShipmentRecord, expectedVersion: number) => {
        if (conflicts > 0) {
          conflicts -= 1;
          stored = { ...stored, version: stored.version + 1 };
          return Promise.reject(new OptimisticLockConflictError('concurrent write', { expectedVersion }));
        }
        stored = { ...record, version: expectedVersion + 1 };
        return Promise.resolve(stored);
    });
    const repository = {
      findById: jest.fn(() => Promise.resolve(stored)),
      saveWithOptimisticLock: save,
    } as unknown as ShipmentRepository;
    const fsm = new RealFsmService(repository, { emit: jest.fn() } as never);

    const saved = await fsm.transitionState('SHIP-1', 'RISK_EVALUATED', 'retry test');

    expect(saved.workflowState).toBe('RISK_EVALUATED');
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('does not retry into a transition the fresh state forbids', async () => {
    let stored: ShipmentRecord = { ...shipmentFixture, workflowState: 'MONITORING' };
    const repository = {
      findById: jest.fn(() => Promise.resolve(stored)),
      saveWithOptimisticLock: jest.fn(() => {
        stored = { ...stored, workflowState: 'COMPLETED', version: stored.version + 1 };
        return Promise.reject(new OptimisticLockConflictError('concurrent write'));
      }),
    } as unknown as ShipmentRepository;
    const fsm = new RealFsmService(repository, { emit: jest.fn() } as never);

    await expect(fsm.transitionState('SHIP-1', 'RISK_EVALUATED', 'retry test')).rejects.toBeInstanceOf(InvalidStateTransitionError);
  });
});
