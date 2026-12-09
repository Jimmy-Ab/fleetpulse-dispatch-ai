import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
  CorridorRiskReport,
  CorridorWaypoint,
  GeoPoint,
  RiskLevel,
  ShipmentRecord,
  WaypointWeatherSample,
  VehiclePositionUpdateDto,
} from '@fleetpulse/shared';
import { randomUUID } from 'node:crypto';
import { isVehiclePositionFresh, MAX_VEHICLE_POSITION_AGE_MINS } from '@fleetpulse/shared';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { DomainException, ExternalIntegrationError } from '../../common/errors/domain.exception';
import { SHIPMENT_REPOSITORY, type ShipmentRepository } from '../../common/persistence/shipment.repository';
import { ROUTING_PORT, WEATHER_PORT } from '../../integrations/integration-tokens';
import type { RoutingPort } from '../../integrations/contracts/routing.port';
import type { WeatherPort } from '../../integrations/contracts/weather.port';
import { StreamService } from '../stream/stream.service';

/**
 * TelemetryService boundary:
 * Phase 1 will implement OpenRouteService waypoint extraction, 30-minute spatial
 * grid weather caching via OpenWeatherMap, and deterministic thermal decay scoring.
 */
@Injectable()
export class TelemetryService {
  private readonly weatherCache = new Map<
    string,
    { expiresAt: number; value: Promise<WaypointWeatherSample> }
  >();
  private readonly routeCache = new Map<
    string,
    {
      expiresAt: number;
      value: Promise<{ polyline: string; waypoints: CorridorWaypoint[]; durationMins?: number }>;
    }
  >();

  constructor(
    @Inject(WEATHER_PORT) private readonly weatherPort: WeatherPort,
    @Inject(ROUTING_PORT) private readonly routingPort: RoutingPort,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly streamService: StreamService,
    @Inject(SHIPMENT_REPOSITORY) private readonly shipmentRepository: ShipmentRepository,
  ) {}

  async recordVehiclePosition(
    shipmentId: string,
    update: VehiclePositionUpdateDto,
  ): Promise<ShipmentRecord> {
    const observedAtMs = Date.parse(update.observedAtIso);
    if (!Number.isFinite(observedAtMs) || observedAtMs > Date.now() + 60_000 ||
      observedAtMs < Date.now() - MAX_VEHICLE_POSITION_AGE_MINS * 60_000) {
      throw new BadRequestException('Vehicle position timestamp is invalid, stale, or in the future.');
    }
    const shipment = await this.shipmentRepository.findById(shipmentId);
    if (!shipment) throw new NotFoundException(`Shipment ${shipmentId} not found`);
    const previousObservedAtMs = Date.parse(shipment.currentLocationObservedAtIso ?? '');
    if (Number.isFinite(previousObservedAtMs) && observedAtMs <= previousObservedAtMs) {
      const isExactRetry = observedAtMs === previousObservedAtMs &&
        shipment.currentLocation?.lat === update.location.lat &&
        shipment.currentLocation?.lng === update.location.lng;
      if (isExactRetry) return shipment;
      throw new BadRequestException('Vehicle position update is stale.');
    }

    const remainingStops = shipment.stops
      .filter((stop) => stop.status === 'PENDING' || stop.status === 'EN_ROUTE')
      .sort((a, b) => a.sequence - b.sequence);
    let remainingRouteDurationMins = remainingStops.length === 0 ? 0 : update.remainingRouteDurationMins;
    let routeDurationAvailable = true;
    if (remainingStops.length > 0 && remainingRouteDurationMins === 0) {
      throw new BadRequestException('Remaining route duration must be positive while stops remain.');
    }
    if (remainingRouteDurationMins === undefined) {
      try {
        remainingRouteDurationMins = await this.estimateRemainingRouteDuration(update.location, remainingStops);
      } catch {
        routeDurationAvailable = false;
      }
    }

    const updated: ShipmentRecord = {
      ...shipment,
      currentLocation: update.location,
      currentLocationObservedAtIso: update.observedAtIso,
    };
    if (remainingRouteDurationMins === undefined) delete updated.remainingRouteDurationMins;
    else updated.remainingRouteDurationMins = remainingRouteDurationMins;
    const saved = await this.shipmentRepository.saveWithOptimisticLock(updated, shipment.version);

    this.streamService.emit({
      eventId: randomUUID(),
      shipmentId,
      type: 'VEHICLE_POSITION_UPDATED',
      timestampIso: new Date().toISOString(),
      payload: {
        location: update.location,
        observedAtIso: update.observedAtIso,
        ...(remainingRouteDurationMins === undefined ? {} : { remainingRouteDurationMins }),
      },
    });
    if (!routeDurationAvailable) {
      this.streamService.emit({
        eventId: randomUUID(),
        shipmentId,
        type: 'ERROR',
        timestampIso: new Date().toISOString(),
        payload: {
          code: 'ROUTE_DURATION_UNAVAILABLE',
          message: 'Vehicle position was saved, but route duration could not be refreshed. Planning will skip route-dependent options.',
        },
      });
    }
    return saved;
  }

