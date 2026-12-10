import type { ParsedInboundConstraint, ShipmentRecord } from '@fleetpulse/shared';

export interface InboundConstraintParserPort {
  parseInboundConstraint(shipment: ShipmentRecord, rawBodyText: string): Promise<ParsedInboundConstraint>;
}
