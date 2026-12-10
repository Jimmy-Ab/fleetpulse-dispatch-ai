import { Injectable } from '@nestjs/common';
import { FieldValue } from '@google-cloud/firestore';
import type { RelayTransferDto, SagaStepResult } from '@fleetpulse/shared';
import { ExternalIntegrationError } from '../../common/errors/domain.exception';
import { FirestoreProvider } from '../../common/persistence/firestore.provider';
import type { RelayAssignmentPort } from '../contracts/relay-assignment.port';

@Injectable()
export class FirestoreRelayAssignmentAdapter implements RelayAssignmentPort {
  constructor(private readonly firestoreProvider: FirestoreProvider) {}

  async assignRelayTransfer(idempotencyKey: string, transfer: RelayTransferDto): Promise<SagaStepResult> {
    const firestore = this.firestoreProvider.getClient();
    if (!firestore) throw new ExternalIntegrationError('Relay assignment requires Firestore persistence');
    const reference = firestore.collection('relay_candidates').doc(transfer.relayVehicleId);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(reference);
      if (!snapshot.exists) throw new ExternalIntegrationError('Relay vehicle is no longer in the fleet catalog');
      const data = snapshot.data() as Record<string, unknown>;
      const existingKey = data['assignmentIdempotencyKey'];
      if (existingKey === idempotencyKey && snapshot.get('assignedShipmentId') === transfer.primaryShipmentId) return;
      if (snapshot.get('isAvailable') !== true) throw new ExternalIntegrationError('Relay vehicle is no longer available');
      transaction.update(reference, {
        isAvailable: false, assignmentIdempotencyKey: idempotencyKey,
        assignedShipmentId: transfer.primaryShipmentId, assignedAtIso: new Date().toISOString(),
        rendezvous: transfer.rendezvous, estimatedHandoverIso: transfer.estimatedHandoverIso,
      });
    });
    return {
      stepOrder: 0, toolName: 'assignFleetRelayTransfer', idempotencyKey, status: 'SUCCEEDED',
      externalReferenceId: transfer.relayVehicleId, executedAtIso: new Date().toISOString(),
    };
  }

  async releaseRelayTransfer(relayVehicleId: string, idempotencyKey: string): Promise<void> {
    const firestore = this.firestoreProvider.getClient();
    if (!firestore) throw new ExternalIntegrationError('Relay compensation requires Firestore persistence');
    const reference = firestore.collection('relay_candidates').doc(relayVehicleId);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(reference);
      if (!snapshot.exists || snapshot.get('assignmentIdempotencyKey') !== idempotencyKey) return;
      transaction.update(reference, {
        isAvailable: true, assignmentIdempotencyKey: FieldValue.delete(),
        assignedShipmentId: FieldValue.delete(), assignedAtIso: FieldValue.delete(),
        rendezvous: FieldValue.delete(), estimatedHandoverIso: FieldValue.delete(),
      });
    });
  }
}
