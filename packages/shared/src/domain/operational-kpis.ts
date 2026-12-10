import type { DashboardKpiSummary } from '../api/dispatch.dto';
import type { MitigationOption } from './mitigation.types';
import type { ShipmentRecord } from './shipment.types';

const TERMINAL_FOR_ACTIVE_COUNT = new Set<ShipmentRecord['workflowState']>([
  'COMPLETED',
  'COMPENSATED_FAILURE',
]);

/**
 * Live dispatcher counters derived from current shipment records.
 * Bay conflicts prevented counts stops whose blocked bay was avoided by a
 * verified plan that books a different bay. SLA rate is 100 when no verified
 * plan exists yet, because nothing has missed its preservation target.
 */
export function summarizeOperationalKpis(shipments: readonly ShipmentRecord[]): DashboardKpiSummary {
  const activeShipments = shipments.filter(
    (shipment) => !TERMINAL_FOR_ACTIVE_COUNT.has(shipment.workflowState),
  ).length;
  const atRiskColdChainValueUsd = shipments
    .filter(
      (shipment) =>
        shipment.coldChain.isColdChain &&
        shipment.workflowState !== 'MONITORING' &&
        shipment.workflowState !== 'COMPLETED',
    )
    .reduce((sum, shipment) => sum + shipment.coldChain.cargoValueUsd, 0);

  let bayConflictsPrevented = 0;
  for (const shipment of shipments) {
    for (const stop of shipment.stops) {
      const blockedBayIds = new Set(
        (stop.operationalConstraints?.blockedBays ?? []).map((block) => block.bayId),
      );
      if (blockedBayIds.size === 0) continue;
      const avoided = shipment.mitigationOptions.some((option) =>
        optionAvoidsBlockedBay(option, stop.stopId, stop.assignedBayId, blockedBayIds),
      );
      if (avoided) bayConflictsPrevented += 1;
    }
  }

  const verifiedOptions = shipments.flatMap((shipment) =>
    shipment.mitigationOptions.filter((option) => option.verifierPassed),
  );
  const slaPreservationRatePct =
    verifiedOptions.length === 0
      ? 100
      : Math.round(
          (100 * verifiedOptions.filter((option) => option.slaPreserved).length) /
            verifiedOptions.length,
        );

  return {
    activeShipments,
    atRiskColdChainValueUsd,
    bayConflictsPrevented,
    slaPreservationRatePct,
  };
}

function optionAvoidsBlockedBay(
  option: MitigationOption,
  stopId: string,
  assignedBayId: string | undefined,
  blockedBayIds: ReadonlySet<string>,
): boolean {
  if (!option.verifierPassed) return false;
  const appointments = (option.plannedStopAppointments ?? []).filter(
    (appointment) => appointment.stopId === stopId,
  );
  if (
    appointments.some(
      (appointment) => !blockedBayIds.has(appointment.bayId) && appointment.bayId !== assignedBayId,
    )
  ) {
    return true;
  }
  return (
    option.targetStopId === stopId &&
    !blockedBayIds.has(option.assignedBayId) &&
    option.assignedBayId !== assignedBayId
  );
}
