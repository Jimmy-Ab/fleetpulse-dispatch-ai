import type { CorridorRiskReport, MitigationOption, MitigationOptionId } from '../domain/mitigation.types';
import type { GeoPoint } from '../domain/shipment.types';
import type { WorkflowState } from '../domain/shipment.types';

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

export interface VehiclePositionUpdateDto {
  location: GeoPoint;
  observedAtIso: string;
  remainingRouteDurationMins?: number;
}

export interface PlanMitigationResponseDto {
  shipmentId: string;
  workflowState: WorkflowState;
  riskReport: CorridorRiskReport;
  options: MitigationOption[];
}

export interface DashboardKpiSummary {
  activeShipments: number;
  atRiskColdChainValueUsd: number;
  bayConflictsPrevented: number;
  slaPreservationRatePct: number;
}
