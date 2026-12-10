import type { StreamEvent, StreamEventType } from '@fleetpulse/shared';
import { getWebEnvConfig } from '../config/env';

const STREAM_EVENT_TYPES: readonly StreamEventType[] = [
  'HEARTBEAT',
  'FSM_TRANSITION',
  'VEHICLE_POSITION_UPDATED',
  'TELEMETRY_SCORED',
  'PLANNER_OPTIONS_DRAFTED',
  'POLICY_VERIFIER_RESULT',
  'SAGA_STEP_UPDATE',
  'INBOUND_WEBHOOK_REPLAN',
  'ERROR',
];

export interface StreamSubscriptionHandlers {
  onEvent: (event: StreamEvent) => void;
  onError?: (error: Event) => void;
}

/**
 * Opens an authenticated/typed Server-Sent Events stream for a shipment's live execution trace.
 */
export function subscribeToShipmentStream(
  shipmentId: string,
  handlers: StreamSubscriptionHandlers,
): () => void {
  const { apiBaseUrl } = getWebEnvConfig();
  const url = `${apiBaseUrl}/api/shipments/${encodeURIComponent(shipmentId)}/stream`;
  const source = new EventSource(url);

  for (const eventType of STREAM_EVENT_TYPES) {
    source.addEventListener(eventType, (rawEvent) => {
      if (rawEvent instanceof MessageEvent && typeof rawEvent.data === 'string') {
        const parsed = JSON.parse(rawEvent.data) as StreamEvent;
        handlers.onEvent(parsed);
      }
    });
  }

  if (handlers.onError) {
    source.onerror = handlers.onError;
  }

  return () => {
    source.close();
  };
}
