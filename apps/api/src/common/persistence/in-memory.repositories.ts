import { Injectable } from '@nestjs/common';
import type { ExecutionLedgerEntry, ShipmentRecord } from '@fleetpulse/shared';
import { OptimisticLockConflictError } from '../errors/domain.exception';
import type { ShipmentRepository } from './shipment.repository';
import type { LedgerRepository } from './ledger.repository';

/**
 * In-memory transactional store used when FIRESTORE_MODE=memory
 * (local development and deterministic 12-scenario evaluation runs).
 */
@Injectable()
export class InMemoryShipmentRepository implements ShipmentRepository {
  private readonly store = new Map<string, ShipmentRecord>();

  findById(shipmentId: string): Promise<ShipmentRecord | null> {
    const existing = this.store.get(shipmentId);
    return Promise.resolve(existing ? structuredClone(existing) : null);
  }

  listAll(): Promise<ShipmentRecord[]> {
    return Promise.resolve(
      Array.from(this.store.values()).map((record) => structuredClone(record)),
    );
  }

  saveWithOptimisticLock(
    record: ShipmentRecord,
    expectedVersion: number,
  ): Promise<ShipmentRecord> {
    const current = this.store.get(record.shipmentId);
    const actualVersion = current?.version ?? 0;
    if (actualVersion !== expectedVersion) {
      return Promise.reject(
        new OptimisticLockConflictError(
          `Version conflict on shipment ${record.shipmentId}: expected ${expectedVersion}, found ${actualVersion}`,
          { shipmentId: record.shipmentId, expectedVersion, actualVersion },
        ),
      );
    }

    const nextRecord: ShipmentRecord = {
      ...structuredClone(record),
      version: actualVersion + 1,
      updatedAtIso: new Date().toISOString(),
    };
    this.store.set(record.shipmentId, nextRecord);
    return Promise.resolve(structuredClone(nextRecord));
  }
}

@Injectable()
export class InMemoryLedgerRepository implements LedgerRepository {
  private readonly ledger = new Map<string, ExecutionLedgerEntry>();

  findByIdempotencyKey(idempotencyKey: string): Promise<ExecutionLedgerEntry | null> {
    const entry = this.ledger.get(idempotencyKey);
    return Promise.resolve(entry ? structuredClone(entry) : null);
  }

  claimEntry(entry: ExecutionLedgerEntry): Promise<boolean> {
    if (this.ledger.has(entry.idempotencyKey)) return Promise.resolve(false);
    this.ledger.set(entry.idempotencyKey, structuredClone(entry));
    return Promise.resolve(true);
  }

  upsertEntry(entry: ExecutionLedgerEntry): Promise<void> {
    this.ledger.set(entry.idempotencyKey, structuredClone(entry));
    return Promise.resolve();
  }

  listByExecution(stateTransitionId: string): Promise<ExecutionLedgerEntry[]> {
    // Map iteration keeps claim order.
    return Promise.resolve([...this.ledger.values()].filter((entry) => entry.stateTransitionId === stateTransitionId).map((entry) => structuredClone(entry)));
  }
}
