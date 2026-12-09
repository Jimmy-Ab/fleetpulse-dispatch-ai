# Configuration & Environment Guide

All API environment variables are validated at startup via Zod (`apps/api/src/config/env.schema.ts`). Invalid or missing production configuration causes immediate fail-fast exit. `FIRESTORE_MODE=memory` selects in-process repositories; `emulator` and `firestore` select Firestore-backed repositories, with shipment writes protected by Firestore transactions. Corridor evaluation requires an OpenWeather key. OpenRouteService is used to route shipments with fewer than three stored waypoints when its key is configured; otherwise telemetry falls back to stored points and reference segment durations.

## Backend Environment Variables (`apps/api/.env`)

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | No | `development` | `development`, `test`, or `production` |
| `PORT` | No | `3001` | HTTP listen port (`8080` injected automatically on Cloud Run) |
| `LOG_LEVEL` | No | `info` | `debug`, `info`, `warn`, or `error` |
| `CORS_ORIGINS` | No | `http://localhost:5173` | Comma-separated allowed browser origins |
| `WEBHOOK_HMAC_SECRET` | Yes (prod) | Dev placeholder | >=16 character HMAC-SHA256 secret for signed action tokens; development/example placeholders are rejected in `production` |
| `DISPATCHER_API_KEY` | Yes (prod) | Unset | At least 32 characters and not a development placeholder; sent as `x-api-key` on protected mutation endpoints |
| `FIRESTORE_MODE` | No | `memory` | `memory` (local/eval), `emulator`, or `firestore` (GCP Native Mode); production requires `firestore` |
| `GCP_PROJECT_ID` | No | `fleetpulse-dev-project` | Google Cloud Project ID |
| `FIRESTORE_EMULATOR_HOST` | If `emulator` | Unset | e.g. `localhost:8080`; the API passes this host to the Firestore client |
| `GEMINI_API_KEY` | Phase 2+ | Unset | Google AI Studio / `@google/genai` API key |
| `GEMINI_MODEL` | No | `gemini-2.5-flash` | Gemini model ID |
| `OPENROUTESERVICE_API_KEY` | Yes (prod) | Unset | OpenRouteService route sampling key (2,000 req/day free); production requires it |
| `OPENWEATHERMAP_API_KEY` | Yes (prod) | Unset | OpenWeather current conditions key (1,000 req/day free); production requires it |
| `WEATHER_CACHE_TTL_MINUTES` | No | `30` | Spatial grid cache TTL in minutes (`1`-`180`) |
| `GOOGLE_CALENDAR_ENABLED` | No | `false` | Enables Google Calendar bay slot integration |
| `GOOGLE_CALENDAR_BAY_MAP` | If enabled | Unset | JSON object mapping `bayId` to Google Calendar ID; required when integration is enabled |
| `EMAIL_PROVIDER` | No | `console` | `console`, `gmail`, or `sendgrid` |
| `SENDGRID_API_KEY` | If `sendgrid` | Unset | SendGrid API key |
| `EMAIL_FROM_ADDRESS` | No | `dispatch@example.com` | Sender address for stakeholder notices |

## Frontend Environment Variables (`apps/web/.env`)

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `VITE_API_BASE_URL` | No | `""` (Vite proxy) | Backend origin URL (leave empty in Vite dev to use `/api` proxy) |
| `VITE_APP_TITLE` | No | `FleetPulse Dispatch AI` | Header display title |
