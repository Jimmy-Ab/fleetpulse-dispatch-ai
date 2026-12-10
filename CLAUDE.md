# FleetPulse Dispatch AI — Claude Code Guide

## Project purpose

FleetPulse is a disruption recovery and cold-chain logistics platform. It monitors shipment corridors, estimates weather and thermal risk, proposes constrained recovery options, gates material changes for dispatcher approval, and executes approved external actions with idempotency and rollback protection. The approved product specification is the source of functional requirements; this file and `AGENTS.md` define engineering constraints.

The intended stack is an npm-workspaces TypeScript monorepo: NestJS modular monolith (`apps/api`), React 18/Vite console (`apps/web`), and shared contracts (`packages/shared`). Production deployment is intended for Cloud Run with Cloud Firestore. Keep the modular monolith and free-tier constraints in mind; do not add services or dependencies without a concrete requirement.

## Repository map

- `packages/shared/src/domain`: shipment, cold-chain, mitigation, saga, and FSM contracts.
- `packages/shared/src/events`: typed SSE event payloads.
- `packages/shared/src/api`: HTTP DTOs and error envelopes.
- `packages/shared/src/validation`: shared Zod schemas.
- `apps/api/src/config`: validated environment and typed application config.
- `apps/api/src/common`: errors, guards, structured logging, crypto, repository ports, and persistence implementations.
- `apps/api/src/integrations/contracts`: external service ports and tokens. Concrete adapters belong under `apps/api/src/integrations/adapters` and are bound in `IntegrationsModule`.
- `apps/api/src/modules`: `stream`, `fsm`, `telemetry`, `solver`, `saga`, `dispatch`, and `webhooks`; each module owns its domain responsibility.
- `apps/api/src/eval`: deterministic evaluation harness and scenario definitions.
- `apps/web/src`: typed API/SSE clients, hooks, and dispatcher console regions.
- `docs`: architecture and configuration references.

## Mandatory architecture rules

1. **Shared contracts first.** Domain models, API DTOs, SSE payloads, and cross-boundary Zod schemas live in `packages/shared`. Do not duplicate these contracts in the API or web app. After any shared-package change, run `npm run build:shared` before type-checking or building API/web.
2. **Dependency direction stays acyclic.** `StreamModule` is a leaf event hub and must not import domain modules. Domain modules depend on integration port tokens, never directly on external SDKs/HTTP APIs. `FsmModule`, `TelemetryModule`, `SolverModule`, and `SagaModule` must not import `DispatchModule` or `WebhooksModule`.
3. **FSM controls state.** Every workflow-state change goes through `FsmService.transitionState()` and `canTransitionWorkflowState()`. Never write workflow state directly from a controller or adapter.
4. **LLM plans are untrusted.** Validate proposals with the shared Zod schemas and `PolicyVerifierService` before a plan can reach `AWAITING_APPROVAL` or `EXECUTING`. Discovery/planning tools are read-only.
5. **Saga owns external mutations.** `reserveHubDockBay`, `dispatchStakeholderNotice`, and `assignFleetRelayTransfer` run only inside `SagaService`, with `buildIdempotencyKey`, execution-ledger protection, and compensating rollback handlers.
6. **Optimistic persistence.** Shipment mutations use `ShipmentRepository.saveWithOptimisticLock()`. Firestore implementations must use transactions; in-memory behavior must enforce the same version semantics.
7. **Security.** Protected dispatcher routes use `ApiAuthGuard` with `@Roles()` (sessions or the `SERVICE` key); inbound replies use `WebhookSignatureGuard` and HMAC-SHA256 action tokens. Never log secrets or commit `.env` files, credentials, or GCP service-account keys. Declare API environment variables in `env.schema.ts` and document them in `.env.example` and `docs/CONFIGURATION.md`.
8. **No hidden stubs.** A `NotImplementedFeatureError` is not a completed feature. Keep docs and responses clear about implementations, scaffolding, and unverified work.

## Module responsibilities

