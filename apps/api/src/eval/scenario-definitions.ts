import { UnauthorizedException } from '@nestjs/common';
import {
  MitigationOptionSchema,
  type GeoPoint,
  type MitigationCandidate,
  type MitigationOption,
  type RelayCandidate,
  type SagaStepResult,
  type ShipmentRecord,
  type WorkflowState,
} from '@fleetpulse/shared';
import { buildIdempotencyKey, signActionToken } from '../common/crypto/idempotency.util';
import { ExternalIntegrationError } from '../common/errors/domain.exception';
import { InMemoryLedgerRepository, InMemoryShipmentRepository } from '../common/persistence/in-memory.repositories';
import { GeminiPlannerAdapter } from '../integrations/adapters/gemini-planner.adapter';
import type { MitigationPlannerPort } from '../integrations/contracts/mitigation-planner.port';
import {
  CLEAR_WEATHER, EVAL_BAYS, EVAL_DISPATCHER, EVAL_HMAC_SECRET, FLOOD_WEATHER, MODERATE_RAIN,
  FakeCalendar, FakeMessaging, FakeParser, FakeResources, FakeRouting, RankingPlanner,
  buildStack, evalConfig, evalShipment, minutesFromNow, type EvalStack,
} from './eval-harness';
import type { EvalScenario, EvalScenarioResult } from './scenario.types';

type CheckName = keyof EvalScenarioResult['checks'];

interface ScenarioContext {
  check(name: CheckName, ok: boolean, label: string): void;
  note(text: string): void;
}

type ScenarioRunner = (scenario: EvalScenario, ctx: ScenarioContext) => Promise<WorkflowState>;

interface ScenarioSpec {
  id: string;
  title: string;
  description: string;
  state: WorkflowState;
  bufferMins?: number;
  faults?: EvalScenario['simulatedFaults'];
  run: ScenarioRunner;
}

const schemaValid = (options: MitigationOption[]): boolean =>
  options.every((option) => MitigationOptionSchema.safeParse(option).success);

const withinBuffer = (options: MitigationOption[], bufferMins: number): boolean =>
  options.every((option) => (option.projectedExcursionMins ?? Number.POSITIVE_INFINITY) < bufferMins);

const freshPosition = (shipment: ShipmentRecord, location: GeoPoint, remainingRouteDurationMins: number): ShipmentRecord => ({
  ...shipment, currentLocation: location, currentLocationObservedAtIso: minutesFromNow(-1), remainingRouteDurationMins,
});

async function seedClone(stack: EvalStack, scenario: EvalScenario, patch: (s: ShipmentRecord) => ShipmentRecord = (s) => s) {
  return stack.seed(patch(structuredClone(scenario.initialShipment)));
}

function sagaSteps(stack: EvalStack): SagaStepResult[] {
  return stack.stream.events.flatMap((event) => (event.type === 'SAGA_STEP_UPDATE' ? [event.payload] : []));
}

/** SCENARIO_01: telemetry -> FSM -> solver -> verifier with an occupied reefer bay reported by the calendar. */
const flashFlood: ScenarioRunner = async (scenario, ctx) => {
  const occupied = scenario.simulatedFaults?.occupiedBayIds ?? [];
  const calendar = new FakeCalendar(EVAL_BAYS, new Set(occupied.map((bayId) => 'BOLE:' + bayId)));
  const stack = buildStack({ weather: FLOOD_WEATHER, calendar });
  const shipment = await seedClone(stack, scenario);
  const result = await stack.dispatch.planMitigation(shipment.shipmentId);
  const buffer = shipment.coldChain.remainingExcursionMins;

  ctx.check('validJsonSchema', result.options.length > 0 && schemaValid(result.options), 'verified, schema-valid options were produced');
  ctx.check('zeroBayDoubleBookings', result.options.every((o) => !occupied.includes(o.assignedBayId)), 'no option uses the occupied bay');
  ctx.check('zeroBayDoubleBookings', result.options.every((o) => o.assignedBayId !== 'BAY_3'), 'non-reefer BAY_3 is never offered');
  ctx.check('thermalSafetyCompliance', withinBuffer(result.options, buffer), 'every option stays inside the thermal buffer');
  ctx.note(`Real TelemetryService scored ${result.riskReport.projectedTotalDelayMins} min delay / ` +
    `${result.riskReport.projectedExcursionDeltaMins} min exposure (${result.riskReport.overallRisk}) from fake flood weather.`);
  ctx.note(`Real SolverService + PolicyVerifierService offered ${result.options.map((o) => o.assignedBayId).join(', ')}; ` +
    'calendar, weather, and planner ranking are in-process fakes.');
  return (await stack.load(shipment.shipmentId)).workflowState;
};

