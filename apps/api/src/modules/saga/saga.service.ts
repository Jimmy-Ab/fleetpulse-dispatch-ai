import { Injectable } from '@nestjs/common';
import type { MitigationOption, SagaStepResult, ShipmentRecord } from '@fleetpulse/shared';
import { NotImplementedFeatureError } from '../../common/errors/domain.exception';

/**
 * SagaService boundary:
 * Phase 3 will execute approved MitigationOption steps idempotently against
 * execution_ledger and perform LIFO compensating rollbacks on partial failures.
 */
@Injectable()
export class SagaService {
  executeMitigation(
    _shipment: ShipmentRecord,
    _option: MitigationOption,
    _stateTransitionId: string,
  ): Promise<SagaStepResult[]> {
    return Promise.reject(
      new NotImplementedFeatureError('SagaService.executeMitigation is scheduled for Phase 3'),
    );
  }
}
