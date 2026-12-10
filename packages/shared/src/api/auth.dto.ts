import { z } from 'zod';

/**
 * VIEWER can read the console and history. DISPATCHER can also check risk, approve, undo, scan and simulate.
 * SERVICE is the machine key (x-api-key) for telematics feeds and Cloud Scheduler; it cannot approve or undo.
 */
export type UserRole = 'VIEWER' | 'DISPATCHER' | 'SERVICE';

export interface SessionUser {
  username: string;
  displayName: string;
  role: UserRole;
}

export const LoginRequestSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
});

export type LoginRequestDto = z.infer<typeof LoginRequestSchema>;

export interface LoginResponseDto {
  token: string;
  expiresAtIso: string;
  user: SessionUser;
}
