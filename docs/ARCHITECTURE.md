# FleetPulse Dispatch AI (V2) — Architecture Specification

## 1. Architectural Overview

FleetPulse Dispatch AI V2 is structured as an **npm-workspaces TypeScript monorepo** containing a modular monolith backend (`@fleetpulse/api`), a single-page React dispatcher console (`@fleetpulse/web`), and a shared domain contracts package (`@fleetpulse/shared`).

### Why a Modular Monolith + Shared Contracts Package?
- **Aligned with GCP Always Free Tier**: Running a single NestJS Cloud Run service (with Cloud Firestore Native Mode) avoids inter-service network hops, extra container cold starts, and multi-service hosting overhead while preserving clean module boundaries.
- **Zero Schema Drift**: `packages/shared` compiles to a workspace dependency consumed by both NestJS and React, keeping `ShipmentRecord`, `MitigationOption`, `WorkflowState`, SSE `StreamEvent` payloads, and Zod validation schemas synchronized at compile time.
- **Deterministic AI Orchestration**: Rather than allowing an LLM to call mutating APIs directly, business orchestration is split into deterministic stages: `TelemetryService` (risk scoring) -> `SolverService` (constrained Gemini 2.5 Flash read-only planning) -> `PolicyVerifierService` (hard operational constraints) -> `FsmService` (approval gate) -> `SagaService` (idempotent execution + LIFO rollbacks).

## 2. Folder Structure

```text
fleetpulse-dispatch-ai/
├── packages/shared/              # Shared TypeScript contracts, FSM transitions, SSE events, Zod schemas
│   └── src/
│       ├── domain/               # ShipmentRecord, MitigationOption, Saga contracts, FSM rules
│       ├── events/               # Typed SSE StreamEvent union
│       ├── api/                  # REST DTOs, webhook payloads, ApiErrorEnvelope
│       └── validation/           # Zod schemas shared across boundaries
├── apps/api/                     # NestJS backend API
│   └── src/
│       ├── config/               # Zod startup env validation & typed AppConfig
│       ├── common/
│       │   ├── errors/           # DomainException hierarchy & AllExceptionsFilter
│       │   ├── guards/           # ApiAuthGuard & WebhookSignatureGuard
│       │   ├── logging/          # StructuredLoggerService (Cloud Run JSON + redaction)
│       │   ├── crypto/           # SHA-256 idempotency key builder & HMAC action tokens
│       │   └── persistence/      # Repository ports, FirestoreProvider, in-memory and Firestore repositories
│       ├── health/               # GET /api/health
│       ├── integrations/         # External ports plus ORS, OWM, Calendar, and Gemini adapters
│       ├── modules/
│       │   ├── stream/           # SSE execution stream hub (GET /api/shipments/:id/stream)
│       │   ├── fsm/              # Deterministic Finite State Machine & transition guard
│       │   ├── telemetry/        # Corridor waypoints, weather cache, thermal decay scorer
│       │   ├── solver/           # Bay capacity, multi-stop ripple, Gemini planner, PolicyVerifier
│       │   ├── saga/             # Idempotent Saga orchestrator & compensating rollback runner
│       │   ├── dispatch/         # Dispatcher REST endpoints & chaos simulator
│       │   └── webhooks/         # Inbound closed-loop reply webhook handler
│       └── eval/                 # Scenario IDs and dry-run harness entrypoint
└── apps/web/                     # React 18 + Vite + Tailwind CSS Dispatcher Console
    └── src/
        ├── config/               # Validated VITE_* client config
        ├── services/             # Typed REST fetch client & EventSource SSE client
        ├── hooks/                # useShipmentStream SSE hook
        └── components/           # common/, kpi/, corridor/, workbench/ UI regions
```

## 3. Module Boundaries & Dependency Rules

All module dependencies form a strict Directed Acyclic Graph (DAG):

```text
[AppConfigModule] (Global)   [CommonModule] (Global: Logger, Guards, Crypto, Repositories)
         │                            │
         └──────────────┬─────────────┘
                        ▼
               [IntegrationsModule] (ports + read-only adapters)
                        │
   ┌────────────────────┼────────────────────┐
   ▼                    ▼                    ▼
[StreamModule]    [TelemetryModule]    [SolverModule]
   ▲                    │                    │
   │                    └─────────┬──────────┘
   ├──────────────[FsmModule]─────┤
   │                  ▲           │
   │                  │           ▼
   └──────────────[SagaModule] ◄──┤
                      ▲           │
        ┌─────────────┴───────────┤
        ▼                         ▼
 [DispatchModule]         [WebhooksModule]
```

