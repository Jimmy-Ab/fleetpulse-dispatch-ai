import { z } from 'zod';
import { GeoPointSchema } from './shipment.schema';

export const ColdStorageHubSchema = z.object({
  hubId: z.string().min(1),
  name: z.string().min(1),
  location: GeoPointSchema,
  detourKm: z.number().min(0),
  detourMins: z.number().min(0),
  crossDockFeeUsd: z.number().min(0),
  availableReeferBays: z.number().int().min(0),
  minTempC: z.number(),
  maxTempC: z.number(),
  reChillDurationMins: z.number().int().positive(),
  isAvailable: z.boolean(),
}).refine((hub) => hub.minTempC <= hub.maxTempC, {
  message: 'Cold-storage temperature range is invalid',
});

export const RelayCandidateSchema = z.object({
  vehicleId: z.string().min(1),
  driverId: z.string().min(1),
  currentLocation: GeoPointSchema,
  availableVolumeM3: z.number().min(0),
  isReeferEquipped: z.boolean(),
  remainingHosMins: z.number().min(0),
  estimatedRendezvousEtaIso: z.string().datetime(),
  suggestedRendezvousPoint: GeoPointSchema,
  handoverDurationMins: z.number().int().positive(),
  estimatedCostUsd: z.number().min(0),
  isAvailable: z.boolean(),
});

export const ColdStorageHubCatalogRecordSchema = ColdStorageHubSchema;
export const RelayCandidateCatalogRecordSchema = RelayCandidateSchema;
