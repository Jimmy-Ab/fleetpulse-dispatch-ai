import { Global, Module } from '@nestjs/common';
import { APP_CONFIG } from '../config/app.config';
import type { AppConfig } from '../config/app.config';
import {
  FirestoreEventLogRepository,
  FirestoreLedgerRepository,
  FirestoreShipmentRepository,
} from './persistence/firestore.repositories';
import { StructuredLoggerService } from './logging/structured-logger.service';
import { ApiAuthGuard } from './guards/api-auth.guard';
import { SessionService } from './auth/session.service';
import { EVENT_LOG_REPOSITORY, InMemoryEventLogRepository } from './persistence/event-log.repository';
import { WebhookSignatureGuard } from './guards/webhook-signature.guard';
import { FirestoreProvider } from './persistence/firestore.provider';
import { InMemoryLedgerRepository, InMemoryShipmentRepository } from './persistence/in-memory.repositories';
import { DemoSeedService } from './persistence/demo-seed.service';
import { LEDGER_REPOSITORY } from './persistence/ledger.repository';
import { SHIPMENT_REPOSITORY } from './persistence/shipment.repository';
import { InMemoryResourceCatalog } from './persistence/in-memory-resource-catalog';

@Global()
@Module({
  providers: [
    StructuredLoggerService,
    DemoSeedService,
    SessionService,
    ApiAuthGuard,
    WebhookSignatureGuard,
    FirestoreProvider,
    InMemoryShipmentRepository,
    InMemoryLedgerRepository,
    InMemoryEventLogRepository,
    InMemoryResourceCatalog,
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
    {
      provide: EVENT_LOG_REPOSITORY,
      inject: [APP_CONFIG, FirestoreProvider, InMemoryEventLogRepository],
      useFactory: (
        config: AppConfig,
        firestore: FirestoreProvider,
        memory: InMemoryEventLogRepository,
      ) => (config.firestore.mode === 'memory' ? memory : new FirestoreEventLogRepository(firestore)),
    },
  ],
  exports: [
    StructuredLoggerService,
    SessionService,
    ApiAuthGuard,
    WebhookSignatureGuard,
    FirestoreProvider,
    InMemoryResourceCatalog,
    SHIPMENT_REPOSITORY,
    LEDGER_REPOSITORY,
    EVENT_LOG_REPOSITORY,
  ],
})
export class CommonModule {}
