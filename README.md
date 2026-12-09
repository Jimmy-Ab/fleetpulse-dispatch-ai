# FleetPulse Dispatch AI (V2)

Disruption Recovery & Cold-Chain Logistics engine engineered for GCP Always Free Tier and free API quotas.

## Workspace Layout

- `packages/shared` (`@fleetpulse/shared`): Shared TypeScript domain contracts, FSM transition rules, SSE event types, API DTOs, and Zod schemas.
- `apps/api` (`@fleetpulse/api`): Modular NestJS backend (`FsmModule`, `TelemetryModule`, `SolverModule`, `SagaModule`, `StreamModule`, `DispatchModule`, `WebhooksModule`), Cloud Firestore / in-memory persistence, and the 12-scenario evaluation harness.
- `apps/web` (`@fleetpulse/web`): React 18 + Vite + Tailwind CSS Dispatcher Console with typed REST and SSE clients.
- `docs/`: Architecture and configuration guides ([ARCHITECTURE.md](docs/ARCHITECTURE.md), [CONFIGURATION.md](docs/CONFIGURATION.md)).

## Quickstart

```bash
# 1. Install workspace dependencies
npm install

# 2. Build shared contracts first
npm run build:shared

# 3. Copy environment templates
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env

# 4. Run checks
npm run typecheck
npm run lint
npm run test
npm run build
```

## Key Commands

| Command | Description |
| --- | --- |
| `npm run build` | Builds `@fleetpulse/shared`, `@fleetpulse/api`, and `@fleetpulse/web` |
| `npm run typecheck` | Runs TypeScript type-checking across all workspaces |
| `npm run lint` | Runs ESLint flat config across the repository |
| `npm run test` | Runs Vitest (`shared`, `web`) and Jest (`api`) suites |
| `npm run eval:scenarios` | Runs the deterministic 12-scenario benchmark harness (`--dry-run` in foundation stage) |
| `npm run dev:api` | Starts NestJS API in watch mode on port `3001` |
| `npm run dev:web` | Starts Vite React console on port `5173` (proxies `/api` to `3001`) |
