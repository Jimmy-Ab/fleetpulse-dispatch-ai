import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  autopilotUndoDeadline,
  estimateDecisionValue,
  type CorridorRiskReport,
  type DecisionRecord,
  type MitigationOption,
  type PlanMitigationResponseDto,
  type SessionUser,
  type ShipmentRecord,
  type SimulateDisruptionRequestDto,
} from '@fleetpulse/shared';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { OptimisticLockConflictError } from '../../common/errors/domain.exception';
import { SHIPMENT_REPOSITORY, type ShipmentRepository } from '../../common/persistence/shipment.repository';
import { FsmService } from '../fsm/fsm.service';
import { SagaService } from '../saga/saga.service';
import { SolverService } from '../solver/solver.service';
import { StreamService } from '../stream/stream.service';
import { TelemetryService } from '../telemetry/telemetry.service';

/** Spec 3.1: minor ETA updates under 30 minutes may proceed without a dispatcher. */
export const AUTOPILOT_MAX_DELAY_MINS = 30;
export const AUTOPILOT_APPROVER = 'FleetPulse autopilot (minor-change policy)';

interface PlanningLabels {
  failed: string;
  none: string;
  verified: string;
  awaiting: string;
}

const PLAN_LABELS: PlanningLabels = {
  failed: 'Planning failed; shipment returned to monitoring for retry',
  none: 'No verified mitigation is currently available',
  verified: 'Policy verifier accepted the generated options',
  awaiting: 'Verified options require dispatcher approval',
};

/**
 * Shared orchestration for every path that produces a plan (dispatcher, monitor, simulator, stakeholder reply)
 * and for approval. Each path ends either in MONITORING, AWAITING_APPROVAL, or an autopilot Saga run.
 */
@Injectable()
export class MitigationWorkflowService {
  constructor(
    @Inject(SHIPMENT_REPOSITORY) private readonly shipments: ShipmentRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly fsm: FsmService,
    private readonly telemetry: TelemetryService,
    private readonly solver: SolverService,
    private readonly saga: SagaService,
    private readonly stream: StreamService,
  ) {}

  async planMitigation(shipmentId: string): Promise<PlanMitigationResponseDto> {
    const shipment = await this.requireShipment(shipmentId);
    if (shipment.workflowState !== 'MONITORING' && shipment.workflowState !== 'COMPENSATED_FAILURE') {
      throw new BadRequestException('Mitigation planning is only allowed from MONITORING or COMPENSATED_FAILURE');
    }

    let baseline = shipment;
    if (shipment.workflowState === 'COMPENSATED_FAILURE') {
      baseline = await this.fsm.transitionState(
        shipmentId,
        'MONITORING',
        'Recovery returned the shipment to monitoring before a new plan',
        (latest) => {
          assertVersion(latest, shipment.version, 'Shipment changed before recovery planning');
          return {
            mitigationOptions: [], selectedOptionId: undefined, activeExecutionId: undefined, approvedBy: undefined, approvalMode: undefined,
            simulatedFailureAction: undefined, executionCompletedAtIso: undefined, undoneBy: undefined, planRiskSnapshot: undefined,
          };
        },
      );
    }

    const riskReport = await this.telemetry.evaluateCorridorRisk(baseline);
    await this.fsm.transitionState(shipmentId, 'RISK_EVALUATED', 'Corridor risk evaluated', (latest) => {
      assertVersion(latest, baseline.version, 'Shipment changed while corridor risk was evaluated');
      return { simulatedFailureAction: undefined };
    });
    if (!riskReport.requiresMitigation) {
      const current = await this.fsm.transitionState(shipmentId, 'MONITORING', 'Risk is below the mitigation threshold');
      return { shipmentId, workflowState: current.workflowState, riskReport, options: [] };
    }
    const planned = await this.fsm.transitionState(shipmentId, 'MITIGATION_PLANNED', 'Risk requires mitigation planning');
    return this.completePlanning(planned, riskReport, PLAN_LABELS);
  }

