import type {
  CorridorRiskReport,
  MitigationCandidate,
  MitigationCandidateRanking,
  ShipmentRecord,
} from '@fleetpulse/shared';

export interface MitigationPlannerPort {
  rankCandidates(
    shipment: ShipmentRecord,
    riskReport: CorridorRiskReport,
    candidates: MitigationCandidate[],
  ): Promise<MitigationCandidateRanking>;
}