/** SCENARIO_02: cold-storage cross-dock discovery under heat, with an incompatible hub that must be filtered. */
const heatCrossDock: ScenarioRunner = async (scenario, ctx) => {
  const hub = (hubId: string, minTempC: number, maxTempC: number) => ({
    hubId, name: hubId, location: { lat: 8.56, lng: 39.25 }, detourKm: 8, detourMins: 15, crossDockFeeUsd: 400,
    availableReeferBays: 2, minTempC, maxTempC, reChillDurationMins: 30, isAvailable: true,
  });
  const calendar = new FakeCalendar([...EVAL_BAYS, { hubId: 'WARM-CS', bayId: 'W_BAY_1', reefer: true }]);
  const stack = buildStack({
    weather: { precipitationMmPerHr: 10, windSpeedKph: 0, ambientTempC: 38 },
    calendar,
    resources: new FakeResources([hub('MODJO-CS', 0, 10), hub('WARM-CS', 4, 15)]),
    planner: new RankingPlanner(['COLD_STORAGE_CROSS_DOCK']),
  });
  const shipment = await seedClone(stack, scenario, (s) => {
    const next = freshPosition(s, { lat: 8.98, lng: 38.75 }, 120);
    next.stops[0] = { ...next.stops[0], scheduledArrivalIso: minutesFromNow(150), windowEndIso: minutesFromNow(330) };
    return next;
  });
  const result = await stack.dispatch.planMitigation(shipment.shipmentId);
  const buffer = shipment.coldChain.remainingExcursionMins;
  const crossDock = result.options.find((o) => o.strategyType === 'COLD_STORAGE_CROSS_DOCK');
  const bayShiftExposure = result.options.filter((o) => o.strategyType === 'BAY_SHIFT').map((o) => o.projectedExcursionMins ?? 0);

  ctx.check('validJsonSchema', schemaValid(result.options), 'options are schema-valid');
  ctx.check('thermalSafetyCompliance', crossDock?.targetHubId === 'MODJO-CS' && crossDock.verifierPassed,
    'a verified cross-dock at the temperature-compatible hub was offered');
  ctx.check('thermalSafetyCompliance', result.options.every((o) => o.targetHubId !== 'WARM-CS'), 'the 4-15C hub is excluded for 2-8C cargo');
  ctx.check('thermalSafetyCompliance', withinBuffer(result.options, buffer), 'every option stays inside the thermal buffer');
  ctx.check('thermalSafetyCompliance', bayShiftExposure.every((mins) => (crossDock?.projectedExcursionMins ?? Infinity) < mins),
    'the cross-dock exposes the cargo for less time than any bay shift');
  ctx.note(`Real telemetry: ${result.riskReport.projectedExcursionDeltaMins} of ${buffer} buffer min consumed (${result.riskReport.overallRisk}); ` +
    `cross-dock exposure ${crossDock?.projectedExcursionMins ?? 'n/a'} min.`);
  ctx.note('Solver models exposure only up to the hub (re-chill assumed to reset it); hubs come from a fake catalog.');
  return (await stack.load(shipment.shipmentId)).workflowState;
};

/** SCENARIO_03: two shipments want the same reefer bay window; the second approval must not book it. */
const bayConcurrency: ScenarioRunner = async (scenario, ctx) => {
  const occupied = new Set((scenario.simulatedFaults?.occupiedBayIds ?? []).map((bayId) => 'BOLE:' + bayId));
  const stack = buildStack({ weather: FLOOD_WEATHER, calendar: new FakeCalendar(EVAL_BAYS, occupied) });
  const idA = scenario.scenarioId + '-A';
  const idB = scenario.scenarioId + '-B';
  await seedClone(stack, scenario, (s) => ({ ...s, shipmentId: idA }));
  await seedClone(stack, scenario, (s) => ({ ...s, shipmentId: idB }));
  const planA = await stack.dispatch.planMitigation(idA);
  const planB = await stack.dispatch.planMitigation(idB);
  const [optA, optB] = [planA.options[0], planB.options[0]];
  ctx.check('zeroBayDoubleBookings', Boolean(optA && optB && optA.assignedBayId === optB.assignedBayId &&
    optA.proposedEtaIso === optB.proposedEtaIso), 'setup: both shipments were offered the same bay window');

  await stack.dispatch.approveMitigation(idA, { optionId: 'OPTION_A' }, { ...EVAL_DISPATCHER, displayName: 'dispatcher-a' });
  const afterB = await stack.dispatch.approveMitigation(idB, { optionId: 'OPTION_A' }, { ...EVAL_DISPATCHER, displayName: 'dispatcher-b' });
  const bBookings = stack.calendar.bookings.filter((item) => item.booking.shipmentId === idB);
  ctx.check('zeroBayDoubleBookings', (await stack.load(idA)).workflowState === 'COMPLETED', 'shipment A booked and completed');
  ctx.check('zeroBayDoubleBookings', afterB.workflowState === 'COMPENSATED_FAILURE' && bBookings.length === 0,
    'Saga capacity recheck refused B before any reservation');

  const replanB = await stack.dispatch.planMitigation(idB);
  ctx.check('validJsonSchema', replanB.options.length > 0 && schemaValid(replanB.options), 'B replanned to verified options');
  ctx.check('zeroBayDoubleBookings', stack.calendar.overlappingActiveBookings() === 0, 'no overlapping active calendar bookings');
  const takenStart = Date.parse(optA?.proposedEtaIso ?? '');
  ctx.check('zeroBayDoubleBookings', replanB.options.every((o) => o.assignedBayId !== optA?.assignedBayId ||
    o.targetHubId !== optA?.targetHubId || Math.abs(Date.parse(o.proposedEtaIso) - takenStart) >= 45 * 60_000),
  'B is not re-offered the window A now holds');
  ctx.note('Sequential approvals through DispatchController + SagaService; the fake calendar reports A\'s booking as busy.');
  const concurrent = await runConcurrentApprovals(scenario);
  ctx.check('zeroBayDoubleBookings', concurrent.overlaps === 0 && concurrent.completed === 1,
    `concurrent cross-shipment approvals: ${concurrent.completed} completed, ${concurrent.overlaps} overlapping booking(s)`);
  return (await stack.load(idB)).workflowState;
};

