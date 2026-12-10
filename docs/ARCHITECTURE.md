# FleetPulse Dispatch AI (V2) — Architecture Specification

## 1. Architectural Overview

FleetPulse Dispatch AI V2 is structured as an **npm-workspaces TypeScript monorepo** containing a modular monolith backend (`@fleetpulse/api`), a single-page React dispatcher console (`@fleetpulse/web`), and a shared domain contracts package (`@fleetpulse/shared`).

### Why a Modular Monolith + Shared Contracts Package?
- **Aligned with GCP Always Free Tier**: Running a single NestJS Cloud Run service (with Cloud Firestore Native Mode) avoids inter-service network hops, extra container cold starts, and multi-service hosting overhead while preserving clean module boundaries.
- **Zero Schema Drift**: `packages/shared` compiles to a workspace dependency consumed by both NestJS and React, keeping `ShipmentRecord`, `MitigationOption`, `WorkflowState`, SSE `StreamEvent` payloads, and Zod validation schemas synchronized at compile time.
- **Deterministic AI Orchestration**: Rather than allowing an LLM to call mutating APIs directly, business orchestration is split into deterministic stages: `TelemetryService` (risk scoring) -> `SolverService` (Gemini tool-calling planner over read-only discovery tools) -> `PolicyVerifierService` (hard operational constraints) -> `FsmService` (approval gate, or the minor-change autopilot) -> `SagaService` (idempotent execution + LIFO rollbacks).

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
│       └── eval/                 # 12 deterministic guardrail scenarios
└── apps/web/                     # React 18 + Vite + Tailwind CSS Dispatcher Console
    └── src/
        ├── config/               # Validated VITE_* client config
        ├── services/             # Session storage, typed REST client, fetch-based SSE client
        ├── hooks/                # useShipmentStream SSE hook
        └── components/           # Shared console components; the desk layout lives in App.tsx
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
        ▼                         │
 [DispatchModule] ◄───────[WebhooksModule]
 (MitigationWorkflowService,
  MonitoringService)
