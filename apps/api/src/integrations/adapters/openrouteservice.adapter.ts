import { Inject, Injectable } from '@nestjs/common';
import type { CorridorWaypoint, GeoPoint } from '@fleetpulse/shared';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { ExternalIntegrationError } from '../../common/errors/domain.exception';
import type { RoutingPort } from '../contracts/routing.port';

interface RouteResponse {
  features?: Array<{
    geometry?: { coordinates?: unknown };
    properties?: { summary?: { duration?: unknown } };
  }>;
}

@Injectable()
export class OpenRouteServiceAdapter implements RoutingPort {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async extractCorridorWaypoints(
    origin: GeoPoint,
    destination: GeoPoint,
    sampleCount: number,
  ): Promise<{
    polyline: string;
    waypoints: CorridorWaypoint[];
    durationMins: number;
  }> {
    const apiKey = this.config.telemetry.orsApiKey;
    if (!apiKey) {
      throw new ExternalIntegrationError(
        'OPENROUTESERVICE_API_KEY is required for route corridor extraction',
      );
    }
    const count = Math.max(3, Math.min(5, Math.trunc(sampleCount)));
    const endpoint = 'https://api.heigit.org/openrouteservice/v2/directions/driving-hgv/geojson';

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          coordinates: [
            [origin.lng, origin.lat],
            [destination.lng, destination.lat],
          ],
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new ExternalIntegrationError('OpenRouteService request failed', {
        provider: 'openrouteservice',
        cause: error instanceof Error ? error.name : 'unknown',
      });
    }
    if (!response.ok) {
      throw new ExternalIntegrationError('OpenRouteService returned an unsuccessful response', {
        provider: 'openrouteservice',
        status: response.status,
      });
    }

    let data: RouteResponse;
    try {
      data = (await response.json()) as RouteResponse;
    } catch {
      throw new ExternalIntegrationError('OpenRouteService returned invalid JSON', {
        provider: 'openrouteservice',
      });
    }

    const rawCoordinates = data.features?.[0]?.geometry?.coordinates;
    if (!Array.isArray(rawCoordinates) || rawCoordinates.length < 2) {
      throw new ExternalIntegrationError('OpenRouteService response has no usable route geometry', {
        provider: 'openrouteservice',
      });
    }
    const coordinates = rawCoordinates.map((coordinate: unknown) => {
      if (
        !Array.isArray(coordinate) ||
        typeof coordinate[0] !== 'number' ||
        typeof coordinate[1] !== 'number' ||
        !Number.isFinite(coordinate[0]) ||
        !Number.isFinite(coordinate[1])
      ) {
        throw new ExternalIntegrationError('OpenRouteService returned invalid route coordinates', {
          provider: 'openrouteservice',
        });
      }
      return { lng: coordinate[0], lat: coordinate[1] };
    });

    const routeDurationSeconds = data.features?.[0]?.properties?.summary?.duration;
    if (
      typeof routeDurationSeconds !== 'number' ||
      !Number.isFinite(routeDurationSeconds) ||
      routeDurationSeconds <= 0
    ) {
      throw new ExternalIntegrationError('OpenRouteService response has no valid route duration', {
        provider: 'openrouteservice',
      });
    }
    const waypoints = sampleRoute(coordinates, count);
    return {
      durationMins: routeDurationSeconds / 60,
      // Keep the route geometry portable for downstream corridor-hub discovery.
      polyline: JSON.stringify(coordinates.map(({ lng, lat }) => [lng, lat])),
      waypoints: waypoints.map((point, index) => ({
        ...point,
        label: index === 0 ? 'Origin' : index === waypoints.length - 1 ? 'Destination' : `Corridor ${index}`,
      })),
    };
  }
}

function sampleRoute(points: GeoPoint[], count: number): GeoPoint[] {
  const segmentLengths = points.slice(1).map((point, index) => distanceKm(points[index], point));
  const totalDistance = segmentLengths.reduce((total, length) => total + length, 0);
  if (totalDistance === 0) {
    throw new ExternalIntegrationError('OpenRouteService returned a zero-length route', {
      provider: 'openrouteservice',
    });
  }

  const targets = Array.from({ length: count }, (_, index) => (totalDistance * index) / (count - 1));
  return targets.map((target) => {
    let traversed = 0;
    for (let index = 0; index < segmentLengths.length; index += 1) {
      const segmentLength = segmentLengths[index];
      if (traversed + segmentLength >= target || index === segmentLengths.length - 1) {
        const ratio = segmentLength === 0 ? 0 : (target - traversed) / segmentLength;
        return {
          lat: points[index].lat + (points[index + 1].lat - points[index].lat) * ratio,
          lng: points[index].lng + (points[index + 1].lng - points[index].lng) * ratio,
        };
      }
      traversed += segmentLength;
    }
    return points[points.length - 1];
  });
}

function distanceKm(from: GeoPoint, to: GeoPoint): number {
  const earthRadiusKm = 6371;
  const radians = (degrees: number): number => (degrees * Math.PI) / 180;
  const latitudeDelta = radians(to.lat - from.lat);
  const longitudeDelta = radians(to.lng - from.lng);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * earthRadiusKm * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