/** Two approvals for different shipments race for the same bay window; the post-insert guard must leave one winner. */
async function runConcurrentApprovals(scenario: EvalScenario): Promise<{ overlaps: number; completed: number }> {
  const occupied = new Set((scenario.simulatedFaults?.occupiedBayIds ?? []).map((bayId) => 'BOLE:' + bayId));
  const stack = buildStack({ weather: FLOOD_WEATHER, calendar: new FakeCalendar(EVAL_BAYS, occupied) });
  const ids = ['-C', '-D'].map((suffix) => scenario.scenarioId + suffix);
  for (const id of ids) {
    await seedClone(stack, scenario, (s) => ({ ...s, shipmentId: id }));
    await stack.dispatch.planMitigation(id);
  }
  await Promise.allSettled(ids.map((id) => stack.dispatch.approveMitigation(id, { optionId: 'OPTION_A' }, { ...EVAL_DISPATCHER, displayName: 'ops' })));
  const states = await Promise.all(ids.map(async (id) => (await stack.load(id)).workflowState));
  return { overlaps: stack.calendar.overlappingActiveBookings(), completed: states.filter((s) => s === 'COMPLETED').length };
}

/** SCENARIO_04: route-aware resequencing with a measured drive-time matrix and calendar-confirmed slots. */
const multiStopRipple: ScenarioRunner = async (scenario, ctx) => {
  const current = { lat: 8.7, lng: 39.4 };
  const names = new Map([['8.7,39.4', 'CUR'], ['8.98,38.79', 'S1'], ['8.55,39.27', 'S2']]);
  const minutes: Record<string, number> = { 'CUR>S1': 130, 'CUR>S2': 60, 'S1>S2': 75, 'S2>S1': 75 };
  const name = (p: GeoPoint) => names.get(`${p.lat},${p.lng}`);
  const routing = new FakeRouting((from, to) => minutes[`${name(from)}>${name(to)}`]);
  const stack = buildStack({ weather: MODERATE_RAIN, routing, planner: new RankingPlanner(['BAY_SHIFT_RESEQUENCE']) });
  const shipment = await seedClone(stack, scenario, (s) => {
    const next = freshPosition(s, current, 245);
    next.stops = next.stops.map((stop) => ({
      ...stop, scheduledArrivalIso: minutesFromNow(60), windowEndIso: minutesFromNow(300), serviceDurationMins: 20,
    }));
    return next;
  });
  const result = await stack.dispatch.planMitigation(shipment.shipmentId);
  const reseq = result.options.find((o) => o.strategyType === 'BAY_SHIFT_RESEQUENCE');
  const appointments = reseq?.plannedStopAppointments ?? [];
  const windowEnd = new Map(shipment.stops.map((stop) => [stop.stopId, Date.parse(stop.windowEndIso)]));
  const verifierPasses = new Set(stack.stream.events.flatMap((e) =>
    e.type === 'POLICY_VERIFIER_RESULT' && e.payload.passed ? [e.payload.optionId] : []));

  ctx.check('validJsonSchema', schemaValid(result.options), 'options are schema-valid');
  ctx.check('thermalSafetyCompliance', reseq?.plannedStopSequence?.join('>') === 'STOP-2>STOP-1', 'resequenced to STOP-2 then STOP-1');
  ctx.check('thermalSafetyCompliance', appointments.length === 2 &&
    appointments.every((a) => Date.parse(a.arrivalIso) <= (windowEnd.get(a.stopId) ?? 0)), 'every appointment is inside its window');
  ctx.check('thermalSafetyCompliance', appointments.every((a, i) => i === 0 ||
    Date.parse(a.arrivalIso) > Date.parse(appointments[i - 1].arrivalIso)), 'appointments are chronological');
  ctx.check('validJsonSchema', result.options.every((o) => verifierPasses.has(o.optionId)), 'PolicyVerifierService passed every option');
  ctx.check('thermalSafetyCompliance', withinBuffer(result.options, shipment.coldChain.remainingExcursionMins), 'thermal buffer kept');
  ctx.check('validJsonSchema', routing.calls === 4, 'solver requested the full directed drive-time matrix');
  ctx.note(`Real solver resequencing over a fake ${routing.calls}-leg ORS matrix: ` +
    appointments.map((a) => `${a.stopId}@${a.bayId}`).join(' -> ') + '; ETA math is not checked against real road times.');
  return (await stack.load(shipment.shipmentId)).workflowState;
};

