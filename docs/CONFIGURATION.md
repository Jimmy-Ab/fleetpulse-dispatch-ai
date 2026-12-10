# Configuration & Environment Guide

Step-by-step credential setup lives in [SETUP.md](SETUP.md); this page is the variable reference.

All API environment variables are validated at startup via Zod (`apps/api/src/config/env.schema.ts`). Google Calendar uses Application Default Credentials with the `calendar.events` scope; grant the runtime identity access to each configured bay calendar. Local development can use ADC without committing service-account keys. Planning requires `GEMINI_API_KEY` at request time. Configure hub-qualified keys such as `BOLE:BAY_2` (the hub and bay IDs the shipment stops use, not calendar names; a key without a `HUB:` prefix applies to every hub) and explicitly mark reefer bays so incompatible bays are never offered. Keep service-account keys outside the repository; in Docker, mount one read-only with `compose.calendar.yaml` (`GOOGLE_CREDENTIALS_FILE=<path>`). Invalid or missing production configuration causes immediate fail-fast exit. `FIRESTORE_MODE=memory` selects in-process repositories; `emulator` and `firestore` select Firestore-backed repositories, with shipment writes protected by Firestore transactions. Corridor evaluation requires an OpenWeather key. OpenRouteService is used to route shipments with fewer than three stored waypoints when its key is configured; otherwise telemetry falls back to stored points and reference segment durations.

## Backend Environment Variables (`apps/api/.env`)

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | No | `development` | `development`, `test`, or `production` |
| `DEMO_SEED_SHIPMENT` | No | `false` | Inserts a local cold-chain demo shipment at startup; forbidden in production |
| `PORT` | No | `3001` | HTTP listen port (`8080` injected automatically on Cloud Run) |
| `LOG_LEVEL` | No | `info` | `debug`, `info`, `warn`, or `error` |
| `CORS_ORIGINS` | No | `http://localhost:5173` | Comma-separated allowed browser origins |
| `WEBHOOK_HMAC_SECRET` | Yes (prod) | Dev placeholder | >=16 character HMAC-SHA256 secret for signed action tokens; development/example placeholders are rejected in `production` |
| `DISPATCHER_API_KEY` | Yes (prod) | Unset | At least 32 characters and not a development placeholder. Machine key sent as `x-api-key` by telematics feeds and Cloud Scheduler. It acts as the `SERVICE` role: it can plan, scan and post telemetry, but cannot approve or undo |
| `DISPATCHER_USERS` | Yes (prod) | Empty | JSON array of console accounts: `[{"username","displayName","role":"DISPATCHER"\|"VIEWER","passwordHash"}]`. Create each hash with `npm run hash-password -w @fleetpulse/api` (scrypt). Production needs at least one `DISPATCHER`. When empty outside production, demo accounts `dispatcher` and `viewer` with password `fleetpulse-demo` are enabled. Sessions are signed with a key derived from `WEBHOOK_HMAC_SECRET` and last 12 hours; five wrong passwords lock a username for 15 minutes |
| `FIRESTORE_MODE` | No | `memory` | `memory` (local/eval), `emulator`, or `firestore` (GCP Native Mode); production requires `firestore` |
| `GCP_PROJECT_ID` | No | `fleetpulse-dev-project` | Google Cloud Project ID |
| `FIRESTORE_EMULATOR_HOST` | If `emulator` | Unset | e.g. `localhost:8080` for a host-side emulator. `compose.firestore.yaml` sets `firestore:8080` inside the API container and publishes the emulator on host port `8081`. The default Compose file does not set this variable. |
| `GEMINI_API_KEY` | When planning | Unset | Google AI Studio Gemini API key for constrained candidate ranking |
| `GEMINI_MODEL` | No | `gemini-3.5-flash-lite` | Gemini model ID |
| `OPENROUTESERVICE_API_KEY` | Yes (prod) | Unset | OpenRouteService route sampling key (2,000 req/day free); production requires it |
| `OPENWEATHERMAP_API_KEY` | Yes (prod) | Unset | OpenWeather current conditions key (1,000 req/day free); production requires it |
| `WEATHER_CACHE_TTL_MINUTES` | No | `30` | Spatial grid cache TTL in minutes (`1`-`180`) |
| `GOOGLE_CALENDAR_ENABLED` | No | `false` | Enables Google Calendar bay slot integration |
| `GOOGLE_CALENDAR_BAY_MAP` | If enabled | Unset | JSON object mapping `hubId:bayId` keys to Google Calendar IDs; bare bay IDs are supported for single-hub use |
| `GOOGLE_CALENDAR_REEFER_BAY_IDS` | No | Unset | Comma-separated reefer-compatible keys, such as `BOLE:BAY_2`; unmarked bays are excluded for reefer shipments |
| `CROSS_DOCK_MAX_DETOUR_KM` | No | `50` | Maximum off-corridor detour allowed for cold-storage discovery (`1`- `250` km) |
| `AUTOPILOT_MINOR_CHANGES` | No | `true` | When `true`, a top-ranked, verified bay shift that keeps the SLA with a delay under 30 minutes executes without dispatcher approval (spec 3.1). Cross-docks, relays, resequencing and longer delays always wait. With live calendar/email credentials this makes real bookings and sends real email. |
| `MONITORING_SCAN_INTERVAL_MINUTES` | No | `15` | In-process scheduled scan of every `MONITORING` shipment (`0`-`1440`; `0` disables). On Cloud Run prefer Cloud Scheduler calling `POST /api/monitoring/scan`. |
| `EMAIL_PROVIDER` | No | `console` | `console`, `gmail`, or `sendgrid` |
| `SENDGRID_API_KEY` | If `sendgrid` | Unset | SendGrid API key |
| `EMAIL_FROM_ADDRESS` | No | `dispatch@example.com` | Sender address for stakeholder notices |

## Frontend Environment Variables (`apps/web/.env`)

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `VITE_API_BASE_URL` | No | `""` (Vite proxy) | Backend origin URL (leave empty in Vite dev to use `/api` proxy) |
| `VITE_APP_TITLE` | No | `FleetPulse Dispatch AI` | Header display title |
