# FleetPulse Dispatch AI (V2)

Disruption Recovery & Cold-Chain Logistics engine engineered for GCP Always Free Tier and free API quotas.

## Workspace Layout

- `packages/shared` (`@fleetpulse/shared`): Shared TypeScript domain contracts, FSM transition rules, SSE event types, API DTOs, and Zod schemas.
- `apps/api` (`@fleetpulse/api`): Modular NestJS backend (`FsmModule`, `TelemetryModule`, `SolverModule`, `SagaModule`, `StreamModule`, `DispatchModule`, `WebhooksModule`), Cloud Firestore / in-memory persistence, and the 12-scenario evaluation harness.
- `apps/web` (`@fleetpulse/web`): React 18 + Vite + Tailwind CSS Dispatcher Console with typed REST and SSE clients.
- `docs/`: Project documents and engineering guides ([document index](docs/README.md), [ARCHITECTURE.md](docs/ARCHITECTURE.md), [CONFIGURATION.md](docs/CONFIGURATION.md)).

## Docker Quickstart

For step-by-step credentials (weather, routing, Gemini, Google Calendar bays, email) and every way to run the stack, see [docs/SETUP.md](docs/SETUP.md).
Cloud Run, Firestore, Cloud Scheduler and Inbound Parse deployment steps are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). They have not been run from this repository.

Requires Docker Desktop (or another Docker Engine with Compose v2). The default stack uses in-memory persistence and seeds one demo shipment; no cloud credentials are needed to open the console.

```bash
cp apps/api/.env.example apps/api/.env
docker compose up --build
```

Open [http://localhost:8080](http://localhost:8080). The API health endpoint is [http://localhost:3001/api/health](http://localhost:3001/api/health). Stop the stack with `docker compose down`. Set `DEMO_SEED_SHIPMENT=false` in `apps/api/.env` to disable the demo record.

For Firestore emulator testing, start the emulator override (it sets `FIRESTORE_MODE=emulator` and configures the API connection automatically):

```bash
docker compose -f compose.yaml -f compose.firestore.yaml up --build
```

To give the API container Google Calendar bay access, mount a service-account key read-only with the calendar override (it sets `GOOGLE_APPLICATION_CREDENTIALS` inside the container; the key never enters the image):

```bash
GOOGLE_CREDENTIALS_FILE=$HOME/.config/fleetpulse/calendar-sa.json \
  docker compose -f compose.yaml -f compose.calendar.yaml up --build
```

The emulator is available on port `8081` from the host. The API dashboard can load without provider keys; AI planning and live routing/weather integrations require their corresponding keys. The sample dispatcher key is `dev-dispatcher-key`; use it only locally.

## Developer Quickstart

```bash
npm install
npm run build:shared
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
npm run typecheck
npm run lint
npm run test
npm run build
```

`npm run dev:api` and `npm start -w @fleetpulse/api` load `apps/api/.env` when it exists (Node `--env-file-if-exists`); variables already set in the shell take precedence. Requires Node 22.9 or newer.

## Key Commands

| Command | Description |
| --- | --- |
| `npm run build` | Builds `@fleetpulse/shared`, `@fleetpulse/api`, and `@fleetpulse/web` |
| `npm run typecheck` | Runs TypeScript type-checking across all workspaces |
| `npm run lint` | Runs ESLint flat config across the repository |
| `npm run test` | Runs Vitest (`shared`, `web`) and Jest (`api`) suites |
| `npm run eval:scenarios` | Runs the 12 deterministic guardrail scenarios (`--dry-run` lists them without executing checks) |
| `npm run dev:api` | Starts NestJS API in watch mode on port `3001` |
| `npm run dev:web` | Starts Vite React console on port `5173` (proxies `/api` to `3001`) |