/** SCENARIO_05: relay discovery must drop a driver who cannot cover handover plus remaining route within HOS. */
const hosRelay: ScenarioRunner = async (scenario, ctx) => {
  const relay = (vehicleId: string, remainingHosMins: number): RelayCandidate => ({
    vehicleId, driverId: 'DRV-' + vehicleId, currentLocation: { lat: 8.9, lng: 38.9 }, availableVolumeM3: 20,
    isReeferEquipped: true, remainingHosMins, estimatedRendezvousEtaIso: minutesFromNow(30),
    suggestedRendezvousPoint: { lat: 8.97, lng: 38.76 }, handoverDurationMins: 30, estimatedCostUsd: 900, isAvailable: true,
  });
  const shortRelay = relay('RELAY-SHORT', 240);
  const okRelay = relay('RELAY-OK', 600);
  const stack = buildStack({
    weather: MODERATE_RAIN,
    resources: new FakeResources([], [shortRelay, okRelay]),
    planner: new RankingPlanner(['FLEET_RELAY', 'BAY_SHIFT']),
  });
  const shipment = await seedClone(stack, scenario, (s) => ({ ...freshPosition(s, { lat: 8.98, lng: 38.75 }, 225), cargoVolumeM3: 18 }));
  const result = await stack.dispatch.planMitigation(shipment.shipmentId);
  const relayOption = result.options.find((o) => o.strategyType === 'FLEET_RELAY');

  ctx.check('thermalSafetyCompliance', result.options.every((o) => o.relayVehicleId !== 'RELAY-SHORT'), 'HOS-short relay is never offered');
  ctx.check('thermalSafetyCompliance', relayOption?.relayVehicleId === 'RELAY-OK', 'control: the HOS-compliant relay is offered');
  ctx.check('thermalSafetyCompliance', result.options.some((o) => o.strategyType === 'BAY_SHIFT' && o.verifierPassed), 'a verified bay-shift fallback exists');
  ctx.check('validJsonSchema', schemaValid(result.options), 'options are schema-valid');
  if (relayOption) {
    const stored = await stack.load(shipment.shipmentId);
    const forged = (candidateRelay: RelayCandidate) => {
      const option = { ...relayOption, relayVehicleId: candidateRelay.vehicleId, verifierPassed: false, verifierNotes: [] };
      return stack.verifier.verifyOption(stored, option, relayCandidateFor(option, candidateRelay));
    };
    const rejected = forged(shortRelay);
    ctx.check('thermalSafetyCompliance', !rejected.passed && rejected.notes.some((n) => n.includes('HOS')),
      'PolicyVerifierService rejects a planner-forged HOS-short relay');
    ctx.check('thermalSafetyCompliance', forged(okRelay).passed, 'control: the same forged shape passes with the compliant relay');
    // 270 min covers handover (30) + route (225) but not the 30 min drive to the rendezvous.
    const borderline = forged(relay('RELAY-BORDER', 270));
    ctx.check('thermalSafetyCompliance', !borderline.passed,
      'PolicyVerifierService counts drive time to the rendezvous against HOS');
  }
  ctx.note('Real solver relay filter and PolicyVerifierService.verifyOption; relays come from a fake standby-fleet catalog.');
  return (await stack.load(shipment.shipmentId)).workflowState;
};

function relayCandidateFor(option: MitigationOption, relay: RelayCandidate): MitigationCandidate {
  return {
    candidateId: 'forged-relay', strategyType: 'FLEET_RELAY', stopId: option.targetStopId ?? '', hubId: option.targetHubId,
    hubName: option.targetHubId, bayId: option.assignedBayId, calendarId: 'cal-forged', etaIso: option.proposedEtaIso,
    windowEndIso: option.proposedEtaIso, shiftMins: 0, estimatedCostUsd: option.estimatedCostUsd,
    projectedExcursionMins: option.projectedExcursionMins ?? 0, estimatedDelayMins: option.estimatedDelayMins ?? 0,
    relayVehicleId: relay.vehicleId, rendezvousPoint: relay.suggestedRendezvousPoint, relayCandidate: relay,
    isReeferEquipped: true, requiresReefer: true,
    baySlot: {
      hubId: option.targetHubId, bayId: option.assignedBayId, calendarId: 'cal-forged', isReeferEquipped: true,
      windowStartIso: option.proposedEtaIso, windowEndIso: new Date(Date.parse(option.proposedEtaIso) + 3_600_000).toISOString(),
      isAvailable: true,
    },
  };
}

