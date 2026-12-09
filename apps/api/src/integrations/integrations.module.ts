import { Module } from '@nestjs/common';
import { OpenRouteServiceAdapter } from './adapters/openrouteservice.adapter';
import { OpenWeatherAdapter } from './adapters/openweather.adapter';
import { ROUTING_PORT, WEATHER_PORT } from './integration-tokens';

/**
 * IntegrationsModule binds external service ports (OpenRouteService, OpenWeatherMap,
 * Google Calendar, Gmail/SendGrid, and Gemini 2.5 Flash) to concrete adapters.
 * Concrete adapters will be wired here during Phases 1-3.
 */
@Module({
  providers: [
    OpenRouteServiceAdapter,
    OpenWeatherAdapter,
    { provide: ROUTING_PORT, useExisting: OpenRouteServiceAdapter },
    { provide: WEATHER_PORT, useExisting: OpenWeatherAdapter },
  ],
  exports: [ROUTING_PORT, WEATHER_PORT],
})
export class IntegrationsModule {}
