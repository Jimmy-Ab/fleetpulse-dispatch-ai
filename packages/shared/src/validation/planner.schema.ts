import { z } from 'zod';

export const MitigationCandidateRankingSchema = z
  .object({
    rankedCandidateIds: z.array(z.string().min(1)).max(3),
    rationales: z.record(z.string(), z.string().max(600)).optional(),
    toolCalls: z.array(z.string()).optional(),
  })
  .strict()
  .refine((value) => new Set(value.rankedCandidateIds).size === value.rankedCandidateIds.length, {
    message: 'rankedCandidateIds must not contain duplicates',
  });