  async simulateDisruption(shipmentId: string, request: SimulateDisruptionRequestDto): Promise<PlanMitigationResponseDto> {
    const shipment = await this.requireShipment(shipmentId);
    if (shipment.workflowState !== 'MONITORING') throw new ConflictException('Disruption simulation requires a shipment in MONITORING.');
    const injectFault = request.scenario === 'SIMULATED_API_FAILURE';
    if (injectFault && this.config.nodeEnv === 'production') throw new ForbiddenException('Fault injection is disabled in production.');
    const baseRisk = await this.telemetry.evaluateCorridorRisk(shipment);
    const delayMins = request.delayMinutes ?? (request.scenario === 'CORRIDOR_FLASH_FLOOD' ? 75 : 45);
    const riskReport: CorridorRiskReport = {
      ...baseRisk,
      projectedTotalDelayMins: baseRisk.projectedTotalDelayMins + delayMins,
      projectedExcursionDeltaMins: baseRisk.projectedExcursionDeltaMins + (shipment.coldChain.isColdChain ? delayMins : 0),
      overallRisk: delayMins >= 60 ? 'HIGH' : 'MEDIUM',
      requiresMitigation: true,
    };
    let outageStopId: string | undefined;
    if (request.scenario === 'PRIMARY_REEFER_BAY_OUTAGE') {
      const stop = shipment.stops.find((item) => ['PENDING', 'EN_ROUTE'].includes(item.status) &&
        (request.affectedBayId ? item.assignedBayId === request.affectedBayId : Boolean(item.assignedBayId)));
      if (!stop) throw new BadRequestException('Choose an assigned bay at a pending stop to simulate an outage.');
      outageStopId = stop.stopId;
    }
    await this.fsm.transitionState(
      shipmentId,
      'RISK_EVALUATED',
      injectFault
        ? 'Dispatcher launched an API failure simulation; the stakeholder notice will fail during execution'
        : 'Dispatcher launched a disruption simulation',
      (latest) => {
        assertVersion(latest, shipment.version, 'Shipment changed before disruption simulation');
        const simulatedFailureAction = injectFault ? 'dispatchStakeholderNotice' as const : undefined;
        if (!outageStopId) return { simulatedFailureAction };
        return {
          simulatedFailureAction,
          stops: latest.stops.map((stop) => stop.stopId === outageStopId
            ? { ...stop, operationalConstraints: { blockedBays: [...(stop.operationalConstraints?.blockedBays ?? []), { bayId: request.affectedBayId ?? stop.assignedBayId! }] } }
            : stop),
        };
      },
    );
    const planned = await this.fsm.transitionState(shipmentId, 'MITIGATION_PLANNED', 'Generating plans for the simulated disruption');
    return this.completePlanning(planned, riskReport, {
      failed: 'Simulation planning failed; shipment returned to monitoring',
      none: 'No safe option is available for the simulated disruption',
      verified: 'Simulated options passed policy verification',
      awaiting: 'Simulated options are ready for dispatcher review',
    });
  }

  /**
   * Runs the solver for a shipment in MITIGATION_PLANNED. Verified options go to dispatcher approval,
   * except a top-ranked minor bay shift, which the autopilot executes through the Saga.
   */
  async completePlanning(
    planned: ShipmentRecord,
    riskReport: CorridorRiskReport,
    labels: PlanningLabels,
  ): Promise<PlanMitigationResponseDto> {
    const shipmentId = planned.shipmentId;
    let options: MitigationOption[];
    try {
      options = await this.solver.generateMitigationOptions(planned, riskReport);
    } catch (error) {
      const latest = await this.shipments.findById(shipmentId);
      if (latest?.workflowState === 'MITIGATION_PLANNED' && latest.version === planned.version) {
        await this.fsm.transitionState(shipmentId, 'MONITORING', labels.failed, () => ({ mitigationOptions: [] }));
      }
      throw error;
    }
    if (options.length === 0) {
      const current = await this.fsm.transitionState(shipmentId, 'MONITORING', labels.none, () => ({ mitigationOptions: [] }));
      return { shipmentId, workflowState: current.workflowState, riskReport, options };
    }
    const verified = await this.fsm.transitionState(shipmentId, 'VERIFIED', labels.verified, (latest) => {
      assertVersion(latest, planned.version, 'Shipment changed while mitigation options were generated');
      const { projectedTotalDelayMins, projectedExcursionDeltaMins, projectedSlaPenaltyUsd } = riskReport;
      return { mitigationOptions: options, planRiskSnapshot: { projectedTotalDelayMins, projectedExcursionDeltaMins, projectedSlaPenaltyUsd } };
    });

    const decision = this.autopilotDecision(options[0]);
    this.stream.emit({
      eventId: randomUUID(),
      shipmentId,
      type: 'AUTOPILOT_DECISION',
      timestampIso: new Date().toISOString(),
      payload: { optionId: options[0].optionId, autoExecuted: decision.eligible, reason: decision.reason },
    });
    if (!decision.eligible) {
      const current = await this.fsm.transitionState(shipmentId, 'AWAITING_APPROVAL', labels.awaiting);
      return { shipmentId, workflowState: current.workflowState, riskReport, options };
    }

    const executed = await this.execute(verified, options[0], AUTOPILOT_APPROVER, 'AUTOPILOT');
    return { shipmentId, workflowState: executed.workflowState, riskReport, options, autoExecuted: true };
  }

  async approve(shipmentId: string, optionId: string, approvedBy: string): Promise<ShipmentRecord> {
    const shipment = await this.requireShipment(shipmentId);
    const option = shipment.mitigationOptions.find((item) => item.optionId === optionId && item.verifierPassed);
    if (!option) throw new BadRequestException('Select a stored, verified mitigation option.');
    if (shipment.workflowState === 'COMPLETED' && shipment.selectedOptionId === option.optionId) return shipment;
    if (shipment.workflowState === 'EXECUTING') {
      // Retry of an interrupted approval: the Saga ledger makes re-execution idempotent.
      if (shipment.selectedOptionId !== option.optionId || !shipment.activeExecutionId) {
        throw new ConflictException('Shipment is not awaiting approval for this option.');
      }
      await this.saga.executeMitigation(shipment, option, shipment.activeExecutionId);
      return this.recordIfCompleted(await this.requireShipment(shipmentId), option);
    }
    if (shipment.workflowState !== 'AWAITING_APPROVAL') throw new ConflictException('Shipment is not awaiting approval for this option.');
    return this.execute(shipment, option, approvedBy, 'DISPATCHER');
  }

