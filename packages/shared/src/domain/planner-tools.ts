import type { MitigationStrategyType } from './mitigation.types';

/** Read-only discovery tools the Gemini planner may call (spec sections 3.1 and 6). */
export type PlannerDiscoveryToolName =
  | 'getCorridorWeatherTelemetry'
  | 'checkHubBayCapacity'
  | 'evaluateStopResequence'
  | 'findColdStorageCrossDocks'
  | 'queryStandbyFleetCandidates';

export interface PlannerToolDeclaration {
  name: PlannerDiscoveryToolName;
  description: string;
  /** JSON Schema for the tool arguments, sent to Gemini as a function declaration. */
  parametersJsonSchema: Record<string, unknown>;
}

/** Compact view of a server-built candidate, returned to the planner by discovery tools. */
export interface PlannerCandidateSummary {
  candidateId: string;
  strategyType: MitigationStrategyType;
  stopId: string;
  hubName: string;
  bayId: string;
  etaIso: string;
  estimatedDelayMins: number;
  estimatedCostUsd: number;
  projectedExcursionMins: number;
  slaPreserved: boolean;
}

export interface PlannerToolResult {
  ok: boolean;
  summary: string;
  candidates: PlannerCandidateSummary[];
  /** Additional read-only facts, such as the corridor risk report. */
  data?: Record<string, unknown>;
}

const EMPTY_OBJECT_SCHEMA = { type: 'object', properties: {}, additionalProperties: false } as const;

export const PLANNER_TOOL_DECLARATIONS: readonly PlannerToolDeclaration[] = [
  {
    name: 'getCorridorWeatherTelemetry',
    description: 'Returns the already-scored corridor risk report: per-waypoint weather, segment delays, thermal exposure, and SLA exposure.',
    parametersJsonSchema: EMPTY_OBJECT_SCHEMA,
  },
  {
    name: 'checkHubBayCapacity',
    description: 'Checks loading-bay availability at the hub of a pending stop for one arrival window and returns bay-shift candidates. '
      + 'The window must fall between the stop baseline ETA and baseline ETA + 60 minutes. Reefer cargo only sees reefer bays.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        hubId: { type: 'string', description: 'Hub ID of a pending stop.' },
        windowStartIso: { type: 'string', description: 'Proposed arrival time (ISO 8601).' },
        durationMins: { type: 'number', description: 'Dock duration; the stop service duration is used when larger.' },
        requiresReefer: { type: 'boolean', description: 'Request reefer bays; forced on for reefer cargo.' },
      },
      required: ['hubId', 'windowStartIso'],
      additionalProperties: false,
    },
  },
  {
    name: 'evaluateStopResequence',
    description: 'Evaluates delivering pending stops in a different order using measured drive times and calendar-confirmed bays. '
      + 'Returns BAY_SHIFT_RESEQUENCE candidates when a feasible order protects the high-penalty or cold-chain deadline.',
    parametersJsonSchema: EMPTY_OBJECT_SCHEMA,
  },
  {
    name: 'findColdStorageCrossDocks',
    description: 'Searches partner cold-storage hubs along the current corridor for a re-chill diversion and checks their reefer bays. '
      + 'Use when the projected thermal exposure threatens the cargo excursion buffer.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        maxDetourKm: { type: 'number', description: 'Maximum off-corridor detour; capped by the server limit.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'queryStandbyFleetCandidates',
    description: 'Finds standby trucks that can take over the load at a meeting point near the worst corridor segment, '
      + 'filtered by cargo volume, refrigeration, and driver hours-of-service.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        requiredVolumeM3: { type: 'number', description: 'Cargo volume; never less than the shipment volume.' },
        requiresReefer: { type: 'boolean', description: 'Forced on for cold-chain cargo.' },
      },
      additionalProperties: false,
    },
  },
];

export function isPlannerDiscoveryToolName(name: string): name is PlannerDiscoveryToolName {
  return PLANNER_TOOL_DECLARATIONS.some((tool) => tool.name === name);
}
