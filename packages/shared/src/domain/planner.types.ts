import type { BaySlot, ColdStorageHub, MitigationStrategyType, RelayCandidate } from './mitigation.types';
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
  rendezvousPoint?: GeoPoint;
  coldStorageHub?: ColdStorageHub;
  relayCandidate?: RelayCandidate;
  isReeferEquipped: boolean;
  requiresReefer: boolean;
  baySlot: BaySlot;
}

export interface MitigationCandidateRanking {
  rankedCandidateIds: string[];
}
