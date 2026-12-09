# Operational data feeds

## Vehicle position and route updates

POST timestamped vehicle updates to `/api/shipments/{shipmentId}/telemetry`. The endpoint is protected by `ApiAuthGuard`; callers must send the configured `x-api-key`. Shared request validation lives in `VehiclePositionUpdateSchema`.

```json
{
  "location": { "lat": 8.98, "lng": 38.75 },
  "observedAtIso": "2026-12-10T10:20:00.000Z",
  "remainingRouteDurationMins": 145
}
```

`remainingRouteDurationMins` is optional. When supplied, it must be the current estimate through the remaining stops. If omitted, the API estimates driving time via ORS and adds each remaining stop service duration (60 minutes when unspecified). A missing or failed route estimate does not discard the position: the API stores the fresh location, clears any old duration, and emits a `ROUTE_DURATION_UNAVAILABLE` SSE event. Route-dependent planner options then fail closed.

The API rejects updates more than 15 minutes old, more than one minute in the future, or older than the last accepted position. An exact retry of the latest timestamp and coordinates is idempotent. Accepted updates use optimistic locking, use the fresh position as the next risk-evaluation route origin while retaining stored corridor samples, and emit `VEHICLE_POSITION_UPDATED`. Calls that race with another shipment mutation can receive an optimistic-lock conflict and should retry with a fresh observation.

The telematics provider is not prescribed by the product specification. Connect a fleet provider or gateway by pushing its timestamped readings to this endpoint; credentials for a third-party fleet service are not currently configured.

## Resource inventory

Populate and maintain the Firestore `cold_storage_hubs` and `relay_candidates` collections using the contract in [RESOURCE_CATALOG.md](RESOURCE_CATALOG.md). Availability and driver HOS are point-in-time values; planning reads them but does not reserve them.

## Planning behavior

A fresh accepted position triggers new ORS corridor geometry during risk evaluation when ORS is configured. Multi-stop resequencing additionally requires durations for each directed leg, all pending stops to fit the solver planning limit, and a confirmed bay appointment at every stop.