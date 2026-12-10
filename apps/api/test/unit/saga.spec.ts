import type { BaySlot, DockBookingDto, EtaNoticeDto, MitigationOption, MutatingToolName, SagaStepResult, ShipmentRecord, StreamEvent } from '@fleetpulse/shared';
import { ExternalIntegrationError } from '../../src/common/errors/domain.exception';
import { InMemoryLedgerRepository, InMemoryShipmentRepository } from '../../src/common/persistence/in-memory.repositories';
import type { AppConfig } from '../../src/config/app.config';
import type { CalendarPort } from '../../src/integrations/contracts/calendar.port';
import type { MessagingPort } from '../../src/integrations/contracts/messaging.port';
import { FsmService } from '../../src/modules/fsm/fsm.service';
import { SagaService } from '../../src/modules/saga/saga.service';
import type { StreamService } from '../../src/modules/stream/stream.service';

const SHIPMENT_ID = 'SHIP-SAGA';
const EXECUTION_ID = 'exec-1';

function stepResult(toolName: MutatingToolName, idempotencyKey: string, externalReferenceId: string): SagaStepResult {
  return { stepOrder: 0, toolName, idempotencyKey, status: 'SUCCEEDED', externalReferenceId, executedAtIso: new Date().toISOString() };
}

async function setup(options: { nodeEnv?: AppConfig['nodeEnv']; simulatedFailureAction?: MutatingToolName; driverEmail?: string } = {}) {
  const eta = new Date(Date.now() + 90 * 60_000).toISOString();
  const option: MitigationOption = {
    optionId: 'OPTION_A', strategyType: 'BAY_SHIFT', title: 'Bole BAY_2', targetHubId: 'BOLE', targetStopId: 'STOP-1',
    assignedBayId: 'BAY_2', proposedEtaIso: eta, projectedSpoilageRiskPct: 20, estimatedCostUsd: 0, slaPreserved: true,
    verifierPassed: true, verifierNotes: [], projectedExcursionMins: 30, estimatedDelayMins: 30, sagaSteps: [],
  };
  const shipment: ShipmentRecord = {
    shipmentId: SHIPMENT_ID, version: 0, workflowState: 'EXECUTING', driverId: 'DRIVER-1', vehicleId: 'TRUCK-1',
    waypoints: [{ lat: 8.98, lng: 38.75, label: 'Origin' }, { lat: 8.55, lng: 39.27, label: 'Destination' }],
    coldChain: { isColdChain: true, commodityName: 'Vaccines', minTempC: 2, maxTempC: 8, remainingExcursionMins: 120, cargoValueUsd: 50000 },
    stops: [{
      stopId: 'STOP-1', sequence: 1, hubId: 'BOLE', hubName: 'Bole', location: { lat: 8.98, lng: 38.79 },
      scheduledArrivalIso: eta, windowEndIso: new Date(Date.now() + 4 * 3_600_000).toISOString(),
      requiresReefer: true, latePenaltyUsd: 500, serviceDurationMins: 45, status: 'PENDING',
    }],
    mitigationOptions: [option], selectedOptionId: 'OPTION_A', activeExecutionId: EXECUTION_ID,
    simulatedFailureAction: options.simulatedFailureAction, stakeholderEmails: ['ops@example.test'],
    ...(options.driverEmail ? { driverEmail: options.driverEmail } : {}),
    updatedAtIso: new Date().toISOString(),
  };
  const repo = new InMemoryShipmentRepository();
  await repo.saveWithOptimisticLock(shipment, 0);
  const ledger = new InMemoryLedgerRepository();
  const events: StreamEvent[] = [];
  const stream = { emit: (event: StreamEvent) => events.push(event) } as unknown as StreamService;
  const calls: string[] = [];
  const calendar = {
    checkBayCapacity: jest.fn((hubId: string, windowStartIso: string, durationMins: number) => Promise.resolve<BaySlot[]>([{
      hubId, bayId: 'BAY_2', calendarId: 'cal-bay-2', isReeferEquipped: true, isAvailable: true, windowStartIso,
      windowEndIso: new Date(Date.parse(windowStartIso) + durationMins * 60_000).toISOString(),
    }])),
    reserveDockBay: jest.fn((key: string, _calendarId: string, _booking: DockBookingDto) => {
      calls.push('reserve');
      return Promise.resolve(stepResult('reserveHubDockBay', key, 'evt-1'));
    }),
    cancelDockBay: jest.fn(() => {
      calls.push('cancel');
      return Promise.resolve();
    }),
    listBayBookings: jest.fn(() => Promise.resolve([])),
  } satisfies CalendarPort;
  const messaging = {
    dispatchStakeholderNotice: jest.fn((key: string, _recipient: string, _notice: EtaNoticeDto) => {
      calls.push('notice');
      return Promise.resolve(stepResult('dispatchStakeholderNotice', key, 'msg-1'));
    }),
    sendSupersedingCorrectionNotice: jest.fn(() => {
      calls.push('correction');
      return Promise.resolve();
    }),
  } satisfies MessagingPort;
  const config = {
    nodeEnv: options.nodeEnv ?? 'test',
    security: { webhookHmacSecret: 'saga-spec-hmac-secret-0123456789' },
    solver: { crossDockMaxDetourKm: 50 },
  } as AppConfig;
  const fsm = new FsmService(repo, stream);
  const saga = new SagaService(config, ledger, calendar, messaging, {} as never, {} as never, fsm, stream);
  const run = async () => saga.executeMitigation((await repo.findById(SHIPMENT_ID))!, option, EXECUTION_ID);
  const state = async () => (await repo.findById(SHIPMENT_ID))!;
  return { repo, ledger, events, calls, calendar, messaging, run, state };
}

