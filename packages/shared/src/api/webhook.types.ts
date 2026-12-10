export interface InboundResponseWebhookDto {
  actionToken: string;
  senderEmail: string;
  subject: string;
  bodyText: string;
  receivedAtIso: string;
}

export interface ParsedInboundConstraint {
  shipmentId: string;
  targetStopId?: string;
  blockedBayId?: string;
  suggestedBayId?: string;
  unavailableUntilIso?: string;
  requiresReplan: boolean;
  summary: string;
}
