import type { StreamEvent } from '@fleetpulse/shared';
import type { StreamStatus } from '../../hooks/useShipmentStream';
import { formatClock } from '../../lib/format';
import { describe, formatMs } from '../../lib/event-copy';

interface LiveTraceProps {
  events: StreamEvent[];
  status: StreamStatus;
}

const VISIBLE_EVENTS = 40;

export function LiveTrace({ events, status }: LiveTraceProps): JSX.Element {
  const visible = events.slice(-VISIBLE_EVENTS).reverse();
  return (
    <section className="trace surface" aria-labelledby="trace-title">
      <div className="section-head">
        <h2 id="trace-title">Activity</h2>
        <span>{events.length === 0 ? 'Waiting for activity' : `${events.length} ${events.length === 1 ? 'event' : 'events'}`}</span>
      </div>
      {status === 'offline' && <p className="hint tone-critical">The live feed stopped. Sign in again to reconnect.</p>}
      {status === 'reconnecting' && <p className="hint">Connection dropped. Reconnecting automatically.</p>}
      {visible.length === 0 ? (
        <p className="muted-copy">Everything FleetPulse does for this shipment appears here as it happens: risk checks, AI suggestions, safety checks, bookings and messages.</p>
      ) : (
        <ol className="trace-list" aria-live="polite" aria-relevant="additions">
          {visible.map((event) => {
            const entry = describe(event);
            return (
              <li key={event.eventId} className={`trace-entry tone-${entry.tone}`}>
                <time dateTime={event.timestampIso}>{formatClock(event.timestampIso)}</time>
                <div>
                  <strong>
                    {entry.title}
                    {event.durationMs !== undefined && <em className="trace-ms">{formatMs(event.durationMs)}</em>}
                  </strong>
                  {entry.detail && <span>{entry.detail}</span>}
                  {entry.payload && (
                    <details className="trace-payload">
                      <summary>Details</summary>
                      <pre>{JSON.stringify(entry.payload, null, 2)}</pre>
                    </details>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
