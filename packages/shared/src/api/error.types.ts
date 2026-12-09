export interface ApiErrorEnvelope {
  statusCode: number;
  errorCode: string;
  message: string;
  correlationId?: string;
  timestampIso: string;
  details?: Record<string, unknown>;
}
