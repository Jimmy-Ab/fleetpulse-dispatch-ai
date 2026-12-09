import { Body, Controller, Get, Inject, Param, Post, UseGuards } from '@nestjs/common';
import {
  ApproveMitigationRequestSchema,
  type ApproveMitigationRequestDto,
  type DashboardKpiSummary,
  type ShipmentRecord,
  type SimulateDisruptionRequestDto,
} from '@fleetpulse/shared';
import { ApiAuthGuard } from '../../common/guards/api-auth.guard';
import { NotImplementedFeatureError } from '../../common/errors/domain.exception';
import {
  SHIPMENT_REPOSITORY,
  type ShipmentRepository,
} from '../../common/persistence/shipment.repository';

@Controller('shipments')
export class DispatchController {
  constructor(
    @Inject(SHIPMENT_REPOSITORY) private readonly shipmentRepo: ShipmentRepository,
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

  @Post(':id/approve')
  @UseGuards(ApiAuthGuard)
  approveMitigation(
    @Param('id') _shipmentId: string,
    @Body() body: ApproveMitigationRequestDto,
  ): Promise<ShipmentRecord> {
    ApproveMitigationRequestSchema.parse(body);
    return Promise.reject(
      new NotImplementedFeatureError('Approval execution workflow is scheduled for Phase 3'),
    );
  }

  @Post(':id/simulate-disruption')
  @UseGuards(ApiAuthGuard)
  simulateDisruption(
    @Param('id') _shipmentId: string,
    @Body() _body: SimulateDisruptionRequestDto,
  ): Promise<void> {
    return Promise.reject(
      new NotImplementedFeatureError('Chaos disruption simulator is scheduled for Phase 4'),
    );
  }
}
