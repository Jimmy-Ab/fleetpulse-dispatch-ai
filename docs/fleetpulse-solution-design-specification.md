# Solution Design & Functional Specification: FleetPulse Dispatch AI

Solution Design & Functional Specification: FleetPulse Dispatch AI 
Project: FleetPulse Dispatch AI (Disruption Recovery & Cold-Chain Logistics)
Target Role: Senior Logistics & Dispatch Coordinator (Last-Mile, Multi-Stop, and Cold-Chain Freight)
Prepared by: Dalasa Aboma
Version: V2.0
## 1. Overview & What Changed from V1 to V2
Most entry-level dispatch tools act like simple alert scripts. They check the weather at a destination, move a calendar slot, and send an email. That covers basic visibility, but it does not solve the real operational headaches that cost delivery companies money: spoiled cold-chain goods, late-delivery SLA penalties, and crowded warehouse docks.
In FleetPulse Dispatch AI (V2), I redesigned the system from a passive alert forwarder into a decision-and-recovery engine. Instead of just reporting that a truck will be late, FleetPulse tracks cargo shelf-life, checks weather across the entire highway corridor, prevents warehouse bay double-bookings, weighs SLA trade-offs, and handles multi-step updates with proper rollback protection. Everything is still engineered to run strictly within Google Cloud Platform (GCP) Always Free Tier and free API limits.
Area
V1 Baseline
V2 Upgrade
 
Core Workflow
Check destination weather -> Shift dock slot -> Email client
Sample corridor weather -> Calculate thermal and SLA trade-offs -> Propose ranked recovery options
Cold-Chain Logic
Simple boolean flag that routes to an approval queue
Thermal decay tracking with automated cold-storage cross-docking and truck relay options
Dock & Route Planning
Shifts a single calendar invite by 90 minutes
Multi-bay capacity checks plus downstream multi-stop route re-sequencing
AI Orchestration
Single-turn Gemini function call
Deterministic Finite State Machine (FSM) with a Plan-and-Verify pipeline
System Reliability
Basic timestamp check to avoid duplicate alerts
SHA-256 idempotency keys, Firestore optimistic locking, and Saga rollbacks on partial API errors
UI & Testing
Standard request-response board
Live Server-Sent Events (SSE) execution stream, Option A/B trade-off cards, and a 12-scenario test harness

## 2. Core Product Capabilities
Along busy freight corridors like the Adama-Modjo-Bole Logistics Hub route, dispatchers constantly juggle tight delivery windows against unpredictable road and weather conditions. V2 introduces five practical features built around those daily trade-offs.
### 2.1 Cold-Chain Thermal Decay & Spoilage Prevention
Perishable cargo like dairy, fresh produce, and pharmaceuticals has a strict temperature clock. Once cumulative heat exposure crosses a limit, the load is ruined. Every cold-chain shipment in FleetPulse tracks:
Target Temperature Band: For example, 2.0°C to 4.0°C for biologics and dairy, or -18.0°C for frozen cargo.
Thermal Excursion Buffer (Minutes): How long the cargo can safely stay in transit if ambient heat rises or cooling efficiency drops.
Cargo Value & SLA Penalty: The financial value of the load alongside any contractual late-delivery fines.
If a storm slows traffic enough that the truck will miss its safe thermal window, pushing back the warehouse dock appointment does not help because the goods will spoil on the highway. When that happens, FleetPulse triggers a Spoilage Prevention Workflow. It searches partner cold-storage hubs along the route, checks open bay capacity, and drafts a diversion plan so the driver can offload and re-chill the cargo before it spoils.
### 2.2 Warehouse Bay Concurrency & Multi-Stop Ripple Solver
Warehouse hubs only have a few physical loading bays. For instance, Bole Logistics Hub might have Bays 1 through 4, with only Bays 1 and 2 equipped with refrigerated dock seals. Moving a delayed truck back by 90 minutes without checking the rest of the schedule often causes a collision with another incoming truck.
Bay-Level Slot Checks: Before suggesting a new arrival time, the agent scans the Google Calendar resources for each individual bay to find an open slot that matches the truck's equipment needs (Standard vs. Reefer-Sealed).
Multi-Stop Ripple Optimization: On multi-stop routes (Stop A -> Stop B -> Stop C), a delay at the first stop pushes everything else back. The solver checks whether flipping the order (delivering Stop B before Stop A) or delaying a low-penalty standard drop will protect a high-penalty cold-chain deadline.
### 2.3 Fleet Relay & Load-Balancing Optimizer
If a primary truck gets stuck due to localized flooding, a breakdown, or driver Hours-of-Service (HOS) rules, FleetPulse scans nearby active and standby trucks. Looking at available cargo space, refrigeration equipment, and remaining driver shift hours, it generates a Mid-Route Relay Plan with a safe meeting point where an available truck can take over the time-sensitive load.
### 2.4 Side-by-Side Mitigation Cards (Option A vs. Option B)
Instead of giving a dispatcher a single take-it-or-leave-it recommendation, FleetPulse generates 2 to 3 ranked recovery options with clear cost and SLA numbers attached:
Mitigation Option
Action Plan
Expected Outcome
Best Used When
 
