import { z } from 'zod';

export const WorkflowStateSchema = z.enum([
  'MONITORING',
  'RISK_EVALUATED',
  'MITIGATION_PLANNED',
  'VERIFIED',
  'AWAITING_APPROVAL',
  'EXECUTING',
  'COMPLETED',
  'COMPENSATED_FAILURE',
]);

export const GeoPointSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export const CorridorWaypointSchema = GeoPointSchema.extend({
  label: z.string().min(1),
});

export const ColdChainProfileSchema = z
  .object({
    isColdChain: z.boolean(),
    commodityName: z.string().min(1),
    minTempC: z.number(),
    maxTempC: z.number(),
    remainingExcursionMins: z.number().min(0),
    cargoValueUsd: z.number().min(0),
  })
  .refine((data) => data.minTempC <= data.maxTempC, {
    message: 'minTempC must be less than or equal to maxTempC',
  });

export const MitigationOptionSchema = z.object({
  optionId: z.enum(['OPTION_A', 'OPTION_B', 'OPTION_C']),
  strategyType: z.enum(['BAY_SHIFT_RESEQUENCE', 'BAY_SHIFT', 'COLD_STORAGE_CROSS_DOCK', 'FLEET_RELAY']),
  title: z.string().min(1),
  targetHubId: z.string().min(1),
  assignedBayId: z.string().min(1),
  proposedEtaIso: z.string().datetime(),
  projectedSpoilageRiskPct: z.number().min(0).max(100),
  estimatedCostUsd: z.number().min(0),
  slaPreserved: z.boolean(),
  verifierPassed: z.boolean(),
  verifierNotes: z.array(z.string()),
  targetStopId: z.string().min(1).optional(),
  projectedExcursionMins: z.number().min(0).optional(),
  estimatedDelayMins: z.number().min(0).optional(),
  crossDockArrivalIso: z.string().datetime().optional(),
  reChillDurationMins: z.number().int().positive().optional(),
  relayVehicleId: z.string().min(1).optional(),
  relayHandoverEtaIso: z.string().datetime().optional(),
  rendezvousPoint: GeoPointSchema.optional(),
  crossDockLocation: GeoPointSchema.optional(),
  plannedStopSequence: z.array(z.string().min(1)).optional(),
  plannedStopAppointments: z.array(z.object({
    stopId: z.string().min(1),
    hubId: z.string().min(1),
    bayId: z.string().min(1),
    arrivalIso: z.string().datetime(),
  })).optional(),
  plannerRationale: z.string().max(600).optional(),
  sagaSteps: z.array(
    z.object({
      stepOrder: z.number().int().positive(),
      toolName: z.enum([
        'reserveHubDockBay',
        'dispatchStakeholderNotice',
        'assignFleetRelayTransfer',
      ]),
      targetResourceId: z.string().min(1),
      payload: z.record(z.string(), z.unknown()),
    }),
  ),
});

export const ApproveMitigationRequestSchema = z.object({
  optionId: z.enum(['OPTION_A', 'OPTION_B', 'OPTION_C']),
  /** Ignored by the API: the approver is the signed-in dispatcher. */
  approvedBy: z.string().min(1).optional(),
  notes: z.string().max(500).optional(),
});

export const SimulateDisruptionRequestSchema = z.object({
  scenario: z.enum(['CORRIDOR_FLASH_FLOOD', 'PRIMARY_REEFER_BAY_OUTAGE', 'SIMULATED_API_FAILURE']),
  delayMinutes: z.number().int().min(1).max(600).optional(),
  affectedBayId: z.string().min(1).optional(),
});

export const InboundResponseWebhookSchema = z.object({
  actionToken: z.string().min(16),
  senderEmail: z.string().email(),
  subject: z.string().min(1),
  bodyText: z.string().min(1).max(10000),
  receivedAtIso: z.string().datetime(),
});
