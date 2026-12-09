import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  MitigationOptionSchema,
  type CorridorRiskReport,
  type MitigationCandidate,
  type MitigationOption,
  type ShipmentRecord,
} from '@fleetpulse/shared';
import { ExternalIntegrationError } from '../../common/errors/domain.exception';
import { BAY_CAPACITY_PORT, MITIGATION_PLANNER_PORT } from '../../integrations/integration-tokens';
import type { BayCapacityPort } from '../../integrations/contracts/calendar.port';
import type { MitigationPlannerPort } from '../../integrations/contracts/mitigation-planner.port';
import { StreamService } from '../stream/stream.service';
import { PolicyVerifierService } from './policy-verifier.service';

const DOCK_DURATION_MINS = 60;
const MAX_SHIFT_MINS = 60;
const SHIFT_INCREMENT_MINS = 30;
const MAX_STOPS_TO_PLAN = 3;
const MAX_OPTIONS = 3;

@Injectable()
export class SolverService {
  constructor(
    @Inject(BAY_CAPACITY_PORT) private readonly bayCapacity: BayCapacityPort,
    @Inject(MITIGATION_PLANNER_PORT) private readonly planner: MitigationPlannerPort,
    private readonly policyVerifier: PolicyVerifierService,
    private readonly streamService: StreamService,
  ) {}