Option A: Bay Shift & Re-Sequence
Move Bole Hub arrival to Bay 2 at 15:30; deliver Stop B before Stop A.
0% spoilage, $0 penalty, +45 min total route time.
Thermal buffer still has a safe margin (>45 mins) and an alternate bay is open.
Option B: Cold-Storage Cross-Dock
Divert to Dukem Cold-Storage Hub for a 2-hour re-chill; deliver next morning.
Protects a $14,000 perishable load; costs $180 in cross-dock fees plus a minor SLA tier drop.
Highway delays exceed the cargo's safe thermal limit.
Option C: Fleet Relay Handover
Send standby Reefer Unit #108 via an alternate road to take over the load.
100% on-time SLA met; uses up standby fleet capacity.
High-penalty medical or cold-chain contract with a standby truck nearby.

### 2.5 Two-Way Closed-Loop Reply Handling
Dispatch coordination breaks down when warehouse managers or clients reply outside the dashboard. Outbound emails and calendar updates include signed action tokens and route replies to an inbound webhook (/api/webhooks/inbound-response). If a warehouse supervisor replies, "Bay 2 compressor is down until 16:00, move to Bay 4," Gemini parses the new constraint, verifies Bay 4 availability, updates the shipment state, and sends updated instructions to the driver.
## 3. Software Engineering & System Architecture
To show solid engineering practices without adding hosting costs, V2 replaces one-off LLM calls with deterministic state transitions, geospatial corridor sampling, transactional safety, and automated testing.
### 3.1 Deterministic Finite State Machine (FSM) & Plan-Verify-Execute Pipeline
Every active disruption workflow runs through a strict Finite State Machine stored in Cloud Firestore. A domain state guard validates every transition so an LLM mistake can never bypass human approval or trigger duplicate external actions:
MONITORING: Normal state. Scheduled checks or manual scans pull telemetry across active routes.
RISK_EVALUATED: A deterministic risk scorer calculates road slowdowns, thermal decay margins, and SLA exposure. If risk is LOW, the workflow returns to MONITORING without spending LLM tokens.
MITIGATION_PLANNED: Gemini 2.5 Flash acts as a constrained planner, using read-only discovery tools (checkHubBayCapacity, findColdStorageCrossDocks, queryStandbyFleetCandidates) to build ranked Option A/B/C plans.
VERIFIED: A rule-based Policy & Constraint Verifier checks the model's proposed plan against hard operational rules (bay availability, driver HOS limits, and thermal safety) before showing it to the user.
AWAITING_APPROVAL: Major schedule changes (>30 minute delays, cold-chain diversions, or fleet relays) pause here for human sign-off. Minor ETA updates under 30 minutes can proceed automatically.
EXECUTING -> COMPLETED (or COMPENSATED_FAILURE): Once approved, the plan runs through an idempotent Saga orchestrator.
### 3.2 Multi-Waypoint Route Telemetry
Checking weather only at the destination city misses storms hitting mountain passes or highway stretches along the way. V2 uses the free OpenRouteService (ORS) / OSRM Directions API to decode the route polyline, pick 3 to 5 evenly spaced waypoints along the highway corridor, and pull localized weather for each segment. Rain and wind speeds on each road segment feed into a weighted travel-time delay calculation rather than a rough guess.
### 3.3 Idempotency, Optimistic Concurrency & Saga Rollbacks
Updating external services like Google Calendar, Gmail/SendGrid, and Firestore at the same time creates partial-failure risks. V2 handles this with three patterns:
Optimistic Concurrency Control: Every shipment record in Firestore has a version counter. State updates run inside firestore.runTransaction(). If a background cron job and a manual dispatcher command try to update the same route at once, the conflicting write aborts cleanly and retries against fresh data.
Deterministic Idempotency Keys: Every external tool call creates a SHA-256 key (hash(shipmentId + stateTransitionId + actionType + targetWindow)) logged in an execution_ledger collection so network retries never send duplicate emails or double-book bays.
Saga Compensating Transactions: Multi-step actions maintain a rollback stack. If Step 1 (reserveHubDockBay) succeeds in Google Calendar, but Step 2 (dispatchStakeholderNotice) fails after retries, the Saga runner automatically calls cancelHubDockBay to undo the calendar booking and moves the workflow to COMPENSATED_FAILURE with a clear alert.
### 3.4 Real-Time SSE Streaming & Benchmark Test Suite
Live Execution Trace (SSE): The NestJS backend exposes GET /api/shipments/:id/stream via Server-Sent Events. As the state machine checks waypoints, queries bays, runs policy checks, and drafts options, each step streams live to the React frontend with execution times and payloads.
Deterministic Evaluation Harness: The codebase includes a test suite (npm run eval:scenarios) with 12 synthetic disruption scenarios (such as Flash Flood + Occupied Reefer Bay + Expiring Vaccine Cargo). It scores the agent on zero bay double-bookings, 100% thermal safety compliance, accurate Saga rollbacks under simulated API failures, and valid JSON schema outputs.
## 4. Shared TypeScript Domain Contracts
Backend and frontend share strict TypeScript interfaces so Firestore documents, Gemini tool definitions, and SSE stream events stay completely aligned.
export type WorkflowState =
  | 'MONITORING'
  | 'RISK_EVALUATED'
  | 'MITIGATION_PLANNED'
  | 'VERIFIED'
  | 'AWAITING_APPROVAL'
  | 'EXECUTING'
  | 'COMPLETED'
  | 'COMPENSATED_FAILURE';

