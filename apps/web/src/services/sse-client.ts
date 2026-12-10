import type { StreamEvent, StreamEventType } from '@fleetpulse/shared';
import { getWebEnvConfig } from '../config/env';
import { getSession, setSession } from './session';

// A Record keyed by every StreamEventType fails to compile when a new event type is not handled.
const KNOWN: Record<StreamEventType, true> = {
  HEARTBEAT: true,
  FSM_TRANSITION: true,
  VEHICLE_POSITION_UPDATED: true,
  TELEMETRY_SCORED: true,
  PLANNER_OPTIONS_DRAFTED: true,
  POLICY_VERIFIER_RESULT: true,
  SAGA_STEP_UPDATE: true,
  INBOUND_WEBHOOK_REPLAN: true,
  PLANNER_TOOL_CALL: true,
  AUTOPILOT_DECISION: true,
  DECISION_RECORDED: true,
  ERROR: true,
};
const RETRY_MS = 3_000;

export interface StreamSubscriptionHandlers {
  onEvent: (event: StreamEvent) => void;
  onOpen?: () => void;
  /** `closed` is true when the stream will not retry (signed out); otherwise it reconnects. */
  onError?: (closed: boolean) => void;
}

/** Splits an SSE byte stream into frames and returns the `data` of each complete one. */
export function parseSseFrames(buffer: string): { frames: string[]; rest: string } {
  const parts = buffer.replace(/\r\n/g, '\n').split('\n\n');
  const rest = parts.pop() ?? '';
  const frames = parts
    .map((frame) => frame.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /, '')).join('\n'))
    .filter((data) => data !== '');
  return { frames, rest };
}

/**
 * Opens the shipment stream with fetch so the session token travels in the Authorization header
 * (EventSource cannot send headers). Reconnects after drops until unsubscribed.
 */
export function subscribeToShipmentStream(shipmentId: string, handlers: StreamSubscriptionHandlers): () => void {
  const { apiBaseUrl } = getWebEnvConfig();
  const url = `${apiBaseUrl}/api/shipments/${encodeURIComponent(shipmentId)}/stream`;
  const controller = new AbortController();
  let retryTimer: number | undefined;

  const connect = async (): Promise<void> => {
    const token = getSession()?.token;
    if (!token) {
      handlers.onError?.(true);
      return;
    }
    try {
      const response = await fetch(url, {
        headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
      if (response.status === 401) {
        setSession(null);
        handlers.onError?.(true);
        return;
      }
      if (!response.ok || !response.body) throw new Error(`Stream returned ${response.status}`);
      handlers.onOpen?.();
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const parsed = parseSseFrames(buffer + value);
        buffer = parsed.rest;
        for (const data of parsed.frames) {
          try {
            const event = JSON.parse(data) as StreamEvent;
            if (KNOWN[event.type]) handlers.onEvent(event);
          } catch {
            // Ignore a malformed frame so one bad event cannot stop the feed.
          }
        }
      }
    } catch {
      if (controller.signal.aborted) return;
    }
    if (controller.signal.aborted) return;
    handlers.onError?.(false);
    retryTimer = window.setTimeout(() => void connect(), RETRY_MS);
  };

  void connect();
  return () => {
    controller.abort();
    window.clearTimeout(retryTimer);
  };
}
