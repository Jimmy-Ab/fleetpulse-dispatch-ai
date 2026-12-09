import type { ShipmentRecord } from '@fleetpulse/shared';

export const SHIPMENT_REPOSITORY = Symbol('SHIPMENT_REPOSITORY');

export interface ShipmentRepository {
  findById(shipmentId: string): Promise<ShipmentRecord | null>;
  listAll(): Promise<ShipmentRecord[]>;
  saveWithOptimisticLock(record: ShipmentRecord, expectedVersion: number): Promise<ShipmentRecord>;
}
