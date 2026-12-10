import type { RelayTransferDto, SagaStepResult } from '@fleetpulse/shared';

export interface RelayAssignmentPort {
  assignRelayTransfer(idempotencyKey: string, transfer: RelayTransferDto): Promise<SagaStepResult>;
  releaseRelayTransfer(relayVehicleId: string, idempotencyKey: string): Promise<void>;
}