- `StreamModule`: shipment-scoped SSE event hub; no domain imports.
- `FsmModule`: legal transitions and optimistic-locked workflow changes.
- `TelemetryModule`: route corridor sampling, cached weather observations, deterministic delay/thermal/SLA risk scoring; emit `TELEMETRY_SCORED` events.
- `SolverModule`: read-only bay/cold-storage/fleet discovery, mitigation planning, policy verification.
- `SagaModule`: approved, idempotent mutating actions and reverse-order compensations.
- `DispatchModule`: dispatcher HTTP endpoints, `MitigationWorkflowService` (shared plan/approval/autopilot orchestration, exported to `WebhooksModule`) and `MonitoringService`; controllers remain thin.
- `WebhooksModule`: signed inbound reply validation, constraint parsing, and replanning trigger.
- `IntegrationsModule`: adapter bindings for routing, weather, calendar, messaging, and LLM planner ports.
- `CommonModule`: logger, security guards, cryptographic helpers, and repository implementations.

## Configuration and runtime

- Local development defaults to `FIRESTORE_MODE=memory`; `emulator` requires `FIRESTORE_EMULATOR_HOST`; production requires `FIRESTORE_MODE=firestore` and an explicit `GCP_PROJECT_ID`.
- Production requires non-placeholder Gemini, routing, and weather API keys, enabled Google Calendar with a valid bay map, Firestore Native Mode, a non-example HMAC secret, a non-example dispatcher API key of at least 32 characters, and explicit non-wildcard CORS origins.
- Calendar integration requires a valid JSON `GOOGLE_CALENDAR_BAY_MAP` when enabled. SendGrid mode requires `SENDGRID_API_KEY`.
- External API credentials are optional for startup, but calls to those adapters must fail clearly when the required credential is absent. Never silently fabricate live telemetry.
- Cloud Run supplies `PORT`; keep the application listening on the validated configured port.

## Commands

From the repository root:

```bash
npm install
npm run build:shared
npm run typecheck
npm run lint
npm test
npm run build
npm run eval:scenarios
```

`npm run eval:scenarios` executes the 12 registered deterministic guardrail scenarios. Most scenarios drive the real controllers, FSM, telemetry, solver, verifier, and Saga over in-memory repositories with in-process provider fakes (`apps/api/src/eval/eval-harness.ts`); it is not a live-provider integration, HTTP-guard, Firestore, or load test.

## Approved product scope and roadmap

The product specification covers:

- **Cold chain:** target temperature band, remaining excursion buffer, cargo value, and SLA penalties; spoilage prevention via cold-storage cross-dock or relay.
- **Bay scheduling and routes:** reefer-compatible bay capacity, multi-stop ripple/resequencing, no double-bookings.
- **Fleet relays:** candidates must satisfy refrigeration, volume, meeting-point, and driver HOS constraints.
- **Mitigation workbench:** 2–3 ranked options with cost, spoilage risk, and SLA outcomes.
- **Closed-loop replies:** signed outbound action tokens, guarded webhook replies, parsed constraints, availability recheck, and replanning.
- **Orchestration:** deterministic risk prefilter, constrained planner, policy verifier, approval gate, idempotent Saga, and compensation.
- **Operations UI:** KPI strip, corridor/thermal view, SSE trace, option cards, and disruption/reply simulators.
- **Evaluation:** 12 deterministic scenarios covering flood/reefer outage, thermal risk, bay concurrency, route ripple, HOS, rollback, idempotency, lock conflicts, webhooks, auto-approval, low-risk short circuit, and invalid plans.

Implement in the approved phases: (1) FSM, Firestore concurrency, corridor telemetry and risk scoring; (2) bay solver, planner and policy verification; (3) Saga execution and inbound webhook loop; (4) SSE console and complete scenario suite. Avoid unrelated features and preserve existing behavior.

## Current implementation status

