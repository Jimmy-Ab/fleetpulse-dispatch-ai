import { loadAppConfig } from '../../src/config/app.config';
import { ExternalIntegrationError } from '../../src/common/errors/domain.exception';
import { OpenRouteServiceAdapter } from '../../src/integrations/adapters/openrouteservice.adapter';
import { OpenWeatherAdapter } from '../../src/integrations/adapters/openweather.adapter';

afterEach(() => jest.restoreAllMocks());

describe('OpenWeatherAdapter', () => {
  it('normalizes metric temperature, precipitation, and wind speed', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          weather: [{ description: 'light rain' }],
          main: { temp: 31.2 },
          wind: { speed: 10 },
          rain: { '1h': 2.5 },
          snow: { '1h': 0.5 },
        }),
        { status: 200 },
      ),
    );
    const adapter = new OpenWeatherAdapter(
      loadAppConfig({ NODE_ENV: 'test', OPENWEATHERMAP_API_KEY: 'test-key' }),
    );

    const sample = await adapter.sampleWaypointWeather({ lat: 8.9, lng: 38.7 }, 'Bole');

    expect(sample.ambientTempC).toBe(31.2);
    expect(sample.windSpeedKph).toBe(36);
    expect(sample.precipitationMmPerHr).toBe(3);
    expect(sample.conditionSummary).toBe('light rain');
  });

  it('fails clearly when no API key is configured', async () => {
    const adapter = new OpenWeatherAdapter(loadAppConfig({ NODE_ENV: 'test' }));
    await expect(adapter.sampleWaypointWeather({ lat: 8.9, lng: 38.7 }, 'Bole')).rejects.toBeInstanceOf(
      ExternalIntegrationError,
    );
  });
});

describe('OpenRouteServiceAdapter', () => {
  it('returns evenly spaced corridor waypoints and route duration', async () => {
    const routeCoordinates = Array.from({ length: 101 }, (_, index) => [38 + index * 0.01, 9]);
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          features: [
            {
              properties: { summary: { distance: 12_345, duration: 5_400 } },
              geometry: { coordinates: routeCoordinates },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const adapter = new OpenRouteServiceAdapter(
      loadAppConfig({ NODE_ENV: 'test', OPENROUTESERVICE_API_KEY: 'test-key' }),
    );

    const route = await adapter.extractCorridorWaypoints(
      { lat: 9, lng: 38 },
      { lat: 9, lng: 39 },
      5,
    );

    expect(route.waypoints).toHaveLength(5);
    expect(route.waypoints[0]).toMatchObject({ lat: 9, lng: 38, label: 'Origin' });
    expect(route.waypoints[4]).toMatchObject({ lat: 9, lng: 39, label: 'Destination' });
    expect(route.durationMins).toBe(90);
    expect(JSON.parse(route.polyline)).toHaveLength(101);
  });

  it('fails clearly when no API key is configured', async () => {
    const adapter = new OpenRouteServiceAdapter(loadAppConfig({ NODE_ENV: 'test' }));
    await expect(
      adapter.extractCorridorWaypoints({ lat: 9, lng: 38 }, { lat: 9, lng: 39 }, 5),
    ).rejects.toBeInstanceOf(ExternalIntegrationError);
  });
});