  /** Reverses an autopilot execution inside its undo window. Only signed-in dispatchers reach this. */
  async undo(shipmentId: string, user: SessionUser): Promise<ShipmentRecord> {
    const shipment = await this.requireShipment(shipmentId);
    const deadline = autopilotUndoDeadline(shipment);
    if (!deadline) throw new ConflictException('Only a completed autopilot action can be undone.');
    if (deadline.getTime() <= Date.now()) {
      throw new ConflictException('The undo window has closed. Plan a new recovery instead.');
    }
    const option = shipment.mitigationOptions.find((item) => item.optionId === shipment.selectedOptionId);
    await this.saga.undoExecution(shipment, user.displayName);
    if (option) this.emitDecision(shipment, option, 'UNDONE', user.displayName);
    return this.requireShipment(shipmentId);
  }

  autopilotDecision(option: MitigationOption): { eligible: boolean; reason: string } {
    if (!this.config.autopilot.minorChanges) return { eligible: false, reason: 'Autopilot is turned off; every plan needs dispatcher approval.' };
    if (option.strategyType !== 'BAY_SHIFT') {
      return { eligible: false, reason: `${option.strategyType} is a major change and needs dispatcher approval.` };
    }
    if (!option.verifierPassed || !option.slaPreserved) {
      return { eligible: false, reason: 'The top option does not keep the delivery window, so a dispatcher must decide.' };
    }
    const delay = option.estimatedDelayMins;
    if (delay === undefined || delay >= AUTOPILOT_MAX_DELAY_MINS) {
      return { eligible: false, reason: `The projected delay is ${delay ?? 'unknown'} min, at or over the ${AUTOPILOT_MAX_DELAY_MINS} min autopilot limit.` };
    }
    return { eligible: true, reason: `Minor bay shift with a ${delay} min delay; executed automatically under the ${AUTOPILOT_MAX_DELAY_MINS} min policy.` };
  }

  /** Moves VERIFIED or AWAITING_APPROVAL to EXECUTING and runs the Saga with a deterministic execution ID. */
  private async execute(
    shipment: ShipmentRecord,
    option: MitigationOption,
    approvedBy: string,
    approvalMode: 'DISPATCHER' | 'AUTOPILOT',
  ): Promise<ShipmentRecord> {
    const executionId = createHash('sha256').update(`${shipment.shipmentId}:${shipment.version}:${option.optionId}`).digest('hex');
    const executing = await this.fsm.transitionState(
      shipment.shipmentId,
      'EXECUTING',
      `${approvalMode === 'AUTOPILOT' ? 'Auto-approved' : 'Approved'} by ${approvedBy}: ${option.optionId}`,
      (latest) => {
        assertVersion(latest, shipment.version, 'Shipment changed during approval');
        return { selectedOptionId: option.optionId, activeExecutionId: executionId, approvedBy, approvalMode };
      },
    );
    await this.saga.executeMitigation(executing, option, executionId);
    return this.recordIfCompleted(await this.requireShipment(shipment.shipmentId), option);
  }

  private recordIfCompleted(shipment: ShipmentRecord, option: MitigationOption): ShipmentRecord {
    if (shipment.workflowState === 'COMPLETED') this.emitDecision(shipment, option, 'EXECUTED', shipment.approvedBy ?? 'unknown');
    return shipment;
  }

  /** Audit record for the history page; the value estimate uses the risk captured when the plan was verified. */
  private emitDecision(shipment: ShipmentRecord, option: MitigationOption, kind: DecisionRecord['kind'], decidedBy: string): void {
    const value = shipment.planRiskSnapshot
      ? estimateDecisionValue(shipment, option, shipment.planRiskSnapshot)
      : { penaltyAvoidedUsd: 0, spoilageAvoidedUsd: 0, netSavingUsd: -option.estimatedCostUsd };
    const payload: DecisionRecord = {
      kind, optionId: option.optionId, optionTitle: option.title, strategyType: option.strategyType,
      mode: kind === 'UNDONE' ? 'DISPATCHER' : shipment.approvalMode ?? 'DISPATCHER', decidedBy, rationale: option.plannerRationale,
      estimatedCostUsd: option.estimatedCostUsd, ...value,
    };
    this.stream.emit({ eventId: randomUUID(), shipmentId: shipment.shipmentId, type: 'DECISION_RECORDED', timestampIso: new Date().toISOString(), payload });
  }

  private async requireShipment(shipmentId: string): Promise<ShipmentRecord> {
    const shipment = await this.shipments.findById(shipmentId);
    if (!shipment) throw new NotFoundException(`Shipment ${shipmentId} not found`);
    return shipment;
  }
}

function assertVersion(latest: ShipmentRecord, expectedVersion: number, message: string): void {
  if (latest.version !== expectedVersion) {
    throw new OptimisticLockConflictError(message, { expectedVersion, currentVersion: latest.version });
  }
}
