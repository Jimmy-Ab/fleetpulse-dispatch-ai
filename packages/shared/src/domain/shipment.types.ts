import type { MitigationOption } from './mitigation.types';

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
  /** Latest known vehicle position used as the origin for measured route resequencing. */
  currentLocation?: GeoPoint;
  /** Required before a relay candidate can be considered. */
  cargoVolumeM3?: number;
  /** Measured route duration from the rendezvous to the active delivery stop. */
  remainingRouteDurationMins?: number;
  waypoints: CorridorWaypoint[];
  coldChain: ColdChainProfile;
  stops: RouteStop[];
  mitigationOptions: MitigationOption[];
  selectedOptionId?: string;
  updatedAtIso: string;
}
