import type { ApiErrorEnvelope, ApproveMitigationRequestDto, DashboardKpiSummary, InboundResponseWebhookDto, PlanMitigationResponseDto, ShipmentRecord, SimulateDisruptionRequestDto, VehiclePositionUpdateDto } from '@fleetpulse/shared';
import { getWebEnvConfig } from '../config/env';

let dispatcherApiKey = '';

export function setDispatcherApiKey(value: string): void { dispatcherApiKey = value.trim(); }

export class ApiClientError extends Error {
  constructor(
    readonly statusCode: number,
    readonly errorCode: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const { apiBaseUrl } = getWebEnvConfig();
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(dispatcherApiKey ? { 'x-api-key': dispatcherApiKey } : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    let envelope: Partial<ApiErrorEnvelope> = {};
    try {
      envelope = (await response.json()) as Partial<ApiErrorEnvelope>;
    } catch {
      // Fall back to statusText if response is non-JSON
    }
    throw new ApiClientError(
      response.status,
      envelope.errorCode ?? `HTTP_${response.status}`,
      envelope.message ?? response.statusText,
    );
  }

  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get('content-type') ?? '';
  return contentType.includes('application/json') ? (await response.json()) as T : undefined as T;
}

export const dispatchApiClient = {
  getHealth: () => requestJson<{ status: string; version: string }>('/api/health'),
  listShipments: () => requestJson<ShipmentRecord[]>('/api/shipments'),
  getKpiSummary: () => requestJson<DashboardKpiSummary>('/api/shipments/kpis'),
  plan: (shipmentId: string) => requestJson<PlanMitigationResponseDto>('/api/shipments/' + encodeURIComponent(shipmentId) + '/plan', { method: 'POST', body: '{}' }),
  approve: (shipmentId: string, request: ApproveMitigationRequestDto) => requestJson<ShipmentRecord>('/api/shipments/' + encodeURIComponent(shipmentId) + '/approve', { method: 'POST', body: JSON.stringify(request) }),
  updatePosition: (shipmentId: string, request: VehiclePositionUpdateDto) => requestJson<ShipmentRecord>('/api/shipments/' + encodeURIComponent(shipmentId) + '/telemetry', { method: 'POST', body: JSON.stringify(request) }),
  simulate: (shipmentId: string, request: SimulateDisruptionRequestDto) => requestJson<PlanMitigationResponseDto>('/api/shipments/' + encodeURIComponent(shipmentId) + '/simulate-disruption', { method: 'POST', body: JSON.stringify(request) }),
  submitInboundReply: (request: InboundResponseWebhookDto) => requestJson<void>('/api/webhooks/inbound-response', { method: 'POST', body: JSON.stringify(request) }),
};
