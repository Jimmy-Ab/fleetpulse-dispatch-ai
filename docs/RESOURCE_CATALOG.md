# Resource catalog data

Phase 2 reads optional operational inventory from Firestore. These collections are read-only inputs; the solver never reserves resources. Availability is checked again by the calendar adapter for the selected hub and appointment window.

## cold_storage_hubs

Use the Firestore document ID as hubId. Each record must include name, location {lat, lng}, detourKm, detourMins, crossDockFeeUsd, availableReeferBays, minTempC, maxTempC, reChillDurationMins, and isAvailable. The full shared schema is ColdStorageHubSchema in packages/shared/src/validation/resource.schema.ts.

`detourKm` is validated but recalculated against the shipment corridor during discovery. `detourMins` is the operational time estimate and must be maintained by the inventory owner. Temperature bounds must cover the shipment cold-chain range. Records with no reefer bays, invalid fields, or excessive calculated detour are ignored.

## relay_candidates

Use the Firestore document ID as vehicleId. Each record must include driverId, currentLocation, availableVolumeM3, isReeferEquipped, remainingHosMins, estimatedRendezvousEtaIso, suggestedRendezvousPoint, handoverDurationMins, estimatedCostUsd, and isAvailable. The full shared schema is RelayCandidateSchema in packages/shared/src/validation/resource.schema.ts.

The solver checks available volume, reefer eligibility, HOS against handover plus remaining route duration, and a calendar-backed destination bay. Keep this collection current: availability and HOS are point-in-time snapshots. `driverId` is removed from Gemini planner input.

## Operations

The adapter queries at most 100 available records in each collection. With in-memory persistence or missing catalog records, discovery returns no resources and the solver emits only strategies supported by available data. An authorized operational data pipeline must populate and maintain these collections before cross-dock or relay options can appear in production.