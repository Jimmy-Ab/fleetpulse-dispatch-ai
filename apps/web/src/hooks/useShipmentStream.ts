import { useEffect, useState } from 'react';
import type { StreamEvent } from '@fleetpulse/shared';
import { subscribeToShipmentStream } from '../services/sse-client';

export function useShipmentStream(shipmentId: string | null): {
  events: StreamEvent[];
  isConnected: boolean;
} {
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [isConnected, setIsConnected] = useState(false);

  useEffect(() => {
    if (!shipmentId) {
      setIsConnected(false);
      return;
    }

    setEvents([]);
    setIsConnected(true);

    const unsubscribe = subscribeToShipmentStream(shipmentId, {
      onEvent: (event) => {
        setEvents((prev) => [...prev, event]);
      },
      onError: () => {
        setIsConnected(false);
      },
    });

    return () => {
      unsubscribe();
      setIsConnected(false);
    };
  }, [shipmentId]);

  return { events, isConnected };
}
