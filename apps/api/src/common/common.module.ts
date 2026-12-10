import { Global, Module } from '@nestjs/common';
import { APP_CONFIG } from '../config/app.config';
import type { AppConfig } from '../config/app.config';
import {
  FirestoreLedgerRepository,
  FirestoreShipmentRepository,
} from './persistence/firestore.repositories';
import { StructuredLoggerService } from './logging/structured-logger.service';
import { ApiAuthGuard } from './guards/api-auth.guard';
import { WebhookSignatureGuard } from './guards/webhook-signature.guard';
import { FirestoreProvider } from './persistence/firestore.provider';
import { InMemoryLedgerRepository, InMemoryShipmentRepository } from './persistence/in-memory.repositories';
import { DemoSeedService } from './persistence/demo-seed.service';
import { LEDGER_REPOSITORY } from './persistence/ledger.repository';
import { SHIPMENT_REPOSITORY } from './persistence/shipment.repository';

@Global()
@Module({
  providers: [
    StructuredLoggerService,
    DemoSeedService,
    ApiAuthGuard,
    WebhookSignatureGuard,
    FirestoreProvider,
    InMemoryShipmentRepository,
    InMemoryLedgerRepository,
    {
      provide: SHIPMENT_REPOSITORY,
      inject: [APP_CONFIG, FirestoreProvider, InMemoryShipmentRepository],
      useFactory: (
        config: AppConfig,
        firestore: FirestoreProvider,
        memory: InMemoryShipmentRepository,
      ) => (config.firestore.mode === 'memory' ? memory : new FirestoreShipmentRepository(firestore)),
    },
    {
      provide: LEDGER_REPOSITORY,
      inject: [APP_CONFIG, FirestoreProvider, InMemoryLedgerRepository],
      useFactory: (
        config: AppConfig,
        firestore: FirestoreProvider,
        memory: InMemoryLedgerRepository,
      ) => (config.firestore.mode === 'memory' ? memory : new FirestoreLedgerRepository(firestore)),
    },
  ],
  exports: [
    StructuredLoggerService,
    ApiAuthGuard,
    WebhookSignatureGuard,
    FirestoreProvider,
    SHIPMENT_REPOSITORY,
    LEDGER_REPOSITORY,
  ],
})
export class CommonModule {}
