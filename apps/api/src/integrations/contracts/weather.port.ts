import type { GeoPoint, WaypointWeatherSample } from '@fleetpulse/shared';

export interface WeatherPort {
  sampleWaypointWeather(point: GeoPoint, label: string): Promise<WaypointWeatherSample>;
}
