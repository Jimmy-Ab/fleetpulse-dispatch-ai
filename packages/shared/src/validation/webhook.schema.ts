import { z } from 'zod';

export const ParsedInboundConstraintSchema = z.object({
  targetStopId: z.string().min(1).optional(),
  blockedBayId: z.string().min(1).optional(),
  suggestedBayId: z.string().min(1).optional(),
  unavailableUntilIso: z.string().datetime().optional(),
  requiresReplan: z.boolean(),
  summary: z.string().min(1).max(500),
});