import { describe, expect, it } from 'vitest';
import {
  ALLOWED_WORKFLOW_TRANSITIONS,
  canTransitionWorkflowState,
  ColdChainProfileSchema,
} from '../../index';

describe('FSM transition contracts', () => {
  it('enforces approval or execution only after VERIFIED', () => {
    expect(canTransitionWorkflowState('MONITORING', 'EXECUTING')).toBe(false);
    expect(canTransitionWorkflowState('MITIGATION_PLANNED', 'AWAITING_APPROVAL')).toBe(false);
    expect(canTransitionWorkflowState('VERIFIED', 'AWAITING_APPROVAL')).toBe(true);
    expect(canTransitionWorkflowState('AWAITING_APPROVAL', 'EXECUTING')).toBe(true);
    expect(ALLOWED_WORKFLOW_TRANSITIONS.EXECUTING).toEqual(['COMPLETED', 'COMPENSATED_FAILURE']);
  });

  it('validates ColdChainProfile minTempC <= maxTempC', () => {
    const valid = ColdChainProfileSchema.safeParse({
      isColdChain: true,
      commodityName: 'Refrigerated Biologics',
      minTempC: 2.0,
      maxTempC: 8.0,
      remainingExcursionMins: 130,
      cargoValueUsd: 14000,
    });
    expect(valid.success).toBe(true);

    const invalid = ColdChainProfileSchema.safeParse({
      isColdChain: true,
      commodityName: 'Invalid Band',
      minTempC: 10.0,
      maxTempC: 4.0,
      remainingExcursionMins: 60,
      cargoValueUsd: 1000,
    });
    expect(invalid.success).toBe(false);
  });
});
