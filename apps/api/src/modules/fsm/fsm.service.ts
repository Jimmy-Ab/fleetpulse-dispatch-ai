import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  canTransitionWorkflowState,
  type ShipmentRecord,
  type WorkflowState,
} from '@fleetpulse/shared';
import { randomUUID } from 'node:crypto';
import { InvalidStateTransitionError, OptimisticLockConflictError } from '../../common/errors/domain.exception';

/** A concurrent write aborts the transaction; the transition is retried against fresh data. */
const MAX_LOCK_ATTEMPTS = 3;
import {
  SHIPMENT_REPOSITORY,
  type ShipmentRepository,
} from '../../common/persistence/shipment.repository';
import { StreamService } from '../stream/stream.service';

/**
 * Deterministic Finite State Machine (FSM) guard & state transition service.
 */
@Injectable()
export class FsmService {
  constructor(
    @Inject(SHIPMENT_REPOSITORY) private readonly shipmentRepo: ShipmentRepository,
    private readonly streamService: StreamService,
  ) {}

  assertValidTransition(from: WorkflowState, to: WorkflowState): void {
    if (!canTransitionWorkflowState(from, to)) {
      throw new InvalidStateTransitionError(
        `Illegal workflow transition from ${from} to ${to}`,
        { fromState: from, toState: to },
      );
    }
  }

  async transitionState(
    shipmentId: string,
    targetState: WorkflowState,
    reason: string,
    mutate?: (current: ShipmentRecord) => Partial<ShipmentRecord>,
  ): Promise<ShipmentRecord> {
    for (let attempt = 1; ; attempt += 1) {
      const existing = await this.shipmentRepo.findById(shipmentId);
      if (!existing) {
        throw new NotFoundException(`Shipment ${shipmentId} not found`);
      }

      // Re-validated on every attempt so a retry never applies a transition the fresh state forbids.
      this.assertValidTransition(existing.workflowState, targetState);

      const updated: ShipmentRecord = {
        ...existing,
        ...(mutate ? mutate(existing) : {}),
        workflowState: targetState,
      };

      let saved: ShipmentRecord;
      try {
        saved = await this.shipmentRepo.saveWithOptimisticLock(updated, existing.version);
      } catch (error) {
        if (error instanceof OptimisticLockConflictError && attempt < MAX_LOCK_ATTEMPTS) continue;
        throw error;
      }

      this.streamService.emit({
        eventId: randomUUID(),
        shipmentId,
        type: 'FSM_TRANSITION',
        timestampIso: saved.updatedAtIso,
        payload: {
          fromState: existing.workflowState,
          toState: targetState,
          reason,
        },
      });

      return saved;
    }
  }
}
