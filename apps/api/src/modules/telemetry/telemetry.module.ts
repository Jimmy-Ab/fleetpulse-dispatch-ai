import { Module } from '@nestjs/common';
import { IntegrationsModule } from '../../integrations/integrations.module';
import { StreamModule } from '../stream/stream.module';
import { TelemetryService } from './telemetry.service';

@Module({
  imports: [IntegrationsModule, StreamModule],
  providers: [TelemetryService],
  exports: [TelemetryService],
})
export class TelemetryModule {}
