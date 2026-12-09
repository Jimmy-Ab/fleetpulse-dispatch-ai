import { Module } from '@nestjs/common';
import { IntegrationsModule } from '../../integrations/integrations.module';
import { StreamModule } from '../stream/stream.module';
import { PolicyVerifierService } from './policy-verifier.service';
import { SolverService } from './solver.service';

@Module({
  imports: [IntegrationsModule, StreamModule],
  providers: [SolverService, PolicyVerifierService],
  exports: [SolverService, PolicyVerifierService],
})
export class SolverModule {}
