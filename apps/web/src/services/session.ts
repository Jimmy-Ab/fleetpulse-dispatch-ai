import type { LoginResponseDto, SessionUser } from '@fleetpulse/shared';

const STORAGE_KEY = 'fleetpulse.session';
type Listener = (session: LoginResponseDto | null) => void;
const listeners = new Set<Listener>();

/** The signed-in dispatcher, kept for this browser tab only (sessionStorage), until it expires. */
export function getSession(): LoginResponseDto | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as LoginResponseDto | null;
    if (!stored?.token || Date.parse(stored.expiresAtIso) <= Date.now()) return null;
    return stored;
  } catch {
    return null;
  }
}

export function setSession(session: LoginResponseDto | null): void {
  if (session) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  else sessionStorage.removeItem(STORAGE_KEY);
  for (const listener of listeners) listener(session);
}

export function onSessionChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function canAct(user: SessionUser | undefined): boolean {
  return user?.role === 'DISPATCHER';
}