### Module Responsibilities

| Module | Owns | Public Interface | Allowed Consumers |
| --- | --- | --- | --- |
| `AppConfigModule` | Validated `AppConfig` | `APP_CONFIG` token | All backend modules |
| `CommonModule` | Structured logger, crypto utils, auth guards, persistence repos | `SHIPMENT_REPOSITORY`, `LEDGER_REPOSITORY`, guards, logger | All backend modules |
| `IntegrationsModule` | External API adapters (ORS, OWM, GCal, Gmail/SendGrid, Gemini) | `ROUTING_PORT`, `WEATHER_PORT`, `BAY_CAPACITY_PORT`, `MITIGATION_PLANNER_PORT`, `CALENDAR_PORT`, messaging, relay assignment, and inbound parsing | `TelemetryModule`, `SolverModule`, `SagaModule`, `WebhooksModule` |
| `StreamModule` | RxJS SSE broadcast stream per `shipmentId` | `StreamService.emit()`, `GET /api/shipments/:id/stream` | Any domain module (leaf dependency) |
| `FsmModule` | State transition validation & optimistic-locked state updates | `FsmService.assertValidTransition()`, `FsmService.transitionState()` | `SagaModule`, `DispatchModule`, `WebhooksModule` |
| `TelemetryModule` | Corridor waypoint extraction, spatial weather cache, thermal decay scoring | `TelemetryService.evaluateCorridorRisk()` | `DispatchModule`, `EvalHarness` |
| `SolverModule` | Bay/time candidate generation, Gemini ranking, deterministic rule-based `PolicyVerifierService` | `SolverService.generateMitigationOptions()`, `PolicyVerifierService.verifyOption()` | `DispatchModule`, `WebhooksModule`, `EvalHarness` |
| `SagaModule` | Idempotent `execution_ledger` checks & LIFO rollback stack | `SagaService.executeMitigation()` | `DispatchModule`, `EvalHarness` |
| `DispatchModule` | Dispatcher REST routes (`/api/shipments`, `/kpis`, `/:id/plan`, `/:id/approve`, `/:id/simulate-disruption`) | HTTP endpoints | External clients (`apps/web`) |
| `WebhooksModule` | Inbound email/reply parsing & re-plan trigger (`/api/webhooks/inbound-response`) | HTTP webhook endpoint | Email provider webhook |

## 4. Security Architecture

- **Startup Env Validation**: `EnvSchema` validates configuration before NestJS listens; production mode requires native Firestore and an explicit GCP project, rejects example HMAC/API-key placeholders, requires a 32-character dispatcher API key, and blocks wildcard CORS origins.
- **Backend-Enforced Authorization**:
  - Mutating dispatcher endpoints (`/plan`, `/approve`, `/simulate-disruption`) are protected by `ApiAuthGuard` (`x-api-key` checked with `crypto.timingSafeEqual`).
  - Inbound webhooks (`/api/webhooks/inbound-response`) are protected by `WebhookSignatureGuard`, verifying HMAC-SHA256 signed action tokens (`signActionToken` / `verifyActionToken`).
- **HTTP Hardening**: `helmet()` security headers, explicit `CORS_ORIGINS` allowlist, Zod runtime schema validation on payloads, and `AllExceptionsFilter` returning sanitized `ApiErrorEnvelope` responses without leaking internal stack traces.
- **Log Redaction**: `StructuredLoggerService` redacts `authorization`, `x-api-key`, `apiKey`, `secret`, and `token` keys before emitting JSON logs.

## 5. Adding New Modules or Features

1. **Contracts**: Add or update types and Zod schemas in `packages/shared/src/` and rebuild with `npm run build:shared`.
2. **External Integrations**: Define a port interface in `apps/api/src/integrations/contracts/` and token in `integration-tokens.ts`; implement the adapter in `apps/api/src/integrations/adapters/` and bind it in `IntegrationsModule`.
3. **Domain Logic**: Implement inside the owning module under `apps/api/src/modules/` without creating back-edges to controllers.
4. **Tests & Evaluation**: Add unit tests next to or under `test/unit/` and register deterministic scenarios in `apps/api/src/eval/`.

