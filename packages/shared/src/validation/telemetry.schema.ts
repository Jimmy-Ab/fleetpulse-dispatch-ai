import { z } from 'zod';
import { GeoPointSchema } from './shipment.schema';

export const VehiclePositionUpdateSchema = z.object({
  location: GeoPointSchema,
  observedAtIso: z.string().datetime(),
  remainingRouteDurationMins: z.number().finite().nonnegative().optional(),
});