const summary = (results: SagaStepResult[]) => results.map((result) => `${result.toolName}:${result.status}`);

describe('SagaService', () => {
  it('retries a notice the provider definitely refused, but not an ambiguous failure', async () => {
    const t = await setup();
    t.messaging.dispatchStakeholderNotice
      .mockImplementationOnce(() => {
        t.calls.push('notice');
        return Promise.reject(new ExternalIntegrationError('SendGrid rejected the stakeholder notice', { status: 429, retryable: true }));
      });

    await t.run();

    expect(t.calls).toEqual(['reserve', 'notice', 'notice']);
    expect((await t.state()).workflowState).toBe('COMPLETED');

    const ambiguous = await setup();
    ambiguous.messaging.dispatchStakeholderNotice.mockImplementation(() => {
      ambiguous.calls.push('notice');
      return Promise.reject(new ExternalIntegrationError('SendGrid notice request failed; delivery outcome may require reconciliation'));
    });
    await ambiguous.run();
    expect(ambiguous.calls.filter((call) => call === 'notice')).toHaveLength(1);
    expect((await ambiguous.state()).workflowState).toBe('COMPENSATED_FAILURE');
  });

  it('sends the driver route instructions without a reply token, and gives hub staff a token in the bay event', async () => {
    const t = await setup({ driverEmail: 'driver@example.test' });

    const results = await t.run();

    expect(summary(results)).toEqual([
      'reserveHubDockBay:SUCCEEDED', 'dispatchStakeholderNotice:SUCCEEDED', 'dispatchStakeholderNotice:SUCCEEDED',
    ]);
    const driverNotice = t.messaging.dispatchStakeholderNotice.mock.calls[1][2];
    expect(driverNotice).toMatchObject({ recipient: 'driver@example.test', audience: 'DRIVER' });
    expect(driverNotice.actionToken).toBeUndefined();
    expect(driverNotice.driverInstructions?.[0]).toContain('BAY_2');
    expect(t.calendar.reserveDockBay.mock.calls[0][2].actionToken?.length).toBeGreaterThan(16);
    expect(results.every((result) => result.durationMs !== undefined && result.requestSummary)).toBe(true);
    expect(JSON.stringify(t.events)).not.toContain('actionToken');
  });

  it('reserves the bay, then sends the notice, then completes', async () => {
    const t = await setup();

    const results = await t.run();

    expect(summary(results)).toEqual(['reserveHubDockBay:SUCCEEDED', 'dispatchStakeholderNotice:SUCCEEDED']);
    expect(t.calls).toEqual(['reserve', 'notice']);
    expect((await t.state()).workflowState).toBe('COMPLETED');
  });

  it('compensates completed steps in reverse order when the notice fails', async () => {
    const t = await setup();
    t.messaging.dispatchStakeholderNotice.mockImplementation(() => {
      t.calls.push('notice');
      return Promise.reject(new ExternalIntegrationError('SendGrid rejected the message'));
    });

    const results = await t.run();

    expect(summary(results)).toEqual([
      'reserveHubDockBay:SUCCEEDED',
      'dispatchStakeholderNotice:FAILED',
      'dispatchStakeholderNotice:COMPENSATED',
      'reserveHubDockBay:COMPENSATED',
    ]);
    expect(t.calls).toEqual(['reserve', 'notice', 'correction', 'cancel']);
    expect(t.calendar.cancelDockBay).toHaveBeenCalledWith('cal-bay-2', 'evt-1');
    const stored = await t.state();
    expect(stored.workflowState).toBe('COMPENSATED_FAILURE');
    const failure = t.events.find((e) => e.type === 'FSM_TRANSITION' && e.payload.toState === 'COMPENSATED_FAILURE');
    expect(failure?.type === 'FSM_TRANSITION' && failure.payload.reason).toContain('SendGrid rejected the message');
  });

  it('replays an already SUCCEEDED ledger entry without calling the adapter again', async () => {
    const t = await setup();
    await t.run();
    // Simulate a crash after the actions succeeded but before the COMPLETED transition persisted.
    const completed = await t.state();
    await t.repo.saveWithOptimisticLock({ ...completed, workflowState: 'EXECUTING' }, completed.version);
    t.calendar.reserveDockBay.mockClear();
    t.messaging.dispatchStakeholderNotice.mockClear();

    const results = await t.run();

    expect(summary(results)).toEqual(['reserveHubDockBay:SUCCEEDED', 'dispatchStakeholderNotice:SUCCEEDED']);
    expect(t.calendar.reserveDockBay).not.toHaveBeenCalled();
    expect(t.messaging.dispatchStakeholderNotice).not.toHaveBeenCalled();
    expect((await t.state()).workflowState).toBe('COMPLETED');
  });

  it('retries a transient calendar failure and then succeeds', async () => {
    const t = await setup();
    t.calendar.reserveDockBay.mockRejectedValueOnce(new ExternalIntegrationError('Calendar returned 503'));

    const results = await t.run();

    expect(t.calendar.reserveDockBay).toHaveBeenCalledTimes(2);
    expect(summary(results)).toEqual(['reserveHubDockBay:SUCCEEDED', 'dispatchStakeholderNotice:SUCCEEDED']);
    expect((await t.state()).workflowState).toBe('COMPLETED');
  });

  it('does not retry an ambiguous notice failure because email providers cannot deduplicate', async () => {
    const t = await setup();
    t.messaging.dispatchStakeholderNotice.mockRejectedValue(new ExternalIntegrationError('Timeout talking to SendGrid'));

    await t.run();

    expect(t.messaging.dispatchStakeholderNotice).toHaveBeenCalledTimes(1);
    expect((await t.state()).workflowState).toBe('COMPENSATED_FAILURE');
  });

  it('fails the simulated action outside production', async () => {
    const t = await setup({ nodeEnv: 'development', simulatedFailureAction: 'dispatchStakeholderNotice' });

    const results = await t.run();

    expect(t.messaging.dispatchStakeholderNotice).not.toHaveBeenCalled();
    expect(results.find((r) => r.status === 'FAILED')?.errorMessage).toContain('Simulated provider failure');
    expect(t.calendar.cancelDockBay).toHaveBeenCalledTimes(1);
    const stored = await t.state();
    expect(stored.workflowState).toBe('COMPENSATED_FAILURE');
    expect(stored.simulatedFailureAction).toBeUndefined();
  });

  it('ignores a simulated failure in production', async () => {
    const t = await setup({ nodeEnv: 'production', simulatedFailureAction: 'dispatchStakeholderNotice' });

    await t.run();

    expect(t.messaging.dispatchStakeholderNotice).toHaveBeenCalledTimes(1);
    expect(t.calendar.cancelDockBay).not.toHaveBeenCalled();
    expect((await t.state()).workflowState).toBe('COMPLETED');
  });

  it('does not persist the signed action token in the ledger', async () => {
    const t = await setup();

    const results = await t.run();

    const notice = t.messaging.dispatchStakeholderNotice.mock.calls[0][2];
    const token = notice.actionToken ?? '';
    expect(token.length).toBeGreaterThan(16);
    for (const result of results) {
      const entry = await t.ledger.findByIdempotencyKey(result.idempotencyKey);
      expect(entry?.status).toBe('SUCCEEDED');
      expect(JSON.stringify(entry)).not.toContain(token);
      expect(JSON.stringify(entry)).not.toContain('actionToken');
    }
  });
});
