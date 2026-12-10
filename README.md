# FleetPulse Dispatch AI

An AI dispatch agent for cold-chain and multi-stop freight. FleetPulse watches each shipment's route, predicts weather delay and how much of the cargo's safe temperature time a trip will use, and, when a shipment is at risk, drafts recovery plans, checks them against fixed safety rules, and carries out the chosen plan: it books dock bays, emails the people involved, and assigns relay trucks. Every external action is idempotent and is reversed automatically if a later step fails.

The design is in the [solution specification](docs/fleetpulse-solution-design-specification.md).

## How it works

1. **Watch.** A monitor checks every shipment on a schedule (or on demand), sampling weather along the route and scoring delay, thermal and late-penalty risk with deterministic rules. Low risk stops here, without calling the AI.
2. **Plan.** When risk is material, Gemini acts as a planner with read-only tools: corridor weather, hub bay capacity, stop resequencing, cold-storage cross-docks and standby relay trucks. The server runs each tool, builds the candidate plans itself, and Gemini only ranks them and explains why. It cannot invent options or change their facts.
3. **Check.** A policy verifier rejects any option that breaks a delivery window, the reefer requirement, the thermal buffer, driver hours or bay availability. At most three verified options reach a person.
4. **Decide.** A dispatcher approves one option. A small change (a bay shift with less than 30 minutes of delay that keeps the deadline) may run on autopilot instead, and a dispatcher can undo it for 15 minutes.
5. **Act.** A Saga books the bay in Google Calendar, emails stakeholders and the driver, and assigns relay trucks. Each action is recorded in a ledger under an idempotency key, so retries never repeat it. A failure rolls back the completed steps in reverse order.
6. **Listen.** Notices carry a signed reply token. When a hub replies (for example "bay 2 compressor is down"), the reply is verified, parsed into constraints, and the shipment is replanned.

Every workflow-state change goes through one state machine with optimistic locking.

## The console

- **Sign-in with roles.** Dispatchers can do everything. Viewers can watch but not change anything. Only a signed-in dispatcher can approve or undo, and their name is recorded.
- **Next step card.** One sentence on what is happening to the shipment and what, if anything, to do.
- **Shipment board.** A route map with the truck, stops and each option's cold-storage stop or relay meeting point, the cargo's safe-time gauge, weather along the route, stops, and a live dock-bay timeline.
- **Recovery options.** Side by side: arrival, delay, cost, spoilage risk, whether it is on time, why the AI suggests it, the safety check result, and exactly what approving it will do.
- **Activity and history.** A live, plain-language feed of everything the system does. Each shipment also has a history page with every decision, who made it, the AI's reason and the estimated saving.
- **Practice tools.** Simulate a flash flood, a reefer bay outage, a failing email provider, or a hub reply. The failing-provider scenario and the test reply token are refused in production.

## Quick start with Docker

Requires Docker with Compose v2.

```bash
cp apps/api/.env.example apps/api/.env
docker compose up --build
```

Open <http://localhost:8080> and sign in:

| Username | Password | Role |
| --- | --- | --- |
| `dispatcher` | `fleetpulse-demo` | Can check risk, approve, undo and use the practice tools |
| `viewer` | `fleetpulse-demo` | Read only |

These demo accounts exist only while `DISPATCHER_USERS` is empty and `NODE_ENV` is not `production`. The stack keeps data in memory and seeds one demo shipment, vaccines from Addis Ababa to Adama and Modjo. The API health check is at <http://localhost:3001/api/health>. Stop the stack with `docker compose down`.

### What needs which keys

| Without any keys | Needs keys |
| --- | --- |
| Sign in, browse the demo shipment, route map, history | "Check route risk": `OPENWEATHERMAP_API_KEY` (free). `OPENROUTESERVICE_API_KEY` is optional; without it the stored route is used |
| `npm run eval:scenarios`: all 12 workflows end to end, with in-process fakes for every provider | Recovery options: `GEMINI_API_KEY` and Google Calendar bays (`GOOGLE_CALENDAR_ENABLED=true` plus a service account) |
| Emails printed to the API log (`EMAIL_PROVIDER=console`) | Real email: SendGrid or Gmail |

Missing keys produce a clear error. Live data is never faked. [docs/SETUP.md](docs/SETUP.md) walks through getting every key.

