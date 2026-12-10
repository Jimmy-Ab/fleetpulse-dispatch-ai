import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  isBayBlockedAt, isVehiclePositionFresh, type DockBookingDto, type EtaNoticeDto,
  type ExecutionLedgerEntry, type MitigationOption, type MutatingToolName,
  type RelayCandidate, type RelayTransferDto, type SagaStepResult, type ShipmentRecord,
}
from '@fleetpulse/shared';
import { buildIdempotencyKey, signActionToken } from '../../common/crypto/idempotency.util';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { LEDGER_REPOSITORY, type LedgerRepository } from '../../common/persistence/ledger.repository';
import { CALENDAR_PORT, MESSAGING_PORT, RELAY_ASSIGNMENT_PORT, RESOURCE_DISCOVERY_PORT } from '../../integrations/integration-tokens';
import type { CalendarPort } from '../../integrations/contracts/calendar.port';
import type { MessagingPort } from '../../integrations/contracts/messaging.port';
import type { RelayAssignmentPort } from '../../integrations/contracts/relay-assignment.port';
import type { ResourceDiscoveryPort } from '../../integrations/contracts/resource-discovery.port';
import { FsmService } from '../fsm/fsm.service';
import { StreamService } from '../stream/stream.service';
import { ExternalIntegrationError } from '../../common/errors/domain.exception';

/**
 * Executes an approved mitigation idempotently against the execution ledger
 * and compensates completed steps in reverse order when a later action fails.
 */
