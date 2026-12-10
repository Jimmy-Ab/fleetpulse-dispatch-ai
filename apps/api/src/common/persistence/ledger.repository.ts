import type { ExecutionLedgerEntry } from '@fleetpulse/shared';

export const LEDGER_REPOSITORY = Symbol('LEDGER_REPOSITORY');

export interface LedgerRepository {
  findByIdempotencyKey(idempotencyKey: string): Promise<ExecutionLedgerEntry | null>;
  claimEntry(entry: ExecutionLedgerEntry): Promise<boolean>;
  upsertEntry(entry: ExecutionLedgerEntry): Promise<void>;
  /** Every entry of one execution, in the order the actions were claimed. */
  listByExecution(stateTransitionId: string): Promise<ExecutionLedgerEntry[]>;
}