  private async estimateRemainingRouteDuration(
    currentLocation: GeoPoint,
    stops: ShipmentRecord['stops'],
  ): Promise<number> {
    if (stops.length === 0) return 0;
    let totalMins = 0;
    let origin = currentLocation;
    for (const stop of stops) {
      const route = await this.routingPort.extractCorridorWaypoints(origin, stop.location, 2);
      if (!Number.isFinite(route.durationMins) || (route.durationMins ?? 0) <= 0) {
        throw new ExternalIntegrationError('Routing provider returned no valid remaining-route duration');
      }
      totalMins += route.durationMins! + (stop.serviceDurationMins ?? 60);
      origin = stop.location;
    }
    return totalMins;
  }

  async evaluateCorridorRisk(shipment: ShipmentRecord): Promise<CorridorRiskReport> {
    if (shipment.waypoints.length < 2) {
      throw new ExternalIntegrationError('At least an origin and destination waypoint are required', {
        shipmentId: shipment.shipmentId,
      });
    }

    try {
      const hasFreshPosition = isVehiclePositionFresh(shipment);
      const routeWaypoints = hasFreshPosition
        ? [{ ...shipment.currentLocation!, label: 'Current location' }, ...shipment.waypoints.slice(1)]
        : shipment.waypoints;
      const route = await this.resolveWaypoints(routeWaypoints, hasFreshPosition);
      const weather = await Promise.all(
        route.waypoints.map((waypoint) => this.getCachedWeather(waypoint)),
      );
      const segmentTravelMins = route.durationMins / route.waypoints.length;
      const waypointSamples = weather.map((sample) => {
        const segmentDelayMins = estimateSegmentDelayMins(sample, segmentTravelMins);
        const degreesAboveBand = Math.max(0, sample.ambientTempC - shipment.coldChain.maxTempC);
        const thermalMultiplier = 1 + Math.min(1, degreesAboveBand / HOT_EXCURSION_SCALE_C);
        return {
          ...sample,
          segmentDelayMins,
          segmentExcursionDeltaMins: shipment.coldChain.isColdChain
            ? Math.ceil(segmentDelayMins * thermalMultiplier)
            : 0,
        };
      });
      const projectedTotalDelayMins = waypointSamples.reduce(
        (total, sample) => total + sample.segmentDelayMins,
        0,
      );
      const projectedExcursionDeltaMins = shipment.coldChain.isColdChain
        ? waypointSamples.reduce((total, sample) => total + sample.segmentExcursionDeltaMins, 0)
        : 0;
      const projectedSlaPenaltyUsd = estimateSlaPenaltyUsd(
        shipment,
        projectedTotalDelayMins,
        Date.now(),
      );

      const overallRisk = combineRisks(
        delayRisk(projectedTotalDelayMins),
        shipment.coldChain.isColdChain
          ? thermalRisk(projectedExcursionDeltaMins, shipment.coldChain.remainingExcursionMins)
          : 'LOW',
        projectedSlaPenaltyUsd > 0 ? 'HIGH' : 'LOW',
      );
      const report: CorridorRiskReport = {
        shipmentId: shipment.shipmentId,
        evaluatedAtIso: new Date().toISOString(),
        overallRisk,
        projectedTotalDelayMins,
        projectedExcursionDeltaMins,
        projectedSlaPenaltyUsd,
        requiresMitigation: overallRisk !== 'LOW',
        waypointSamples,
      };

      this.streamService.emit({
        eventId: randomUUID(),
        shipmentId: shipment.shipmentId,
        type: 'TELEMETRY_SCORED',
        timestampIso: report.evaluatedAtIso,
        payload: report,
      });
      return report;
    } catch (error) {
      this.streamService.emit({
        eventId: randomUUID(),
        shipmentId: shipment.shipmentId,
        type: 'ERROR',
        timestampIso: new Date().toISOString(),
        payload: {
          code: error instanceof DomainException ? error.errorCode : 'TELEMETRY_EVALUATION_FAILED',
          message: 'Corridor telemetry could not be evaluated.',
        },
      });
      throw error;
    }
  }

