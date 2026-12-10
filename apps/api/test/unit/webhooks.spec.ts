import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type {
  CorridorRiskReport, InboundResponseWebhookDto, MitigationOption, ParsedInboundConstraint, ShipmentRecord, StreamEvent,
} from '@fleetpulse/shared';
import { signActionToken } from '../../src/common/crypto/idempotency.util';
import { InMemoryShipmentRepository } from '../../src/common/persistence/in-memory.repositories';
import type { AppConfig } from '../../src/config/app.config';
import { FsmService } from '../../src/modules/fsm/fsm.service';
import type { SolverService } from '../../src/modules/solver/solver.service';
import type { StreamService } from '../../src/modules/stream/stream.service';
import type { TelemetryService } from '../../src/modules/telemetry/telemetry.service';
import { normalizeInboundParse } from '../../src/modules/webhooks/inbound-parse.middleware';
import { MitigationWorkflowService } from '../../src/modules/dispatch/mitigation-workflow.service';
import type { SagaService } from '../../src/modules/saga/saga.service';
import { WebhooksController } from '../../src/modules/webhooks/webhooks.controller';

const SECRET = 'webhook-spec-hmac-secret-0123456789';
const SHIPMENT_ID = 'SHIP-REPLY';

const replannedOption: MitigationOption = {
  optionId: 'OPTION_A', strategyType: 'BAY_SHIFT', title: 'Bole BAY_1', targetHubId: 'BOLE', targetStopId: 'STOP-1',
  assignedBayId: 'BAY_1', proposedEtaIso: new Date(Date.now() + 2 * 3_600_000).toISOString(), projectedSpoilageRiskPct: 10,
  estimatedCostUsd: 0, slaPreserved: true, verifierPassed: true, verifierNotes: [], projectedExcursionMins: 10,
  estimatedDelayMins: 10, sagaSteps: [],
};

async function setup(parsed: Partial<ParsedInboundConstraint> = {}) {
  const shipment: ShipmentRecord = {
    shipmentId: SHIPMENT_ID, version: 0, workflowState: 'COMPLETED', driverId: 'DRIVER-1', vehicleId: 'TRUCK-1',
    waypoints: [{ lat: 8.98, lng: 38.75, label: 'Origin' }, { lat: 8.55, lng: 39.27, label: 'Destination' }],
    coldChain: { isColdChain: true, commodityName: 'Vaccines', minTempC: 2, maxTempC: 8, remainingExcursionMins: 120, cargoValueUsd: 50000 },
    stops: [{
      stopId: 'STOP-1', sequence: 1, hubId: 'BOLE', hubName: 'Bole', location: { lat: 8.98, lng: 38.79 },
      scheduledArrivalIso: new Date(Date.now() + 3_600_000).toISOString(), windowEndIso: new Date(Date.now() + 4 * 3_600_000).toISOString(),
      assignedBayId: 'BAY_2', requiresReefer: true, latePenaltyUsd: 500, status: 'PENDING',
    }],
    mitigationOptions: [], selectedOptionId: 'OPTION_A', activeExecutionId: 'exec-old',
    stakeholderEmails: ['Warehouse@Example.test'], updatedAtIso: new Date().toISOString(),
  };
  const repo = new InMemoryShipmentRepository();
  await repo.saveWithOptimisticLock(shipment, 0);
  const events: StreamEvent[] = [];
  const stream = { emit: (event: StreamEvent) => events.push(event) } as unknown as StreamService;
  const parser = {
    parseInboundConstraint: jest.fn((current: ShipmentRecord) => Promise.resolve<ParsedInboundConstraint>({
      shipmentId: current.shipmentId, targetStopId: 'STOP-1', blockedBayId: 'BAY_2', requiresReplan: true,
      summary: 'BAY_2 compressor outage', ...parsed,
    })),
  };
  const lowRisk: CorridorRiskReport = {
    shipmentId: SHIPMENT_ID, evaluatedAtIso: new Date().toISOString(), overallRisk: 'LOW', projectedTotalDelayMins: 0,
    projectedExcursionDeltaMins: 0, projectedSlaPenaltyUsd: 0, requiresMitigation: false, waypointSamples: [],
  };
  const telemetry = { evaluateCorridorRisk: jest.fn(() => Promise.resolve(lowRisk)) };
  const solver = { generateMitigationOptions: jest.fn(() => Promise.resolve([replannedOption])) };
  const config = {
    security: { webhookHmacSecret: SECRET },
    calendar: { bayCalendarMap: { 'BOLE:BAY_1': 'cal-1', 'BOLE:BAY_2': 'cal-2', 'ADAMA:BAY_A1': 'cal-a1' } },
    autopilot: { minorChanges: false },
  } as unknown as AppConfig;
  const fsm = new FsmService(repo, stream);
  const workflow = new MitigationWorkflowService(
    repo, config, fsm, telemetry as unknown as TelemetryService, solver as unknown as SolverService,
    { executeMitigation: jest.fn() } as unknown as SagaService, stream,
  );
  const controller = new WebhooksController(config, repo, parser, fsm, telemetry as unknown as TelemetryService, workflow);
  const reply: InboundResponseWebhookDto = {
    actionToken: signActionToken({ shipmentId: SHIPMENT_ID, expEpochSec: Math.floor(Date.now() / 1000) + 3600 }, SECRET),
    senderEmail: 'warehouse@example.test',
    subject: 'Re: FleetPulse ETA',
    bodyText: 'Compressor on BAY_2 failed; please use another reefer bay.',
    receivedAtIso: new Date().toISOString(),
  };
  const state = async () => (await repo.findById(SHIPMENT_ID))!;
  return { controller, reply, parser, solver, events, state };
}

