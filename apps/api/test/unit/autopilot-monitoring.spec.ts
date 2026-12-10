import type { MitigationOption } from '@fleetpulse/shared';
import { buildStack, CLEAR_WEATHER, evalShipment, FLOOD_WEATHER } from '../../src/eval/eval-harness';
import { MonitoringService } from '../../src/modules/dispatch/monitoring.service';
import type { StructuredLoggerService } from '../../src/common/logging/structured-logger.service';

const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() } as unknown as StructuredLoggerService;
const MINOR_RAIN = { precipitationMmPerHr: 5.5, windSpeedKph: 0, ambientTempC: 8 };

function option(patch: Partial<MitigationOption>): MitigationOption {
  return {
    optionId: 'OPTION_A', strategyType: 'BAY_SHIFT', title: 'Bole BAY_2', targetHubId: 'BOLE', assignedBayId: 'BAY_2',
    proposedEtaIso: new Date().toISOString(), projectedSpoilageRiskPct: 10, estimatedCostUsd: 0, slaPreserved: true,
    verifierPassed: true, verifierNotes: [], estimatedDelayMins: 20, sagaSteps: [], ...patch,
  };
}

describe('Minor-change autopilot policy', () => {
  const { workflow } = buildStack({ autopilot: true });

  it.each([
    [{}, true],
    [{ estimatedDelayMins: 30 }, false],
    [{ strategyType: 'COLD_STORAGE_CROSS_DOCK' as const }, false],
    [{ strategyType: 'FLEET_RELAY' as const }, false],
    [{ strategyType: 'BAY_SHIFT_RESEQUENCE' as const }, false],
    [{ slaPreserved: false }, false],
    [{ estimatedDelayMins: undefined }, false],
  ])('option %j is auto-executable: %s', (patch, eligible) => {
    expect(workflow.autopilotDecision(option(patch)).eligible).toBe(eligible);
  });

  it('never auto-executes when the autopilot is turned off', () => {
    expect(buildStack({ autopilot: false }).workflow.autopilotDecision(option({})).eligible).toBe(false);
  });
});

describe('MonitoringService scan', () => {
  function monitor(stack: ReturnType<typeof buildStack>) {
    return new MonitoringService(stack.config, stack.repo, stack.workflow, stack.telemetry, logger);
  }

  it('plans every monitored shipment, auto-executes a minor delay, and skips shipments already in a workflow', async () => {
    const stack = buildStack({ weather: MINOR_RAIN, autopilot: true });
    await stack.seed(evalShipment('SHIP-MINOR', 50));
    await stack.seed({ ...evalShipment('SHIP-BUSY'), workflowState: 'AWAITING_APPROVAL' });

    const scan = await monitor(stack).scan('MANUAL');

    expect(scan.results).toEqual(expect.arrayContaining([
      expect.objectContaining({ shipmentId: 'SHIP-MINOR', outcome: 'AUTO_EXECUTED', workflowState: 'COMPLETED' }),
      expect.objectContaining({ shipmentId: 'SHIP-BUSY', outcome: 'SKIPPED' }),
    ]));
    expect(stack.sagaRuns.count).toBe(1);
  });

  it('reports low risk and approval-gated outcomes without executing anything', async () => {
    const clear = buildStack({ weather: CLEAR_WEATHER, autopilot: true });
    await clear.seed(evalShipment('SHIP-CLEAR'));
    expect((await monitor(clear).scan('SCHEDULE')).results[0]).toMatchObject({ outcome: 'LOW_RISK', workflowState: 'MONITORING' });

    const flood = buildStack({ weather: FLOOD_WEATHER, autopilot: true });
    await flood.seed(evalShipment('SHIP-FLOOD', 240));
    expect((await monitor(flood).scan('SCHEDULE')).results[0]).toMatchObject({ outcome: 'AWAITING_APPROVAL' });
    expect(flood.sagaRuns.count).toBe(0);
  });

  it('shares one scan between overlapping triggers and records it as the last scan', async () => {
    const stack = buildStack({ weather: CLEAR_WEATHER });
    await stack.seed(evalShipment('SHIP-1'));
    const service = monitor(stack);

    const [first, second] = await Promise.all([service.scan('SCHEDULE'), service.scan('MANUAL')]);

    expect(first).toBe(second);
    expect(service.status().lastScan).toBe(first);
    expect(service.status().autopilotMaxDelayMins).toBe(30);
  });
});
