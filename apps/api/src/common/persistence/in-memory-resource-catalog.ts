import { Injectable } from '@nestjs/common';
import type { ColdStorageHub, RelayCandidate } from '@fleetpulse/shared';

/** Standby truck snapshot whose rendezvous ETA is relative to the query time. */
export type DemoRelayTemplate = Omit<RelayCandidate, 'estimatedRendezvousEtaIso'> & { rendezvousLeadMins: number };

/**
 * Process-local cold-storage and standby-fleet inventory used when FIRESTORE_MODE=memory.
 * It is empty unless the local demo seed fills it; Firestore modes read the real collections instead.
 */
@Injectable()
export class InMemoryResourceCatalog {
  private hubs: ColdStorageHub[] = [];
  private relays: DemoRelayTemplate[] = [];

  replace(hubs: ColdStorageHub[], relays: DemoRelayTemplate[]): void {
    this.hubs = hubs.map((hub) => ({ ...hub }));
    this.relays = relays.map((relay) => ({ ...relay }));
  }

  listColdStorageHubs(): ColdStorageHub[] {
    return this.hubs.map((hub) => ({ ...hub }));
  }

  listRelayCandidates(nowMs = Date.now()): RelayCandidate[] {
    return this.relays.map(({ rendezvousLeadMins, ...relay }) => ({
      ...relay,
      estimatedRendezvousEtaIso: new Date(nowMs + rendezvousLeadMins * 60_000).toISOString(),
    }));
  }
}
