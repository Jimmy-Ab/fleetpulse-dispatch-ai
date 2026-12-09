import type { CorridorWaypoint, GeoPoint } from '@fleetpulse/shared';

export interface RoutingPort {
  extractCorridorWaypoints(
    origin: GeoPoint,
    destination: GeoPoint,
    sampleCount: number,
  ): Promise<{
    polyline: string;
    waypoints: CorridorWaypoint[];
    durationMins?: number;
  }>;
}
