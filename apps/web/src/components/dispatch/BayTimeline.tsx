import { useEffect, useState } from 'react';
import type { BayScheduleResponseDto, ShipmentRecord } from '@fleetpulse/shared';
import { dispatchApiClient } from '../../services/api-client';
import { describeError, formatTime } from '../../lib/format';

interface BayTimelineProps {
  shipment: ShipmentRecord | null;
  /** Changes whenever the shipment's plan may have changed bookings, so a loaded timeline refreshes. */
  version?: number;
}

/** Spec 5: multi-bay timeline per remaining hub, loaded on request because each load reads the bay calendars. */
export function BayTimeline({ shipment, version }: BayTimelineProps): JSX.Element {
  const [schedule, setSchedule] = useState<BayScheduleResponseDto | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const shipmentId = shipment?.shipmentId;

  const load = async (id: string): Promise<void> => {
    setLoading(true);
    try {
      setSchedule(await dispatchApiClient.getBaySchedule(id));
      setError('');
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { setSchedule(null); setError(''); }, [shipmentId]);
  useEffect(() => {
    if (schedule && shipmentId === schedule.shipmentId) void load(shipmentId);
    // Reload only when the shipment version moves; `schedule` is read, not tracked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  return (
    <section className="tools surface" aria-labelledby="timeline-title">
      <div className="section-head">
        <h2 id="timeline-title">Bay timeline</h2>
        <button type="button" className="btn btn-ghost" disabled={!shipmentId || loading} onClick={() => shipmentId && void load(shipmentId)}>
          {loading ? 'Loading…' : schedule ? 'Reload' : 'Load bay schedule'}
        </button>
      </div>
      {error && <p className="hint tone-critical">Bay schedule could not be loaded. {error}</p>}
      {!schedule && !error && (
        <p className="muted-copy">Shows which dock bays are free or booked at this shipment's next hubs. It reads the live bay calendars, so it loads only when you ask.</p>
      )}
      {schedule?.hubs.length === 0 && <p className="muted-copy">No pending stops remain on this route.</p>}
      {schedule?.hubs.map((hub) => {
        const start = Date.parse(hub.windowStartIso);
        const span = Math.max(1, Date.parse(hub.windowEndIso) - start);
        const pct = (iso: string) => Math.min(100, Math.max(0, ((Date.parse(iso) - start) / span) * 100));
        return (
          <div key={hub.hubId} className="timeline-hub">
            <h3>{hub.hubName}</h3>
            {hub.bays.map((bay) => (
              <div key={bay.bayId} className="timeline-row">
                <span title={bay.bayId}>{bay.bayId}{bay.isReeferEquipped ? ', reefer' : ''}</span>
                <div className="timeline-lane" role="list" aria-label={`${bay.bayId} bookings`}>
                  {bay.bookings.map((booking) => {
                    const mine = booking.shipmentId === schedule.shipmentId;
                    const owner = mine ? 'This shipment' : booking.source === 'FLEETPULSE' ? `FleetPulse ${booking.shipmentId ?? ''}`.trim() : 'Other booking';
                    const label = `${owner}, ${formatTime(booking.startIso)} to ${formatTime(booking.endIso)}`;
                    return (
                      <span
                        key={`${booking.startIso}-${booking.endIso}-${booking.shipmentId ?? ''}`}
                        role="listitem"
                        aria-label={label}
                        title={label}
                        className={`timeline-block ${mine ? 'is-mine' : booking.source === 'FLEETPULSE' ? 'is-fleetpulse' : ''}`}
                        style={{ left: `${pct(booking.startIso)}%`, width: `${pct(booking.endIso) - pct(booking.startIso)}%` }}
                      />
                    );
                  })}
                  <span className="timeline-now" style={{ left: `${pct(new Date().toISOString())}%` }} aria-hidden="true" />
                </div>
              </div>
            ))}
            <div className="timeline-axis" aria-hidden="true">
              <span>{formatTime(hub.windowStartIso)}</span>
              <span>{formatTime(hub.windowEndIso)}</span>
            </div>
          </div>
        );
      })}
      {schedule && schedule.hubs.length > 0 && (
        <p className="timeline-legend">
          <span><i style={{ background: 'var(--mint)' }} />This shipment</span>
          <span><i style={{ background: 'color-mix(in srgb, var(--glacier) 55%, var(--ink-3))' }} />Other FleetPulse shipments</span>
          <span><i style={{ background: 'var(--frost-3)' }} />Other bookings</span>
          <span><i style={{ background: 'var(--saffron)', width: 3 }} />Now</span>
        </p>
      )}
    </section>
  );
}
