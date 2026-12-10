import { Module } from '@nestjs/common';
import { FsmModule } from '../fsm/fsm.module';
import { SagaModule } from '../saga/saga.module';
import { SolverModule } from '../solver/solver.module';
import { StreamModule } from '../stream/stream.module';
import { TelemetryModule } from '../telemetry/telemetry.module';
import { DispatchController } from './dispatch.controller';
import { MitigationWorkflowService } from './mitigation-workflow.service';
import { MonitoringController } from './monitoring.controller';
import { MonitoringService } from './monitoring.service';

@Module({
  imports: [FsmModule, TelemetryModule, SolverModule, SagaModule, StreamModule],
  controllers: [DispatchController, MonitoringController],
  providers: [MitigationWorkflowService, MonitoringService],
  exports: [MitigationWorkflowService],
})
export class DispatchModule {}
