import type { WorkflowState } from './shipment.types';

/**
 * Deterministic Finite State Machine (FSM) transition table.
 * Enforces Section 3.1: domain state guard validates every transition so neither
 * an LLM mistake nor duplicate triggers can skip verification or human approval.
 */
export const ALLOWED_WORKFLOW_TRANSITIONS: Readonly<
  Record<WorkflowState, readonly WorkflowState[]>
> = {
  MONITORING: ['RISK_EVALUATED'],
  RISK_EVALUATED: ['MONITORING', 'MITIGATION_PLANNED'],
  MITIGATION_PLANNED: ['VERIFIED', 'MONITORING'],
  VERIFIED: ['AWAITING_APPROVAL', 'EXECUTING'],
  AWAITING_APPROVAL: ['EXECUTING', 'MITIGATION_PLANNED', 'MONITORING'],
  EXECUTING: ['COMPLETED', 'COMPENSATED_FAILURE'],
  // COMPENSATED_FAILURE from COMPLETED is a dispatcher undoing an autopilot execution.
  COMPLETED: ['MONITORING', 'COMPENSATED_FAILURE'],
  COMPENSATED_FAILURE: ['MONITORING', 'MITIGATION_PLANNED'],
};

/**
 * Returns true if transitioning from `from` to `to` is permitted by the FSM guard.
 */
export function canTransitionWorkflowState(from: WorkflowState, to: WorkflowState): boolean {
  const allowed = ALLOWED_WORKFLOW_TRANSITIONS[from];
  return allowed.includes(to);
}
