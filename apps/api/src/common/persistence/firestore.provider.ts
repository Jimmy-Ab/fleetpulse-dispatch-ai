import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Firestore } from '@google-cloud/firestore';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { StructuredLoggerService } from '../logging/structured-logger.service';

@Injectable()
export class FirestoreProvider implements OnModuleDestroy {
  private client: Firestore | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly logger: StructuredLoggerService,
  ) {}

  getClient(): Firestore | null {
    if (this.config.firestore.mode === 'memory') {
      return null;
    }

    if (!this.client) {
      this.client = new Firestore({
        projectId: this.config.firestore.projectId,
        ignoreUndefinedProperties: true,
        ...(this.config.firestore.mode === 'emulator'
          ? { host: this.config.firestore.emulatorHost, ssl: false }
          : {}),
      });
      this.logger.log('Initialized Cloud Firestore client', {
        mode: this.config.firestore.mode,
        projectId: this.config.firestore.projectId,
      });
    }

    return this.client;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client) {
      await this.client.terminate();
      this.client = null;
    }
  }
}
