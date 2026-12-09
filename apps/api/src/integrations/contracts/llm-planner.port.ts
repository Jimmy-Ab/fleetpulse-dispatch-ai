import type {
  CorridorRiskReport,
  MitigationOption,
  ParsedInboundConstraint,
  ShipmentRecord,
} from '@fleetpulse/shared';

export interface LlmPlannerPort {
  planMitigationOptions(
    shipment: ShipmentRecord,
    riskReport: CorridorRiskReport,
  ): Promise<MitigationOption[]>;

  parseInboundConstraint(
    shipment: ShipmentRecord,
    rawBodyText: string,
  ): Promise<ParsedInboundConstraint>;
}
