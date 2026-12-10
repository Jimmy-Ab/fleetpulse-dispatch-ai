import type { GeoPoint, WorkflowState } from './shipment.types';
import type { MutatingToolName } from './mitigation.types';

export type SagaActionStatus =
  | 'PENDING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'COMPENSATED'
  | 'COMPENSATION_FAILED';

export interface SagaStepResult {
  stepOrder: number;
  toolName: MutatingToolName;
  idempotencyKey: string;
  status: SagaActionStatus;
  externalReferenceId?: string;
  executedAtIso: string;
  errorMessage?: string;
}

export interface ExecutionLedgerEntry {
  idempotencyKey: string;
  shipmentId: string;
  stateTransitionId: string;
  actionType: MutatingToolName;
  targetWindow: string;
  status: SagaActionStatus;
  resultPayload?: Record<string, unknown>;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface DockBookingDto {
  shipmentId: string;
  hubId: string;
  bayId: string;
  startIso: string;
  endIso: string;
  requiresReefer: boolean;
  eventId?: string;
}

export interface EtaNoticeDto {
  shipmentId: string;
  recipient: string;
  subject: string;
  proposedEtaIso: string;
  assignedBayId?: string;
  actionToken: string;
}

export interface CorrectionNoticeDto {
  noticeId: string;
  shipmentId: string;
  recipient: string;
  reason: string;
}

export interface RelayTransferDto {
  primaryShipmentId: string;
  relayVehicleId: string;
  rendezvous: GeoPoint;
  estimatedHandoverIso: string;
}

export interface WorkflowTransitionAudit {
  transitionId: string;
  shipmentId: string;
  fromState: WorkflowState;
  toState: WorkflowState;
  reason: string;
  occurredAtIso: string;
}
