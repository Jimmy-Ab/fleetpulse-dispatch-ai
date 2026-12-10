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
  /** Wall-clock time of the provider call, shown in the SSE trace. */
  durationMs?: number;
  /** Credential-free copy of the request the step sent (booking window, notice recipient, relay transfer). */
  requestSummary?: Record<string, unknown>;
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
  /** Signed reply token written into the event so hub staff can answer the plan (spec 2.5). Never persisted in the ledger. */
  actionToken?: string;
}

export interface EtaNoticeDto {
  shipmentId: string;
  recipient: string;
  subject: string;
  proposedEtaIso: string;
  assignedBayId?: string;
  /** Present for stakeholder notices; driver instructions carry no reply token. */
  actionToken?: string;
  audience?: 'STAKEHOLDER' | 'DRIVER';
  /** Step-by-step route instructions for the driver after an executed plan. */
  driverInstructions?: string[];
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