Approving a plan, or letting the autopilot run one, creates real calendar events and, with SendGrid or Gmail, sends real email. Use test calendars and inboxes. Set `AUTOPILOT_MINOR_CHANGES=false` and `MONITORING_SCAN_INTERVAL_MINUTES=0` if nothing should happen without a click.

Optional Compose overlays:

```bash
# Firestore emulator instead of memory (emulator on host port 8081)
docker compose -f compose.yaml -f compose.firestore.yaml up --build

# Google Calendar bay access: mounts a service-account key read-only; it never enters the image
GOOGLE_CREDENTIALS_FILE=$HOME/.config/fleetpulse/calendar-sa.json \
  docker compose -f compose.yaml -f compose.calendar.yaml up --build
```

## Developer quick start

Requires Node 22.9 or newer, because the API scripts use `node --env-file-if-exists`.

```bash
npm install
npm run build:shared
cp apps/api/.env.example apps/api/.env
npm run dev:api     # API on http://localhost:3001
npm run dev:web     # console on http://localhost:5173, proxying /api to 3001
```

The API loads `apps/api/.env`. Variables already set in the shell take precedence.

| Command | What it does |
| --- | --- |
| `npm run build:shared` | Builds the shared contracts. Run it after changing `packages/shared` |
| `npm run typecheck` | TypeScript checks for all workspaces |
| `npm run lint` | ESLint across the repository |
| `npm test` | Vitest (shared, web) and Jest (API) |
| `npm run build` | Builds shared, API and web |
| `npm run eval:scenarios` | Runs the 12 deterministic guardrail scenarios (`npm run eval:scenarios -w @fleetpulse/api -- --dry-run` only lists them) |
| `npm run hash-password -w @fleetpulse/api` | Prints a password hash for a `DISPATCHER_USERS` account |
| `npm run docker:up` / `docker:down` / `docker:logs` | Compose shortcuts |

## Accounts and access

- **People** sign in with accounts from `DISPATCHER_USERS`, a JSON list of usernames, display names, roles (`DISPATCHER` or `VIEWER`) and scrypt password hashes. Production refuses to start without at least one dispatcher. Sessions last 12 hours. Five wrong passwords lock a username for 15 minutes.
- **Machines** (vehicle telemetry feeds, Cloud Scheduler) send `DISPATCHER_API_KEY` in the `x-api-key` header. They can post telemetry, plan and run scans, but cannot approve or undo.
- **Hub replies** are accepted only with a valid signed action token from an allowed sender.

## Repository layout

- `packages/shared`: domain types, the workflow state machine, SSE event types, API DTOs and Zod schemas shared by the API and the console.
- `apps/api`: NestJS modular monolith with these modules:
  - `Stream`: live events and the stored history.
  - `Fsm`: the workflow state machine.
  - `Telemetry`: route sampling and risk scoring.
  - `Solver`: the AI planner tools and the policy verifier.
  - `Saga`: execution, rollback and undo.
  - `Dispatch`: HTTP endpoints, the plan/approval/autopilot workflow and monitoring.
  - `Webhooks`: signed hub replies.
  - `Auth`: sign-in.
  - Integration adapters for OpenRouteService, OpenWeather, Gemini, Google Calendar, SendGrid/Gmail and Firestore.
  - The evaluation harness.
- `apps/web`: React 18 and Vite console with hand-written CSS (Tailwind supplies only the base reset) and self-hosted fonts. It makes no third-party requests.
- `docs/`: [setup and keys](docs/SETUP.md), [architecture](docs/ARCHITECTURE.md), [configuration](docs/CONFIGURATION.md), [deployment](docs/DEPLOYMENT.md), [operational data](docs/OPERATIONAL_DATA.md), [resource catalog](docs/RESOURCE_CATALOG.md).

## Status and limits

- **Tested:** all four phases of the specification are implemented. The unit tests and the 12 evaluation scenarios run the real planning, verification, Saga, undo and history code over in-memory storage with provider fakes. They do not exercise live providers, the HTTP layer end to end, Firestore transactions, or load.
- **Not validated:** the risk-scoring thresholds and coefficients are starting values. They are not calibrated against historical routes, and current weather is not a forecast.
- **Not run:** the Cloud Run deployment in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) is written but has not been run. Production concurrency and load are unvalidated.
- **Known limits:**
  - Sign-in lockouts are kept per API instance and reset on restart.
  - The route map is a schematic drawn from stored coordinates and has no street detail.
  - Saving figures on the history page are estimates.
