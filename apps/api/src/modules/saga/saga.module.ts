import { Module } from '@nestjs/common';
import { IntegrationsModule } from '../../integrations/integrations.module';
import { FsmModule } from '../fsm/fsm.module';
import { StreamModule } from '../stream/stream.module';
import { SagaService } from './saga.service';

@Module({
  imports: [IntegrationsModule, StreamModule, FsmModule],
  providers: [SagaService],
  exports: [SagaService],
})
export class SagaModule {}
