import { Firestore } from '@google-cloud/firestore';
import type { ExecutionLedgerEntry, ShipmentRecord, StreamEvent } from '@fleetpulse/shared';
import type { EventLogRepository } from './event-log.repository';
import { OptimisticLockConflictError } from '../errors/domain.exception';
import type { LedgerRepository } from './ledger.repository';
import type { ShipmentRepository } from './shipment.repository';
import { FirestoreProvider } from './firestore.provider';

/** Firestore-backed repositories. Mutations use native transactions for cross-instance concurrency safety. */
export class FirestoreShipmentRepository implements ShipmentRepository {
  private readonly collection = 'shipments';

  constructor(private readonly firestoreProvider: FirestoreProvider) {}

  async findById(shipmentId: string): Promise<ShipmentRecord | null> {
    const snapshot = await this.firestore().collection(this.collection).doc(shipmentId).get();
    return snapshot.exists ? (snapshot.data() as ShipmentRecord) : null;
  }

  async listAll(): Promise<ShipmentRecord[]> {
    const snapshot = await this.firestore().collection(this.collection).get();
    return snapshot.docs.map((document) => document.data() as ShipmentRecord);
  }

  async saveWithOptimisticLock(
    record: ShipmentRecord,
    expectedVersion: number,
  ): Promise<ShipmentRecord> {
    const firestore = this.firestore();
    const reference = firestore.collection(this.collection).doc(record.shipmentId);

    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(reference);
      const actualVersion = snapshot.exists ? (snapshot.get('version') as number) : 0;
      if (actualVersion !== expectedVersion) {
        throw new OptimisticLockConflictError(
          `Version conflict on shipment ${record.shipmentId}: expected ${expectedVersion}, found ${actualVersion}`,
          { shipmentId: record.shipmentId, expectedVersion, actualVersion },
        );
      }

      const saved: ShipmentRecord = {
        ...structuredClone(record),
        version: actualVersion + 1,
        updatedAtIso: new Date().toISOString(),
      };
      transaction.set(reference, saved);
      return saved;
    });
  }

  private firestore(): Firestore {
    const client = this.firestoreProvider.getClient();
    if (!client) {
      throw new Error('Firestore repository was selected while FIRESTORE_MODE=memory');
    }
    return client;
  }
}

export class FirestoreLedgerRepository implements LedgerRepository {
  private readonly collection = 'execution_ledger';

  constructor(private readonly firestoreProvider: FirestoreProvider) {}

  async findByIdempotencyKey(idempotencyKey: string): Promise<ExecutionLedgerEntry | null> {
    const snapshot = await this.firestore()
      .collection(this.collection)
      .doc(idempotencyKey)
      .get();
    return snapshot.exists ? (snapshot.data() as ExecutionLedgerEntry) : null;
  }

  async claimEntry(entry: ExecutionLedgerEntry): Promise<boolean> {
    const reference = this.firestore().collection(this.collection).doc(entry.idempotencyKey);
    return this.firestore().runTransaction(async (transaction) => {
      const existing = await transaction.get(reference);
      if (existing.exists) return false;
      transaction.create(reference, entry);
      return true;
    });
  }

  async upsertEntry(entry: ExecutionLedgerEntry): Promise<void> {
    await this.firestore()
      .collection(this.collection)
      .doc(entry.idempotencyKey)
      .set(entry);
  }

  async listByExecution(stateTransitionId: string): Promise<ExecutionLedgerEntry[]> {
    const snapshot = await this.firestore().collection(this.collection).where('stateTransitionId', '==', stateTransitionId).get();
    return snapshot.docs.map((document) => document.data() as ExecutionLedgerEntry)
      .sort((a, b) => a.createdAtIso.localeCompare(b.createdAtIso));
  }

  private firestore(): Firestore {
    const client = this.firestoreProvider.getClient();
    if (!client) {
      throw new Error('Firestore repository was selected while FIRESTORE_MODE=memory');
    }
    return client;
  }
}

/** Shipment events in `shipments/{id}/events/{eventId}`; single-field ordering needs no composite index. */
export class FirestoreEventLogRepository implements EventLogRepository {
  constructor(private readonly firestoreProvider: FirestoreProvider) {}

  async append(event: StreamEvent): Promise<void> {
    await this.events(event.shipmentId).doc(event.eventId).set(event);
  }

  async listForShipment(shipmentId: string, limit: number): Promise<StreamEvent[]> {
    const snapshot = await this.events(shipmentId).orderBy('timestampIso').limitToLast(limit).get();
    return snapshot.docs.map((document) => document.data() as StreamEvent);
  }

  private events(shipmentId: string) {
    const client = this.firestoreProvider.getClient();
    if (!client) throw new Error('Firestore repository was selected while FIRESTORE_MODE=memory');
    return client.collection('shipments').doc(shipmentId).collection('events');
  }
}
