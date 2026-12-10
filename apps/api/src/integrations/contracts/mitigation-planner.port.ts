import type {
  CorridorRiskReport,
  MitigationCandidate,
  MitigationCandidateRanking,
  PlannerToolResult,
  ShipmentRecord,
} from '@fleetpulse/shared';

/** Arrival window the planner may request for one pending stop. */
export interface PlannerStopWindow {
  stopId: string;
  hubId: string;
  hubName: string;
  baselineEtaIso: string;
  latestWindowStartIso: string;
  windowEndIso: string;
  requiresReefer: boolean;
  latePenaltyUsd: number;
  assignedBayId?: string;
}

/**
 * Read-only discovery tools owned by the solver. The planner decides which tools to call;
 * the solver validates arguments, runs discovery, and keeps every candidate it builds.
 */
export interface PlannerToolbox {
  readonly stopWindows: PlannerStopWindow[];
  execute(toolName: string, args: Record<string, unknown>, round: number): Promise<PlannerToolResult>;
  /** Runs every applicable discovery tool with server defaults. */
  runStandardDiscovery(): Promise<void>;
  /** Candidates discovered so far, capped for ranking. */
  candidates(): MitigationCandidate[];
}

export interface MitigationPlannerPort {
  planWithTools(
    shipment: ShipmentRecord,
    riskReport: CorridorRiskReport,
    toolbox: PlannerToolbox,
  ): Promise<MitigationCandidateRanking>;
}
