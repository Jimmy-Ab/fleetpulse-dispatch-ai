import { z } from 'zod';

export const MitigationCandidateRankingSchema = z
  .object({
    rankedCandidateIds: z.array(z.string().min(1)).max(3),
  })
  .strict()
  .refine((value) => new Set(value.rankedCandidateIds).size === value.rankedCandidateIds.length, {
    message: 'rankedCandidateIds must not contain duplicates',
  });
