import { Controller, Get, Inject } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app.config';

@Controller('health')
export class HealthController {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  @Get()
  getHealth(): {
    status: 'ok';
    service: string;
    version: string;
    firestoreMode: string;
    timestampIso: string;
  } {
    return {
      status: 'ok',
      service: 'fleetpulse-dispatch-ai',
      version: '2.0.0',
      firestoreMode: this.config.firestore.mode,
      timestampIso: new Date().toISOString(),
    };
  }
}
