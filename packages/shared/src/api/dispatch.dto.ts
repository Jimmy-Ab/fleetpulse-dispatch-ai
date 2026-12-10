import type { CorridorRiskReport, MitigationOption, MitigationOptionId } from '../domain/mitigation.types';
import type { GeoPoint } from '../domain/shipment.types';
import type { WorkflowState } from '../domain/shipment.types';
import type { StreamEvent } from '../events/sse.types';

export interface ApproveMitigationRequestDto {
  optionId: MitigationOptionId;
  /** Ignored by the API: the approver is the signed-in dispatcher. */
  approvedBy?: string;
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
  /** True when the minor-change autopilot executed the top option without dispatcher approval. */
  autoExecuted?: boolean;
}

export interface BayBookingDto {
  startIso: string;
  endIso: string;
  /** Present when the booking was created by FleetPulse. */
  shipmentId?: string;
  source: 'FLEETPULSE' | 'EXTERNAL';
}

export interface BayScheduleRowDto {
  bayId: string;
  isReeferEquipped: boolean;
  bookings: BayBookingDto[];
}

export interface HubBayScheduleDto {
  hubId: string;
  hubName: string;
  windowStartIso: string;
  windowEndIso: string;
  bays: BayScheduleRowDto[];
}

export interface BayScheduleResponseDto {
  shipmentId: string;
  hubs: HubBayScheduleDto[];
}

export interface MonitoringScanShipmentResultDto {
  shipmentId: string;
  outcome: 'SKIPPED' | 'LOW_RISK' | 'AWAITING_APPROVAL' | 'AUTO_EXECUTED' | 'NO_OPTION' | 'FAILED';
  workflowState: WorkflowState;
  detail?: string;
}

export interface MonitoringScanResultDto {
  startedAtIso: string;
  finishedAtIso: string;
  trigger: 'SCHEDULE' | 'MANUAL';
  results: MonitoringScanShipmentResultDto[];
}

export interface MonitoringStatusDto {
  intervalMinutes: number;
  autopilotEnabled: boolean;
  autopilotMaxDelayMins: number;
  lastScan?: MonitoringScanResultDto;
}

export interface ShipmentHistoryResponseDto {
  shipmentId: string;
  /** Persisted trace events, oldest first (heartbeats excluded). */
  events: StreamEvent[];
}

/** Non-production helper so the reply simulator can use a genuinely signed action token. */
export interface SimulatedReplyTokenResponseDto {
  shipmentId: string;
  senderEmail: string;
  actionToken: string;
  expiresAtIso: string;
}

export interface DashboardKpiSummary {
  activeShipments: number;
  atRiskColdChainValueUsd: number;
  bayConflictsPrevented: number;
  slaPreservationRatePct: number;
}
