import type { ApiErrorEnvelope, DashboardKpiSummary, ShipmentRecord } from '@fleetpulse/shared';
import { getWebEnvConfig } from '../config/env';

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

  return (await response.json()) as T;
}

export const dispatchApiClient = {
  getHealth: () => requestJson<{ status: string; version: string }>('/api/health'),
  listShipments: () => requestJson<ShipmentRecord[]>('/api/shipments'),
  getKpiSummary: () => requestJson<DashboardKpiSummary>('/api/shipments/kpis'),
};
