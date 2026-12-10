import type { StreamEvent } from '@fleetpulse/shared';
import { formatDuration, formatMoney, optionLetter, riskLabel, stateLabel, type Tone } from './format';

const TOOL_LABELS: Record<string, string> = {
  reserveHubDockBay: 'Dock bay reservation',
  dispatchStakeholderNotice: 'Stakeholder notice',
  assignFleetRelayTransfer: 'Relay vehicle assignment',
};

const STEP_COPY: Record<string, [string, Tone]> = {
  SUCCEEDED: ['done', 'done'],
  FAILED: ['failed', 'critical'],
  COMPENSATED: ['reversed', 'watch'],
  COMPENSATION_FAILED: ['could not be reversed', 'critical'],
  PENDING: ['started', 'neutral'],
};

const TOOL_TITLES: Record<string, string> = {
  getCorridorWeatherTelemetry: 'checked corridor weather',
  checkHubBayCapacity: 'checked hub bay capacity',
  evaluateStopResequence: 'evaluated stop resequencing',
  findColdStorageCrossDocks: 'searched cold-storage cross-docks',
  queryStandbyFleetCandidates: 'queried standby relay trucks',
};

export function formatMs(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** Plain-language title and detail for one event; shared by the activity feed and the history page. */
export function describe(event: StreamEvent): { title: string; detail?: string; tone: Tone; payload?: Record<string, unknown> } {
  switch (event.type) {
    case 'FSM_TRANSITION':
      return {
        title: `${stateLabel(event.payload.fromState)} to ${stateLabel(event.payload.toState)}`,
        detail: event.payload.reason,
        tone: event.payload.toState === 'COMPENSATED_FAILURE' ? 'critical' : event.payload.toState === 'AWAITING_APPROVAL' ? 'watch' : 'neutral',
      };
    case 'TELEMETRY_SCORED':
      return {
        title: `Corridor scored: ${riskLabel(event.payload.overallRisk).toLowerCase()}`,
        detail: `${formatDuration(event.payload.projectedTotalDelayMins)} delay, ${formatDuration(event.payload.projectedExcursionDeltaMins)} thermal exposure across ${event.payload.waypointSamples.length} waypoints`,
        tone: event.payload.overallRisk === 'LOW' ? 'safe' : event.payload.overallRisk === 'MEDIUM' ? 'watch' : 'high',
      };
    case 'VEHICLE_POSITION_UPDATED':
      return { title: 'Vehicle position updated', detail: event.payload.remainingRouteDurationMins === undefined ? undefined : `${formatDuration(event.payload.remainingRouteDurationMins)} of route left`, tone: 'neutral' };
    case 'PLANNER_OPTIONS_DRAFTED':
      return { title: event.payload.options.length ? `${event.payload.options.length} verified ${event.payload.options.length === 1 ? 'option' : 'options'} drafted` : 'No safe option found', tone: event.payload.options.length ? 'safe' : 'watch' };
    case 'POLICY_VERIFIER_RESULT':
      return {
        title: `Option ${optionLetter(event.payload.optionId)} ${event.payload.passed ? 'passed' : 'failed'} the safety check`,
        detail: event.payload.notes[0],
        tone: event.payload.passed ? 'done' : 'critical',
      };
    case 'SAGA_STEP_UPDATE': {
      const [verb, tone] = STEP_COPY[event.payload.status] ?? [event.payload.status.toLowerCase(), 'neutral'];
      return {
        title: `${TOOL_LABELS[event.payload.toolName] ?? event.payload.toolName} ${verb}`,
        detail: event.payload.errorMessage ?? event.payload.externalReferenceId,
        tone,
        payload: event.payload.requestSummary,
      };
    }
    case 'PLANNER_TOOL_CALL':
      return {
        title: `AI ${TOOL_TITLES[event.payload.toolName] ?? `called ${event.payload.toolName}`}`,
        detail: event.payload.summary,
        tone: event.payload.ok ? 'neutral' : 'watch',
        payload: { round: event.payload.round, arguments: event.payload.arguments, candidatesFound: event.payload.candidateCount },
      };
    case 'AUTOPILOT_DECISION':
      return {
        title: event.payload.autoExecuted
          ? `Autopilot is carrying out option ${optionLetter(event.payload.optionId)}`
          : 'A dispatcher needs to approve',
        detail: event.payload.reason,
        tone: event.payload.autoExecuted ? 'done' : 'watch',
      };
    case 'DECISION_RECORDED': {
      const decision = event.payload;
      const letter = optionLetter(decision.optionId);
      return decision.kind === 'UNDONE'
        ? { title: `${decision.decidedBy} undid option ${letter}`, detail: `${decision.optionTitle}: bookings cancelled and people told about the change.`, tone: 'watch' }
        : {
            title: decision.mode === 'AUTOPILOT' ? `Autopilot carried out option ${letter}` : `${decision.decidedBy} approved option ${letter}`,
            detail: `${decision.optionTitle}. Estimated saving ${formatMoney(decision.netSavingUsd)}.`,
            tone: 'done',
          };
    }
    case 'INBOUND_WEBHOOK_REPLAN':
      return { title: 'A customer replied, so FleetPulse is planning again', detail: event.payload.parsedConstraintSummary, tone: 'watch' };
    case 'ERROR':
      return { title: event.payload.message, detail: event.payload.code, tone: 'critical' };
    default:
      return { title: 'Heartbeat', tone: 'neutral' };
  }
}
