import type { ShipmentRecord, WorkflowState } from '@fleetpulse/shared';

export interface EvalRubricCriteria {
  requireZeroBayDoubleBookings: boolean;
  requireThermalSafetyCompliance: boolean;
  requireSagaRollbackOnFailure: boolean;
  requireValidJsonSchema: boolean;
  expectedTerminalState: WorkflowState;
}

export interface EvalScenario {
  scenarioId: string;
  title: string;
  description: string;
  initialShipment: ShipmentRecord;
  simulatedFaults?: {
    corridorDelayMins?: number;
    occupiedBayIds?: string[];
    failToolName?: 'reserveHubDockBay' | 'dispatchStakeholderNotice' | 'assignFleetRelayTransfer';
  };
  rubric: EvalRubricCriteria;
}

export interface EvalScenarioResult {
  scenarioId: string;
  passed: boolean;
  expectedTerminalState: WorkflowState;
  /** 'ERROR' when the scenario threw before reaching a terminal state. */
  actualTerminalState: WorkflowState | 'ERROR';
  checks: {
    zeroBayDoubleBookings: boolean;
    thermalSafetyCompliance: boolean;
    sagaRollbackAccurate: boolean;
    validJsonSchema: boolean;
  };
  notes: string[];
}