  private async resolveWaypoints(
    waypoints: CorridorWaypoint[],
    refreshFromCurrentLocation = false,
  ): Promise<{ waypoints: CorridorWaypoint[]; durationMins: number }> {
    if (this.config.telemetry.orsApiKey && (refreshFromCurrentLocation || waypoints.length < 3)) {
      const route = await this.getCachedRoute(
        waypoints[0],
        waypoints[waypoints.length - 1],
      );
      if (
        route.waypoints.length < 3 ||
        route.waypoints.length > 5 ||
        (route.durationMins !== undefined &&
          (!Number.isFinite(route.durationMins) || route.durationMins <= 0))
      ) {
        throw new ExternalIntegrationError('Routing provider returned invalid corridor samples');
      }
      return {
        waypoints: route.waypoints,
        durationMins: route.durationMins ?? route.waypoints.length * REFERENCE_SEGMENT_MINUTES,
      };
    }

    const existingWaypoints = selectEvenlySpacedWaypoints(waypoints, MAX_CORRIDOR_SAMPLES);
    return {
      waypoints: existingWaypoints,
      durationMins: existingWaypoints.length * REFERENCE_SEGMENT_MINUTES,
    };
  }

  private async getCachedRoute(
    origin: CorridorWaypoint,
    destination: CorridorWaypoint,
  ): Promise<{ polyline: string; waypoints: CorridorWaypoint[]; durationMins?: number }> {
    const now = Date.now();
    const ttlMs = this.config.telemetry.weatherCacheTtlMinutes * 60_000;
    for (const [routeKey, entry] of this.routeCache) {
      if (entry.expiresAt <= now) this.routeCache.delete(routeKey);
    }
    const key = `${origin.lat},${origin.lng}:${destination.lat},${destination.lng}`;
    let entry = this.routeCache.get(key);
    if (!entry || entry.expiresAt <= now) {
      const value = this.routingPort.extractCorridorWaypoints(
        origin,
        destination,
        MAX_CORRIDOR_SAMPLES,
      );
      entry = { expiresAt: now + ttlMs, value };
      this.routeCache.set(key, entry);
    }

    try {
      return await entry.value;
    } catch (error) {
      if (this.routeCache.get(key) === entry) this.routeCache.delete(key);
      throw error;
    }
  }

