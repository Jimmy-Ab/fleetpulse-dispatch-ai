import { Injectable } from '@nestjs/common';
import {
  ColdStorageHubCatalogRecordSchema,
  RelayCandidateCatalogRecordSchema,
  type ColdStorageHub,
  type CorridorWaypoint,
  type GeoPoint,
  type RelayCandidate,
} from '@fleetpulse/shared';
import { ExternalIntegrationError } from '../../common/errors/domain.exception';
import { FirestoreProvider } from '../../common/persistence/firestore.provider';
import { InMemoryResourceCatalog } from '../../common/persistence/in-memory-resource-catalog';
import type { ResourceDiscoveryPort } from '../contracts/resource-discovery.port';

@Injectable()
export class FirestoreResourceCatalogAdapter implements ResourceDiscoveryPort {
  constructor(
    private readonly firestoreProvider: FirestoreProvider,
    private readonly memoryCatalog: InMemoryResourceCatalog,
  ) {}

  async findColdStorageCrossDocks(
    corridorWaypoints: CorridorWaypoint[],
    maxDetourKm: number,
  ): Promise<ColdStorageHub[]> {
    if (corridorWaypoints.length < 2 || !Number.isFinite(maxDetourKm) || maxDetourKm < 0) {
      throw new ExternalIntegrationError('Cold-storage discovery requires a valid corridor and detour limit');
    }
    const db = this.firestoreProvider.getClient();
    const records = db
      ? (await db.collection('cold_storage_hubs').where('isAvailable', '==', true).limit(100).get())
        .docs.map((document) => ({ ...document.data(), hubId: document.id, isAvailable: true }))
      : this.memoryCatalog.listColdStorageHubs().filter((hub) => hub.isAvailable);
    const hubs: ColdStorageHub[] = [];
    for (const record of records) {
      const parsed = ColdStorageHubCatalogRecordSchema.safeParse(record);
      if (!parsed.success || parsed.data.availableReeferBays <= 0) continue;
      const detourKm = roundToTenth(2 * distanceToPolylineKm(parsed.data.location, corridorWaypoints));
      if (detourKm > maxDetourKm) continue;
      hubs.push({ ...parsed.data, detourKm });
    }
    return hubs.sort((a, b) => a.detourKm - b.detourKm);
  }

  async queryStandbyFleetCandidates(
    _incidentPoint: GeoPoint,
    requiredVolumeM3: number,
    requiresReefer: boolean,
  ): Promise<RelayCandidate[]> {
    if (!Number.isFinite(requiredVolumeM3) || requiredVolumeM3 <= 0) return [];
    const db = this.firestoreProvider.getClient();
    const records = db
      ? (await db.collection('relay_candidates').where('isAvailable', '==', true).limit(100).get())
        .docs.map((document) => ({ ...document.data(), vehicleId: document.id, isAvailable: true }))
      : this.memoryCatalog.listRelayCandidates().filter((relay) => relay.isAvailable);
    const candidates: RelayCandidate[] = [];
    for (const record of records) {
      const parsed = RelayCandidateCatalogRecordSchema.safeParse(record);
      if (!parsed.success) continue;
      if (parsed.data.availableVolumeM3 < requiredVolumeM3) continue;
      if (requiresReefer && !parsed.data.isReeferEquipped) continue;
      candidates.push(parsed.data);
    }
    return candidates.sort((a, b) =>
      Date.parse(a.estimatedRendezvousEtaIso) - Date.parse(b.estimatedRendezvousEtaIso),
    );
  }
}

function distanceToPolylineKm(point: GeoPoint, route: GeoPoint[]): number {
  const latitudeScale = 111.32;
  const longitudeScale = 111.32 * Math.cos((point.lat * Math.PI) / 180);
  let closestKm = Number.POSITIVE_INFINITY;
  for (let index = 0; index < route.length - 1; index += 1) {
    const from = route[index];
    const to = route[index + 1];
    const px = (point.lng - from.lng) * longitudeScale;
    const py = (point.lat - from.lat) * latitudeScale;
    const dx = (to.lng - from.lng) * longitudeScale;
    const dy = (to.lat - from.lat) * latitudeScale;
    const segmentLengthSquared = dx * dx + dy * dy;
    const projection = segmentLengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, (px * dx + py * dy) / segmentLengthSquared));
    const xDistance = px - projection * dx;
    const yDistance = py - projection * dy;
    closestKm = Math.min(closestKm, Math.hypot(xDistance, yDistance));
  }
  return closestKm;
}

function roundToTenth(value: number): number {
  return Math.round(value * 10) / 10;
}
