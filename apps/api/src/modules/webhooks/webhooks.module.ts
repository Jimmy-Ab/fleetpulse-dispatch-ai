import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { IntegrationsModule } from '../../integrations/integrations.module';
import { DispatchModule } from '../dispatch/dispatch.module';
import { FsmModule } from '../fsm/fsm.module';
import { StreamModule } from '../stream/stream.module';
import { TelemetryModule } from '../telemetry/telemetry.module';
import { InboundParseMiddleware } from './inbound-parse.middleware';
import { WebhooksController } from './webhooks.controller';

@Module({
  imports: [IntegrationsModule, FsmModule, DispatchModule, StreamModule, TelemetryModule],
  controllers: [WebhooksController],
})
export class WebhooksModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(InboundParseMiddleware).forRoutes({ path: 'webhooks/inbound-response', method: RequestMethod.POST });
  }
}
