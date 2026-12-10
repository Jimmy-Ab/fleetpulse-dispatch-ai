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
 * SagaService boundary:
 * Phase 3 will execute approved MitigationOption steps idempotently against
 * execution_ledger and perform LIFO compensating rollbacks on partial failures.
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
        const actionResult = await this.executeAction(action, idempotencyKey);
        const succeeded: ExecutionLedgerEntry = {
          ...entry, status: 'SUCCEEDED', updatedAtIso: new Date().toISOString(),
          resultPayload: this.safeResultPayload(action, actionResult.externalReferenceId),
        };
        await this.ledger.upsertEntry(succeeded);
        activeEntry = undefined;
        currentAction = undefined;
        completed.push(succeeded);
        const result = { ...actionResult, stepOrder: index + 1, status: 'SUCCEEDED' as const };
        results.push(result);
        this.emitStep(shipment.shipmentId, result);
      }
      await this.fsmService.transitionState(shipment.shipmentId, 'COMPLETED', 'Approved mitigation actions completed');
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
        };
        results.push(failure);
        this.emitStep(shipment.shipmentId, failure);
      }
      for (const entry of completed.slice().reverse()) {
        if (entry.status !== 'SUCCEEDED' && entry.status !== 'FAILED') continue;
        try {
          await this.compensate(entry);
          const compensated = { ...entry, status: 'COMPENSATED' as const, updatedAtIso: new Date().toISOString() };
          await this.ledger.upsertEntry(compensated);
          const result: SagaStepResult = {
            stepOrder: results.length, toolName: entry.actionType, idempotencyKey: entry.idempotencyKey,
            status: 'COMPENSATED', externalReferenceId: stringValue(entry.resultPayload?.externalReferenceId),
            executedAtIso: compensated.updatedAtIso,
          };
          results.push(result);
          this.emitStep(shipment.shipmentId, result);
        } catch (compensationError) {
          const failedCompensation = { ...entry, status: 'COMPENSATION_FAILED' as const, updatedAtIso: new Date().toISOString() };
          await this.ledger.upsertEntry(failedCompensation);
          const result: SagaStepResult = {
            stepOrder: results.length, toolName: entry.actionType, idempotencyKey: entry.idempotencyKey,
            status: 'COMPENSATION_FAILED', externalReferenceId: stringValue(entry.resultPayload?.externalReferenceId),
            executedAtIso: failedCompensation.updatedAtIso, errorMessage: safeErrorMessage(compensationError),
          };
          results.push(result);
          this.emitStep(shipment.shipmentId, result);
        }
      }
      await this.fsmService.transitionState(
        shipment.shipmentId, 'COMPENSATED_FAILURE', 'Mitigation execution failed and compensations were attempted',
      );
      return results;
    }
  }

  private async buildActions(shipment: ShipmentRecord, option: MitigationOption): Promise<SagaAction[]> {
    const actions: SagaAction[] = [];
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
        actionToken: signActionToken({ shipmentId: shipment.shipmentId, expEpochSec: Math.floor(Date.now() / 1000) + 72 * 60 * 60 }, this.config.security.webhookHmacSecret),
      };
      actions.push({
        toolName: 'dispatchStakeholderNotice', targetWindow: `${recipient}|${option.proposedEtaIso}|${option.assignedBayId}`,
        payload: { notice },
      });
    }
    return actions;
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

  private async compensate(entry: ExecutionLedgerEntry): Promise<void> {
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
      shipmentId: notice.shipmentId, recipient: notice.recipient, reason: 'A later mitigation step failed and was rolled back.',
    });
  }

  private safeResultPayload(action: SagaAction, externalReferenceId?: string): Record<string, unknown> {
    if (action.toolName === 'dispatchStakeholderNotice') {
      const notice = (action.payload as { notice: EtaNoticeDto }).notice;
      const { actionToken: _actionToken, ...safeNotice } = notice;
      return { notice: safeNotice, externalReferenceId };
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
      timestampIso: result.executedAtIso, payload: result,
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

function safeErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'External action failed.';
  return error.message.replace(/[\r\n]+/g, ' ').slice(0, 240);
}