export interface ColdChainProfile {
  isColdChain: boolean;
  commodityName: string;           // e.g., "Refrigerated Biologics"
  minTempC: number;                // e.g., 2.0
  maxTempC: number;                // e.g., 8.0
  remainingExcursionMins: number;  // Safe thermal window remaining
  cargoValueUsd: number;           // Used for SLA vs. diversion trade-off math
}

export interface MitigationOption {
  optionId: 'OPTION_A' | 'OPTION_B' | 'OPTION_C';
  strategyType: 'BAY_SHIFT_RESEQUENCE' | 'COLD_STORAGE_CROSS_DOCK' | 'FLEET_RELAY';
  title: string;
  targetHubId: string;
  assignedBayId: string;
  proposedEtaIso: string;
  projectedSpoilageRiskPct: number;
  estimatedCostUsd: number;
  slaPreserved: boolean;
  verifierPassed: boolean;
  verifierNotes: string[];
  sagaSteps: PlannedToolAction[];
}

export interface ShipmentRecord {
  shipmentId: string;
  version: number;                 // Optimistic concurrency lock
  workflowState: WorkflowState;
  driverId: string;
  vehicleId: string;
  waypoints: Array<{ lat: number; lng: number; label: string }>;
  coldChain: ColdChainProfile;
  stops: RouteStop[];
  mitigationOptions: MitigationOption[];
  selectedOptionId?: string;
  updatedAtIso: string;
}
## 5. Free-Tier Technical Stack & API Quotas
All V2 components are built to stay comfortably within free-tier limits with no billing account required:
Layer / Service
Stack Choice
Role & Free-Tier Budget
 
Backend API
Node.js 20, NestJS, TypeScript
Modular services (FsmModule, TelemetryModule, SolverModule, SagaModule, StreamModule) running on GCP Cloud Run Always Free Tier (180K vCPU-sec/month).
AI Reasoning
Gemini 2.5 Flash (@google/genai)
Structured JSON outputs for mitigation planning and inbound email parsing, gated by deterministic pre-filters to stay well under the 1,500 requests/day free limit.
State & Ledger
Cloud Firestore (Native Mode)
ACID transactions for optimistic locking, FSM state storage, and the idempotency ledger (1 GiB storage, 50K daily reads free).
Routing & Weather
OpenRouteService + OpenWeatherMap
Polyline waypoint extraction (ORS: 2,000 req/day free) plus corridor weather checks cached for 30 minutes on a spatial grid (OWM: 1,000 req/day free).
Bay Scheduling
Google Calendar API
Tracks individual loading bays (Bays 1-4) as separate secondary calendars to prevent bay double-bookings (1M queries/day free).
Closed-Loop Email
Gmail API / SendGrid Inbound Parse
Sends ETA/bay proposals and parses reply webhooks to trigger automated re-planning (100 emails/day free).
Frontend UI
React 18, TypeScript, Tailwind CSS
Live SSE execution logs, thermal decay bars, multi-bay timeline view, and Option A/B trade-off approval cards.