describe('WebhooksController.handleInboundResponse', () => {
  it('rejects a token signed with a different secret', async () => {
    const t = await setup();
    const forged = signActionToken({ shipmentId: SHIPMENT_ID, expEpochSec: Math.floor(Date.now() / 1000) + 3600 }, 'attacker-secret-0123456789');

    await expect(t.controller.handleInboundResponse({ ...t.reply, actionToken: forged })).rejects.toBeInstanceOf(UnauthorizedException);
    expect(t.parser.parseInboundConstraint).not.toHaveBeenCalled();
  });

  it('rejects a stale reply timestamp', async () => {
    const t = await setup();
    const stale = new Date(Date.now() - 73 * 3_600_000).toISOString();

    await expect(t.controller.handleInboundResponse({ ...t.reply, receivedAtIso: stale })).rejects.toThrow('invalid or stale');
    expect(t.parser.parseInboundConstraint).not.toHaveBeenCalled();
  });

  it('rejects a sender who is not a shipment stakeholder', async () => {
    const t = await setup();

    await expect(t.controller.handleInboundResponse({ ...t.reply, senderEmail: 'intruder@example.test' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(t.parser.parseInboundConstraint).not.toHaveBeenCalled();
  });

  it('rejects a bay that is not configured for the stop hub and leaves the shipment unchanged', async () => {
    const t = await setup({ blockedBayId: 'BAY_A1' });

    await expect(t.controller.handleInboundResponse(t.reply)).rejects.toBeInstanceOf(BadRequestException);
    const stored = await t.state();
    expect(stored.workflowState).toBe('COMPLETED');
    expect(stored.stops[0].operationalConstraints).toBeUndefined();
    expect(t.solver.generateMitigationOptions).not.toHaveBeenCalled();
  });

  it('applies the blocked bay through the FSM and replans to AWAITING_APPROVAL', async () => {
    const t = await setup();

    await t.controller.handleInboundResponse(t.reply);

    const stored = await t.state();
    expect(stored.workflowState).toBe('AWAITING_APPROVAL');
    expect(stored.stops[0].operationalConstraints?.blockedBays).toEqual([{ bayId: 'BAY_2' }]);
    expect(stored.mitigationOptions).toEqual([replannedOption]);
    expect(stored.selectedOptionId).toBeUndefined();
    expect(stored.activeExecutionId).toBeUndefined();
    const [plannedShipment, risk] = t.solver.generateMitigationOptions.mock.calls[0] as unknown as [ShipmentRecord, CorridorRiskReport];
    expect(plannedShipment.stops[0].operationalConstraints?.blockedBays).toEqual([{ bayId: 'BAY_2' }]);
    expect(risk).toMatchObject({ requiresMitigation: true, overallRisk: 'MEDIUM' });
    const transitions = t.events.flatMap((e) => (e.type === 'FSM_TRANSITION' ? [e.payload.toState] : []));
    expect(transitions).toEqual(['MONITORING', 'RISK_EVALUATED', 'MITIGATION_PLANNED', 'VERIFIED', 'AWAITING_APPROVAL']);
  });
});

describe('SendGrid Inbound Parse normalization', () => {
  const token = signActionToken({ shipmentId: SHIPMENT_ID, expEpochSec: Math.floor(Date.now() / 1000) + 3600 }, SECRET);
  const fields = {
    from: 'Warehouse Lead <warehouse@example.test>',
    subject: 'Re: FleetPulse: Bole BAY_2',
    text: [
      'BAY_2 compressor failed, use BAY_1 instead.',
      '',
      'On Tue, Dec 9, 2026 at 10:00 FleetPulse <dispatch@example.com> wrote:',
      '> Shipment SHIP-1 update',
      `> Reply with this action token to update the plan: ${token}`,
    ].join('\n'),
    SPF: 'pass',
    dkim: '{@example.test : pass}',
  };

  it('extracts the quoted token, the sender address, and only the new reply text', () => {
    const now = new Date('2026-12-09T10:05:00.000Z');
    expect(normalizeInboundParse(fields, now)).toEqual({
      actionToken: token,
      senderEmail: 'warehouse@example.test',
      subject: 'Re: FleetPulse: Bole BAY_2',
      bodyText: 'BAY_2 compressor failed, use BAY_1 instead.',
      receivedAtIso: now.toISOString(),
    });
  });

  it('rejects mail that fails sender authentication or carries no token', () => {
    expect(() => normalizeInboundParse({ ...fields, SPF: 'fail', dkim: '{@example.test : fail}' })).toThrow(UnauthorizedException);
    expect(() => normalizeInboundParse({ ...fields, text: 'Please call me.' })).toThrow(UnauthorizedException);
  });
});