```

`WebhooksModule` imports `DispatchModule` only for the exported `MitigationWorkflowService`, so a stakeholder replan ends through the same approval/autopilot gate as every other plan. Nothing imports `WebhooksModule`, and FSM, Telemetry, Solver and Saga import neither.

### Module Responsibilities

| Module | Owns | Public Interface | Allowed Consumers |
| --- | --- | --- | --- |
| `AppConfigModule` | Validated `AppConfig` | `APP_CONFIG` token | All backend modules |
| `CommonModule` | Structured logger, crypto utils, auth guards, persistence repos | `SHIPMENT_REPOSITORY`, `LEDGER_REPOSITORY`, guards, logger | All backend modules |
| `IntegrationsModule` | External API adapters (ORS, OWM, GCal, Gmail/SendGrid, Gemini) | `ROUTING_PORT`, `WEATHER_PORT`, `BAY_CAPACITY_PORT`, `MITIGATION_PLANNER_PORT`, `CALENDAR_PORT`, messaging, relay assignment, and inbound parsing | `TelemetryModule`, `SolverModule`, `SagaModule`, `WebhooksModule` |
| `StreamModule` | RxJS SSE broadcast stream per `shipmentId` | `StreamService.emit()`, `GET /api/shipments/:id/stream` | Any domain module (leaf dependency) |
| `FsmModule` | State transition validation & optimistic-locked state updates | `FsmService.assertValidTransition()`, `FsmService.transitionState()` | `SagaModule`, `DispatchModule`, `WebhooksModule` |
| `TelemetryModule` | Corridor waypoint extraction, spatial weather cache, thermal decay scoring | `TelemetryService.evaluateCorridorRisk()` | `DispatchModule`, `EvalHarness` |
| `SolverModule` | Read-only discovery toolbox for the Gemini tool-calling planner, candidate registry, deterministic `PolicyVerifierService`, bay timeline reads | `SolverService.generateMitigationOptions()`, `SolverService.getBaySchedule()`, `PolicyVerifierService.verifyOption()` | `DispatchModule`, `EvalHarness` |
| `SagaModule` | Idempotent `execution_ledger` checks & LIFO rollback stack | `SagaService.executeMitigation()` | `DispatchModule`, `EvalHarness` |
| `DispatchModule` | Dispatcher REST routes (`/api/shipments`, `/kpis`, `/:id/telemetry`, `/:id/plan`, `/:id/approve`, `/:id/simulate-disruption`, `/:id/simulate-reply-token`, `/:id/bay-schedule`, `/api/monitoring`, `/api/monitoring/scan`); `MitigationWorkflowService` (plan → verify → approval or autopilot → Saga) and `MonitoringService` (scheduled scans) | HTTP endpoints, exported `MitigationWorkflowService` | External clients (`apps/web`), Cloud Scheduler, `WebhooksModule` |
| `WebhooksModule` | Inbound reply parsing & re-plan trigger (`/api/webhooks/inbound-response`), accepting JSON or SendGrid Inbound Parse multipart posts | HTTP webhook endpoint | Email provider webhook |

## 4. Security Architecture

- **Startup Env Validation**: `EnvSchema` validates configuration before NestJS listens; production mode requires native Firestore and an explicit GCP project, rejects example HMAC/API-key placeholders, requires a 32-character dispatcher API key and at least one `DISPATCHER` account in `DISPATCHER_USERS`, and blocks wildcard CORS origins.
- **Backend-Enforced Authorization**:
  - **Sign-in and roles.** People sign in at `POST /api/auth/login` with an account from `DISPATCHER_USERS` (scrypt password hashes) and receive a 12-hour HMAC-signed session token, sent as `Authorization: Bearer`. `SessionService` re-checks the account on every request, so removing or demoting a user takes effect immediately. Machines use `x-api-key` (`DISPATCHER_API_KEY`, compared with `crypto.timingSafeEqual`) and act as the `SERVICE` role. `ApiAuthGuard` authenticates either and checks the route's `@Roles()`: read routes (shipment list, KPIs, bay schedule, history, monitoring status, the SSE stream, `GET /api/auth/me`) allow `VIEWER`, `DISPATCHER` and `SERVICE`; changes (`/telemetry`, `/plan`, `/simulate-disruption`, `/simulate-reply-token`, `/api/monitoring/scan`) default to `DISPATCHER` and `SERVICE`; `/approve` and `/undo` allow only a signed-in `DISPATCHER`, whose display name is recorded as the approver (the request body's `approvedBy` is ignored). Five failed sign-ins lock a username for 15 minutes (per instance). A unit test asserts each route's path, POST method, and guard metadata; before this check, `/approve` had no route decorator and returned 404.
  - `/simulate-reply-token` and the `SIMULATED_API_FAILURE` fault injection are refused when `NODE_ENV=production`.
  - Inbound webhooks (`/api/webhooks/inbound-response`) are protected by `WebhookSignatureGuard`, verifying HMAC-SHA256 signed action tokens (`signActionToken` / `verifyActionToken`). SendGrid Inbound Parse posts are normalized first by `InboundParseMiddleware`: it requires SendGrid's SPF or DKIM result to pass, extracts the token from the (quoted) notice text, and keeps only the new reply text. The sender allowlist and timestamp checks then run as for JSON replies.
  - Action tokens are written into stakeholder notices and bay calendar event descriptions so hub staff can reply; they are stripped from ledger entries and SSE step payloads. Driver notices carry route instructions and no token.
- **HTTP Hardening**: `helmet()` security headers, explicit `CORS_ORIGINS` allowlist, Zod runtime schema validation on payloads, and `AllExceptionsFilter` returning sanitized `ApiErrorEnvelope` responses without leaking internal stack traces.
- **Log Redaction**: `StructuredLoggerService` recursively redacts keys containing `authorization`, `apikey`, `secret`, `token`, `password`, or `credential` (case, `-`, and `_` insensitive) before emitting JSON logs. Action tokens are stripped from execution-ledger payloads and are never logged by the console messaging adapter.

## 5. Adding New Modules or Features

1. **Contracts**: Add or update types and Zod schemas in `packages/shared/src/` and rebuild with `npm run build:shared`.
2. **External Integrations**: Define a port interface in `apps/api/src/integrations/contracts/` and token in `integration-tokens.ts`; implement the adapter in `apps/api/src/integrations/adapters/` and bind it in `IntegrationsModule`.
3. **Domain Logic**: Implement inside the owning module under `apps/api/src/modules/` without creating back-edges to controllers.
4. **Tests & Evaluation**: Add unit tests next to or under `test/unit/` and register deterministic scenarios in `apps/api/src/eval/`.

## 6. Implementation Status

Phase 1 telemetry includes [OpenRouteService GeoJSON directions](https://giscience.github.io/openrouteservice/v9.10.0/api-reference/endpoints/directions/requests-and-return-types), [OpenWeather current conditions](https://openweathermap.org/api/current), a 30-minute route/weather cache, deterministic delay/thermal/SLA scoring, and `TELEMETRY_SCORED` SSE events. If a shipment already contains at least three corridor waypoints, those stored samples are used without another routing request. Without ORS credentials, the fallback uses stored waypoints and a 30-minute reference duration per sample. OpenWeather current conditions are not a forecast.

The initial risk heuristic remains uncalibrated: rain and wind rates are capped per segment, delay risk thresholds are 30/60/120 minutes, cold-chain risk compares excursion against 40%/75%/100% of the remaining buffer, and fixed stop penalties raise risk to at least HIGH. Historical route data and operations policy are needed before using these estimates as dispatch authority.

Phase 2 adds read-only Google Calendar availability checks using Application Default Credentials, hub-qualified bay calendar maps, explicit reefer-bay configuration, and a Gemini planner (see "Agentic planning" below). `POST /api/shipments/:id/plan` evaluates risk, obtains available bay/time candidates, runs deterministic policy verification, and transitions verified plans through the FSM to `AWAITING_APPROVAL`. The planner supports bay/time shifts plus read-only cold-storage cross-dock and fleet relay discovery. Cross-dock hubs are read from the Firestore `cold_storage_hubs` collection; standby vehicles are read from `relay_candidates`. Each document must satisfy the shared catalog schema in `packages/shared/src/validation/resource.schema.ts`; malformed and unavailable records are ignored. Cross-dock detour distance is estimated from the stored corridor geometry, bounded by `CROSS_DOCK_MAX_DETOUR_KM`, and the catalog's `detourMins` is used for timing. Relay proposals require shipment cargo volume and measured remaining route duration, a refrigerated vehicle when needed, sufficient capacity and HOS, and a calendar-backed destination bay. Empty or unavailable catalogs yield no candidate.

The authenticated `POST /api/shipments/:id/telemetry` endpoint accepts timestamped position updates. It stores the latest location with optimistic locking, refreshes remaining-route duration from ORS (or an estimate supplied by the feed), and emits `VEHICLE_POSITION_UPDATED`; stale readings are rejected and route failure clears stale route duration. See [OPERATIONAL_DATA.md](OPERATIONAL_DATA.md) for the feed contract. The shipment contract accepts a latest known vehicle location, optional per-stop service durations, cargo volume, and remaining route duration. For resequencing, the solver requests directed route durations from `ROUTING_PORT` for the current location and every ordered stop pair. It considers changed orders only when every route duration is available, the shipment has only pending stops within the planning limit, and each stop has a confirmed bay appointment inside its delivery window. Policy verification checks the full sequence and every bay result. Cold-chain plans are skipped when the remaining-route exposure baseline is unavailable or the projected buffer is exhausted. Dock service duration defaults to 60 minutes when absent, and calendar availability is a snapshot; Phase 3 must recheck capacity immediately before booking. Gemini ranks server-generated candidates only and cannot alter their verified operational facts.

Phase 3 implements approval-gated Saga execution, calendar reservations, messaging and relay adapters, signed inbound reply parsing/replanning, and fresh capacity checks immediately before mutation. A failed replan returns the shipment to `MONITORING` when it is still in `MITIGATION_PLANNED`. Calendar availability remains a snapshot and needs production concurrency validation. `POST /api/shipments/:id/plan` also accepts `COMPENSATED_FAILURE`, returning the shipment to `MONITORING` before scoring risk again. Major changes stop at `AWAITING_APPROVAL`; minor bay shifts may run on autopilot (see below).

Approval (`POST /api/shipments/:id/approve`) records the signed-in dispatcher's name on the shipment (`approvedBy`) and in the `EXECUTING` transition reason. `FsmService.transitionState()` retries up to three times when the repository reports an optimistic-lock conflict, re-reading the shipment and re-validating the transition each time; callers that pin an expected version still fail fast. The Saga retries transient `ExternalIntegrationError`s up to three times (250 ms linear backoff) only for `reserveHubDockBay` and `assignFleetRelayTransfer`, whose adapters deduplicate by idempotency key. Stakeholder and driver notices are retried only when the provider definitely refused the message (HTTP 429 or 5xx, marked `retryable`); a network error or timeout is not retried because email providers cannot deduplicate a resend. Each `SAGA_STEP_UPDATE` carries `durationMs` and a credential-free `requestSummary`. When execution fails, the `COMPENSATED_FAILURE` transition reason and an `ERROR` stream event carry the sanitized cause.

Google Calendar inserts cannot be conditional, so two approvals for different shipments can both pass the Saga's capacity recheck. After inserting, `GoogleCalendarAdapter.reserveDockBay()` lists the bay's events in the booked window. Any non-FleetPulse event blocks the booking. Between FleetPulse bookings, the earliest `created` event (ties broken by ID) keeps the bay. A losing reservation deletes its own event and fails, and the Saga compensates. If the listing fails, the reservation is withdrawn rather than left unverified. `PolicyVerifierService` checks relay HOS against the same budget as the solver: drive time to the rendezvous, plus handover, plus the remaining route.

The disruption simulator's `SIMULATED_API_FAILURE` scenario plans like a corridor delay and marks the shipment with `simulatedFailureAction: 'dispatchStakeholderNotice'`. On approval, the Saga fails that step, so the calendar reservation is compensated and the shipment ends in `COMPENSATED_FAILURE`. The marker is cleared by any new plan and by the Saga's terminal transition, and it is ignored in production. `POST /api/shipments/:id/simulate-reply-token` issues a 30-minute signed action token for the shipment's first stakeholder so the reply simulator exercises the real webhook guard; parsing the reply still requires `GEMINI_API_KEY`.

`GET /api/shipments/kpis` and the console KPI strip both use `summarizeOperationalKpis()`. The console imports `@fleetpulse/shared/operational-kpis`; Vite compiles that module from source because the CommonJS build does not expose the named export to the bundler. Invalid request bodies return HTTP 400 with `VALIDATION_ERROR` and issue paths only. Firestore writes ignore `undefined` properties so cleared optional fields do not fail the transaction. The default Compose stack does not set `FIRESTORE_EMULATOR_HOST`; that variable is set only by `compose.firestore.yaml`.

The dispatcher console (`apps/web/src/components/dispatch/`) renders only API and SSE data: KPI strip, a rail ordered by pending decisions then corridor risk then thermal buffer, the thermal buffer gauge (projected exposure against the remaining buffer, using the telemetry scorer's 40% and 75% thresholds), corridor waypoints with sampled weather and segment delay, stops with bay constraints, the disruption simulator and an on-demand multi-bay timeline in the left 60% column; in the right 40% column, side-by-side option columns with the planner's reason, the Saga actions each option will run, and a one-click named "Approve & execute"; the live trace (planner tool calls, autopilot decisions, step durations, expandable payloads); and the inbound reply simulator. The top bar shows autopilot and scan status with a "Scan all now" button. The console signs in first and reads the stream with `fetch` so the session token travels in the `Authorization` header; the activity status shows connecting, live, reconnecting or offline, and the reader reconnects after 3 s. Barlow and Barlow Condensed are self-hosted through `@fontsource`; the console makes no third-party requests.

### Undo, history and route map

**Undo window.** An autopilot execution can be undone by a signed-in dispatcher for `AUTOPILOT_UNDO_WINDOW_MINS` (15) minutes after it completes (`POST /api/shipments/:id/undo`). The Saga's `COMPLETED` transition stamps `executionCompletedAtIso`. `SagaService.undoExecution()` first moves `COMPLETED` → `COMPENSATED_FAILURE` with `undoneBy` (the optimistic lock makes a concurrent second undo fail instead of compensating twice), then compensates every `SUCCEEDED` ledger entry of that execution newest first, using the same compensation handlers as a failed run. Stakeholders receive a superseding notice ("The dispatcher cancelled this change."). If any compensation fails, an `UNDO_INCOMPLETE` error event asks for a manual check. Dispatcher-approved plans and expired windows are refused with 409. A new plan can start from `COMPENSATED_FAILURE` as usual.

**History.** `StreamService` copies every emitted event to `EVENT_LOG_REPOSITORY` (in memory, capped at 500 per shipment; in Firestore under `shipments/{id}/events/{eventId}`, read ordered by `timestampIso`). Writes are best effort and never block a workflow. `GET /api/shipments/:id/history?limit=` returns up to 500 events oldest first. When a plan completes or is undone, `MitigationWorkflowService` emits `DECISION_RECORDED` with the option, mode (autopilot or dispatcher), who decided, the planner's reason, the option cost, and `estimateDecisionValue()`: late penalty avoided when the option keeps the SLA, cargo value saved when the unmitigated exposure would exhaust the thermal buffer and the option's does not, minus the option cost. The risk figures come from `planRiskSnapshot`, stored when the options were verified. These are estimates, not accounting figures. Events emitted before this release are not in the log.

**Route map.** The board draws the corridor, the truck's latest position, numbered stops, and each option's cold-storage stop (`crossDockLocation`, from the catalog hub) and relay meeting point as an inline SVG with an equirectangular projection fitted to the points. Segments are coloured by the scored weather delay. No map tiles or third-party requests are used, so there is no street detail.

Phase 4 delivers the interactive operations console and 12 registered deterministic guardrail scenarios. Most scenarios drive the real `DispatchController`, `WebhooksController`, FSM, telemetry scorer, solver, `PolicyVerifierService`, and `SagaService` over in-memory repositories, with in-process fakes for routing, weather, calendar, resource catalogs, messaging, and the planner ranking (`apps/api/src/eval/eval-harness.ts`). Scenarios 07 and 08 exercise the ledger and repository directly, and their terminal state is nominal. The harness calls no live provider, does not exercise HTTP guards or Firestore transactions, and is not a load test.

### Agentic planning, autopilot and monitoring

**Tool-calling planner (spec 3.1, 6).** `GeminiPlannerAdapter.planWithTools()` uses `@google/genai` function calling with the five read-only tools in `PLANNER_TOOL_DECLARATIONS` (`packages/shared/src/domain/planner-tools.ts`): corridor weather, hub bay capacity, stop resequencing, cold-storage cross-docks and standby relays. Gemini chooses which tools to call (at most 4 rounds and 10 calls). `SolverService` executes each call: it validates and clamps the arguments (a known pending hub, a window within baseline to baseline + 60 min, forced reefer for cold cargo) and builds every candidate itself into a registry. If Gemini calls no tool, the server runs every tool with default arguments. A separate structured-output call ranks up to three registry IDs, constrained by a JSON-schema enum, with one reason each. Unknown IDs are rejected, and every option still passes `PolicyVerifierService`. Each tool call is streamed as `PLANNER_TOOL_CALL`. The model never writes: mutations stay in the Saga.

**Autopilot (spec 3.1).** `MitigationWorkflowService.completePlanning()` is the one exit for dispatcher plans, monitoring scans, simulations and stakeholder replans. If `AUTOPILOT_MINOR_CHANGES=true` and the top-ranked option is a verified `BAY_SHIFT` that keeps the SLA with an estimated delay under 30 minutes, it moves `VERIFIED → EXECUTING` as `FleetPulse autopilot (minor-change policy)` with `approvalMode: 'AUTOPILOT'` and runs the Saga. Every other plan stops at `AWAITING_APPROVAL`. The decision is streamed as `AUTOPILOT_DECISION`.

**Monitoring (spec 3.1).** `MonitoringService` scans every `MONITORING` shipment through the same workflow every `MONITORING_SCAN_INTERVAL_MINUTES`. It also serves `POST /api/monitoring/scan` for Cloud Scheduler or the console, and `GET /api/monitoring`. Overlapping triggers share one run, and shipments in other states are reported as skipped. In non-production demo mode it re-reports the parked demo truck's position every 10 minutes, so freshness-gated options (cross-dock, relay, resequencing) stay available. This stands in for a telematics feed; it is not one.

## 7. Testing & Verification Commands

- `npm run typecheck`: TypeScript strict verification across `shared`, `api`, and `web`.
- `npm run lint`: ESLint type-aware linting across all packages and apps.
- `npm run test`: Runs Vitest (`packages/shared`, `apps/web`) and Jest (`apps/api`).
- `npm run build`: Compiles all packages and apps into production artifacts.
- `npm run eval:scenarios`: Runs the 12 registered guardrail scenarios. `--dry-run` prints the scenario IDs without executing their checks.
