import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  ServiceUnavailableException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApproveMitigationRequestSchema,
  SimulateDisruptionRequestSchema,
  VehiclePositionUpdateSchema,
  type ApproveMitigationRequestDto,
  type SimulateDisruptionRequestDto,
  type CorridorRiskReport,
  type DashboardKpiSummary,
  type PlanMitigationResponseDto,
  type ShipmentRecord,
  type VehiclePositionUpdateDto,
} from '@fleetpulse/shared';
import { ApiAuthGuard } from '../../common/guards/api-auth.guard';
import { OptimisticLockConflictError } from '../../common/errors/domain.exception';
import {
  SHIPMENT_REPOSITORY,
  type ShipmentRepository,
} from '../../common/persistence/shipment.repository';
import { FsmService } from '../fsm/fsm.service';
import { SolverService } from '../solver/solver.service';
import { TelemetryService } from '../telemetry/telemetry.service';

import { createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { SagaService } from '../saga/saga.service';

@Controller('shipments')
export class DispatchController {
  constructor(
    @Inject(SHIPMENT_REPOSITORY) private readonly shipmentRepo: ShipmentRepository,
    private readonly fsmService: FsmService,
    private readonly telemetryService: TelemetryService,
    private readonly solverService: SolverService,
    private readonly sagaService: SagaService,
  ) {}

  @Get()
  async listShipments(): Promise<ShipmentRecord[]> {
    return this.shipmentRepo.listAll();
  }

  @Get('kpis')
  getKpiSummary(): DashboardKpiSummary {
    return {
      activeShipments: 0,
      atRiskColdChainValueUsd: 0,
      bayConflictsPrevented: 0,
      slaPreservationRatePct: 100,
    };
  }

  @Post(':id/telemetry')
  @UseGuards(ApiAuthGuard)
  recordVehiclePosition(
    @Param('id') shipmentId: string,
    @Body() body: VehiclePositionUpdateDto,
  ): Promise<ShipmentRecord> {
    const update = VehiclePositionUpdateSchema.parse(body);
    return this.telemetryService.recordVehiclePosition(shipmentId, update);
  }

  @Post(':id/plan')
  @UseGuards(ApiAuthGuard)
  async planMitigation(@Param('id') shipmentId: string): Promise<PlanMitigationResponseDto> {
    const shipment = await this.shipmentRepo.findById(shipmentId);
    if (!shipment) throw new NotFoundException(`Shipment ${shipmentId} not found`);
    if (shipment.workflowState !== 'MONITORING') {
      throw new BadRequestException('Mitigation planning is only allowed from MONITORING');
    }

    const riskReport = await this.telemetryService.evaluateCorridorRisk(shipment);
    let current = await this.fsmService.transitionState(
      shipmentId,
      'RISK_EVALUATED',
      'Corridor risk evaluated',
      (latest) => {
        if (latest.version !== shipment.version) {
          throw new OptimisticLockConflictError('Shipment changed while corridor risk was evaluated', {
            expectedVersion: shipment.version, currentVersion: latest.version,
          });
        }
        return {};
      },
    );
    if (!riskReport.requiresMitigation) {
      current = await this.fsmService.transitionState(
        shipmentId,
        'MONITORING',
        'Risk is below the mitigation threshold',
      );
      return { shipmentId, workflowState: current.workflowState, riskReport, options: [] };
    }

    current = await this.fsmService.transitionState(
      shipmentId,
      'MITIGATION_PLANNED',
      'Risk requires mitigation planning',
    );
    const plannedShipment = current;
    let options;
    try {
      options = await this.solverService.generateMitigationOptions(plannedShipment, riskReport);
    } catch (error) {
      const latest = await this.shipmentRepo.findById(shipmentId);
      if (latest?.workflowState === 'MITIGATION_PLANNED' && latest.version === plannedShipment.version) {
        await this.fsmService.transitionState(
          shipmentId,
          'MONITORING',
          'Planning failed; shipment returned to monitoring for retry',
          () => ({ mitigationOptions: [] }),
        );
      }
      throw error;
    }

    if (options.length === 0) {
      current = await this.fsmService.transitionState(
        shipmentId,
        'MONITORING',
        'No verified bay mitigation is currently available',
        () => ({ mitigationOptions: [] }),
      );
      return { shipmentId, workflowState: current.workflowState, riskReport, options };
    }

    current = await this.fsmService.transitionState(
      shipmentId,
      'VERIFIED',
      'Policy verifier accepted the generated options',
      (latest) => {
        if (latest.version !== plannedShipment.version) {
          throw new OptimisticLockConflictError('Shipment changed while mitigation options were generated', {
            expectedVersion: plannedShipment.version, currentVersion: latest.version,
          });
        }
        return { mitigationOptions: options };
      },
    );
    current = await this.fsmService.transitionState(
      shipmentId,
      'AWAITING_APPROVAL',
      'Verified options require dispatcher approval',
    );
    return { shipmentId, workflowState: current.workflowState, riskReport, options };
  }

  @Post(':id/simulate-disruption')
  @UseGuards(ApiAuthGuard)
  async simulateDisruption(@Param('id') shipmentId: string, @Body() body: SimulateDisruptionRequestDto): Promise<PlanMitigationResponseDto> {
    const request = SimulateDisruptionRequestSchema.parse(body);
    const shipment = await this.shipmentRepo.findById(shipmentId);
    if (!shipment) throw new NotFoundException('Shipment ' + shipmentId + ' not found');
    if (shipment.workflowState !== 'MONITORING') throw new ConflictException('Disruption simulation requires a shipment in MONITORING.');
    if (request.scenario === 'SIMULATED_API_FAILURE') throw new ServiceUnavailableException('Simulated provider failure. No shipment changes were made.');
    const baseRisk = await this.telemetryService.evaluateCorridorRisk(shipment);
    const delayMins = request.delayMinutes ?? (request.scenario === 'CORRIDOR_FLASH_FLOOD' ? 75 : 45);
    const riskReport: CorridorRiskReport = { ...baseRisk, projectedTotalDelayMins: baseRisk.projectedTotalDelayMins + delayMins, projectedExcursionDeltaMins: baseRisk.projectedExcursionDeltaMins + (shipment.coldChain.isColdChain ? delayMins : 0), overallRisk: delayMins >= 60 ? 'HIGH' : 'MEDIUM', requiresMitigation: true };
    let outageStopId: string | undefined;
    if (request.scenario === 'PRIMARY_REEFER_BAY_OUTAGE') {
      const stop = shipment.stops.find((item) => ['PENDING', 'EN_ROUTE'].includes(item.status) && (request.affectedBayId ? item.assignedBayId === request.affectedBayId : Boolean(item.assignedBayId)));
      if (!stop) throw new BadRequestException('Choose an assigned bay at a pending stop to simulate an outage.');
      outageStopId = stop.stopId;
    }
    await this.fsmService.transitionState(shipmentId, 'RISK_EVALUATED', 'Dispatcher launched a disruption simulation', (latest) => {
      if (latest.version !== shipment.version) throw new OptimisticLockConflictError('Shipment changed before disruption simulation', { expectedVersion: shipment.version, currentVersion: latest.version });
      if (!outageStopId) return {};
      return { stops: latest.stops.map((stop) => stop.stopId === outageStopId ? { ...stop, operationalConstraints: { blockedBays: [...(stop.operationalConstraints?.blockedBays ?? []), { bayId: request.affectedBayId ?? stop.assignedBayId! }] } } : stop) };
    });
    const planned = await this.fsmService.transitionState(shipmentId, 'MITIGATION_PLANNED', 'Generating plans for the simulated disruption');
    let options;
    try {
      options = await this.solverService.generateMitigationOptions(planned, riskReport);
    } catch (error) {
      const latest = await this.shipmentRepo.findById(shipmentId);
      if (latest?.workflowState === 'MITIGATION_PLANNED' && latest.version === planned.version) {
        await this.fsmService.transitionState(shipmentId, 'MONITORING', 'Simulation planning failed; shipment returned to monitoring', () => ({ mitigationOptions: [] }));
      }
      throw error;
    }
    if (options.length === 0) {
      const current = await this.fsmService.transitionState(shipmentId, 'MONITORING', 'No safe option is available for the simulated disruption', () => ({ mitigationOptions: [] }));
      return { shipmentId, workflowState: current.workflowState, riskReport, options };
    }
    const verified = await this.fsmService.transitionState(shipmentId, 'VERIFIED', 'Simulated options passed policy verification', () => ({ mitigationOptions: options }));
    const current = await this.fsmService.transitionState(shipmentId, 'AWAITING_APPROVAL', 'Simulated options are ready for dispatcher review');
    return { shipmentId, workflowState: current.workflowState, riskReport, options: verified.mitigationOptions };
  }

  async approveMitigation(
    @Param('id') shipmentId: string,
    @Body() body: ApproveMitigationRequestDto,
  ): Promise<ShipmentRecord> {
    const request = ApproveMitigationRequestSchema.parse(body);
    const shipment = await this.shipmentRepo.findById(shipmentId);
    if (!shipment) throw new NotFoundException('Shipment ' + shipmentId + ' not found');
    const option = shipment.mitigationOptions.find((item) => item.optionId === request.optionId && item.verifierPassed);
    if (!option) throw new BadRequestException('Select a stored, verified mitigation option.');
    if (shipment.workflowState === 'COMPLETED' && shipment.selectedOptionId === option.optionId) return shipment;
    let executing = shipment;
    let executionId = shipment.activeExecutionId;
    if (shipment.workflowState === 'AWAITING_APPROVAL') {
      executionId = createHash('sha256').update(shipmentId + ':' + shipment.version + ':' + option.optionId).digest('hex');
      executing = await this.fsmService.transitionState(shipmentId, 'EXECUTING', 'Dispatcher approved a verified mitigation option', (latest) => {
        if (latest.version !== shipment.version) throw new OptimisticLockConflictError('Shipment changed during approval', { expectedVersion: shipment.version, currentVersion: latest.version });
        return { selectedOptionId: option.optionId, activeExecutionId: executionId };
      });
    } else if (shipment.workflowState !== 'EXECUTING' || shipment.selectedOptionId !== option.optionId || !executionId) {
      throw new ConflictException('Shipment is not awaiting approval for this option.');
    }
    await this.sagaService.executeMitigation(executing, option, executionId);
    const latest = await this.shipmentRepo.findById(shipmentId);
    if (!latest) throw new NotFoundException('Shipment ' + shipmentId + ' not found after execution');
    return latest;
  }

}
