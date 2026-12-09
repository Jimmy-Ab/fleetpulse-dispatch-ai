import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { MutatingToolName } from '@fleetpulse/shared';

export interface IdempotencyKeyInput {
  shipmentId: string;
  stateTransitionId: string;
  actionType: MutatingToolName;
  targetWindow: string;
}

/**
 * Generates a deterministic SHA-256 idempotency key per Section 3.3:
 * hash(shipmentId + stateTransitionId + actionType + targetWindow).
 */
export function buildIdempotencyKey(input: IdempotencyKeyInput): string {
  const canonical = JSON.stringify([
    input.shipmentId.trim(),
    input.stateTransitionId.trim(),
    input.actionType.trim(),
    input.targetWindow.trim(),
  ]);

  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Signs an outbound action token (shipmentId + expiry) using HMAC-SHA256.
 */
export function signActionToken(
  payload: { shipmentId: string; expEpochSec: number },
  secret: string,
): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

/**
 * Verifies an action token signature with constant-time comparison and checks expiry.
 */
export function verifyActionToken(
  token: string,
  secret: string,
  nowEpochSec = Math.floor(Date.now() / 1000),
): { shipmentId: string; expEpochSec: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) {
    return null;
  }

  const expectedSig = createHmac('sha256', secret).update(encoded).digest('base64url');
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');

  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      shipmentId?: unknown;
      expEpochSec?: unknown;
    };
    if (
      typeof parsed.shipmentId !== 'string' ||
      parsed.shipmentId.trim().length === 0 ||
      typeof parsed.expEpochSec !== 'number' ||
      !Number.isSafeInteger(parsed.expEpochSec) ||
      parsed.expEpochSec <= nowEpochSec
    ) {
      return null;
    }
    return { shipmentId: parsed.shipmentId, expEpochSec: parsed.expEpochSec };
  } catch {
    return null;
  }
}