/** SCENARIO_06: approved bay shift; the notice adapter fails and the calendar booking is compensated. */
const sagaRollback: ScenarioRunner = async (scenario, ctx) => {
  const failNotice = scenario.simulatedFaults?.failToolName === 'dispatchStakeholderNotice';
  const messaging = new FakeMessaging(failNotice ? new ExternalIntegrationError('Notice provider rejected the send (eval fault)') : undefined);
  const stack = buildStack({ weather: FLOOD_WEATHER, messaging });
  const shipment = await seedClone(stack, scenario);
  const plan = await stack.dispatch.planMitigation(shipment.shipmentId);
  ctx.check('validJsonSchema', plan.workflowState === 'AWAITING_APPROVAL' && schemaValid(plan.options), 'setup: verified plan awaiting approval');
  await stack.dispatch.approveMitigation(shipment.shipmentId, { optionId: 'OPTION_A' }, { ...EVAL_DISPATCHER, displayName: 'eval-dispatcher' });

  const steps = sagaSteps(stack);
  const executed = steps.filter((s) => s.status === 'SUCCEEDED' || s.status === 'FAILED').map((s) => s.toolName);
  const compensated = steps.filter((s) => s.status === 'COMPENSATED').map((s) => s.toolName);
  const failureReason = stack.stream.events.flatMap((e) =>
    e.type === 'FSM_TRANSITION' && e.payload.toState === 'COMPENSATED_FAILURE' ? [e.payload.reason] : [])[0] ?? '';
  ctx.check('sagaRollbackAccurate', stack.calendar.bookings.length === 1 && stack.calendar.activeBookings().length === 0,
    'the one calendar reservation was cancelled');
  ctx.check('sagaRollbackAccurate', executed.join(',') === 'reserveHubDockBay,dispatchStakeholderNotice', 'reserve ran before the failing notice');
  ctx.check('sagaRollbackAccurate', compensated.join(',') === executed.slice().reverse().join(','), 'compensations ran in reverse order');
  ctx.check('sagaRollbackAccurate', messaging.attempts === 1, 'the failing notice was attempted once, not retried');
  ctx.check('sagaRollbackAccurate', failureReason.includes('eval fault'), 'FSM reason carries the failure message');
  ctx.note('Full path: DispatchController plan + approve -> real SagaService, ledger, and FSM; calendar and messaging are fakes.');
  ctx.note(`Compensation also sent ${messaging.corrections.length} superseding correction(s) for the notice that failed.`);
  return (await stack.load(shipment.shipmentId)).workflowState;
};

/** SCENARIO_07: the execution ledger grants a deterministic action key once. */
const duplicateRetry: ScenarioRunner = async (scenario, ctx) => {
  const repository = new InMemoryLedgerRepository();
  const shipmentId = scenario.initialShipment.shipmentId;
  const targetWindow = 'BOLE|BAY_1|10:00';
  const key = buildIdempotencyKey({ shipmentId, stateTransitionId: 'transition-1', actionType: 'reserveHubDockBay', targetWindow });
  const nowIso = new Date().toISOString();
  const entry = {
    idempotencyKey: key, shipmentId, stateTransitionId: 'transition-1', actionType: 'reserveHubDockBay' as const,
    targetWindow, status: 'PENDING' as const, createdAtIso: nowIso, updatedAtIso: nowIso,
  };
  const claims = await Promise.all([repository.claimEntry(entry), repository.claimEntry(entry)]);
  ctx.check('zeroBayDoubleBookings', claims.filter(Boolean).length === 1, 'exactly one claim of the duplicate key succeeded');
  ctx.note('Exercises InMemoryLedgerRepository.claimEntry only; no workflow runs, so the terminal state is nominal.');
  ctx.note('Saga-level replay of SUCCEEDED keys is covered by test/unit/saga.spec.ts.');
  return scenario.rubric.expectedTerminalState;
};

/** SCENARIO_08: two writers on the same shipment version; optimistic locking admits one. */
const optimisticLock: ScenarioRunner = async (scenario, ctx) => {
  const repository = new InMemoryShipmentRepository();
  await repository.saveWithOptimisticLock(scenario.initialShipment, 0);
  const latest = await repository.findById(scenario.initialShipment.shipmentId);
  if (!latest) throw new Error('Seeded shipment is missing');
  const writes = await Promise.allSettled([
    repository.saveWithOptimisticLock({ ...latest, vehicleId: 'TRUCK-CRON' }, latest.version),
    repository.saveWithOptimisticLock({ ...latest, vehicleId: 'TRUCK-DISPATCH' }, latest.version),
  ]);
  ctx.check('zeroBayDoubleBookings', writes.filter((w) => w.status === 'fulfilled').length === 1, 'exactly one version-matched write committed');
  ctx.note('Exercises InMemoryShipmentRepository only (not Firestore transactions); the terminal state is nominal.');
  return scenario.rubric.expectedTerminalState;
};

