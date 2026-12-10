import { Module } from '@nestjs/common';
import { GeminiPlannerAdapter } from './adapters/gemini-planner.adapter';
import { MessagingAdapter } from './adapters/messaging.adapter';
import { FirestoreRelayAssignmentAdapter } from './adapters/firestore-relay-assignment.adapter';
import { FirestoreResourceCatalogAdapter } from './adapters/firestore-resource-catalog.adapter';
import { GoogleCalendarAdapter } from './adapters/google-calendar.adapter';
import { OpenRouteServiceAdapter } from './adapters/openrouteservice.adapter';
import { OpenWeatherAdapter } from './adapters/openweather.adapter';
import {
  BAY_CAPACITY_PORT,
  CALENDAR_PORT,
  MITIGATION_PLANNER_PORT,
  LLM_PLANNER_PORT,
  INBOUND_CONSTRAINT_PARSER_PORT,
  RESOURCE_DISCOVERY_PORT,
  MESSAGING_PORT,
  RELAY_ASSIGNMENT_PORT,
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
    MessagingAdapter,
    FirestoreRelayAssignmentAdapter,
    { provide: BAY_CAPACITY_PORT, useExisting: GoogleCalendarAdapter },
    { provide: CALENDAR_PORT, useExisting: GoogleCalendarAdapter },
    { provide: MITIGATION_PLANNER_PORT, useExisting: GeminiPlannerAdapter },
    { provide: LLM_PLANNER_PORT, useExisting: GeminiPlannerAdapter },
    { provide: INBOUND_CONSTRAINT_PARSER_PORT, useExisting: GeminiPlannerAdapter },
    { provide: RESOURCE_DISCOVERY_PORT, useExisting: FirestoreResourceCatalogAdapter },
    { provide: ROUTING_PORT, useExisting: OpenRouteServiceAdapter },
    { provide: WEATHER_PORT, useExisting: OpenWeatherAdapter },
    { provide: MESSAGING_PORT, useExisting: MessagingAdapter },
    { provide: RELAY_ASSIGNMENT_PORT, useExisting: FirestoreRelayAssignmentAdapter },
  ],
  exports: [INBOUND_CONSTRAINT_PARSER_PORT, LLM_PLANNER_PORT, CALENDAR_PORT, BAY_CAPACITY_PORT, MITIGATION_PLANNER_PORT, RESOURCE_DISCOVERY_PORT, ROUTING_PORT, WEATHER_PORT, MESSAGING_PORT, RELAY_ASSIGNMENT_PORT],
})
export class IntegrationsModule {}
