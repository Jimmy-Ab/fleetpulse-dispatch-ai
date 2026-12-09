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