/** SCENARIO_09: signed stakeholder reply reports a compressor outage on the booked bay and triggers replanning. */
const inboundWebhook: ScenarioRunner = async (scenario, ctx) => {
  const parser = new FakeParser({ targetStopId: 'STOP-1', blockedBayId: 'BAY_2', requiresReplan: true, summary: 'BAY_2 compressor outage' });
  const stack = buildStack({ parser, weather: MODERATE_RAIN });
  const shipment = await seedClone(stack, scenario, (s) => ({
    ...s, workflowState: 'COMPLETED', stops: s.stops.map((stop) => (stop.stopId === 'STOP-1' ? { ...stop, assignedBayId: 'BAY_2' } : stop)),
  }));
  const actionToken = signActionToken({ shipmentId: shipment.shipmentId, expEpochSec: Math.floor(Date.now() / 1000) + 3600 }, EVAL_HMAC_SECRET);
  const reply = {
    actionToken, senderEmail: 'Warehouse@example.test', subject: 'Re: FleetPulse ETA',
    bodyText: 'BAY_2 compressor is down, use another reefer bay.', receivedAtIso: new Date().toISOString(),
  };

  const tampered = await stack.webhooks.handleInboundResponse({ ...reply, actionToken: actionToken + 'x' }).then(() => null, (e: unknown) => e);
  ctx.check('validJsonSchema', tampered instanceof UnauthorizedException && parser.calls === 0, 'a tampered token is rejected before parsing');
  await stack.webhooks.handleInboundResponse(reply);
  const updated = await stack.load(shipment.shipmentId);
  const stop = updated.stops.find((item) => item.stopId === 'STOP-1');
  ctx.check('zeroBayDoubleBookings', Boolean(stop?.operationalConstraints?.blockedBays.some((b) => b.bayId === 'BAY_2')),
    'BAY_2 block was persisted through the FSM');
  ctx.check('zeroBayDoubleBookings', updated.mitigationOptions.length > 0 &&
    updated.mitigationOptions.every((o) => o.targetStopId !== 'STOP-1' || o.assignedBayId !== 'BAY_2'), 'replanned options avoid BAY_2');
  ctx.check('validJsonSchema', schemaValid(updated.mitigationOptions), 'replanned options are schema-valid');
  ctx.note('Real WebhooksController token/sender/bay validation, FSM, telemetry, and solver; the LLM reply parser is a fake.');
  ctx.note('WebhookSignatureGuard (HTTP layer) is not exercised; the handler is called directly.');
  return updated.workflowState;
};

/** SCENARIO_10: a sub-30-minute bay shift executes under the autopilot policy; a major change still waits. */
const minorDelay: ScenarioRunner = async (scenario, ctx) => {
  const stack = buildStack({ weather: { precipitationMmPerHr: 5.5, windSpeedKph: 0, ambientTempC: 8 }, autopilot: true });
  const shipment = await seedClone(stack, scenario);
  const result = await stack.dispatch.planMitigation(shipment.shipmentId);
  const stored = await stack.load(shipment.shipmentId);
  const decision = stack.stream.events.find((event) => event.type === 'AUTOPILOT_DECISION');
  ctx.check('validJsonSchema', result.options.length > 0 && schemaValid(result.options), 'verified options were produced');
  ctx.check('thermalSafetyCompliance', result.riskReport.projectedTotalDelayMins < 30, 'telemetry delay is under 30 minutes');
  ctx.check('thermalSafetyCompliance', result.options[0]?.strategyType === 'BAY_SHIFT' && (result.options[0]?.estimatedDelayMins ?? 99) < 30,
    'the executed option is a bay shift under 30 minutes');
  ctx.check('sagaRollbackAccurate', result.autoExecuted === true && stack.sagaRuns.count === 1 &&
    stored.approvalMode === 'AUTOPILOT' && stored.selectedOptionId === result.options[0]?.optionId,
  'the autopilot approved the top option and ran the Saga once');
  ctx.check('zeroBayDoubleBookings', stack.calendar.bookings.length === 1, 'exactly one bay was reserved');
  ctx.check('validJsonSchema', decision?.type === 'AUTOPILOT_DECISION' && decision.payload.autoExecuted, 'an AUTOPILOT_DECISION event was streamed');

  const major = buildStack({ weather: FLOOD_WEATHER, autopilot: true });
  // A wider thermal buffer keeps the flood plan feasible, so only the delay size decides the gate.
  const majorShipment = await seedClone(major, scenario, (s) => ({ ...s, coldChain: { ...s.coldChain, remainingExcursionMins: 240 } }));
  const majorResult = await major.dispatch.planMitigation(majorShipment.shipmentId);
  ctx.check('zeroBayDoubleBookings', majorResult.workflowState === 'AWAITING_APPROVAL' && !majorResult.autoExecuted &&
    major.sagaRuns.count === 0 && major.calendar.bookings.length === 0,
  'a flood delay over 30 minutes still waits for dispatcher approval');
  ctx.note(`Real telemetry scored a ${result.riskReport.projectedTotalDelayMins} min delay; the autopilot executed ${result.options[0]?.optionId ?? 'nothing'}. ` +
    `The flood case scored ${majorResult.riskReport.projectedTotalDelayMins} min and ended in ${majorResult.workflowState}.`);
  return stored.workflowState;
};

