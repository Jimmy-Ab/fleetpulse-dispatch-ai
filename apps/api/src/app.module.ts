import { Module } from '@nestjs/common';
import { CommonModule } from './common/common.module';
import { AppConfigModule } from './config/config.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './modules/auth/auth.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { DispatchModule } from './modules/dispatch/dispatch.module';
import { FsmModule } from './modules/fsm/fsm.module';
import { SagaModule } from './modules/saga/saga.module';
import { SolverModule } from './modules/solver/solver.module';
import { StreamModule } from './modules/stream/stream.module';
import { TelemetryModule } from './modules/telemetry/telemetry.module';
import { WebhooksModule } from './modules/webhooks/webhooks.module';

@Module({
  imports: [
    AppConfigModule,
    CommonModule,
    IntegrationsModule,
    HealthModule,
    AuthModule,
    StreamModule,
    FsmModule,
    TelemetryModule,
    SolverModule,
    SagaModule,
    DispatchModule,
    WebhooksModule,
  ],
})
export class AppModule {}