The repository contains shared contracts and schemas, module scaffolding, security/config validation, in-memory and Firestore repositories, health and SSE foundations, and web layout shells. Phase 1 telemetry includes ORS corridor sampling, OWM current-weather adapters, 30-minute route/weather caches, deterministic delay/thermal/SLA scoring, and SSE reports. Its current-weather inputs and starter heuristic coefficients are not calibrated as dispatch authority; historical route validation and operations approval are still needed. Phase 2 includes Google Calendar read-only bay checks via ADC, a Gemini tool-calling planner (read-only discovery tools executed and validated by `SolverService`, then a schema-constrained ranking of server-built candidate IDs), deterministic policy verification, and the authenticated `POST /api/shipments/:id/plan` FSM flow. The solver supports bay/time shifts, Firestore-backed cold-storage and relay discovery, and route-aware stop resequencing using directed ORS durations from the shipment latest known location. The authenticated `POST /api/shipments/:id/telemetry` endpoint ingests timestamped position updates, refreshes route duration, persists with optimistic locking, and emits SSE updates. Resequencing requires every actionable stop to be pending, a complete route-duration matrix, a calendar-confirmed bay slot at each stop, and feasible delivery windows; cold-chain shipments also need a measured remaining-route exposure baseline. Position updates older than 15 minutes are rejected. Dock service duration defaults to 60 minutes when absent. Operational provider and resource-catalog feeds still need deployment configuration and live data. Phase 3 is implemented with authenticated approval-to-Saga execution, deterministic execution-ledger claims, reverse-order compensations, Google Calendar reservations, SendGrid/Gmail/console messaging adapters, Firestore relay assignment, and signed stakeholder reply parsing/replanning. The webhook validates sender allowlists, timestamps, target stops, and configured bays, then applies constraints through FSM transitions before replanning. Phase 4 provides the responsive dispatcher console, live event trace, approval and disruption controls, signed-reply test form, and a 12-scenario deterministic guardrail harness. The harness runs the real planning, verification, and Saga paths with provider fakes; it does not call live providers. Calendar reservations confirm bay exclusivity after inserting, and the losing concurrent booking withdraws itself. `GET /api/shipments/kpis` is calculated from current shipments. Invalid JSON bodies return `VALIDATION_ERROR`. Planning can restart from `COMPENSATED_FAILURE`. With `AUTOPILOT_MINOR_CHANGES=true`, a verified top-ranked bay shift under 30 minutes executes automatically through `MitigationWorkflowService`; every other plan waits for dispatcher approval. `MonitoringService` scans `MONITORING` shipments on `MONITORING_SCAN_INTERVAL_MINUTES` and on `POST /api/monitoring/scan`. Notices retry only definite provider refusals; drivers receive route instructions; calendar events carry the reply token; the webhook accepts SendGrid Inbound Parse; `GET /api/shipments/:id/bay-schedule` feeds the console bay timeline. Dispatchers sign in (`POST /api/auth/login`) with accounts from `DISPATCHER_USERS` (scrypt hashes; demo accounts only outside production) and get 12-hour HMAC session tokens; `ApiAuthGuard` accepts those or the `x-api-key` machine key (role `SERVICE`) and enforces `@Roles()`: viewers read only, and only a signed-in `DISPATCHER` can approve or undo, with their display name recorded as approver. The console reads SSE with `fetch` so the session token travels in the `Authorization` header. A dispatcher can undo an autopilot execution for 15 minutes (`POST /api/shipments/:id/undo`, `SagaService.undoExecution`). Every SSE event is also stored in `EVENT_LOG_REPOSITORY` and served by `GET /api/shipments/:id/history`; `DECISION_RECORDED` events carry who decided, the planner's reason and `estimateDecisionValue()`. The board draws an SVG route map with the truck, stops and each option's cross-dock or relay point. Live provider credentials and production concurrency/load validation remain outstanding; sign-in lockouts are per instance. Do not bake credentials into the Vite build.

## Working practices

- Inspect existing code and project instructions before changing architecture.
- Prefer focused changes in the owning module; do not add speculative abstractions.
- Add shared types/schemas before consumers when a cross-boundary contract is needed.
- Cover deterministic business rules, failure cases, concurrency, and authorization with tests.
- Keep logs structured and redact credentials, tokens, and personal content.
- Update architecture/configuration docs when behavior changes.
- In final reports, separate implemented work, commands actually run and their results, and remaining product gaps.
