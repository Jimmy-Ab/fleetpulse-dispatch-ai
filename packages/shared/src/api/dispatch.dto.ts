import type { MitigationOptionId } from '../domain/mitigation.types';

export interface ApproveMitigationRequestDto {
  optionId: MitigationOptionId;
  approvedBy: string;
  notes?: string;
}

export type ChaosDisruptionScenario =
  | 'CORRIDOR_FLASH_FLOOD'
  | 'PRIMARY_REEFER_BAY_OUTAGE'
  | 'SIMULATED_API_FAILURE';

export interface SimulateDisruptionRequestDto {
  scenario: ChaosDisruptionScenario;
  delayMinutes?: number;
  affectedBayId?: string;
}

export interface DashboardKpiSummary {
  activeShipments: number;
  atRiskColdChainValueUsd: number;
  bayConflictsPrevented: number;
  slaPreservationRatePct: number;
}
