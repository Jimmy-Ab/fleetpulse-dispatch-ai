import { Injectable } from '@nestjs/common';
import type { StreamEvent } from '@fleetpulse/shared';

export const EVENT_LOG_REPOSITORY = Symbol('EVENT_LOG_REPOSITORY');

/** Durable copy of shipment SSE events for the history page. */
export interface EventLogRepository {
  append(event: StreamEvent): Promise<void>;
  /** Oldest first, at most the newest `limit` events. */
  listForShipment(shipmentId: string, limit: number): Promise<StreamEvent[]>;
}

const MAX_EVENTS_PER_SHIPMENT = 500;

@Injectable()
export class InMemoryEventLogRepository implements EventLogRepository {
  private readonly events = new Map<string, StreamEvent[]>();

  append(event: StreamEvent): Promise<void> {
    const list = this.events.get(event.shipmentId) ?? [];
    list.push(structuredClone(event));
    if (list.length > MAX_EVENTS_PER_SHIPMENT) list.splice(0, list.length - MAX_EVENTS_PER_SHIPMENT);
    this.events.set(event.shipmentId, list);
    return Promise.resolve();
  }

  listForShipment(shipmentId: string, limit: number): Promise<StreamEvent[]> {
    return Promise.resolve(structuredClone((this.events.get(shipmentId) ?? []).slice(-limit)));
  }
}
