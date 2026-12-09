import { Module } from '@nestjs/common';
import { GeminiPlannerAdapter } from './adapters/gemini-planner.adapter';
import { FirestoreResourceCatalogAdapter } from './adapters/firestore-resource-catalog.adapter';
import { GoogleCalendarAdapter } from './adapters/google-calendar.adapter';
import { OpenRouteServiceAdapter } from './adapters/openrouteservice.adapter';
import { OpenWeatherAdapter } from './adapters/openweather.adapter';
import {
  BAY_CAPACITY_PORT,
  MITIGATION_PLANNER_PORT,
  RESOURCE_DISCOVERY_PORT,
  ROUTING_PORT,
  WEATHER_PORT,
} from './integration-tokens';

@Module({
  providers: [
    GeminiPlannerAdapter,
    FirestoreResourceCatalogAdapter,
    GoogleCalendarAdapter,
    OpenRouteServiceAdapter,
    OpenWeatherAdapter,
    { provide: BAY_CAPACITY_PORT, useExisting: GoogleCalendarAdapter },
    { provide: MITIGATION_PLANNER_PORT, useExisting: GeminiPlannerAdapter },
    { provide: RESOURCE_DISCOVERY_PORT, useExisting: FirestoreResourceCatalogAdapter },
    { provide: ROUTING_PORT, useExisting: OpenRouteServiceAdapter },
    { provide: WEATHER_PORT, useExisting: OpenWeatherAdapter },
  ],
  exports: [BAY_CAPACITY_PORT, MITIGATION_PLANNER_PORT, RESOURCE_DISCOVERY_PORT, ROUTING_PORT, WEATHER_PORT],
})
export class IntegrationsModule {}
