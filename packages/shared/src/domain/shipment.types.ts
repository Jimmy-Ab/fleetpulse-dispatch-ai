import type { MitigationOption, MutatingToolName } from './mitigation.types';

/**
 * Core shipment and cold-chain domain contracts shared between backend and frontend.
 * Aligned with FleetPulse Dispatch AI V2 Specification Section 4.
 */

export type WorkflowState =
  | 'MONITORING'
  | 'RISK_EVALUATED'
  | 'MITIGATION_PLANNED'
  | 'VERIFIED'
  | 'AWAITING_APPROVAL'
  | 'EXECUTING'
  | 'COMPLETED'
  | 'COMPENSATED_FAILURE';

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface CorridorWaypoint extends GeoPoint {
  label: string;
}

export interface ColdChainProfile {
  isColdChain: boolean;
  commodityName: string; // e.g., "Refrigerated Biologics"
  minTempC: number; // e.g., 2.0
  maxTempC: number; // e.g., 8.0
  remainingExcursionMins: number; // Safe thermal window remaining
  cargoValueUsd: number; // Used for SLA vs. diversion trade-off math
}

export type StopStatus = 'PENDING' | 'EN_ROUTE' | 'ARRIVED' | 'COMPLETED' | 'SKIPPED';

export interface RouteStop {
  stopId: string;
  sequence: number;
  hubId: string;
  hubName: string;
  location: GeoPoint;
  scheduledArrivalIso: string;
  windowEndIso: string;
  assignedBayId?: string;
  requiresReefer: boolean;
  latePenaltyUsd: number;
  /** Optional measured loading/dwell duration; route re-sequencing is skipped without it. */
  serviceDurationMins?: number;
  /** Optional stored drive-time estimate from the preceding stop; live resequencing uses ROUTING_PORT. */
  estimatedTravelMinsFromPrevious?: number;
  operationalConstraints?: {
    blockedBays: Array<{ bayId: string; unavailableUntilIso?: string }>;
    preferredBayId?: string;
  };
  status: StopStatus;
}

export interface MitigationOptionRef {
  optionId: 'OPTION_A' | 'OPTION_B' | 'OPTION_C';
}

export interface ShipmentRecord {
  shipmentId: string;
  version: number; // Optimistic concurrency lock
  workflowState: WorkflowState;
  driverId: string;
  vehicleId: string;
  /** Latest timestamped position reported by the vehicle telemetry feed. */
  currentLocation?: GeoPoint;
  currentLocationObservedAtIso?: string;
  /** Required before a relay candidate can be considered. */
  cargoVolumeM3?: number;
  /** Measured driving and service time from current location through remaining stops. */
  remainingRouteDurationMins?: number;
  waypoints: CorridorWaypoint[];
  coldChain: ColdChainProfile;
  stops: RouteStop[];
  mitigationOptions: MitigationOption[];
  selectedOptionId?: string;
  /** Dispatcher who approved the selected option, kept for the audit trail. */
  approvedBy?: string;
  /** Whether the selected option was approved by a dispatcher or by the minor-change autopilot policy. */
  approvalMode?: 'DISPATCHER' | 'AUTOPILOT';
  /** When the Saga finished the selected option; starts the autopilot undo window. */
  executionCompletedAtIso?: string;
  /** Dispatcher who undid an autopilot execution. */
  undoneBy?: string;
  /** Risk the current options were planned against, kept for the decision record and savings estimate. */
  planRiskSnapshot?: { projectedTotalDelayMins: number; projectedExcursionDeltaMins: number; projectedSlaPenaltyUsd: number };
  /** Non-production fault injected by the disruption simulator; the Saga fails this action once. */
  simulatedFailureAction?: MutatingToolName;
  /** Stable identifier for an in-progress Saga retry. */
  activeExecutionId?: string;
  /** Operational contacts eligible to receive shipment notices and reply webhooks. */
  stakeholderEmails?: string[];
  /** Driver contact that receives updated route instructions after an executed plan. */
  driverEmail?: string;
  updatedAtIso: string;
}

export function isBayBlockedAt(
  stop: RouteStop,
  bayId: string,
  arrivalIso: string,
): boolean {
  const arrivalMs = Date.parse(arrivalIso);
  return stop.operationalConstraints?.blockedBays.some((block) => {
    if (block.bayId !== bayId) return false;
    if (!block.unavailableUntilIso) return true;
    const unavailableUntilMs = Date.parse(block.unavailableUntilIso);
    return !Number.isFinite(unavailableUntilMs) || arrivalMs < unavailableUntilMs;
  }) ?? false;
}

export const MAX_VEHICLE_POSITION_AGE_MINS = 15;

export function isVehiclePositionFresh(
  shipment: Pick<ShipmentRecord, 'currentLocation' | 'currentLocationObservedAtIso'>,
  nowEpochMs = Date.now(),
): boolean {
  if (!shipment.currentLocation || !shipment.currentLocationObservedAtIso) return false;
  const observedAtMs = Date.parse(shipment.currentLocationObservedAtIso);
  return Number.isFinite(observedAtMs) &&
    observedAtMs <= nowEpochMs + 60_000 &&
    observedAtMs >= nowEpochMs - MAX_VEHICLE_POSITION_AGE_MINS * 60_000;
}