  async generateMitigationOptions(
    shipment: ShipmentRecord,
    riskReport: CorridorRiskReport,
  ): Promise<MitigationOption[]> {
    if (riskReport.shipmentId !== shipment.shipmentId) {
      throw new ExternalIntegrationError('Risk report does not belong to the requested shipment');
    }
    if (!riskReport.requiresMitigation) return [];

    // A bay change cannot recover a cold-chain buffer already projected to be exhausted.
    if (
      shipment.coldChain.isColdChain &&
      riskReport.projectedExcursionDeltaMins >= shipment.coldChain.remainingExcursionMins
    ) {
      this.emitDraft(shipment.shipmentId, []);
      return [];
    }

    const stops = shipment.stops
      .filter((stop) => stop.status === 'PENDING' || stop.status === 'EN_ROUTE')
      .sort((a, b) => Date.parse(a.windowEndIso) - Date.parse(b.windowEndIso))
      .slice(0, MAX_STOPS_TO_PLAN);
    const candidates: MitigationCandidate[] = [];
    for (const stop of stops) {
      const scheduled = Date.parse(stop.scheduledArrivalIso);
      const baselineEtaMs = Math.max(Date.now(), Number.isFinite(scheduled) ? scheduled : Date.now()) +
        riskReport.projectedTotalDelayMins * 60_000;
      for (let shiftMins = 0; shiftMins <= MAX_SHIFT_MINS; shiftMins += SHIFT_INCREMENT_MINS) {
        const etaIso = new Date(baselineEtaMs + shiftMins * 60_000).toISOString();
        const slots = await this.bayCapacity.checkBayCapacity(
          stop.hubId,
          etaIso,
          DOCK_DURATION_MINS,
          stop.requiresReefer,
        );
        const projectedExcursionMins = riskReport.projectedExcursionDeltaMins + shiftMins;
        if (
          shipment.coldChain.isColdChain &&
          projectedExcursionMins > shipment.coldChain.remainingExcursionMins
        ) {
          continue;
        }
        for (const slot of slots) {
          if (
            !slot.isAvailable ||
            (stop.requiresReefer && !slot.isReeferEquipped) ||
            slot.hubId !== stop.hubId
          ) {
            continue;
          }
          const candidateId = [stop.stopId, slot.bayId, etaIso].join('|');
          if (candidates.some((candidate) => candidate.candidateId === candidateId)) continue;
          candidates.push({
            candidateId,
            stopId: stop.stopId,
            hubId: stop.hubId,
            hubName: stop.hubName,
            bayId: slot.bayId,
            calendarId: slot.calendarId,
            etaIso,
            windowEndIso: stop.windowEndIso,
            shiftMins,
            isReeferEquipped: slot.isReeferEquipped,
            requiresReefer: stop.requiresReefer,
            baySlot: slot,
          });
        }
      }
    }
    if (candidates.length === 0) {
      this.emitDraft(shipment.shipmentId, []);
      return [];
    }

    const ranking = await this.planner.rankCandidates(shipment, riskReport, candidates);
    const candidateById = new Map(candidates.map((candidate) => [candidate.candidateId, candidate]));
    if (
      ranking.rankedCandidateIds.length > MAX_OPTIONS ||
      new Set(ranking.rankedCandidateIds).size !== ranking.rankedCandidateIds.length ||
      ranking.rankedCandidateIds.some((id) => !candidateById.has(id))
    ) {
      throw new ExternalIntegrationError('Mitigation planner returned unknown or duplicate candidate IDs');
    }

    const options: MitigationOption[] = [];
    for (const [index, candidateId] of ranking.rankedCandidateIds.entries()) {
      const candidate = candidateById.get(candidateId);
      if (!candidate) continue;
      const stop = shipment.stops.find((item) => item.stopId === candidate.stopId);
      if (!stop) continue;
      const proposedEtaMs = Date.parse(candidate.etaIso);
      const slaPreserved = proposedEtaMs <= Date.parse(stop.windowEndIso);
      const projectedExcursionMins = riskReport.projectedExcursionDeltaMins + candidate.shiftMins;
      const option = MitigationOptionSchema.parse({
        optionId: (['OPTION_A', 'OPTION_B', 'OPTION_C'] as const)[index],
        strategyType: 'BAY_SHIFT',
        title: `${candidate.hubName}: ${candidate.bayId} at ${candidate.etaIso}`,
        targetHubId: candidate.hubId,
        assignedBayId: candidate.bayId,
        proposedEtaIso: candidate.etaIso,
        projectedSpoilageRiskPct: calculateSpoilageRiskPct(
          shipment.coldChain.isColdChain,
          projectedExcursionMins,
          shipment.coldChain.remainingExcursionMins,
        ),
        estimatedCostUsd: slaPreserved ? 0 : Math.max(0, stop.latePenaltyUsd),
        slaPreserved,
        verifierPassed: false,
        verifierNotes: [],
        targetStopId: stop.stopId,
        projectedExcursionMins,
        estimatedDelayMins: riskReport.projectedTotalDelayMins + candidate.shiftMins,
        sagaSteps: [],
      });
      const verification = this.policyVerifier.verifyOption(shipment, option, candidate.baySlot);
      this.streamService.emit({
        eventId: randomUUID(),
        shipmentId: shipment.shipmentId,
        type: 'POLICY_VERIFIER_RESULT',
        timestampIso: new Date().toISOString(),
        payload: { optionId: option.optionId, passed: verification.passed, notes: verification.notes },
      });
      if (verification.passed) {
        options.push({ ...option, verifierPassed: true, verifierNotes: verification.notes });
      }
    }
    this.emitDraft(shipment.shipmentId, options);
    return options;
  }

  private emitDraft(shipmentId: string, options: MitigationOption[]): void {
    this.streamService.emit({
      eventId: randomUUID(),
      shipmentId,
      type: 'PLANNER_OPTIONS_DRAFTED',
      timestampIso: new Date().toISOString(),
      payload: { options },
    });
  }
}

function calculateSpoilageRiskPct(
  isColdChain: boolean,
  projectedExcursionMins: number,
  remainingExcursionMins: number,
): number {
  if (!isColdChain) return 0;
  if (remainingExcursionMins <= 0) return projectedExcursionMins > 0 ? 100 : 0;
  return Math.min(100, Math.round((projectedExcursionMins / remainingExcursionMins) * 100));
}
