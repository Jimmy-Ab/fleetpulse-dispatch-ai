import type { GeoPoint } from './shipment.types';

export type MitigationOptionId = 'OPTION_A' | 'OPTION_B' | 'OPTION_C';

export type MitigationStrategyType =
  | 'BAY_SHIFT_RESEQUENCE'
  | 'BAY_SHIFT'
  | 'COLD_STORAGE_CROSS_DOCK'
  | 'FLEET_RELAY';

export type MutatingToolName =
  | 'reserveHubDockBay'
  | 'dispatchStakeholderNotice'
  | 'assignFleetRelayTransfer';

export interface PlannedToolAction {
  stepOrder: number;
  toolName: MutatingToolName;
  targetResourceId: string;
  payload: Record<string, unknown>;
}

export interface PlannedStopAppointment {
  stopId: string;
  hubId: string;
  bayId: string;
  arrivalIso: string;
}

export interface MitigationOption {
  optionId: MitigationOptionId;
  strategyType: MitigationStrategyType;
  title: string;
  targetHubId: string;
  assignedBayId: string;
  proposedEtaIso: string;
  projectedSpoilageRiskPct: number;
  estimatedCostUsd: number;
  slaPreserved: boolean;
  verifierPassed: boolean;
  verifierNotes: string[];
  /** Stop whose dock appointment this option changes. */
  targetStopId?: string;
  /** Thermal excursion projected at the proposed arrival. */
  projectedExcursionMins?: number;
  /** Delay from the currently projected arrival. */
  estimatedDelayMins?: number;
  crossDockArrivalIso?: string;
  reChillDurationMins?: number;
  relayVehicleId?: string;
  relayHandoverEtaIso?: string;
  rendezvousPoint?: GeoPoint;
  /** Location of the cold-storage hub for cross-dock options, for the route map. */
  crossDockLocation?: GeoPoint;
  plannedStopSequence?: string[];
  plannedStopAppointments?: PlannedStopAppointment[];
  /** Why the planner ranked this option where it did. Advisory only; the verifier decides validity. */
  plannerRationale?: string;
  sagaSteps: PlannedToolAction[];
}

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface WaypointWeatherSample {
  label: string;
  point: GeoPoint;
  precipitationMmPerHr: number;
  windSpeedKph: number;
  ambientTempC: number;
  segmentDelayMins: number;
  segmentExcursionDeltaMins: number;
  conditionSummary: string;
}

export interface CorridorRiskReport {
  shipmentId: string;
  evaluatedAtIso: string;
  overallRisk: RiskLevel;
  projectedTotalDelayMins: number;
  projectedExcursionDeltaMins: number;
  projectedSlaPenaltyUsd: number;
  requiresMitigation: boolean;
  waypointSamples: WaypointWeatherSample[];
}

export interface BaySlot {
  hubId: string;
  bayId: string;
  calendarId: string;
  isReeferEquipped: boolean;
  windowStartIso: string;
  windowEndIso: string;
  isAvailable: boolean;
}

export interface ColdStorageHub {
  hubId: string;
  name: string;
  location: GeoPoint;
  detourKm: number;
  detourMins: number;
  crossDockFeeUsd: number;
  availableReeferBays: number;
  minTempC: number;
  maxTempC: number;
  reChillDurationMins: number;
  isAvailable: boolean;
}

export interface RelayCandidate {
  vehicleId: string;
  driverId: string;
  currentLocation: GeoPoint;
  availableVolumeM3: number;
  isReeferEquipped: boolean;
  remainingHosMins: number;
  estimatedRendezvousEtaIso: string;
  suggestedRendezvousPoint: GeoPoint;
  handoverDurationMins: number;
  estimatedCostUsd: number;
  isAvailable: boolean;
}
