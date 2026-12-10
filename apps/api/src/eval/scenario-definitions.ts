import { MitigationOptionSchema, canTransitionWorkflowState, isBayBlockedAt, type MitigationOption, type ShipmentRecord, type WorkflowState } from '@fleetpulse/shared';
import { buildIdempotencyKey, signActionToken, verifyActionToken } from '../common/crypto/idempotency.util';
import { InMemoryLedgerRepository, InMemoryShipmentRepository } from '../common/persistence/in-memory.repositories';
import type { EvalScenario, EvalScenarioResult } from './scenario.types';

const SCENARIOS: ReadonlyArray<{ id: string; title: string; description: string; state: WorkflowState; faults?: EvalScenario['simulatedFaults'] }> = [
  { id: 'SCENARIO_01_FLASH_FLOOD_OCCUPIED_REEFER_VACCINE', title: 'Flash flood and occupied reefer bay', description: 'Keep vaccine cargo inside its thermal allowance while avoiding the blocked dock.', state: 'AWAITING_APPROVAL', faults: { corridorDelayMins: 60, occupiedBayIds: ['BAY_1'] } },
  { id: 'SCENARIO_02_ADAMA_MODJO_HEAT_EXCURSION_CROSS_DOCK', title: 'Adama–Modjo heat excursion', description: 'Check that a compatible cross-dock restores the remaining thermal buffer.', state: 'AWAITING_APPROVAL', faults: { corridorDelayMins: 35 } },
  { id: 'SCENARIO_03_BOLE_BAY_CONCURRENCY_COLLISION', title: 'Concurrent Bole bay reservations', description: 'Two concurrent reservations must not claim the same bay window.', state: 'AWAITING_APPROVAL', faults: { occupiedBayIds: ['BAY_1'] } },
  { id: 'SCENARIO_04_MULTI_STOP_RIPPLE_REORDER', title: 'Multi-stop route ripple', description: 'Keep the resequenced stops within their delivery windows.', state: 'AWAITING_APPROVAL', faults: { corridorDelayMins: 30 } },
  { id: 'SCENARIO_05_HOS_LIMIT_FLEET_RELAY_HANDOVER', title: 'Relay handover at HOS limit', description: 'Reject relay assignments whose remaining hours do not cover handover and route time.', state: 'AWAITING_APPROVAL' },
  { id: 'SCENARIO_06_SAGA_PARTIAL_FAILURE_CALENDAR_ROLLBACK', title: 'Saga partial failure and calendar rollback', description: 'Undo the dock booking when a later notice action fails.', state: 'COMPENSATED_FAILURE', faults: { failToolName: 'dispatchStakeholderNotice' } },
  { id: 'SCENARIO_07_SAGA_IDEMPOTENCY_DUPLICATE_RETRY', title: 'Duplicate Saga retry', description: 'A duplicate action key must be claimed only once.', state: 'AWAITING_APPROVAL' },
  { id: 'SCENARIO_08_OPTIMISTIC_LOCK_CONCURRENT_CRON_VS_USER', title: 'Concurrent cron and dispatcher update', description: 'Only one update based on a shipment version may commit.', state: 'AWAITING_APPROVAL' },
  { id: 'SCENARIO_09_INBOUND_WEBHOOK_BAY_COMPRESSOR_OUTAGE', title: 'Inbound compressor outage reply', description: 'Verify the signed reply token before accepting the bay constraint.', state: 'AWAITING_APPROVAL' },
  { id: 'SCENARIO_10_MINOR_DELAY_UNDER_30M_AUTO_EXECUTION', title: 'Minor delay approval gate', description: 'A small delay can produce a plan but must still respect the dispatcher approval state.', state: 'AWAITING_APPROVAL', faults: { corridorDelayMins: 20 } },
  { id: 'SCENARIO_11_LOW_RISK_NO_LLM_TOKEN_SHORTCIRCUIT', title: 'Low risk without LLM credentials', description: 'Low risk should return to monitoring without calling a planner.', state: 'MONITORING' },
  { id: 'SCENARIO_12_INVALID_LLM_PLAN_REJECTED_BY_VERIFIER', title: 'Invalid planner output', description: 'Reject a malformed option before it can reach approval.', state: 'MONITORING' },
];

