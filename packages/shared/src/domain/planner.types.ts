import type { BaySlot } from './mitigation.types';

export interface MitigationCandidate {
  candidateId: string;
  stopId: string;
  hubId: string;
  hubName: string;
  bayId: string;
  calendarId: string;
  etaIso: string;
  windowEndIso: string;
  shiftMins: number;
  isReeferEquipped: boolean;
  requiresReefer: boolean;
  baySlot: BaySlot;
}

export interface MitigationCandidateRanking {
  rankedCandidateIds: string[];
}
