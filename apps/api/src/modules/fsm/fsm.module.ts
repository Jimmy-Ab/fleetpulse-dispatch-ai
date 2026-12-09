import { Module } from '@nestjs/common';
import { StreamModule } from '../stream/stream.module';
import { FsmService } from './fsm.service';

@Module({
  imports: [StreamModule],
  providers: [FsmService],
  exports: [FsmService],
})
export class FsmModule {}