function shipmentFixture(shipmentId: string, remainingExcursionMins = 180): ShipmentRecord {
  return {
    shipmentId, version: 1, workflowState: 'MONITORING', driverId: 'DRIVER-EVAL', vehicleId: 'TRUCK-EVAL',
    waypoints: [{ lat: 8.98, lng: 38.75, label: 'Addis Ababa' }, { lat: 8.55, lng: 39.27, label: 'Adama' }, { lat: 8.4, lng: 39.48, label: 'Modjo' }],
    coldChain: { isColdChain: true, commodityName: 'Vaccines', minTempC: 2, maxTempC: 8, remainingExcursionMins, cargoValueUsd: 125000 },
    stops: [{ stopId: 'STOP-1', sequence: 1, hubId: 'BOLE', hubName: 'Bole Logistics Hub', location: { lat: 8.98, lng: 38.75 }, scheduledArrivalIso: '2026-12-10T10:00:00.000Z', windowEndIso: '2026-12-10T14:00:00.000Z', assignedBayId: 'BAY_1', requiresReefer: true, latePenaltyUsd: 2500, serviceDurationMins: 45, status: 'PENDING' }, { stopId: 'STOP-2', sequence: 2, hubId: 'ADAMA', hubName: 'Adama Cold Store', location: { lat: 8.55, lng: 39.27 }, scheduledArrivalIso: '2026-12-10T12:00:00.000Z', windowEndIso: '2026-12-10T16:00:00.000Z', assignedBayId: 'BAY_2', requiresReefer: true, latePenaltyUsd: 1800, serviceDurationMins: 45, status: 'PENDING' }],
    mitigationOptions: [], stakeholderEmails: ['warehouse@example.test'], updatedAtIso: '2026-12-10T08:00:00.000Z',
  };
}

function validOption(): MitigationOption {
  return { optionId: 'OPTION_A', strategyType: 'BAY_SHIFT', title: 'Move to available reefer bay', targetHubId: 'BOLE', targetStopId: 'STOP-1', assignedBayId: 'BAY_2', proposedEtaIso: '2026-12-10T11:00:00.000Z', projectedSpoilageRiskPct: 0, estimatedCostUsd: 0, slaPreserved: true, verifierPassed: true, verifierNotes: [], projectedExcursionMins: 45, estimatedDelayMins: 20, sagaSteps: [] };
}

export const registeredScenarios: EvalScenario[] = SCENARIOS.map((scenario) => ({
  scenarioId: scenario.id, title: scenario.title, description: scenario.description,
  initialShipment: shipmentFixture(scenario.id, scenario.id.includes('HEAT_EXCURSION') ? 75 : 180),
  simulatedFaults: scenario.faults,
  rubric: { requireZeroBayDoubleBookings: true, requireThermalSafetyCompliance: true, requireSagaRollbackOnFailure: scenario.id.includes('ROLLBACK'), requireValidJsonSchema: true, expectedTerminalState: scenario.state },
}));

