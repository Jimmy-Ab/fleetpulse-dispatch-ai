import type { ApiErrorEnvelope, ApproveMitigationRequestDto, LoginRequestDto, LoginResponseDto, ShipmentHistoryResponseDto, BayScheduleResponseDto, DashboardKpiSummary, MonitoringScanResultDto, MonitoringStatusDto, InboundResponseWebhookDto, PlanMitigationResponseDto, ShipmentRecord, SimulateDisruptionRequestDto, SimulatedReplyTokenResponseDto, VehiclePositionUpdateDto } from '@fleetpulse/shared';
import { getWebEnvConfig } from '../config/env';
import { getSession, setSession } from './session';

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
  const token = getSession()?.token;
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  // An expired or revoked session returns the console to the sign-in page.
  if (response.status === 401 && token) setSession(null);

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
  login: (request: LoginRequestDto) => requestJson<LoginResponseDto>('/api/auth/login', { method: 'POST', body: JSON.stringify(request) }),
  getHistory: (shipmentId: string) => requestJson<ShipmentHistoryResponseDto>('/api/shipments/' + encodeURIComponent(shipmentId) + '/history'),
  undo: (shipmentId: string) => requestJson<ShipmentRecord>('/api/shipments/' + encodeURIComponent(shipmentId) + '/undo', { method: 'POST', body: '{}' }),
  getHealth: () => requestJson<{ status: string; version: string }>('/api/health'),
  listShipments: () => requestJson<ShipmentRecord[]>('/api/shipments'),
  getKpiSummary: () => requestJson<DashboardKpiSummary>('/api/shipments/kpis'),
  plan: (shipmentId: string) => requestJson<PlanMitigationResponseDto>('/api/shipments/' + encodeURIComponent(shipmentId) + '/plan', { method: 'POST', body: '{}' }),
  approve: (shipmentId: string, request: ApproveMitigationRequestDto) => requestJson<ShipmentRecord>('/api/shipments/' + encodeURIComponent(shipmentId) + '/approve', { method: 'POST', body: JSON.stringify(request) }),
  updatePosition: (shipmentId: string, request: VehiclePositionUpdateDto) => requestJson<ShipmentRecord>('/api/shipments/' + encodeURIComponent(shipmentId) + '/telemetry', { method: 'POST', body: JSON.stringify(request) }),
  simulate: (shipmentId: string, request: SimulateDisruptionRequestDto) => requestJson<PlanMitigationResponseDto>('/api/shipments/' + encodeURIComponent(shipmentId) + '/simulate-disruption', { method: 'POST', body: JSON.stringify(request) }),
  simulateReplyToken: (shipmentId: string) => requestJson<SimulatedReplyTokenResponseDto>('/api/shipments/' + encodeURIComponent(shipmentId) + '/simulate-reply-token', { method: 'POST', body: '{}' }),
  getBaySchedule: (shipmentId: string) => requestJson<BayScheduleResponseDto>('/api/shipments/' + encodeURIComponent(shipmentId) + '/bay-schedule'),
  getMonitoring: () => requestJson<MonitoringStatusDto>('/api/monitoring'),
  scanNow: () => requestJson<MonitoringScanResultDto>('/api/monitoring/scan', { method: 'POST', body: '{}' }),
  submitInboundReply: (request: InboundResponseWebhookDto) => requestJson<void>('/api/webhooks/inbound-response', { method: 'POST', body: JSON.stringify(request) }),
};
