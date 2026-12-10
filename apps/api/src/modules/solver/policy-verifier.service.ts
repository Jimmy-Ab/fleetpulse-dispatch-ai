import { Injectable } from '@nestjs/common';
import { isBayBlockedAt, isVehiclePositionFresh, type MitigationCandidate, type MitigationOption, type ShipmentRecord } from '@fleetpulse/shared';

export interface PolicyVerificationResult {
  passed: boolean;
  notes: string[];
}

@Injectable()
export class PolicyVerifierService {
  verifyOption(
    shipment: ShipmentRecord,
    option: MitigationOption,
    candidate?: MitigationCandidate,
  ): PolicyVerificationResult {
    const notes: string[] = [];
    const stop = shipment.stops.find((item) => item.stopId === option.targetStopId);
    if (!stop || (stop.status !== 'PENDING' && stop.status !== 'EN_ROUTE')) {
      notes.push('Target stop is missing or no longer actionable.');
    }
    if (!candidate || !candidate.baySlot.isAvailable) {
      notes.push('The selected bay has not been confirmed available.');
    } else {
      const slot = candidate.baySlot;
      const appointmentIso = option.strategyType === 'COLD_STORAGE_CROSS_DOCK'
        ? option.crossDockArrivalIso
        : option.proposedEtaIso;
      const appointmentMs = Date.parse(appointmentIso ?? '');
      const slotStartMs = Date.parse(slot.windowStartIso);
      const slotEndMs = Date.parse(slot.windowEndIso);
      if (
        slot.hubId !== option.targetHubId ||
        slot.bayId !== option.assignedBayId ||
        !Number.isFinite(appointmentMs) ||
        !Number.isFinite(slotStartMs) ||
        !Number.isFinite(slotEndMs) ||
        appointmentMs < slotStartMs ||
        appointmentMs >= slotEndMs
      ) {
        notes.push('Selected hub, bay, or appointment time does not match the verified capacity result.');
      }
      if (stop && isBayBlockedAt(stop, slot.bayId, appointmentIso ?? '')) {
        notes.push('Selected bay is blocked by an active operational constraint.');
      }
      if ((stop?.requiresReefer || option.strategyType === 'COLD_STORAGE_CROSS_DOCK') &&
        !slot.isReeferEquipped) {
        notes.push('The planned operation requires a reefer equipped bay.');
      }
      if (
        candidate.stopId !== option.targetStopId ||
        candidate.hubId !== option.targetHubId ||
        candidate.bayId !== option.assignedBayId ||
        candidate.etaIso !== option.proposedEtaIso ||
        candidate.estimatedCostUsd !== option.estimatedCostUsd ||
        candidate.projectedExcursionMins !== option.projectedExcursionMins ||
        candidate.estimatedDelayMins !== option.estimatedDelayMins
      ) {
        notes.push('Option facts differ from the server generated candidate.');
      }
    }

    if (option.strategyType === 'BAY_SHIFT') {
      if (stop && option.targetHubId !== stop.hubId) notes.push('Bay shift must remain at the target stop hub.');
    } else if (option.strategyType === 'BAY_SHIFT_RESEQUENCE') {
      const candidateAppointments = candidate?.plannedStopAppointments ?? [];
      const appointments = option.plannedStopAppointments ?? [];
      const slots = candidate?.resequenceBaySlots ?? [];
      const expectedStops = shipment.stops.filter((item) => item.status === 'PENDING');
      const sequence = option.plannedStopSequence ?? [];
      if (
        !isVehiclePositionFresh(shipment) ||
        !candidate?.plannedStopSequence ||
        !option.plannedStopAppointments ||
        sequence.length !== expectedStops.length ||
        new Set(sequence).size !== expectedStops.length ||
        sequence.some((stopId) => !expectedStops.some((item) => item.stopId === stopId)) ||
        candidateAppointments.length !== sequence.length ||
        appointments.length !== sequence.length ||
        slots.length !== sequence.length ||
        JSON.stringify(candidate.plannedStopSequence) !== JSON.stringify(sequence) ||
        JSON.stringify(candidateAppointments) !== JSON.stringify(appointments)
      ) {
        notes.push('Resequence must include every pending stop with its verified appointment.');
      } else {
        appointments.forEach((appointment, index) => {
          const plannedStop = expectedStops.find((item) => item.stopId === appointment.stopId);
          const slot = slots[index];
          const arrivalMs = Date.parse(appointment.arrivalIso);
          if (
            !plannedStop ||
            appointment.stopId !== sequence[index] ||
            appointment.hubId !== plannedStop.hubId ||
            slot.hubId !== appointment.hubId ||
            slot.bayId !== appointment.bayId ||
            !slot.isAvailable ||
            (plannedStop.requiresReefer && !slot.isReeferEquipped) ||
            !Number.isFinite(arrivalMs) ||
            arrivalMs < Date.parse(slot.windowStartIso) ||
            arrivalMs >= Date.parse(slot.windowEndIso) ||
            arrivalMs > Date.parse(plannedStop.windowEndIso)
          ) notes.push(`Stop ${appointment.stopId} does not have a verified feasible appointment.`);
        });
      }
      if (
        candidate?.stopId !== option.targetStopId ||
        option.targetStopId !== sequence[0] ||
        candidate?.baySlot.bayId !== option.assignedBayId ||
        candidate?.plannedStopAppointments?.[0]?.arrivalIso !== option.proposedEtaIso
      ) notes.push('Resequence option target does not match its first planned appointment.');
    } else if (option.strategyType === 'COLD_STORAGE_CROSS_DOCK') {
      const hub = candidate?.coldStorageHub;
      if (
        !isVehiclePositionFresh(shipment) ||
        !hub ||
        !hub.isAvailable ||
        hub.availableReeferBays <= 0 ||
        hub.hubId !== option.targetHubId ||
        hub.minTempC > shipment.coldChain.minTempC ||
        hub.maxTempC < shipment.coldChain.maxTempC ||
        hub.crossDockFeeUsd < 0 ||
        hub.reChillDurationMins !== option.reChillDurationMins
      ) {
        notes.push('Cold-storage capacity, temperature range, or cross-dock facts are not verified.');
      }
      if (!option.crossDockArrivalIso) {
        notes.push('Cross-dock arrival time is required.');
      }
      if (!Number.isFinite(shipment.remainingRouteDurationMins) ||
        (shipment.remainingRouteDurationMins ?? 0) <= 0) {
        notes.push('Measured remaining route duration is required for a cross-dock plan.');
      }
    } else if (option.strategyType === 'FLEET_RELAY') {
      const relay = candidate?.relayCandidate;
      if (
        !isVehiclePositionFresh(shipment) ||
        !relay ||
        !relay.isAvailable ||
        relay.vehicleId !== option.relayVehicleId ||
        !option.rendezvousPoint ||
        relay.suggestedRendezvousPoint.lat !== option.rendezvousPoint.lat ||
        relay.suggestedRendezvousPoint.lng !== option.rendezvousPoint.lng ||
        (shipment.cargoVolumeM3 ?? 0) <= 0 ||
        relay.availableVolumeM3 < (shipment.cargoVolumeM3 ?? Number.POSITIVE_INFINITY) ||
        (shipment.coldChain.isColdChain && !relay.isReeferEquipped) ||
        !Number.isFinite(shipment.remainingRouteDurationMins) ||
        !(Date.parse(relay.estimatedRendezvousEtaIso) >= Date.now()) ||
        // Same HOS budget as the solver: drive to the rendezvous + handover + remaining route.
        relay.remainingHosMins < (Date.parse(relay.estimatedRendezvousEtaIso) - Date.now()) / 60_000 +
          relay.handoverDurationMins + (shipment.remainingRouteDurationMins ?? Number.POSITIVE_INFINITY)
      ) {
        notes.push('Relay vehicle capacity, refrigeration, HOS, or rendezvous facts are not verified.');
      }
    } else {
      notes.push('The selected mitigation strategy is not supported by the current verifier.');
    }

    if (
      !Number.isFinite(option.projectedExcursionMins) ||
      (option.projectedExcursionMins ?? -1) < 0 ||
      !Number.isFinite(option.estimatedDelayMins) ||
      (option.estimatedDelayMins ?? -1) < 0
    ) {
      notes.push('Projected delay and thermal exposure are required.');
    }
    if (
      shipment.coldChain.isColdChain &&
      (option.projectedExcursionMins ?? Number.POSITIVE_INFINITY) > shipment.coldChain.remainingExcursionMins
    ) {
      notes.push('Projected thermal exposure exceeds the remaining cold-chain buffer.');
    }
    if (stop && !Number.isFinite(Date.parse(stop.windowEndIso))) {
      notes.push('Target stop delivery window is invalid.');
    } else if (
      stop &&
      option.slaPreserved !== (Date.parse(option.proposedEtaIso) <= Date.parse(stop.windowEndIso))
    ) {
      notes.push('SLA preservation claim does not match the target stop delivery window.');
    }
    if (notes.length > 0) return { passed: false, notes };
    if (!option.slaPreserved) notes.push('This option is feasible but incurs the target stop SLA penalty.');
    return { passed: true, notes };
  }
}
