import { Inject, Injectable, MessageEvent, NotFoundException, Optional } from '@nestjs/common';
import type { StreamEvent } from '@fleetpulse/shared';
import { Observable, Subject, filter, map, merge, interval } from 'rxjs';
import { StructuredLoggerService } from '../../common/logging/structured-logger.service';
import { EVENT_LOG_REPOSITORY, type EventLogRepository } from '../../common/persistence/event-log.repository';

@Injectable()
export class StreamService {
  private readonly events$ = new Subject<StreamEvent>();

  constructor(
    private readonly logger: StructuredLoggerService,
    @Optional() @Inject(EVENT_LOG_REPOSITORY) private readonly eventLog?: EventLogRepository,
  ) {}

  emit(event: StreamEvent): void {
    this.logger.debug('Emitting SSE trace event', {
      shipmentId: event.shipmentId,
      type: event.type,
      eventId: event.eventId,
    });
    this.events$.next(event);
    // History is best effort: a failed write must never block the workflow that emitted the event.
    this.eventLog?.append(event).catch((error: unknown) => {
      this.logger.warn('Could not store shipment event for history', {
        shipmentId: event.shipmentId, type: event.type, error: error instanceof Error ? error.message : 'unknown',
      });
    });
  }

  subscribeToShipment(shipmentId: string): Observable<MessageEvent> {
    if (!shipmentId.trim()) {
      throw new NotFoundException('shipmentId is required');
    }

    const shipmentEvents$ = this.events$.pipe(
      filter((event) => event.shipmentId === shipmentId),
      map((event): MessageEvent => ({
        id: event.eventId,
        type: event.type,
        data: event,
      })),
    );

    const heartbeat$ = interval(25_000).pipe(
      map(
        (): MessageEvent => ({
          type: 'HEARTBEAT',
          data: {
            eventId: `hb-${Date.now()}`,
            shipmentId,
            type: 'HEARTBEAT',
            timestampIso: new Date().toISOString(),
            payload: { status: 'connected' },
          },
        }),
      ),
    );

    return merge(shipmentEvents$, heartbeat$);
  }
}