@Injectable()
export class SagaService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(LEDGER_REPOSITORY) private readonly ledger: LedgerRepository,
    @Inject(CALENDAR_PORT) private readonly calendar: CalendarPort,
    @Inject(MESSAGING_PORT) private readonly messaging: MessagingPort,
    @Inject(RELAY_ASSIGNMENT_PORT) private readonly relayAssignment: RelayAssignmentPort,
    @Inject(RESOURCE_DISCOVERY_PORT) private readonly resourceDiscovery: ResourceDiscoveryPort,
    private readonly fsmService: FsmService,
    private readonly streamService: StreamService,
  ) {}

  async executeMitigation(
    shipment: ShipmentRecord,
    option: MitigationOption,
    stateTransitionId: string,
  ): Promise<SagaStepResult[]> {
    if (shipment.workflowState !== 'EXECUTING' || shipment.activeExecutionId !== stateTransitionId) {
      throw new ConflictException('Shipment is not in the matching execution workflow.');
    }
    if (!option.verifierPassed || !shipment.mitigationOptions.some((item) => item.optionId === option.optionId && item.verifierPassed)) {
      throw new BadRequestException('Only a stored, policy-verified mitigation option can execute.');
    }

    const results: SagaStepResult[] = [];
    const completed: ExecutionLedgerEntry[] = [];
    let activeEntry: ExecutionLedgerEntry | undefined;
    let currentAction: SagaAction | undefined;
    try {
      const actions = await this.buildActions(shipment, option);
      for (const [index, action] of actions.entries()) {
        const idempotencyKey = buildIdempotencyKey({
          shipmentId: shipment.shipmentId, stateTransitionId, actionType: action.toolName, targetWindow: action.targetWindow,
        });
        const nowIso = new Date().toISOString();
        const entry: ExecutionLedgerEntry = {
          idempotencyKey, shipmentId: shipment.shipmentId, stateTransitionId, actionType: action.toolName,
          targetWindow: action.targetWindow, status: 'PENDING', createdAtIso: nowIso, updatedAtIso: nowIso,
        };
        const claimed = await this.ledger.claimEntry(entry);
        if (!claimed) {
          const existing = await this.ledger.findByIdempotencyKey(idempotencyKey);
          if (existing?.status === 'SUCCEEDED') {
            completed.push(existing);
            const replayed = this.resultFromEntry(existing, index + 1);
            results.push(replayed);
            this.emitStep(shipment.shipmentId, replayed);
            continue;
          }
          throw new ConflictException('An earlier execution has an unresolved action; reconcile its ledger entry before retrying.');
        }
        activeEntry = entry;
        currentAction = action;
        const startedAt = Date.now();
        const actionResult = await this.runAction(action, idempotencyKey, shipment.simulatedFailureAction);
        const succeeded: ExecutionLedgerEntry = {
          ...entry, status: 'SUCCEEDED', updatedAtIso: new Date().toISOString(),
          resultPayload: this.safeResultPayload(action, actionResult.externalReferenceId),
        };
        await this.ledger.upsertEntry(succeeded);
        activeEntry = undefined;
        currentAction = undefined;
        completed.push(succeeded);
        const result = {
          ...actionResult, stepOrder: index + 1, status: 'SUCCEEDED' as const,
          durationMs: Date.now() - startedAt, requestSummary: this.safeResultPayload(action),
        };
        results.push(result);
        this.emitStep(shipment.shipmentId, result);
      }
      await this.fsmService.transitionState(shipment.shipmentId, 'COMPLETED', 'Approved mitigation actions completed',
        () => ({ simulatedFailureAction: undefined, executionCompletedAtIso: new Date().toISOString() }));
      return results;
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      if (activeEntry) {
        activeEntry = { ...activeEntry, status: 'FAILED', updatedAtIso: new Date().toISOString(),
          resultPayload: { ...(currentAction ? this.safeResultPayload(currentAction, undefined) : {}), errorMessage: safeErrorMessage(error) } };
        await this.ledger.upsertEntry(activeEntry);
        completed.push(activeEntry);
        const failure = {
          stepOrder: completed.length, toolName: activeEntry.actionType, idempotencyKey: activeEntry.idempotencyKey,
          status: 'FAILED' as const, executedAtIso: activeEntry.updatedAtIso, errorMessage: safeErrorMessage(error),
          ...(currentAction ? { requestSummary: this.safeResultPayload(currentAction) } : {}),
        };
        results.push(failure);
        this.emitStep(shipment.shipmentId, failure);
      }
      await this.compensateAll(shipment.shipmentId, completed, results, 'A later mitigation step failed and was rolled back.');
      const failureReason = safeErrorMessage(error);
      this.streamService.emit({
        eventId: randomUUID(), shipmentId: shipment.shipmentId, type: 'ERROR', timestampIso: new Date().toISOString(),
        payload: { code: 'SAGA_EXECUTION_FAILED', message: 'Execution stopped: ' + failureReason },
      });
      await this.fsmService.transitionState(
        shipment.shipmentId, 'COMPENSATED_FAILURE', 'Execution failed (' + failureReason + '); completed steps were compensated',
        () => ({ simulatedFailureAction: undefined }),
      );
      return results;
    }
  }

  /**
   * Reverses a completed execution on a dispatcher's request (autopilot undo window). The FSM moves first, so a
   * concurrent second undo fails on the transition instead of compensating twice.
   */
  async undoExecution(shipment: ShipmentRecord, undoneBy: string): Promise<SagaStepResult[]> {
    const executionId = shipment.activeExecutionId;
    if (shipment.workflowState !== 'COMPLETED' || !executionId) throw new ConflictException('There is no completed execution to undo.');
    await this.fsmService.transitionState(shipment.shipmentId, 'COMPENSATED_FAILURE', `Undone by ${undoneBy}; reversing the executed actions`, (latest) => {
      if (latest.version !== shipment.version) throw new ConflictException('The shipment changed; reload and try again.');
      return { undoneBy };
    });
    const entries = (await this.ledger.listByExecution(executionId)).filter((entry) => entry.status === 'SUCCEEDED');
    const results: SagaStepResult[] = [];
    await this.compensateAll(shipment.shipmentId, entries, results, 'The dispatcher cancelled this change.');
    if (results.some((result) => result.status === 'COMPENSATION_FAILED')) {
      this.streamService.emit({
        eventId: randomUUID(), shipmentId: shipment.shipmentId, type: 'ERROR', timestampIso: new Date().toISOString(),
        payload: { code: 'UNDO_INCOMPLETE', message: 'Some actions could not be reversed automatically; check the bay calendar and notify stakeholders.' },
      });
    }
    return results;
  }

  /** Compensates entries newest first, recording each outcome in the ledger, results and SSE trace. */
  private async compensateAll(shipmentId: string, entries: ExecutionLedgerEntry[], results: SagaStepResult[], reason: string): Promise<void> {
    for (const entry of entries.slice().reverse()) {
      if (entry.status !== 'SUCCEEDED' && entry.status !== 'FAILED') continue;
      try {
        await this.compensate(entry, reason);
        const compensated = { ...entry, status: 'COMPENSATED' as const, updatedAtIso: new Date().toISOString() };
        await this.ledger.upsertEntry(compensated);
        const result: SagaStepResult = {
          stepOrder: results.length, toolName: entry.actionType, idempotencyKey: entry.idempotencyKey,
          status: 'COMPENSATED', externalReferenceId: stringValue(entry.resultPayload?.externalReferenceId),
          executedAtIso: compensated.updatedAtIso,
        };
        results.push(result);
        this.emitStep(shipmentId, result);
      } catch (compensationError) {
        const failedCompensation = { ...entry, status: 'COMPENSATION_FAILED' as const, updatedAtIso: new Date().toISOString() };
        await this.ledger.upsertEntry(failedCompensation);
        const result: SagaStepResult = {
          stepOrder: results.length, toolName: entry.actionType, idempotencyKey: entry.idempotencyKey,
          status: 'COMPENSATION_FAILED', externalReferenceId: stringValue(entry.resultPayload?.externalReferenceId),
          executedAtIso: failedCompensation.updatedAtIso, errorMessage: safeErrorMessage(compensationError),
        };
        results.push(result);
        this.emitStep(shipmentId, result);
      }
    }
  }

  private async buildActions(shipment: ShipmentRecord, option: MitigationOption): Promise<SagaAction[]> {
    const actions: SagaAction[] = [];
    const actionToken = signActionToken(
      { shipmentId: shipment.shipmentId, expEpochSec: Math.floor(Date.now() / 1000) + 72 * 60 * 60 },
      this.config.security.webhookHmacSecret,
    );
    const bookings: Array<{ stopId: string; hubId: string; bayId?: string; startIso: string; durationMins: number; requiresReefer: boolean }> = [];
    let relayAction: SagaAction | undefined;
    const targetStop = shipment.stops.find((stop) => stop.stopId === option.targetStopId);
    if (!targetStop) throw new BadRequestException('The approved option target stop no longer exists.');

    if (option.strategyType === 'BAY_SHIFT') {
      bookings.push({
        stopId: targetStop.stopId, hubId: targetStop.hubId, bayId: option.assignedBayId,
        startIso: option.proposedEtaIso, durationMins: targetStop.serviceDurationMins ?? 60,
        requiresReefer: targetStop.requiresReefer,
      });
    } else if (option.strategyType === 'BAY_SHIFT_RESEQUENCE') {
      if (!isVehiclePositionFresh(shipment) || !option.plannedStopAppointments?.length) {
        throw new BadRequestException('Resequencing evidence is missing or stale; request a fresh plan.');
      }
      for (const appointment of option.plannedStopAppointments) {
        const stop = shipment.stops.find((item) => item.stopId === appointment.stopId && item.status === 'PENDING');
        if (!stop || stop.hubId !== appointment.hubId || isBayBlockedAt(stop, appointment.bayId, appointment.arrivalIso)) {
          throw new BadRequestException('A resequenced stop appointment is no longer valid.');
        }
        bookings.push({
          stopId: stop.stopId, hubId: stop.hubId, bayId: appointment.bayId, startIso: appointment.arrivalIso,
          durationMins: stop.serviceDurationMins ?? 60, requiresReefer: stop.requiresReefer,
        });
      }
    } else if (option.strategyType === 'COLD_STORAGE_CROSS_DOCK') {
      if (!isVehiclePositionFresh(shipment) || !option.crossDockArrivalIso || !option.reChillDurationMins) {
        throw new BadRequestException('Cross-dock evidence is missing or stale; request a fresh plan.');
      }
      const hubs = await this.resourceDiscovery.findColdStorageCrossDocks(
        shipment.waypoints, this.config.solver.crossDockMaxDetourKm,
      );
      const hub = hubs.find((item) => item.hubId === option.targetHubId && item.isAvailable &&
        item.availableReeferBays > 0 && item.minTempC <= shipment.coldChain.minTempC &&
        item.maxTempC >= shipment.coldChain.maxTempC);
      if (!hub) throw new BadRequestException('The selected cold-storage hub is no longer eligible.');
      bookings.push({
        stopId: targetStop.stopId, hubId: hub.hubId, bayId: option.assignedBayId,
        startIso: option.crossDockArrivalIso, durationMins: option.reChillDurationMins, requiresReefer: true,
      });
      bookings.push({
        stopId: targetStop.stopId, hubId: targetStop.hubId, startIso: option.proposedEtaIso,
        durationMins: targetStop.serviceDurationMins ?? 60, requiresReefer: targetStop.requiresReefer,
      });
    } else if (option.strategyType === 'FLEET_RELAY') {
      if (!isVehiclePositionFresh(shipment) || !option.relayVehicleId || !option.rendezvousPoint ||
        !option.relayHandoverEtaIso || !Number.isFinite(shipment.remainingRouteDurationMins)) {
        throw new BadRequestException('Relay evidence is missing or stale; request a fresh plan.');
      }
      bookings.push({
        stopId: targetStop.stopId, hubId: targetStop.hubId, bayId: option.assignedBayId,
        startIso: option.proposedEtaIso, durationMins: targetStop.serviceDurationMins ?? 60,
        requiresReefer: targetStop.requiresReefer,
      });
      const relayCandidates = await this.resourceDiscovery.queryStandbyFleetCandidates(
        shipment.currentLocation!, shipment.cargoVolumeM3 ?? 0, shipment.coldChain.isColdChain,
      );
      const relay = relayCandidates.find((candidate) => candidate.vehicleId === option.relayVehicleId);
      if (!relay || !this.isRelayStillEligible(relay, shipment)) {
        throw new BadRequestException('The selected relay vehicle is no longer eligible.');
      }
      const transfer: RelayTransferDto = {
        primaryShipmentId: shipment.shipmentId, relayVehicleId: relay.vehicleId,
        rendezvous: option.rendezvousPoint, estimatedHandoverIso: option.relayHandoverEtaIso,
      };
      relayAction = {
        toolName: 'assignFleetRelayTransfer',
        targetWindow: `${relay.vehicleId}|${option.relayHandoverEtaIso}|${option.rendezvousPoint.lat},${option.rendezvousPoint.lng}`,
        payload: { transfer },
      };
    } else {
      throw new BadRequestException('Unsupported mitigation strategy for Saga execution.');
    }

    for (const bookingRequest of bookings) {
      const stop = shipment.stops.find((item) => item.stopId === bookingRequest.stopId);
      const slots = await this.calendar.checkBayCapacity(
        bookingRequest.hubId, bookingRequest.startIso, bookingRequest.durationMins, bookingRequest.requiresReefer,
      );
      const preferredBayId = bookingRequest.bayId ?? stop?.operationalConstraints?.preferredBayId ?? stop?.assignedBayId;
      const slot = slots.find((item) => item.isAvailable && item.hubId === bookingRequest.hubId &&
        (!preferredBayId || item.bayId === preferredBayId) &&
        (!bookingRequest.requiresReefer || item.isReeferEquipped) &&
        Date.parse(bookingRequest.startIso) >= Date.parse(item.windowStartIso) &&
        Date.parse(bookingRequest.startIso) < Date.parse(item.windowEndIso) &&
        (!stop || !isBayBlockedAt(stop, item.bayId, bookingRequest.startIso)));
      if (!slot) throw new BadRequestException(`Bay capacity is no longer available for stop ${bookingRequest.stopId}.`);
      const booking: DockBookingDto = {
        shipmentId: shipment.shipmentId, hubId: bookingRequest.hubId, bayId: slot.bayId,
        startIso: bookingRequest.startIso,
        endIso: new Date(Date.parse(bookingRequest.startIso) + bookingRequest.durationMins * 60_000).toISOString(),
        requiresReefer: bookingRequest.requiresReefer,
        actionToken,
      };
      actions.push({
        toolName: 'reserveHubDockBay',
        targetWindow: `${booking.hubId}|${booking.bayId}|${booking.startIso}|${booking.endIso}`,
        payload: { calendarId: slot.calendarId, booking },
      });
    }

    if (relayAction) actions.push(relayAction);

    const recipients = Array.from(new Set((shipment.stakeholderEmails ?? []).map((email) => email.trim()).filter(Boolean)));
    if (recipients.length === 0) throw new BadRequestException('At least one stakeholder email is required before executing a mitigation.');
    for (const recipient of recipients) {
      const notice: EtaNoticeDto = {
        shipmentId: shipment.shipmentId, recipient, subject: `FleetPulse: ${option.title}`,
        proposedEtaIso: option.proposedEtaIso, assignedBayId: option.assignedBayId,
        actionToken, audience: 'STAKEHOLDER',
      };
      actions.push({
        toolName: 'dispatchStakeholderNotice', targetWindow: `${recipient}|${option.proposedEtaIso}|${option.assignedBayId}`,
        payload: { notice },
      });
    }
    const driverEmail = shipment.driverEmail?.trim();
    if (driverEmail && !recipients.includes(driverEmail)) {
      const notice: EtaNoticeDto = {
        shipmentId: shipment.shipmentId, recipient: driverEmail, subject: `FleetPulse route update: ${option.title}`,
        proposedEtaIso: option.proposedEtaIso, assignedBayId: option.assignedBayId,
        audience: 'DRIVER', driverInstructions: driverInstructions(shipment, option),
      };
      actions.push({
        toolName: 'dispatchStakeholderNotice', targetWindow: `driver|${driverEmail}|${option.proposedEtaIso}|${option.assignedBayId}`,
        payload: { notice },
      });
    }
    return actions;
  }

  /**
   * Retries transient provider errors for adapters that deduplicate by idempotency key. Email providers cannot
   * deduplicate, so a notice is retried only when the provider definitely refused it (marked retryable).
   */
  private async runAction(
    action: SagaAction,
    idempotencyKey: string,
    simulatedFailureAction?: MutatingToolName,
  ): Promise<SagaStepResult> {
    if (simulatedFailureAction === action.toolName && this.config.nodeEnv !== 'production') {
      throw new ExternalIntegrationError('Simulated provider failure injected by the disruption simulator');
    }
    const isNotice = action.toolName === 'dispatchStakeholderNotice';
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.executeAction(action, idempotencyKey);
      } catch (error) {
        if (!(error instanceof ExternalIntegrationError) || attempt >= MAX_IDEMPOTENT_ATTEMPTS) throw error;
        if (isNotice && error.details?.retryable !== true) throw error;
        await new Promise((resolve) => setTimeout(resolve, RETRY_BACKOFF_MS * attempt));
      }
    }
  }

  private async executeAction(action: SagaAction, idempotencyKey: string): Promise<SagaStepResult> {
    if (action.toolName === 'reserveHubDockBay') {
      const payload = action.payload as { calendarId: string; booking: DockBookingDto };
      return this.calendar.reserveDockBay(idempotencyKey, payload.calendarId, payload.booking);
    }
    if (action.toolName === 'dispatchStakeholderNotice') {
      const payload = action.payload as { notice: EtaNoticeDto };
      return this.messaging.dispatchStakeholderNotice(idempotencyKey, payload.notice.recipient, payload.notice);
    }
    const payload = action.payload as { transfer: RelayTransferDto };
    return this.relayAssignment.assignRelayTransfer(idempotencyKey, payload.transfer);
  }

  private async compensate(entry: ExecutionLedgerEntry, reason: string): Promise<void> {
    const payload = entry.resultPayload ?? {};
    if (entry.actionType === 'reserveHubDockBay') {
      const calendarId = stringValue(payload.calendarId);
      const eventId = stringValue(payload.externalReferenceId) ?? entry.idempotencyKey;
      if (!calendarId) throw new ExternalIntegrationError('Calendar compensation is missing its calendar ID');
      await this.calendar.cancelDockBay(calendarId, eventId);
      return;
    }
    if (entry.actionType === 'assignFleetRelayTransfer') {
      const transfer = payload.transfer as RelayTransferDto | undefined;
      if (!transfer?.relayVehicleId) throw new ExternalIntegrationError('Relay compensation is missing vehicle details');
      await this.relayAssignment.releaseRelayTransfer(transfer.relayVehicleId, entry.idempotencyKey);
      return;
    }
    const notice = payload.notice as Omit<EtaNoticeDto, 'actionToken'> | undefined;
    if (!notice?.recipient) throw new ExternalIntegrationError('Notice compensation is missing recipient details');
    await this.messaging.sendSupersedingCorrectionNotice({
      noticeId: stringValue(payload.externalReferenceId) ?? entry.idempotencyKey,
      shipmentId: notice.shipmentId, recipient: notice.recipient, reason,
    });
  }

  /** Ledger and SSE copy of an action: reply tokens are bearer credentials, so they are dropped. */
  private safeResultPayload(action: SagaAction, externalReferenceId?: string): Record<string, unknown> {
    if (action.toolName === 'dispatchStakeholderNotice') {
      const notice = (action.payload as { notice: EtaNoticeDto }).notice;
      const { actionToken: _actionToken, ...safeNotice } = notice;
      return { notice: safeNotice, externalReferenceId };
    }
    if (action.toolName === 'reserveHubDockBay') {
      const { calendarId, booking } = action.payload as { calendarId: string; booking: DockBookingDto };
      const { actionToken: _actionToken, ...safeBooking } = booking;
      return { calendarId, booking: safeBooking, externalReferenceId };
    }
    return { ...action.payload, externalReferenceId };
  }

  private resultFromEntry(entry: ExecutionLedgerEntry, stepOrder: number): SagaStepResult {
    return {
      stepOrder, toolName: entry.actionType, idempotencyKey: entry.idempotencyKey, status: entry.status,
      externalReferenceId: stringValue(entry.resultPayload?.externalReferenceId),
      executedAtIso: entry.updatedAtIso,
    };
  }

  private emitStep(shipmentId: string, result: SagaStepResult): void {
    this.streamService.emit({
      eventId: randomUUID(), shipmentId, type: 'SAGA_STEP_UPDATE',
      timestampIso: result.executedAtIso, durationMs: result.durationMs, payload: result,
    });
  }

  private isRelayStillEligible(relay: RelayCandidate, shipment: ShipmentRecord): boolean {
    const handoverMs = Date.parse(relay.estimatedRendezvousEtaIso);
    const requiredHos = (handoverMs - Date.now()) / 60_000 + relay.handoverDurationMins +
      (shipment.remainingRouteDurationMins ?? Number.POSITIVE_INFINITY);
    return relay.isAvailable && relay.vehicleId === shipment.mitigationOptions.find((item) => item.optionId === shipment.selectedOptionId)?.relayVehicleId &&
      relay.availableVolumeM3 >= (shipment.cargoVolumeM3 ?? Number.POSITIVE_INFINITY) &&
      (!shipment.coldChain.isColdChain || relay.isReeferEquipped) &&
      Number.isFinite(handoverMs) && handoverMs >= Date.now() && relay.remainingHosMins >= requiredHos;
  }
}

