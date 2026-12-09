import type { WorkflowState } from '../domain/shipment.types';
import type { CorridorRiskReport, MitigationOption } from '../domain/mitigation.types';
import type { SagaStepResult } from '../domain/saga.types';

export type StreamEventType =
  | 'HEARTBEAT'
  | 'FSM_TRANSITION'
  | 'TELEMETRY_SCORED'
  | 'VEHICLE_POSITION_UPDATED'
  | 'PLANNER_OPTIONS_DRAFTED'
  | 'POLICY_VERIFIER_RESULT'
  | 'SAGA_STEP_UPDATE'
  | 'INBOUND_WEBHOOK_REPLAN'
  | 'ERROR';

export interface StreamEventBase<TType extends StreamEventType, TPayload> {
  eventId: string;
  shipmentId: string;
  type: TType;
  timestampIso: string;
  durationMs?: number;
  payload: TPayload;
}

export type StreamEvent =
  | StreamEventBase<'HEARTBEAT', { status: 'connected' }>
  | StreamEventBase<
      'FSM_TRANSITION',
      { fromState: WorkflowState; toState: WorkflowState; reason: string }
    >
  | StreamEventBase<'TELEMETRY_SCORED', CorridorRiskReport>
  | StreamEventBase<'VEHICLE_POSITION_UPDATED', {
      location: { lat: number; lng: number };
      observedAtIso: string;
      remainingRouteDurationMins?: number;
    }>
  | StreamEventBase<'PLANNER_OPTIONS_DRAFTED', { options: MitigationOption[] }>
  | StreamEventBase<
      'POLICY_VERIFIER_RESULT',
      { optionId: string; passed: boolean; notes: string[] }
    >
  | StreamEventBase<'SAGA_STEP_UPDATE', SagaStepResult>
  | StreamEventBase<
      'INBOUND_WEBHOOK_REPLAN',
      { sender: string; parsedConstraintSummary: string }
    >
  | StreamEventBase<'ERROR', { code: string; message: string }>;
