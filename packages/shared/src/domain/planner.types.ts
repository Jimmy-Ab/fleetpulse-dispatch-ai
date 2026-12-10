import type { BaySlot, ColdStorageHub, MitigationStrategyType, PlannedStopAppointment, RelayCandidate } from './mitigation.types';
import type { GeoPoint } from './shipment.types';

export interface MitigationCandidate {
  candidateId: string;
  strategyType: MitigationStrategyType;
  stopId: string;
  hubId: string;
  hubName: string;
  bayId: string;
  calendarId: string;
  etaIso: string;
  windowEndIso: string;
  shiftMins: number;
  estimatedCostUsd: number;
  projectedExcursionMins: number;
  estimatedDelayMins: number;
  crossDockArrivalIso?: string;
  reChillDurationMins?: number;
  relayVehicleId?: string;
  relayHandoverEtaIso?: string;
  rendezvousPoint?: GeoPoint;
  coldStorageHub?: ColdStorageHub;
  relayCandidate?: RelayCandidate;
  plannedStopSequence?: string[];
  plannedStopAppointments?: PlannedStopAppointment[];
  /** Internal capacity evidence; excluded from LLM planner input. */
  resequenceBaySlots?: BaySlot[];
  isReeferEquipped: boolean;
  requiresReefer: boolean;
  baySlot: BaySlot;
}

export interface MitigationCandidateRanking {
  rankedCandidateIds: string[];
  /** Planner explanation per ranked candidate, shown to the dispatcher. */
  rationales?: Record<string, string>;
  /** Discovery tools the planner called, in order. */
  toolCalls?: string[];
}
