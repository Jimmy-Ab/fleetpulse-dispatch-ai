import { Inject, Injectable } from '@nestjs/common';
import type { GeoPoint, WaypointWeatherSample } from '@fleetpulse/shared';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { ExternalIntegrationError } from '../../common/errors/domain.exception';
import type { WeatherPort } from '../contracts/weather.port';

interface OpenWeatherResponse {
  weather?: Array<{ description?: unknown }>;
  main?: { temp?: unknown };
  wind?: { speed?: unknown };
  rain?: { '1h'?: unknown };
  snow?: { '1h'?: unknown };
}

@Injectable()
export class OpenWeatherAdapter implements WeatherPort {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async sampleWaypointWeather(point: GeoPoint, label: string): Promise<WaypointWeatherSample> {
    const apiKey = this.config.telemetry.owmApiKey;
    if (!apiKey) {
      throw new ExternalIntegrationError(
        'OPENWEATHERMAP_API_KEY is required for corridor weather checks',
      );
    }

    const url = new URL('https://api.openweathermap.org/data/2.5/weather');
    url.searchParams.set('lat', String(point.lat));
    url.searchParams.set('lon', String(point.lng));
    url.searchParams.set('units', 'metric');
    url.searchParams.set('appid', apiKey);

    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    } catch (error) {
      throw new ExternalIntegrationError('OpenWeather request failed', {
        provider: 'openweathermap',
        cause: error instanceof Error ? error.name : 'unknown',
      });
    }
    if (!response.ok) {
      throw new ExternalIntegrationError('OpenWeather returned an unsuccessful response', {
        provider: 'openweathermap',
        status: response.status,
      });
    }

    let data: OpenWeatherResponse;
    try {
      data = (await response.json()) as OpenWeatherResponse;
    } catch {
      throw new ExternalIntegrationError('OpenWeather returned invalid JSON', {
        provider: 'openweathermap',
      });
    }

    const ambientTempC = this.requireFiniteNumber(data.main?.temp, 'temperature');
    const windSpeedKph = this.requireFiniteNumber(data.wind?.speed, 'wind speed') * 3.6;
    const precipitationMmPerHr =
      this.optionalFiniteNumber(data.rain?.['1h']) + this.optionalFiniteNumber(data.snow?.['1h']);
    const conditionSummary = data.weather?.[0]?.description;

    return {
      label,
      point,
      ambientTempC,
      windSpeedKph,
      precipitationMmPerHr,
      segmentDelayMins: 0,
      segmentExcursionDeltaMins: 0,
      conditionSummary:
        typeof conditionSummary === 'string' && conditionSummary.trim()
          ? conditionSummary
          : 'Conditions unavailable',
    };
  }

  private requireFiniteNumber(value: unknown, field: string): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new ExternalIntegrationError('OpenWeather response is missing a numeric field', {
        provider: 'openweathermap',
        field,
      });
    }
    return value;
  }

  private optionalFiniteNumber(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
  }
}
