import { Module } from '@nestjs/common';
import { FsmModule } from '../fsm/fsm.module';
import { SagaModule } from '../saga/saga.module';
import { SolverModule } from '../solver/solver.module';
import { TelemetryModule } from '../telemetry/telemetry.module';
import { DispatchController } from './dispatch.controller';

@Module({
  imports: [FsmModule, TelemetryModule, SolverModule, SagaModule],
  controllers: [DispatchController],
})
export class DispatchModule {}