  private async getCachedWeather(waypoint: CorridorWaypoint): Promise<WaypointWeatherSample> {
    const now = Date.now();
    const ttlMs = this.config.telemetry.weatherCacheTtlMinutes * 60_000;
    for (const [key, entry] of this.weatherCache) {
      if (entry.expiresAt <= now) this.weatherCache.delete(key);
    }

    const key = spatialCacheKey(waypoint);
    let entry = this.weatherCache.get(key);
    if (!entry || entry.expiresAt <= now) {
      const value = this.weatherPort.sampleWaypointWeather(waypoint, waypoint.label);
      entry = { expiresAt: now + ttlMs, value };
      this.weatherCache.set(key, entry);
    }

    try {
      const sample = await entry.value;
      return { ...sample, point: waypoint, label: waypoint.label };
    } catch (error) {
      if (this.weatherCache.get(key) === entry) this.weatherCache.delete(key);
      throw error;
    }
  }
}

const REFERENCE_SEGMENT_MINUTES = 30;
const MAX_CORRIDOR_SAMPLES = 5;
const HOT_EXCURSION_SCALE_C = 20;
const MEDIUM_DELAY_THRESHOLD_MINS = 30;
const HIGH_DELAY_THRESHOLD_MINS = 60;
const CRITICAL_DELAY_THRESHOLD_MINS = 120;

/** Rain and wind contribute bounded fractions of the routing provider's segment travel time. */
export function estimateSegmentDelayMins(
  sample: WaypointWeatherSample,
  segmentTravelMins = REFERENCE_SEGMENT_MINUTES,
): number {
  const rainFactor = Math.min(0.7, Math.max(0, sample.precipitationMmPerHr) / 25);
  const windFactor = Math.min(0.5, Math.max(0, sample.windSpeedKph - 30) / 100);
  return Math.ceil(segmentTravelMins * Math.min(0.9, rainFactor + windFactor));
}

function estimateSlaPenaltyUsd(
  shipment: ShipmentRecord,
  delayMins: number,
  nowEpochMs: number,
): number {
  return shipment.stops
    .filter((stop) => stop.status === 'PENDING' || stop.status === 'EN_ROUTE')
    .reduce((total, stop) => {
      const scheduledArrival = Date.parse(stop.scheduledArrivalIso);
      const deliveryWindowEnd = Date.parse(stop.windowEndIso);
      if (!Number.isFinite(scheduledArrival) || !Number.isFinite(deliveryWindowEnd)) return total;
      const projectedArrival = Math.max(scheduledArrival, nowEpochMs) + delayMins * 60_000;
      return projectedArrival > deliveryWindowEnd ? total + Math.max(0, stop.latePenaltyUsd) : total;
    }, 0);
}

function delayRisk(delayMins: number): RiskLevel {
  if (delayMins >= CRITICAL_DELAY_THRESHOLD_MINS) return 'CRITICAL';
  if (delayMins >= HIGH_DELAY_THRESHOLD_MINS) return 'HIGH';
  if (delayMins >= MEDIUM_DELAY_THRESHOLD_MINS) return 'MEDIUM';
  return 'LOW';
}

function thermalRisk(excursionMins: number, remainingBufferMins: number): RiskLevel {
  if (excursionMins >= remainingBufferMins) return 'CRITICAL';
  if (excursionMins >= remainingBufferMins * 0.75) return 'HIGH';
  if (excursionMins >= remainingBufferMins * 0.4) return 'MEDIUM';
  return 'LOW';
}

function combineRisks(...risks: RiskLevel[]): RiskLevel {
  const ranking: Record<RiskLevel, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };
  return risks.reduce((highest, risk) => (ranking[risk] > ranking[highest] ? risk : highest), 'LOW');
}

function selectEvenlySpacedWaypoints(
  waypoints: CorridorWaypoint[],
  maximum: number,
): CorridorWaypoint[] {
  if (waypoints.length <= maximum) return waypoints;
  return Array.from({ length: maximum }, (_, index) => {
    const sourceIndex = Math.round((index * (waypoints.length - 1)) / (maximum - 1));
    return waypoints[sourceIndex];
  });
}

function spatialCacheKey(point: GeoPoint): string {
  const GRID_SIZE_DEGREES = 0.25; // Approximately 28 km north-south at the equator.
  return `${Math.round(point.lat / GRID_SIZE_DEGREES)}:${Math.round(point.lng / GRID_SIZE_DEGREES)}`;
}
