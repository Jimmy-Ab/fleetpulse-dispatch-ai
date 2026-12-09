import { Controller, MessageEvent, Param, Sse } from '@nestjs/common';
import type { Observable } from 'rxjs';
import { StreamService } from './stream.service';

@Controller('shipments')
export class StreamController {
  constructor(private readonly streamService: StreamService) {}

  /**
   * GET /api/shipments/:id/stream
   * Streams live FSM transitions, telemetry scores, policy checks, and Saga steps via SSE.
   */
  @Sse(':id/stream')
  streamShipmentExecution(@Param('id') shipmentId: string): Observable<MessageEvent> {
    return this.streamService.subscribeToShipment(shipmentId);
  }
}
