import { useEffect, useState } from 'react';
import type { StreamEvent } from '@fleetpulse/shared';
import { subscribeToShipmentStream } from '../services/sse-client';

export type StreamStatus = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'offline';

const MAX_BUFFERED_EVENTS = 200;

export function useShipmentStream(shipmentId: string | null): {
  events: StreamEvent[];
  status: StreamStatus;
} {
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [status, setStatus] = useState<StreamStatus>('idle');

  useEffect(() => {
    setEvents([]);
    if (!shipmentId) {
      setStatus('idle');
      return;
    }
    setStatus('connecting');

    const unsubscribe = subscribeToShipmentStream(shipmentId, {
      onOpen: () => setStatus('live'),
      onEvent: (event) => {
        setStatus('live');
        if (event.type === 'HEARTBEAT') return;
        setEvents((prev) => [...prev, event].slice(-MAX_BUFFERED_EVENTS));
      },
      onError: (closed) => setStatus(closed ? 'offline' : 'reconnecting'),
    });

    return () => {
      unsubscribe();
    };
  }, [shipmentId]);

  return { events, status };
}
