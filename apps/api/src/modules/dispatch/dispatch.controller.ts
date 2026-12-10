import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Query,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApproveMitigationRequestSchema,
  SimulateDisruptionRequestSchema,
  VehiclePositionUpdateSchema,
  summarizeOperationalKpis,
  type ApproveMitigationRequestDto,
  type SessionUser,
  type ShipmentHistoryResponseDto,
  type SimulateDisruptionRequestDto,
  type BayScheduleResponseDto,
  type DashboardKpiSummary,
  type PlanMitigationResponseDto,
  type ShipmentRecord,
  type SimulatedReplyTokenResponseDto,
  type VehiclePositionUpdateDto,
} from '@fleetpulse/shared';
import { ANY_SIGNED_IN, ApiAuthGuard, CurrentUser, Roles } from '../../common/guards/api-auth.guard';
import { EVENT_LOG_REPOSITORY, type EventLogRepository } from '../../common/persistence/event-log.repository';
import { signActionToken } from '../../common/crypto/idempotency.util';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import {
  SHIPMENT_REPOSITORY,
  type ShipmentRepository,
} from '../../common/persistence/shipment.repository';
import { TelemetryService } from '../telemetry/telemetry.service';
import { SolverService } from '../solver/solver.service';
import { MitigationWorkflowService } from './mitigation-workflow.service';

@Controller('shipments')
export class DispatchController {
  constructor(
    @Inject(SHIPMENT_REPOSITORY) private readonly shipmentRepo: ShipmentRepository,
    private readonly telemetryService: TelemetryService,
    private readonly workflow: MitigationWorkflowService,
    private readonly solver: SolverService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(EVENT_LOG_REPOSITORY) private readonly eventLog: EventLogRepository,
  ) {}

  @Get()
  @UseGuards(ApiAuthGuard)
  @Roles(...ANY_SIGNED_IN)
  async listShipments(): Promise<ShipmentRecord[]> {
    return this.shipmentRepo.listAll();
  }

  @Get('kpis')
  @UseGuards(ApiAuthGuard)
  @Roles(...ANY_SIGNED_IN)
  async getKpiSummary(): Promise<DashboardKpiSummary> {
    return summarizeOperationalKpis(await this.shipmentRepo.listAll());
  }

  /** Read-only bay timeline at the shipment's remaining hubs; guarded because it spends calendar API quota. */
  @Get(':id/bay-schedule')
  @UseGuards(ApiAuthGuard)
  @Roles(...ANY_SIGNED_IN)
  async getBaySchedule(@Param('id') shipmentId: string): Promise<BayScheduleResponseDto> {
    const shipment = await this.shipmentRepo.findById(shipmentId);
    if (!shipment) throw new NotFoundException(`Shipment ${shipmentId} not found`);
    return { shipmentId, hubs: await this.solver.getBaySchedule(shipment) };
  }

  /** Stored activity for the history page, oldest first. */
  @Get(':id/history')
  @UseGuards(ApiAuthGuard)
  @Roles(...ANY_SIGNED_IN)
  async getHistory(@Param('id') shipmentId: string, @Query('limit') limit?: string): Promise<ShipmentHistoryResponseDto> {
    if (!(await this.shipmentRepo.findById(shipmentId))) throw new NotFoundException(`Shipment ${shipmentId} not found`);
    const parsed = Number.parseInt(limit ?? '', 10);
    const bounded = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 500) : 500;
    return { shipmentId, events: await this.eventLog.listForShipment(shipmentId, bounded) };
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
  planMitigation(@Param('id') shipmentId: string): Promise<PlanMitigationResponseDto> {
    return this.workflow.planMitigation(shipmentId);
  }

  @Post(':id/simulate-disruption')
  @UseGuards(ApiAuthGuard)
  simulateDisruption(@Param('id') shipmentId: string, @Body() body: SimulateDisruptionRequestDto): Promise<PlanMitigationResponseDto> {
    return this.workflow.simulateDisruption(shipmentId, SimulateDisruptionRequestSchema.parse(body));
  }

  /** A named dispatcher must approve: the service key cannot, so every approval has a person on record. */
  @Post(':id/approve')
  @UseGuards(ApiAuthGuard)
  @Roles('DISPATCHER')
  approveMitigation(
    @Param('id') shipmentId: string,
    @Body() body: ApproveMitigationRequestDto,
    @CurrentUser() user: SessionUser,
  ): Promise<ShipmentRecord> {
    const request = ApproveMitigationRequestSchema.parse(body);
    return this.workflow.approve(shipmentId, request.optionId, user.displayName);
  }

  /** Cancels an autopilot action within its undo window and rolls back every external step. */
  @Post(':id/undo')
  @UseGuards(ApiAuthGuard)
  @Roles('DISPATCHER')
  undoAutopilot(@Param('id') shipmentId: string, @CurrentUser() user: SessionUser): Promise<ShipmentRecord> {
    return this.workflow.undo(shipmentId, user);
  }

  /** Mints a short-lived signed reply token for the local reply simulator; disabled in production. */
  @Post(':id/simulate-reply-token')
  @UseGuards(ApiAuthGuard)
  async simulateReplyToken(@Param('id') shipmentId: string): Promise<SimulatedReplyTokenResponseDto> {
    if (this.config.nodeEnv === 'production') throw new ForbiddenException('The reply simulator is disabled in production.');
    const shipment = await this.shipmentRepo.findById(shipmentId);
    if (!shipment) throw new NotFoundException('Shipment ' + shipmentId + ' not found');
    const senderEmail = shipment.stakeholderEmails?.find((email) => email.trim());
    if (!senderEmail) throw new BadRequestException('The shipment has no stakeholder email to reply from.');
    const expEpochSec = Math.floor(Date.now() / 1000) + 30 * 60;
    return {
      shipmentId,
      senderEmail: senderEmail.trim(),
      actionToken: signActionToken({ shipmentId, expEpochSec }, this.config.security.webhookHmacSecret),
      expiresAtIso: new Date(expEpochSec * 1000).toISOString(),
    };
  }

}
