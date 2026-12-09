import type {
  CorridorWaypoint,
  GeoPoint,
  ShipmentRecord,
  WaypointWeatherSample,
} from '@fleetpulse/shared';
import { loadAppConfig } from '../../src/config/app.config';
import type { RoutingPort } from '../../src/integrations/contracts/routing.port';
import type { WeatherPort } from '../../src/integrations/contracts/weather.port';
import { TelemetryService } from '../../src/modules/telemetry/telemetry.service';
import { InMemoryShipmentRepository } from '../../src/common/persistence/in-memory.repositories';
import type { StreamService } from '../../src/modules/stream/stream.service';

describe('TelemetryService', () => {
  it('scores corridor delay, thermal exposure, SLA penalties, emits the report, and caches weather', async () => {
    const routeWaypoints: CorridorWaypoint[] = Array.from({ length: 5 }, (_, index) => ({
      lat: 8 + index,
      lng: 38 + index,
      label: `Corridor ${index + 1}`,
    }));
    const sampleWaypointWeather = jest.fn(
      (point: GeoPoint, label: string): Promise<WaypointWeatherSample> =>
        Promise.resolve({
          point,
          label,
          precipitationMmPerHr: 25,
          windSpeedKph: 80,
          ambientTempC: 35,
          segmentDelayMins: 0,
          segmentExcursionDeltaMins: 0,
          conditionSummary: 'heavy rain',
        }),
    );
    const weatherPort: WeatherPort = { sampleWaypointWeather };
    const extractCorridorWaypoints = jest.fn(() =>
      Promise.resolve({
        polyline: 'route-geometry',
        waypoints: routeWaypoints,
        durationMins: 120,
      }),
    );
    const routingPort: RoutingPort = { extractCorridorWaypoints };
    const emittedEvents: Array<{ type: string; payload: unknown }> = [];
    const streamService = {
      emit: (event: { type: string; payload: unknown }) => emittedEvents.push(event),
    } as unknown as StreamService;
    const service = new TelemetryService(
      weatherPort,
      routingPort,
      loadAppConfig({
        NODE_ENV: 'test',
        OPENROUTESERVICE_API_KEY: 'test-ors-key',
        WEATHER_CACHE_TTL_MINUTES: '30',
      }),
      streamService,
      {} as never,
    );
    const now = Date.now();
    const shipment = makeShipment({
      coldChain: {
        isColdChain: true,
        commodityName: 'Biologics',
        minTempC: 2,
        maxTempC: 8,
        remainingExcursionMins: 120,
        cargoValueUsd: 14_000,
      },
      stops: [
        {
          stopId: 'STOP-1',
          sequence: 1,
          hubId: 'HUB-1',
          hubName: 'Bole Logistics Hub',
          location: { lat: 8.98, lng: 38.79 },
          scheduledArrivalIso: new Date(now + 60 * 60_000).toISOString(),
          windowEndIso: new Date(now + 90 * 60_000).toISOString(),
          requiresReefer: true,
          latePenaltyUsd: 500,
          status: 'PENDING',
        },
      ],
    });

    const first = await service.evaluateCorridorRisk(shipment);
    const second = await service.evaluateCorridorRisk(shipment);

    expect(first.projectedTotalDelayMins).toBe(110);
    expect(first.projectedExcursionDeltaMins).toBe(220);
    expect(first.projectedSlaPenaltyUsd).toBe(500);
    expect(first.overallRisk).toBe('CRITICAL');
    expect(first.requiresMitigation).toBe(true);
    expect(second.waypointSamples).toHaveLength(5);
    expect(sampleWaypointWeather).toHaveBeenCalledTimes(5);
    expect(extractCorridorWaypoints).toHaveBeenCalledTimes(1);
    expect(emittedEvents).toHaveLength(2);
    expect(emittedEvents[0].type).toBe('TELEMETRY_SCORED');
  });

  it('stores fresh positions and refreshes remaining route duration through ORS', async () => {
    const repository = new InMemoryShipmentRepository();
    const now = Date.now();
    const initial = await repository.saveWithOptimisticLock(makeShipment({
      stops: [
        {
          stopId: 'STOP-1', sequence: 1, hubId: 'HUB-1', hubName: 'Hub One',
          location: { lat: 9.1, lng: 38.8 },
          scheduledArrivalIso: new Date(now + 60_000).toISOString(),
          windowEndIso: new Date(now + 3_600_000).toISOString(),
          requiresReefer: false, latePenaltyUsd: 50, serviceDurationMins: 15, status: 'PENDING',
        },
        {
          stopId: 'STOP-2', sequence: 2, hubId: 'HUB-2', hubName: 'Hub Two',
          location: { lat: 9.2, lng: 38.9 },
          scheduledArrivalIso: new Date(now + 7_200_000).toISOString(),
          windowEndIso: new Date(now + 10_800_000).toISOString(),
          requiresReefer: false, latePenaltyUsd: 50, serviceDurationMins: 30, status: 'PENDING',
        },
      ],
    }), 0);
    const extractCorridorWaypoints = jest.fn()
      .mockResolvedValueOnce({ polyline: '', waypoints: [], durationMins: 30 })
      .mockResolvedValueOnce({ polyline: '', waypoints: [], durationMins: 40 });
    const events: Array<{ type: string; payload: unknown }> = [];
    const service = new TelemetryService(
      { sampleWaypointWeather: jest.fn() },
      { extractCorridorWaypoints },
      loadAppConfig({ NODE_ENV: 'test', OPENROUTESERVICE_API_KEY: 'test-ors-key' }),
      { emit: (event: { type: string; payload: unknown }) => events.push(event) } as unknown as StreamService,
      repository,
    );
    const observedAtIso = new Date(now - 1_000).toISOString();
    const updated = await service.recordVehiclePosition(initial.shipmentId, {
      location: { lat: 9.0, lng: 38.7 },
      observedAtIso,
    });

    expect(updated.currentLocation).toEqual({ lat: 9.0, lng: 38.7 });
    expect(updated.currentLocationObservedAtIso).toBe(observedAtIso);
    expect(updated.remainingRouteDurationMins).toBe(115);
    expect(updated.waypoints[0]).toEqual({ lat: 8.9, lng: 38.7, label: 'Origin' });
    expect(extractCorridorWaypoints).toHaveBeenCalledTimes(2);
    expect(events.map((event) => event.type)).toContain('VEHICLE_POSITION_UPDATED');
    await expect(service.recordVehiclePosition(initial.shipmentId, {
      location: { lat: 9.0, lng: 38.7 },
      observedAtIso: new Date(now - 5_000).toISOString(),
    })).rejects.toThrow('stale');
  });

  it('stores position when routing is unavailable and clears an old route duration', async () => {
    const repository = new InMemoryShipmentRepository();
    const initial = await repository.saveWithOptimisticLock(makeShipment({
      remainingRouteDurationMins: 80,
      stops: [{
        stopId: 'STOP-1', sequence: 1, hubId: 'HUB-1', hubName: 'Hub One',
        location: { lat: 9.2, lng: 38.9 },
        scheduledArrivalIso: new Date().toISOString(),
        windowEndIso: new Date(Date.now() + 60 * 60_000).toISOString(),
        requiresReefer: false, latePenaltyUsd: 0, status: 'PENDING',
      }],
    }), 0);
    const events: Array<{ type: string; payload: unknown }> = [];
    const service = new TelemetryService(
      { sampleWaypointWeather: jest.fn() },
      { extractCorridorWaypoints: jest.fn().mockRejectedValue(new Error('route provider unavailable')) },
      loadAppConfig({ NODE_ENV: 'test' }),
      { emit: (event: { type: string; payload: unknown }) => events.push(event) } as unknown as StreamService,
      repository,
    );
    const updated = await service.recordVehiclePosition(initial.shipmentId, {
      location: { lat: 9.1, lng: 38.9 },
      observedAtIso: new Date(Date.now() - 1_000).toISOString(),
    });

    expect(updated.currentLocation).toEqual({ lat: 9.1, lng: 38.9 });
    expect(updated.remainingRouteDurationMins).toBeUndefined();
    expect(events.map((event) => event.type)).toEqual(['VEHICLE_POSITION_UPDATED', 'ERROR']);
  });

  it('keeps low-risk ambient shipments out of the mitigation path', async () => {
    const waypoints: CorridorWaypoint[] = [
      { lat: 8.9, lng: 38.7, label: 'Origin' },
      { lat: 9.0, lng: 38.8, label: 'Destination' },
    ];
    const sampleWaypointWeather = jest.fn(
      (point: GeoPoint, label: string): Promise<WaypointWeatherSample> =>
        Promise.resolve({
          point,
          label,
          precipitationMmPerHr: 0,
          windSpeedKph: 5,
          ambientTempC: 24,
          segmentDelayMins: 0,
          segmentExcursionDeltaMins: 0,
          conditionSummary: 'clear sky',
        }),
    );
    const extractCorridorWaypoints = jest.fn();
    const weatherPort: WeatherPort = { sampleWaypointWeather };
    const routingPort: RoutingPort = { extractCorridorWaypoints };
    const service = new TelemetryService(
      weatherPort,
      routingPort,
      loadAppConfig({ NODE_ENV: 'test', WEATHER_CACHE_TTL_MINUTES: '30' }),
      { emit: jest.fn() } as unknown as StreamService,
      {} as never,
    );

    const report = await service.evaluateCorridorRisk(makeShipment({ waypoints }));

    expect(extractCorridorWaypoints).not.toHaveBeenCalled();
    expect(report.overallRisk).toBe('LOW');
    expect(report.requiresMitigation).toBe(false);
    expect(report.projectedTotalDelayMins).toBe(0);
  });
});

function makeShipment(overrides: Partial<ShipmentRecord> = {}): ShipmentRecord {
  return {
    shipmentId: 'SHP-TELEMETRY-1',
    version: 0,
    workflowState: 'MONITORING',
    driverId: 'DRV-1',
    vehicleId: 'TRK-1',
    waypoints: [
      { lat: 8.9, lng: 38.7, label: 'Origin' },
      { lat: 9.0, lng: 38.8, label: 'Destination' },
    ],
    coldChain: {
      isColdChain: false,
      commodityName: 'General cargo',
      minTempC: 0,
      maxTempC: 0,
      remainingExcursionMins: 0,
      cargoValueUsd: 0,
    },
    stops: [],
    mitigationOptions: [],
    updatedAtIso: new Date().toISOString(),
    ...overrides,
  };
}
