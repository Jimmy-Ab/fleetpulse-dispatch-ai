import type { MitigationStrategyType, RiskLevel, WorkflowState } from '@fleetpulse/shared';
import { ApiClientError } from '../services/api-client';

export type Tone = 'safe' | 'watch' | 'high' | 'critical' | 'done' | 'neutral';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const compactMoney = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });

export function formatMoney(value: number, compact = false): string {
  return (compact && Math.abs(value) >= 10_000 ? compactMoney : money).format(value);
}

export function formatTime(iso: string | undefined): string {
  const date = new Date(iso ?? '');
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatClock(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** 130 → "2h 10m", 45 → "45m". */
export function formatDuration(mins: number | undefined): string {
  if (mins === undefined || !Number.isFinite(mins)) return '—';
  const rounded = Math.max(0, Math.round(mins));
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  if (hours === 0) return `${rest}m`;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

const STATE_LABELS: Record<WorkflowState, string> = {
  MONITORING: 'Watching',
  RISK_EVALUATED: 'Risk checked',
  MITIGATION_PLANNED: 'Planning',
  VERIFIED: 'Safety checked',
  AWAITING_APPROVAL: 'Needs approval',
  EXECUTING: 'In progress',
  COMPLETED: 'Done',
  COMPENSATED_FAILURE: 'Reversed',
};

export function stateLabel(state: WorkflowState): string {
  return STATE_LABELS[state];
}

export function stateTone(state: WorkflowState): Tone {
  if (state === 'AWAITING_APPROVAL' || state === 'EXECUTING') return 'watch';
  if (state === 'COMPENSATED_FAILURE') return 'critical';
  if (state === 'COMPLETED') return 'done';
  if (state === 'MONITORING') return 'safe';
  return 'neutral';
}

export function riskTone(risk: RiskLevel | undefined): Tone {
  if (risk === 'CRITICAL') return 'critical';
  if (risk === 'HIGH') return 'high';
  if (risk === 'MEDIUM') return 'watch';
  if (risk === 'LOW') return 'safe';
  return 'neutral';
}

export function riskLabel(risk: RiskLevel): string {
  return risk.charAt(0) + risk.slice(1).toLowerCase() + ' risk';
}

/** Mirrors the telemetry scorer's thermal thresholds (40% / 75% / 100% of the remaining buffer). */
export function thermalTone(projectedMins: number, remainingMins: number): Tone {
  if (remainingMins <= 0 || projectedMins >= remainingMins) return 'critical';
  if (projectedMins >= remainingMins * 0.75) return 'high';
  if (projectedMins >= remainingMins * 0.4) return 'watch';
  return 'safe';
}

const STRATEGY_LABELS: Record<MitigationStrategyType, string> = {
  BAY_SHIFT: 'Bay shift',
  BAY_SHIFT_RESEQUENCE: 'Bay shift and resequence',
  COLD_STORAGE_CROSS_DOCK: 'Cold-storage cross-dock',
  FLEET_RELAY: 'Fleet relay',
};

export function strategyLabel(strategy: MitigationStrategyType): string {
  return STRATEGY_LABELS[strategy];
}

export function optionLetter(optionId: string): string {
  return optionId.replace('OPTION_', '');
}

/** Turns transport and API failures into a sentence that says what to do next. */
export function describeError(cause: unknown): string {
  if (cause instanceof ApiClientError) {
    if (cause.statusCode === 401) return 'Your session ended. Sign in again.';
    if (cause.statusCode === 403) return cause.message || 'Your account cannot do this. Ask a dispatcher.';
    if (cause.statusCode === 0 || cause.statusCode >= 502) return `${cause.message} (${cause.errorCode})`;
    return cause.message;
  }
  if (cause instanceof TypeError) return 'Cannot reach the FleetPulse API. Check that the API is running, then try again.';
  return cause instanceof Error ? cause.message : 'The action could not be completed.';
}