type SagaAction = {
  toolName: MutatingToolName;
  targetWindow: string;
  payload: Record<string, unknown>;
};

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

const MAX_IDEMPOTENT_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = 250;

function safeErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'External action failed.';
  return error.message.replace(/[\r\n]+/g, ' ').slice(0, 240);
}

/** Plain-language driver instructions for the executed option; no reply token is sent to the cab. */
function driverInstructions(shipment: ShipmentRecord, option: MitigationOption): string[] {
  const stop = shipment.stops.find((item) => item.stopId === option.targetStopId);
  const bay = option.assignedBayId ? ` bay ${option.assignedBayId}` : '';
  const at = (iso?: string) => (iso ? new Date(iso).toISOString().slice(11, 16) + ' UTC' : 'the planned time');
  switch (option.strategyType) {
    case 'BAY_SHIFT_RESEQUENCE':
      return (option.plannedStopAppointments ?? []).map((appointment, index) => {
        const target = shipment.stops.find((item) => item.stopId === appointment.stopId);
        return `${index + 1}. ${target?.hubName ?? appointment.hubId}, bay ${appointment.bayId}, arrive ${at(appointment.arrivalIso)}`;
      });
    case 'COLD_STORAGE_CROSS_DOCK':
      return [
        `Divert to the ${option.targetHubId} cold-storage cross-dock, arrive ${at(option.crossDockArrivalIso)}.`,
        `Wait for the ${option.reChillDurationMins ?? 0} min re-chill, then continue to ${stop?.hubName ?? 'the next stop'}${bay}.`,
        `New ETA at ${stop?.hubName ?? 'the next stop'}: ${at(option.proposedEtaIso)}.`,
      ];
    case 'FLEET_RELAY':
      return [
        `Meet relay vehicle ${option.relayVehicleId ?? ''} at ${option.rendezvousPoint ? `${option.rendezvousPoint.lat}, ${option.rendezvousPoint.lng}` : 'the agreed point'} by ${at(option.relayHandoverEtaIso)}.`,
        'Hand over the cargo with the temperature log; the relay vehicle completes the delivery.',
      ];
    default:
      return [`Continue to ${stop?.hubName ?? 'the next stop'}${bay}; new arrival time ${at(option.proposedEtaIso)}.`];
  }
}
