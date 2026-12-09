import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import {
  InboundResponseWebhookSchema,
  type InboundResponseWebhookDto,
} from '@fleetpulse/shared';
import { NotImplementedFeatureError } from '../../common/errors/domain.exception';
import { WebhookSignatureGuard } from '../../common/guards/webhook-signature.guard';

@Controller('webhooks')
export class WebhooksController {
  /**
   * POST /api/webhooks/inbound-response
   * Receives closed-loop warehouse/client replies verified by signed action tokens.
   */
  @Post('inbound-response')
  @UseGuards(WebhookSignatureGuard)
  handleInboundResponse(@Body() body: InboundResponseWebhookDto): Promise<void> {
    InboundResponseWebhookSchema.parse(body);
    return Promise.reject(
      new NotImplementedFeatureError('Inbound webhook constraint re-planner is scheduled for Phase 3'),
    );
  }
}
