import { Controller, MessageEvent, Param, Sse, UseGuards } from '@nestjs/common';
import { ANY_SIGNED_IN, ApiAuthGuard, Roles } from '../../common/guards/api-auth.guard';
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
  @UseGuards(ApiAuthGuard)
  @Roles(...ANY_SIGNED_IN)
  streamShipmentExecution(@Param('id') shipmentId: string): Observable<MessageEvent> {
    return this.streamService.subscribeToShipment(shipmentId);
  }
}
