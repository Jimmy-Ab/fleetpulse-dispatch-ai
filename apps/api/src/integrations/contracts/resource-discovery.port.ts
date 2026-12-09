import type { ColdStorageHub, GeoPoint, RelayCandidate } from '@fleetpulse/shared';
import type { CorridorWaypoint } from '@fleetpulse/shared';

export interface ResourceDiscoveryPort {
  findColdStorageCrossDocks(
    corridorWaypoints: CorridorWaypoint[],
    maxDetourKm: number,
  ): Promise<ColdStorageHub[]>;
  queryStandbyFleetCandidates(
    incidentPoint: GeoPoint,
    requiredVolumeM3: number,
    requiresReefer: boolean,
  ): Promise<RelayCandidate[]>;
}
