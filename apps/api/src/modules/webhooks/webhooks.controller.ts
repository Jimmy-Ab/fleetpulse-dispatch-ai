import { BadRequestException, Body, ConflictException, Controller, Inject, Post, UnauthorizedException, UseGuards } from '@nestjs/common';
import { verifyActionToken } from '../../common/crypto/idempotency.util';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { SHIPMENT_REPOSITORY, type ShipmentRepository } from '../../common/persistence/shipment.repository';
import { INBOUND_CONSTRAINT_PARSER_PORT } from '../../integrations/integration-tokens';
import type { InboundConstraintParserPort } from '../../integrations/contracts/inbound-constraint-parser.port';
import { FsmService } from '../fsm/fsm.service';
import { TelemetryService } from '../telemetry/telemetry.service';
import { SolverService } from '../solver/solver.service';
import {
  InboundResponseWebhookSchema,
  type ShipmentRecord,
  type InboundResponseWebhookDto,
} from '@fleetpulse/shared';
import { WebhookSignatureGuard } from '../../common/guards/webhook-signature.guard';

@Controller('webhooks')
export class WebhooksController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SHIPMENT_REPOSITORY) private readonly shipments: ShipmentRepository,
    @Inject(INBOUND_CONSTRAINT_PARSER_PORT) private readonly llmPlanner: InboundConstraintParserPort,
    private readonly fsm: FsmService,
    private readonly telemetry: TelemetryService,
    private readonly solver: SolverService,
  ) {}

  @Post('inbound-response')
  @UseGuards(WebhookSignatureGuard)
  async handleInboundResponse(@Body() body: InboundResponseWebhookDto): Promise<void> {
    const request = InboundResponseWebhookSchema.parse(body);
    const token = verifyActionToken(request.actionToken, this.config.security.webhookHmacSecret);
    if (!token) throw new UnauthorizedException('Action token is invalid or expired.');
    const receivedAt = Date.parse(request.receivedAtIso);
    if (!Number.isFinite(receivedAt) || receivedAt > Date.now() + 5 * 60_000 || receivedAt < Date.now() - 72 * 60 * 60_000) throw new BadRequestException('Inbound reply timestamp is invalid or stale.');
    const shipment = await this.shipments.findById(token.shipmentId);
    if (!shipment) throw new BadRequestException('Action token references an unknown shipment.');
    const sender = request.senderEmail.trim().toLowerCase();
    if (!(shipment.stakeholderEmails ?? []).some((email) => email.trim().toLowerCase() === sender)) throw new UnauthorizedException('Sender is not an authorized shipment stakeholder.');
    const parsed = await this.llmPlanner.parseInboundConstraint(shipment, request.subject + '\n' + request.bodyText);
    if (parsed.shipmentId !== shipment.shipmentId || !parsed.requiresReplan) return;
    const pending = shipment.stops.filter((stop) => stop.status === 'PENDING' || stop.status === 'EN_ROUTE');
    const stop = parsed.targetStopId ? pending.find((item) => item.stopId === parsed.targetStopId) : pending.length === 1 ? pending[0] : undefined;
    if (!stop) throw new BadRequestException('Reply must identify one pending shipment stop.');
    if (!parsed.blockedBayId && !parsed.suggestedBayId) throw new BadRequestException('Reply did not identify a usable bay constraint.');
    const existingConstraints = stop.operationalConstraints;
    if ((!parsed.blockedBayId || existingConstraints?.blockedBays.some((item) => item.bayId === parsed.blockedBayId && item.unavailableUntilIso === parsed.unavailableUntilIso)) && (!parsed.suggestedBayId || existingConstraints?.preferredBayId === parsed.suggestedBayId)) return;
    const bays = Object.keys(this.config.calendar.bayCalendarMap).flatMap((key) => { const parts = key.split(':'); return parts.length === 2 && parts[0] === stop.hubId ? [parts[1]] : parts.length === 1 ? [parts[0]] : []; });
    if (bays.length === 0) throw new BadRequestException('No bays are configured for the target hub.');
    for (const bayId of [parsed.blockedBayId, parsed.suggestedBayId]) if (bayId && !bays.includes(bayId)) throw new BadRequestException('Reply references a bay not configured for this hub.');
    const currentState = shipment.workflowState;
    if (!['COMPLETED', 'AWAITING_APPROVAL', 'COMPENSATED_FAILURE'].includes(currentState)) throw new ConflictException('Shipment workflow is not in a state that accepts stakeholder replanning.');
    const mutate = (latest: ShipmentRecord): Partial<ShipmentRecord> => {
      if (latest.version !== shipment.version) throw new ConflictException('Shipment changed while the stakeholder reply was being processed.');
      const latestStop = latest.stops.find((item) => item.stopId === stop.stopId);
      if (!latestStop) throw new ConflictException('Target stop changed while parsing reply.');
      const old = latestStop.operationalConstraints ?? { blockedBays: [] };
      const blockedBays = parsed.blockedBayId ? [...old.blockedBays.filter((item) => item.bayId !== parsed.blockedBayId), { bayId: parsed.blockedBayId, ...(parsed.unavailableUntilIso ? { unavailableUntilIso: parsed.unavailableUntilIso } : {}) }] : old.blockedBays;
      return { stops: latest.stops.map((item) => item.stopId === stop.stopId ? { ...item, operationalConstraints: { blockedBays, ...(parsed.suggestedBayId ? { preferredBayId: parsed.suggestedBayId } : old.preferredBayId ? { preferredBayId: old.preferredBayId } : {}) } } : item), mitigationOptions: [], selectedOptionId: undefined, activeExecutionId: undefined };
    };
    let updated: ShipmentRecord;
    if (currentState === 'COMPLETED') {
      updated = await this.fsm.transitionState(shipment.shipmentId, 'MONITORING', 'Stakeholder reply requires replanning', mutate);
      updated = await this.fsm.transitionState(shipment.shipmentId, 'RISK_EVALUATED', 'Replanning triggered by stakeholder reply');
      updated = await this.fsm.transitionState(shipment.shipmentId, 'MITIGATION_PLANNED', 'Applying stakeholder constraints');
    } else updated = await this.fsm.transitionState(shipment.shipmentId, 'MITIGATION_PLANNED', 'Applying stakeholder constraints', mutate);
    const risk = await this.telemetry.evaluateCorridorRisk(updated);
    const options = await this.solver.generateMitigationOptions(updated, { ...risk, requiresMitigation: true, overallRisk: risk.overallRisk === 'LOW' ? 'MEDIUM' : risk.overallRisk });
    if (options.length === 0) { await this.fsm.transitionState(shipment.shipmentId, 'MONITORING', 'No verified mitigation is available for the stakeholder constraints', () => ({ mitigationOptions: [] })); return; }
    const verified = await this.fsm.transitionState(shipment.shipmentId, 'VERIFIED', 'Stakeholder constrained options passed policy verification', () => ({ mitigationOptions: options }));
    await this.fsm.transitionState(verified.shipmentId, 'AWAITING_APPROVAL', 'Replanned options require dispatcher approval');
  }
}
