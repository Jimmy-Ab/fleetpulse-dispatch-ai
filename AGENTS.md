# FleetPulse Dispatch AI — Agent & Developer Conventions

This file defines mandatory conventions for developers and AI coding agents working in this repository.

## Core Architectural Rules

1. **Shared Contracts First**: All domain models (`ShipmentRecord`, `MitigationOption`, `ColdChainProfile`, `WorkflowState`), SSE event payloads, API DTOs, and Zod schemas live in `packages/shared`. Never duplicate or redefine these interfaces inside `apps/api` or `apps/web`.
2. **Strict Dependency Direction (No Cycles)**:
   - `StreamModule` is a leaf event hub and must not import domain modules.
   - `IntegrationsModule` defines external ports (`src/integrations/contracts/*.port.ts`); domain services depend on port symbols (`ROUTING_PORT`, `WEATHER_PORT`, `CALENDAR_PORT`, `MESSAGING_PORT`, `LLM_PLANNER_PORT`), never raw HTTP SDKs directly.
   - `FsmModule`, `TelemetryModule`, `SolverModule`, and `SagaModule` must never import `DispatchModule` or `WebhooksModule`.
3. **Deterministic Guardrails Around LLM Output**:
   - All workflow state changes must pass through `FsmService.transitionState()` / `canTransitionWorkflowState()`.
   - LLM-generated `MitigationOption` plans must pass `PolicyVerifierService` and `MitigationOptionSchema` validation before reaching `AWAITING_APPROVAL` or `EXECUTING`.
   - Mutating external actions (`reserveHubDockBay`, `dispatchStakeholderNotice`, `assignFleetRelayTransfer`) must only be executed inside `SagaService` with deterministic SHA-256 idempotency keys (`buildIdempotencyKey`) and compensating rollback handlers.
4. **Persistence & Concurrency**:
   - Shipment mutations must use `ShipmentRepository.saveWithOptimisticLock()` so concurrent cron/manual updates never overwrite fresh state silently.
5. **Security & Secrets**:
   - Never commit `.env` files or GCP service account keys.
   - Protected mutation endpoints use `ApiAuthGuard`; inbound webhooks use `WebhookSignatureGuard` with HMAC-SHA256 signed action tokens.
   - Environment variables must be declared in `apps/api/src/config/env.schema.ts` and documented in `.env.example` and `docs/CONFIGURATION.md`.
6. **Build Order**:
   - Always run `npm run build:shared` after modifying `packages/shared` before type-checking or building `apps/api` or `apps/web`.