## 6. Implementation Status

Phase 1 telemetry includes [OpenRouteService GeoJSON directions](https://giscience.github.io/openrouteservice/v9.10.0/api-reference/endpoints/directions/requests-and-return-types), [OpenWeather current conditions](https://openweathermap.org/api/current), a 30-minute route/weather cache, deterministic delay/thermal/SLA scoring, and `TELEMETRY_SCORED` SSE events. If a shipment already contains at least three corridor waypoints, those stored samples are used without another routing request. Without ORS credentials, the fallback uses stored waypoints and a 30-minute reference duration per sample. OpenWeather current conditions are not a forecast.

The initial risk heuristic remains uncalibrated: rain and wind rates are capped per segment, delay risk thresholds are 30/60/120 minutes, cold-chain risk compares excursion against 40%/75%/100% of the remaining buffer, and fixed stop penalties raise risk to at least HIGH. Historical route data and operations policy are needed before using these estimates as dispatch authority.

Phase 2 adds read-only Google Calendar availability checks using Application Default Credentials, hub-qualified bay calendar maps, explicit reefer-bay configuration, and Gemini 2.5 Flash structured ranking of server-generated candidate IDs. `POST /api/shipments/:id/plan` evaluates risk, obtains available bay/time candidates, runs deterministic policy verification, and transitions verified plans through the FSM to `AWAITING_APPROVAL`. The planner supports bay/time shifts plus read-only cold-storage cross-dock and fleet relay discovery. Cross-dock hubs are read from the Firestore `cold_storage_hubs` collection; standby vehicles are read from `relay_candidates`. Each document must satisfy the shared catalog schema in `packages/shared/src/validation/resource.schema.ts`; malformed and unavailable records are ignored. Cross-dock detour distance is estimated from the stored corridor geometry, bounded by `CROSS_DOCK_MAX_DETOUR_KM`, and the catalog's `detourMins` is used for timing. Relay proposals require shipment cargo volume and measured remaining route duration, a refrigerated vehicle when needed, sufficient capacity and HOS, and a calendar-backed destination bay. Empty or unavailable catalogs yield no candidate.

The authenticated `POST /api/shipments/:id/telemetry` endpoint accepts timestamped position updates. It stores the latest location with optimistic locking, refreshes remaining-route duration from ORS (or an estimate supplied by the feed), and emits `VEHICLE_POSITION_UPDATED`; stale readings are rejected and route failure clears stale route duration. See [OPERATIONAL_DATA.md](OPERATIONAL_DATA.md) for the feed contract. The shipment contract accepts a latest known vehicle location, optional per-stop service durations, cargo volume, and remaining route duration. For resequencing, the solver requests directed route durations from `ROUTING_PORT` for the current location and every ordered stop pair. It considers changed orders only when every route duration is available, the shipment has only pending stops within the planning limit, and each stop has a confirmed bay appointment inside its delivery window. Policy verification checks the full sequence and every bay result. Cold-chain plans are skipped when the remaining-route exposure baseline is unavailable or the projected buffer is exhausted. Dock service duration defaults to 60 minutes when absent, and calendar availability is a snapshot; Phase 3 must recheck capacity immediately before booking. Gemini ranks server-generated candidates only and cannot alter their verified operational facts.

Phase 3 implements approval-gated Saga execution, calendar reservations, messaging and relay adapters, signed inbound reply parsing/replanning, and fresh capacity checks immediately before mutation. Calendar availability remains a snapshot and needs production concurrency validation. Phase 4 delivers the interactive operations console and 12 registered deterministic guardrail scenarios. The harness validates representative policy, idempotency, token-signing, and optimistic-lock invariants; it does not replace provider integration or load testing.\n\n## 7. Testing & Verification Commands

- `npm run typecheck`: TypeScript strict verification across `shared`, `api`, and `web`.
- `npm run lint`: ESLint type-aware linting across all packages and apps.
- `npm run test`: Runs Vitest (`packages/shared`, `apps/web`) and Jest (`apps/api`).
- `npm run build`: Compiles all packages and apps into production artifacts.
- `npm run eval:scenarios`: Runs the 12-scenario deterministic benchmark harness (`--dry-run` until Phase 4 scenarios are implemented).
