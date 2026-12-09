import { Injectable } from '@nestjs/common';
import type { BaySlot, MitigationOption, ShipmentRecord } from '@fleetpulse/shared';

export interface PolicyVerificationResult {
  passed: boolean;
  notes: string[];
}

/**
 * Deterministic rule-based Policy & Constraint Verifier (Section 3.1).
 * It verifies server-side bay capacity, appointment windows, reefer requirements,
 * SLA claims, and cold-chain thermal budgets before a plan can be shown for approval.
 */
@Injectable()
export class PolicyVerifierService {
  verifyOption(
    shipment: ShipmentRecord,
    option: MitigationOption,
    baySlot?: BaySlot,
  ): PolicyVerificationResult {
    const notes: string[] = [];
    const stop = shipment.stops.find((candidate) => candidate.stopId === option.targetStopId);
    if (!stop || (stop.status !== 'PENDING' && stop.status !== 'EN_ROUTE')) {
      notes.push('Target stop is missing or no longer actionable.');
    }
    if (!baySlot || !baySlot.isAvailable) {
      notes.push('The selected bay has not been confirmed available.');
    } else {
      if (baySlot.hubId !== option.targetHubId || baySlot.bayId !== option.assignedBayId) {
        notes.push('Selected hub and bay do not match the verified capacity result.');
      }
      const eta = Date.parse(option.proposedEtaIso);
      const slotStart = Date.parse(baySlot.windowStartIso);
      const slotEnd = Date.parse(baySlot.windowEndIso);
      if (!Number.isFinite(slotStart) || !Number.isFinite(slotEnd) || !Number.isFinite(eta) || eta < slotStart || eta >= slotEnd) {
        notes.push('Proposed ETA falls outside the verified bay slot.');
      }
      if (baySlot.isReeferEquipped !== true && stop?.requiresReefer) {
        notes.push('Target stop requires a reefer equipped bay.');
      }
    }
    if (option.strategyType !== 'BAY_SHIFT') {
      notes.push('This planner only supports verified bay shift options.');
    }
    if (
      !Number.isFinite(option.estimatedDelayMins) ||
      (option.estimatedDelayMins ?? -1) < 0 ||
      !Number.isFinite(option.projectedExcursionMins) ||
      (option.projectedExcursionMins ?? -1) < 0
    ) {
      notes.push('Projected delay and thermal exposure are required.');
    }
    if (
      shipment.coldChain.isColdChain &&
      (option.projectedExcursionMins ?? Number.POSITIVE_INFINITY) > shipment.coldChain.remainingExcursionMins
    ) {
      notes.push('Projected thermal exposure exceeds the remaining cold-chain buffer.');
    }
    if (stop && !Number.isFinite(Date.parse(stop.windowEndIso))) {
      notes.push('Target stop delivery window is invalid.');
    } else if (
      stop &&
      option.slaPreserved !== (Date.parse(option.proposedEtaIso) <= Date.parse(stop.windowEndIso))
    ) {
      notes.push('SLA preservation claim does not match the target stop delivery window.');
    }
    if (!stop || !baySlot || !baySlot.isAvailable || notes.length > 0) {
      return { passed: false, notes };
    }
    if (!option.slaPreserved) notes.push('This option is feasible but incurs the target stop SLA penalty.');
    return { passed: true, notes };
  }
}