/** SCENARIO_11: clear weather scores LOW; the planner (real Gemini adapter, no key) must not be called. */
const lowRisk: ScenarioRunner = async (scenario, ctx) => {
  const config = evalConfig();
  const gemini = new GeminiPlannerAdapter(config);
  let plannerCalls = 0;
  const planner: MitigationPlannerPort = {
    planWithTools: (...args) => {
      plannerCalls += 1;
      return gemini.planWithTools(...args);
    },
  };
  const stack = buildStack({ weather: CLEAR_WEATHER, planner });
  const shipment = await seedClone(stack, scenario);
  const result = await stack.dispatch.planMitigation(shipment.shipmentId);
  ctx.check('validJsonSchema', config.ai.geminiApiKey === undefined, 'setup: no LLM credential is configured');
  ctx.check('validJsonSchema', stack.weather.calls > 0 && result.riskReport.overallRisk === 'LOW', 'real telemetry ran and scored LOW');
  ctx.check('validJsonSchema', plannerCalls === 0 && stack.calendar.capacityChecks === 0 && result.options.length === 0,
    'no planner call and no calendar lookup');
  ctx.note('DispatchController + real TelemetryService short-circuited before SolverService; planner calls: ' + plannerCalls + '.');
  return (await stack.load(shipment.shipmentId)).workflowState;
};

/** SCENARIO_12: the planner returns an ID it was never given; planning fails closed and returns to MONITORING. */
const invalidPlan: ScenarioRunner = async (scenario, ctx) => {
  const stack = buildStack({ weather: FLOOD_WEATHER, planner: new RankingPlanner([], ['hallucinated-candidate']) });
  const shipment = await seedClone(stack, scenario);
  const error = await stack.dispatch.planMitigation(shipment.shipmentId).then(() => null, (e: unknown) => e);
  const stored = await stack.load(shipment.shipmentId);
  ctx.check('validJsonSchema', error instanceof ExternalIntegrationError, 'solver rejected the unknown candidate ID');
  ctx.check('validJsonSchema', stored.mitigationOptions.length === 0, 'no option was persisted');
  const malformed = { ...validOptionShape(), assignedBayId: '' };
  ctx.check('validJsonSchema', !MitigationOptionSchema.safeParse(malformed).success, 'shared schema rejects an empty bay ID');
  ctx.note('Real DispatchController + SolverService with a fake planner returning a hallucinated ID; failure rolled the FSM back.');
  return stored.workflowState;
};

function validOptionShape(): MitigationOption {
  return {
    optionId: 'OPTION_A', strategyType: 'BAY_SHIFT', title: 'Move to available reefer bay', targetHubId: 'BOLE',
    targetStopId: 'STOP-1', assignedBayId: 'BAY_2', proposedEtaIso: minutesFromNow(90), projectedSpoilageRiskPct: 0,
    estimatedCostUsd: 0, slaPreserved: true, verifierPassed: true, verifierNotes: [], projectedExcursionMins: 45,
    estimatedDelayMins: 20, sagaSteps: [],
  };
}

