import { Injectable } from '@nestjs/common';
import type { CorridorRiskReport, MitigationOption, ShipmentRecord } from '@fleetpulse/shared';
import { NotImplementedFeatureError } from '../../common/errors/domain.exception';

/**
 * SolverService boundary:
 * Phase 2 will coordinate bay capacity checks, multi-stop ripple re-sequencing,
 * cold-storage cross-dock discovery, fleet relay candidates, and Gemini 2.5 Flash planning.
 */
@Injectable()
export class SolverService {
  generateMitigationOptions(
    _shipment: ShipmentRecord,
    _riskReport: CorridorRiskReport,
  ): Promise<MitigationOption[]> {
    return Promise.reject(
      new NotImplementedFeatureError('SolverService.generateMitigationOptions is scheduled for Phase 2'),
    );
  }
}