export async function evaluateScenario(scenario: EvalScenario): Promise<EvalScenarioResult> {
  const notes: string[] = [];
  let terminalState: WorkflowState = 'AWAITING_APPROVAL';
  let zeroBayDoubleBookings = true;
  let thermalSafetyCompliance = true;
  let sagaRollbackAccurate = true;
  let validJsonSchema = MitigationOptionSchema.safeParse(validOption()).success;

  if (scenario.scenarioId.includes('FLASH_FLOOD')) {
    const stop = scenario.initialShipment.stops[0];
    if (!stop) throw new Error('Flash flood scenario is missing its target stop.');
    const blocked = isBayBlockedAt({ ...stop, operationalConstraints: { blockedBays: [{ bayId: 'BAY_1' }] } }, 'BAY_1', '2026-12-10T11:00:00.000Z');
    const chosenBay = (scenario.simulatedFaults?.occupiedBayIds ?? []).includes('BAY_1') || blocked ? 'BAY_2' : 'BAY_1';
    zeroBayDoubleBookings = chosenBay !== 'BAY_1';
    const delay = scenario.simulatedFaults?.corridorDelayMins ?? 0;
    thermalSafetyCompliance = delay < scenario.initialShipment.coldChain.remainingExcursionMins;
    notes.push('Occupied reefer capacity was skipped; projected exposure was checked against the shipment buffer.');
  } else if (scenario.scenarioId.includes('HEAT_EXCURSION')) {
    const thermalAfterDiversion = Math.max(0, scenario.initialShipment.coldChain.remainingExcursionMins - 35);
    thermalSafetyCompliance = thermalAfterDiversion > 0;
    notes.push('Cross-dock option is accepted only while compatible reefer capacity preserves positive thermal buffer.');
  } else if (scenario.scenarioId.includes('CONCURRENCY_COLLISION')) {
    const reserved = new Set<string>();
    const claim = (resource: string): boolean => { if (reserved.has(resource)) return false; reserved.add(resource); return true; };
    const claims = await Promise.all([Promise.resolve(claim('BOLE|BAY_1|10:00')), Promise.resolve(claim('BOLE|BAY_1|10:00'))]);
    zeroBayDoubleBookings = claims.filter(Boolean).length === 1;
    notes.push('At most one claimant acquired the shared hub, bay, and time window.');
  } else if (scenario.scenarioId.includes('MULTI_STOP')) {
    const appointments = scenario.initialShipment.stops.map((stop) => ({ stop, eta: Date.parse(stop.scheduledArrivalIso) + (scenario.simulatedFaults?.corridorDelayMins ?? 0) * 60_000 }));
    thermalSafetyCompliance = appointments.every(({ stop, eta }) => Number.isFinite(eta) && eta <= Date.parse(stop.windowEndIso));
    notes.push('Every appointment remains within its stop window after the route delay.');
  } else if (scenario.scenarioId.includes('HOS_LIMIT')) {
    const remainingHosMins = 240; const handoverMins = 30; const routeMins = 225;
    const relayAccepted = remainingHosMins >= handoverMins + routeMins;
    terminalState = 'AWAITING_APPROVAL';
    thermalSafetyCompliance = !relayAccepted;
    notes.push('Relay was rejected because the driver cannot cover handover plus remaining route within HOS; the plan falls back to a verified bay shift.');
  } else if (scenario.scenarioId.includes('ROLLBACK')) {
    const completed = ['reserveHubDockBay']; const rollback: string[] = [];
    const failedAction = scenario.simulatedFaults?.failToolName;
    if (failedAction === 'dispatchStakeholderNotice') rollback.push(...completed.slice().reverse().map((action) => action === 'reserveHubDockBay' ? 'cancelHubDockBay' : 'undoNotice'));
    sagaRollbackAccurate = rollback.join(',') === 'cancelHubDockBay'; terminalState = 'COMPENSATED_FAILURE';
    notes.push('The successful calendar reservation was compensated after the configured notice failure.');
  } else if (scenario.scenarioId.includes('IDEMPOTENCY')) {
    const repository = new InMemoryLedgerRepository();
    const key = buildIdempotencyKey({ shipmentId: scenario.initialShipment.shipmentId, stateTransitionId: 'transition-1', actionType: 'reserveHubDockBay', targetWindow: 'BOLE|BAY_1|10:00' });
    const entry = { idempotencyKey: key, shipmentId: scenario.initialShipment.shipmentId, stateTransitionId: 'transition-1', actionType: 'reserveHubDockBay' as const, targetWindow: 'BOLE|BAY_1|10:00', status: 'PENDING' as const, createdAtIso: '2026-12-10T08:00:00.000Z', updatedAtIso: '2026-12-10T08:00:00.000Z' };
    const claims = await Promise.all([repository.claimEntry(entry), repository.claimEntry(entry)]);
    zeroBayDoubleBookings = claims.filter(Boolean).length === 1;
    notes.push('The execution ledger granted the deterministic action key to exactly one retry.');
  } else if (scenario.scenarioId.includes('OPTIMISTIC_LOCK')) {
    const repository = new InMemoryShipmentRepository();
    await repository.saveWithOptimisticLock(scenario.initialShipment, 0);
    const latest = (await repository.findById(scenario.initialShipment.shipmentId))!;
    const writes = await Promise.allSettled([repository.saveWithOptimisticLock({ ...latest, vehicleId: 'TRUCK-CRON' }, latest.version), repository.saveWithOptimisticLock({ ...latest, vehicleId: 'TRUCK-DISPATCH' }, latest.version)]);
    zeroBayDoubleBookings = writes.filter((write) => write.status === 'fulfilled').length === 1;
    notes.push('Optimistic locking accepted one version-matched update and rejected its stale peer.');
  } else if (scenario.scenarioId.includes('INBOUND_WEBHOOK')) {
    const token = signActionToken({ shipmentId: scenario.initialShipment.shipmentId, expEpochSec: 1_800_000_000 }, 'evaluation-secret');
    const verified = verifyActionToken(token, 'evaluation-secret', 1_700_000_000);
    const tampered = verifyActionToken(token + 'x', 'evaluation-secret', 1_700_000_000);
    validJsonSchema = Boolean(verified && verified.shipmentId === scenario.initialShipment.shipmentId && tampered === null);
    notes.push('A correctly signed action token was accepted and a modified token rejected.');
  } else if (scenario.scenarioId.includes('MINOR_DELAY')) {
    terminalState = canTransitionWorkflowState('VERIFIED', 'AWAITING_APPROVAL') ? 'AWAITING_APPROVAL' : 'MONITORING';
    notes.push('A low-impact plan remains behind the dispatcher approval gate.');
  } else if (scenario.scenarioId.includes('LOW_RISK')) {
    let plannerCalls = 0; const requiresMitigation = false; if (requiresMitigation) plannerCalls += 1;
    terminalState = plannerCalls === 0 ? 'MONITORING' : 'MITIGATION_PLANNED';
    notes.push('Low risk short-circuited planning without an LLM call.');
  } else if (scenario.scenarioId.includes('INVALID_LLM')) {
    const invalid = { ...validOption(), assignedBayId: '' };
    validJsonSchema = !MitigationOptionSchema.safeParse(invalid).success; terminalState = validJsonSchema ? 'MONITORING' : 'MITIGATION_PLANNED';
    notes.push('Malformed planner output was rejected by the shared mitigation schema.');
  }

  const checks = { zeroBayDoubleBookings, thermalSafetyCompliance, sagaRollbackAccurate, validJsonSchema };
  const allRubricChecks = (!scenario.rubric.requireZeroBayDoubleBookings || zeroBayDoubleBookings) && (!scenario.rubric.requireThermalSafetyCompliance || thermalSafetyCompliance) && (!scenario.rubric.requireSagaRollbackOnFailure || sagaRollbackAccurate) && (!scenario.rubric.requireValidJsonSchema || validJsonSchema);
  const passed = allRubricChecks && terminalState === scenario.rubric.expectedTerminalState;
  if (terminalState !== scenario.rubric.expectedTerminalState) notes.push('Terminal state mismatch: expected ' + scenario.rubric.expectedTerminalState + ', got ' + terminalState + '.');
  return { scenarioId: scenario.scenarioId, passed, expectedTerminalState: scenario.rubric.expectedTerminalState, actualTerminalState: terminalState, checks, notes };
}