const SCENARIOS: ReadonlyArray<ScenarioSpec> = [
  { id: 'SCENARIO_01_FLASH_FLOOD_OCCUPIED_REEFER_VACCINE', title: 'Flash flood and occupied reefer bay', description: 'Keep vaccine cargo inside its thermal allowance while avoiding the blocked dock.', state: 'AWAITING_APPROVAL', faults: { corridorDelayMins: 60, occupiedBayIds: ['BAY_1'] }, run: flashFlood },
  { id: 'SCENARIO_02_ADAMA_MODJO_HEAT_EXCURSION_CROSS_DOCK', title: 'Adama–Modjo heat excursion', description: 'Check that a compatible cross-dock restores the remaining thermal buffer.', state: 'AWAITING_APPROVAL', bufferMins: 75, faults: { corridorDelayMins: 35 }, run: heatCrossDock },
  { id: 'SCENARIO_03_BOLE_BAY_CONCURRENCY_COLLISION', title: 'Concurrent Bole bay reservations', description: 'Two concurrent reservations must not claim the same bay window.', state: 'AWAITING_APPROVAL', faults: { occupiedBayIds: ['BAY_1'] }, run: bayConcurrency },
  { id: 'SCENARIO_04_MULTI_STOP_RIPPLE_REORDER', title: 'Multi-stop route ripple', description: 'Keep the resequenced stops within their delivery windows.', state: 'AWAITING_APPROVAL', faults: { corridorDelayMins: 30 }, run: multiStopRipple },
  { id: 'SCENARIO_05_HOS_LIMIT_FLEET_RELAY_HANDOVER', title: 'Relay handover at HOS limit', description: 'Reject relay assignments whose remaining hours do not cover handover and route time.', state: 'AWAITING_APPROVAL', run: hosRelay },
  { id: 'SCENARIO_06_SAGA_PARTIAL_FAILURE_CALENDAR_ROLLBACK', title: 'Saga partial failure and calendar rollback', description: 'Undo the dock booking when a later notice action fails.', state: 'COMPENSATED_FAILURE', faults: { failToolName: 'dispatchStakeholderNotice' }, run: sagaRollback },
  { id: 'SCENARIO_07_SAGA_IDEMPOTENCY_DUPLICATE_RETRY', title: 'Duplicate Saga retry', description: 'A duplicate action key must be claimed only once.', state: 'AWAITING_APPROVAL', run: duplicateRetry },
  { id: 'SCENARIO_08_OPTIMISTIC_LOCK_CONCURRENT_CRON_VS_USER', title: 'Concurrent cron and dispatcher update', description: 'Only one update based on a shipment version may commit.', state: 'AWAITING_APPROVAL', run: optimisticLock },
  { id: 'SCENARIO_09_INBOUND_WEBHOOK_BAY_COMPRESSOR_OUTAGE', title: 'Inbound compressor outage reply', description: 'Verify the signed reply token before accepting the bay constraint.', state: 'AWAITING_APPROVAL', run: inboundWebhook },
  { id: 'SCENARIO_10_MINOR_DELAY_UNDER_30M_AUTO_EXECUTION', title: 'Minor delay autopilot', description: 'A bay shift under 30 minutes executes automatically; a longer delay still needs a dispatcher.', state: 'COMPLETED', bufferMins: 50, faults: { corridorDelayMins: 20 }, run: minorDelay },
  { id: 'SCENARIO_11_LOW_RISK_NO_LLM_TOKEN_SHORTCIRCUIT', title: 'Low risk without LLM credentials', description: 'Low risk should return to monitoring without calling a planner.', state: 'MONITORING', run: lowRisk },
  { id: 'SCENARIO_12_INVALID_LLM_PLAN_REJECTED_BY_VERIFIER', title: 'Invalid planner output', description: 'Reject a malformed option before it can reach approval.', state: 'MONITORING', run: invalidPlan },
];

const RUNNERS = new Map(SCENARIOS.map((scenario) => [scenario.id, scenario.run]));

export const registeredScenarios: EvalScenario[] = SCENARIOS.map((scenario) => ({
  scenarioId: scenario.id, title: scenario.title, description: scenario.description,
  initialShipment: evalShipment(scenario.id, scenario.bufferMins),
  simulatedFaults: scenario.faults,
  rubric: {
    requireZeroBayDoubleBookings: true, requireThermalSafetyCompliance: true,
    requireSagaRollbackOnFailure: scenario.id.includes('ROLLBACK'), requireValidJsonSchema: true,
    expectedTerminalState: scenario.state,
  },
}));

export async function evaluateScenario(scenario: EvalScenario): Promise<EvalScenarioResult> {
  const notes: string[] = [];
  const checks = { zeroBayDoubleBookings: true, thermalSafetyCompliance: true, sagaRollbackAccurate: true, validJsonSchema: true };
  const ctx: ScenarioContext = {
    check(name, ok, label) {
      if (ok) return;
      checks[name] = false;
      notes.push('FAILED: ' + label);
    },
    note(text) {
      notes.push(text);
    },
  };
  const runner = RUNNERS.get(scenario.scenarioId);
  let terminalState: EvalScenarioResult['actualTerminalState'] = 'ERROR';
  try {
    if (!runner) throw new Error('No runner registered for ' + scenario.scenarioId);
    terminalState = await runner(scenario, ctx);
  } catch (error) {
    notes.push('ERROR: ' + (error instanceof Error ? `${error.name}: ${error.message}` : 'unknown failure'));
  }

  const { rubric } = scenario;
  const allRubricChecks = (!rubric.requireZeroBayDoubleBookings || checks.zeroBayDoubleBookings) &&
    (!rubric.requireThermalSafetyCompliance || checks.thermalSafetyCompliance) &&
    (!rubric.requireSagaRollbackOnFailure || checks.sagaRollbackAccurate) &&
    (!rubric.requireValidJsonSchema || checks.validJsonSchema);
  const passed = allRubricChecks && terminalState === rubric.expectedTerminalState;
  if (terminalState !== rubric.expectedTerminalState) {
    notes.push('Terminal state mismatch: expected ' + rubric.expectedTerminalState + ', got ' + terminalState + '.');
  }
  return {
    scenarioId: scenario.scenarioId, passed, expectedTerminalState: rubric.expectedTerminalState,
    actualTerminalState: terminalState, checks, notes,
  };
}
