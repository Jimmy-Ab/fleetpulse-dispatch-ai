import { Module } from '@nestjs/common';
import { IntegrationsModule } from '../../integrations/integrations.module';
import { FsmModule } from '../fsm/fsm.module';
import { SolverModule } from '../solver/solver.module';
import { TelemetryModule } from '../telemetry/telemetry.module';
import { StreamModule } from '../stream/stream.module';
import { WebhooksController } from './webhooks.controller';

@Module({
  imports: [IntegrationsModule, FsmModule, SolverModule, StreamModule, TelemetryModule],
  controllers: [WebhooksController],
})
export class WebhooksModule {}
