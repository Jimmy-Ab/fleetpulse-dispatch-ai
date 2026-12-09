import { Module } from '@nestjs/common';
import { FsmModule } from '../fsm/fsm.module';
import { SolverModule } from '../solver/solver.module';
import { StreamModule } from '../stream/stream.module';
import { WebhooksController } from './webhooks.controller';

@Module({
  imports: [FsmModule, SolverModule, StreamModule],
  controllers: [WebhooksController],
})
export class WebhooksModule {}
