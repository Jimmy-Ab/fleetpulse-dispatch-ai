import type { CorridorRiskReport, MitigationOption } from './mitigation.types';
import type { ShipmentRecord } from './shipment.types';

/** How long a dispatcher can undo a plan the autopilot executed. */
export const AUTOPILOT_UNDO_WINDOW_MINS = 15;

export type PlanRiskSnapshot = Pick<CorridorRiskReport, 'projectedTotalDelayMins' | 'projectedExcursionDeltaMins' | 'projectedSlaPenaltyUsd'>;

export interface DecisionValueEstimate {
  /** Late penalties at risk that the option keeps inside the delivery window. */
  penaltyAvoidedUsd: number;
  /** Cargo value saved when the unmitigated route would exhaust the thermal buffer and the option does not. */
  spoilageAvoidedUsd: number;
  /** Avoided penalties and spoilage minus the option's own cost. An estimate, not an accounting figure. */
  netSavingUsd: number;
}

export function estimateDecisionValue(
  shipment: Pick<ShipmentRecord, 'coldChain'>,
  option: Pick<MitigationOption, 'slaPreserved' | 'estimatedCostUsd' | 'projectedExcursionMins'>,
  risk: PlanRiskSnapshot,
): DecisionValueEstimate {
  const penaltyAvoidedUsd = option.slaPreserved ? Math.max(0, risk.projectedSlaPenaltyUsd) : 0;
  const buffer = shipment.coldChain.remainingExcursionMins;
  const wouldSpoil = shipment.coldChain.isColdChain && risk.projectedExcursionDeltaMins >= buffer;
  const optionSafe = (option.projectedExcursionMins ?? Number.POSITIVE_INFINITY) < buffer;
  const spoilageAvoidedUsd = wouldSpoil && optionSafe ? shipment.coldChain.cargoValueUsd : 0;
  return {
    penaltyAvoidedUsd,
    spoilageAvoidedUsd,
    netSavingUsd: penaltyAvoidedUsd + spoilageAvoidedUsd - option.estimatedCostUsd,
  };
}

/** Deadline for undoing an autopilot execution, or undefined when undo does not apply. */
export function autopilotUndoDeadline(
  shipment: Pick<ShipmentRecord, 'workflowState' | 'approvalMode' | 'executionCompletedAtIso'>,
): Date | undefined {
  if (shipment.workflowState !== 'COMPLETED' || shipment.approvalMode !== 'AUTOPILOT') return undefined;
  const completedMs = Date.parse(shipment.executionCompletedAtIso ?? '');
  return Number.isFinite(completedMs) ? new Date(completedMs + AUTOPILOT_UNDO_WINDOW_MINS * 60_000) : undefined;
}