## 6. Agent Tool Interfaces & Saga Contracts
The V2 agent strictly separates Read-Only Discovery Tools (used freely during planning) from Mutating Saga Actions (executed only after passing the Policy Verifier and Approval Gate):
// --- PHASE 1: READ-ONLY DISCOVERY TOOLS ---
async getCorridorWeatherTelemetry(waypoints: GeoPoint[]): Promise<CorridorRiskReport>
async checkHubBayCapacity(hubId: string, windowStartIso: string, durationMins: number, requiresReefer: boolean): Promise<BaySlot[]>
async findColdStorageCrossDocks(corridorPolyline: string, maxDetourKm: number): Promise<ColdStorageHub[]>
async queryStandbyFleetCandidates(incidentPoint: GeoPoint, requiredVolumeM3: number, requiresReefer: boolean): Promise<RelayCandidate[]>

// --- PHASE 2: IDEMPOTENT MUTATING SAGA ACTIONS (WITH ROLLBACKS) ---
async reserveHubDockBay(idempotencyKey: string, bayCalendarId: string, booking: DockBookingDto): Promise<SagaStepResult>
// Rollback: cancelHubDockBay(booking.eventId)

async dispatchStakeholderNotice(idempotencyKey: string, recipient: string, template: EtaNoticeDto): Promise<SagaStepResult>
// Rollback: sendSupersedingCorrectionNotice(noticeId)

async assignFleetRelayTransfer(idempotencyKey: string, primaryShipmentId: string, relayVehicleId: string, rendezvous: GeoPoint): Promise<SagaStepResult>
// Rollback: releaseRelayVehicleHold(relayVehicleId)
## 7. Dispatcher Console UX & Demo Controls
The dashboard gives dispatchers and technical reviewers a single view of both operational metrics and live system execution:
Top KPI Strip: Live counters for Active Shipments, At-Risk Cold-Chain Value ($), Bay Conflicts Prevented, and SLA Preservation Rate (%).
Fleet & Thermal Corridor Board (Left 60%): Lists active routes with live thermal buffer progress bars (for example, "2h 10m safe thermal buffer remaining"), waypoint weather badges, and a Disruption Simulator that lets a reviewer inject a Corridor Flash Flood, Primary Reefer Bay Outage, or Simulated API Failure to watch the Saga rollback in action.
Agent Reasoning & Mitigation Workbench (Right 40%):
Live SSE Trace: Real-time log showing state transitions, waypoint scores, and Policy Verifier checks as they run.
Option A / Option B Trade-Off Cards: Side-by-side comparison of cost, spoilage risk, and SLA impact with one-click Approve & Execute controls.
Inbound Reply Simulator: Lets a reviewer test a mock warehouse manager reply (such as "Bay 1 blocked, use Bay 3 at 16:15") and watch the webhook parser re-plan the schedule automatically.
## 8. Implementation & Verification Roadmap
Phase 1: Core FSM, Firestore Transactions & Corridor Telemetry
Set up the NestJS modules, implement optimistic locking in Firestore, connect OpenRouteService polyline waypoints, and build the deterministic thermal decay and risk scorer.
Phase 2: Multi-Bay Calendar Solver & Mitigation Planner
Configure separate Google Calendar resources for each loading bay, implement Gemini 2.5 Flash structured planning for Options A/B/C, and enforce business rules through the deterministic Policy Verifier.
Phase 3: Saga Execution Engine & Inbound Webhook Loop
Build the idempotent Saga runner with compensating rollbacks, connect Gmail/SendGrid notifications, and wire up the inbound reply webhook parser.
Phase 4: SSE Streaming UI & 12-Scenario Benchmark Suite
Build the React console with live SSE traces and chaos testing controls, validate all 12 benchmark scenarios, and deploy to GCP Cloud Run.
