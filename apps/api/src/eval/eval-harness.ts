import type {
  BayScheduleRowDto,
  BaySlot,
  ColdStorageHub,
  CorrectionNoticeDto,
  CorridorRiskReport,
  CorridorWaypoint,
  DockBookingDto,
  EtaNoticeDto,
  GeoPoint,
  MitigationCandidate,
  MitigationCandidateRanking,
  MitigationStrategyType,
  ParsedInboundConstraint,
  RelayCandidate,
  SagaStepResult,
  ShipmentRecord,
  StreamEvent,
  WaypointWeatherSample,
} from '@fleetpulse/shared';
import { ExternalIntegrationError } from '../common/errors/domain.exception';
import { InMemoryLedgerRepository, InMemoryShipmentRepository } from '../common/persistence/in-memory.repositories';
import { InMemoryEventLogRepository } from '../common/persistence/event-log.repository';
import { loadAppConfig, type AppConfig } from '../config/app.config';
import type { CalendarPort } from '../integrations/contracts/calendar.port';
import type { InboundConstraintParserPort } from '../integrations/contracts/inbound-constraint-parser.port';
import type { MessagingPort } from '../integrations/contracts/messaging.port';
import type { MitigationPlannerPort, PlannerToolbox } from '../integrations/contracts/mitigation-planner.port';
import type { RelayAssignmentPort } from '../integrations/contracts/relay-assignment.port';
import type { ResourceDiscoveryPort } from '../integrations/contracts/resource-discovery.port';
import type { RoutingPort } from '../integrations/contracts/routing.port';
import type { WeatherPort } from '../integrations/contracts/weather.port';
import { DispatchController } from '../modules/dispatch/dispatch.controller';
import { MitigationWorkflowService } from '../modules/dispatch/mitigation-workflow.service';
import { FsmService } from '../modules/fsm/fsm.service';
import { SagaService } from '../modules/saga/saga.service';
import { PolicyVerifierService } from '../modules/solver/policy-verifier.service';
import { SolverService } from '../modules/solver/solver.service';
import { StreamService } from '../modules/stream/stream.service';
import { TelemetryService } from '../modules/telemetry/telemetry.service';
import { WebhooksController } from '../modules/webhooks/webhooks.controller';

/**
 * In-process fakes for every external port, wired into the real Nest services
 * (FSM, telemetry scoring, solver, policy verifier, Saga, controllers).
 * Nothing here touches the network or reads process.env.
 */

export const EVAL_HMAC_SECRET = 'fleetpulse-eval-only-hmac-secret-0123456789';

export function evalConfig(nodeEnv: 'test' | 'development' | 'production' = 'test'): AppConfig {
  const config = loadAppConfig({
    NODE_ENV: 'test',
    WEBHOOK_HMAC_SECRET: EVAL_HMAC_SECRET,
    GOOGLE_CALENDAR_ENABLED: 'true',
    GOOGLE_CALENDAR_BAY_MAP: JSON.stringify({
      'BOLE:BAY_1': 'cal-bole-1', 'BOLE:BAY_2': 'cal-bole-2', 'BOLE:BAY_3': 'cal-bole-3', 'ADAMA:BAY_A1': 'cal-adama-1',
    }),
  });
  // Approval-gate scenarios assume a dispatcher decides; scenario 10 opts into the autopilot explicitly.
  return { ...config, nodeEnv, autopilot: { minorChanges: false } };
}

/** Signed-in dispatcher used by scenarios that approve or undo. */
export const EVAL_DISPATCHER = { username: 'eval-dispatcher', displayName: 'Eval Dispatcher', role: 'DISPATCHER' as const };

export const minutesFromNow = (mins: number): string => new Date(Date.now() + mins * 60_000).toISOString();

const silentLogger = { debug() {}, log() {}, warn() {}, error() {} };

/** Real StreamService that also records every emitted event for assertions. */
export class RecordingStream extends StreamService {
  readonly events: StreamEvent[] = [];
  constructor(eventLog?: InMemoryEventLogRepository) {
    super(silentLogger as never, eventLog);
  }
  override emit(event: StreamEvent): void {
    this.events.push(event);
    super.emit(event);
  }
}

export interface FakeBay { hubId: string; bayId: string; reefer: boolean }
interface FakeBooking { idempotencyKey: string; calendarId: string; booking: DockBookingDto; eventId: string; cancelled: boolean }

export const EVAL_BAYS: FakeBay[] = [
  { hubId: 'BOLE', bayId: 'BAY_1', reefer: true },
  { hubId: 'BOLE', bayId: 'BAY_2', reefer: true },
  { hubId: 'BOLE', bayId: 'BAY_3', reefer: false },
  { hubId: 'ADAMA', bayId: 'BAY_A1', reefer: true },
  { hubId: 'MODJO-CS', bayId: 'CS_BAY_1', reefer: true },
];

/**
 * Calendar fake. Like the Google Calendar adapter, reserveDockBay inserts first and then
 * confirms exclusivity: if an earlier active booking overlaps, the new one is withdrawn and fails.
 */
export class FakeCalendar implements CalendarPort {
  readonly bookings: FakeBooking[] = [];
  readonly calls: string[] = [];
  capacityChecks = 0;
  transientReserveFailures = 0;

  constructor(private readonly bays: FakeBay[] = EVAL_BAYS, private readonly occupied = new Set<string>()) {}

  checkBayCapacity(hubId: string, windowStartIso: string, durationMins: number): Promise<BaySlot[]> {
    this.capacityChecks += 1;
    const start = Date.parse(windowStartIso);
    const end = start + durationMins * 60_000;
    return Promise.resolve(this.bays.filter((bay) => bay.hubId === hubId).map((bay) => ({
      hubId, bayId: bay.bayId, calendarId: `cal-${hubId}-${bay.bayId}`, isReeferEquipped: bay.reefer,
      windowStartIso, windowEndIso: new Date(end).toISOString(),
      isAvailable: !this.occupied.has(`${hubId}:${bay.bayId}`) && !this.isBooked(hubId, bay.bayId, start, end),
    })));
  }

  listBayBookings(hubId: string, windowStartIso: string, windowEndIso: string): Promise<BayScheduleRowDto[]> {
    const start = Date.parse(windowStartIso);
    const end = Date.parse(windowEndIso);
    return Promise.resolve(this.bays.filter((bay) => bay.hubId === hubId).map((bay) => ({
      bayId: bay.bayId,
      isReeferEquipped: bay.reefer,
      bookings: this.activeBookings()
        .filter(({ booking }) => booking.hubId === hubId && booking.bayId === bay.bayId &&
          Date.parse(booking.startIso) < end && Date.parse(booking.endIso) > start)
        .map(({ booking }) => ({ startIso: booking.startIso, endIso: booking.endIso, shipmentId: booking.shipmentId, source: 'FLEETPULSE' as const })),
    })));
  }

  reserveDockBay(idempotencyKey: string, calendarId: string, booking: DockBookingDto): Promise<SagaStepResult> {
    if (this.transientReserveFailures > 0) {
      this.transientReserveFailures -= 1;
      this.calls.push('reserve-transient-failure');
      return Promise.reject(new ExternalIntegrationError('Calendar temporarily unavailable'));
    }
    const eventId = 'evt-' + idempotencyKey.slice(0, 12);
    const entry = { idempotencyKey, calendarId, booking, eventId, cancelled: false };
    this.bookings.push(entry);
    this.calls.push(`reserve:${booking.shipmentId}:${booking.hubId}:${booking.bayId}`);
    if (this.isBooked(booking.hubId, booking.bayId, Date.parse(booking.startIso), Date.parse(booking.endIso), entry)) {
      entry.cancelled = true;
      this.calls.push(`withdrawn:${eventId}`);
      return Promise.reject(new ExternalIntegrationError('Dock bay was booked concurrently by another reservation'));
    }
    return Promise.resolve({
      stepOrder: 0, toolName: 'reserveHubDockBay', idempotencyKey, status: 'SUCCEEDED',
      externalReferenceId: eventId, executedAtIso: new Date().toISOString(),
    });
  }

  cancelDockBay(_calendarId: string, eventId: string): Promise<void> {
    for (const item of this.bookings) if (item.eventId === eventId) item.cancelled = true;
    this.calls.push(`cancel:${eventId}`);
    return Promise.resolve();
  }

  activeBookings(): FakeBooking[] {
    return this.bookings.filter((item) => !item.cancelled);
  }

  /** Pairs of active bookings that share a hub, bay, and overlapping time window. */
  overlappingActiveBookings(): number {
    const active = this.activeBookings();
    let overlaps = 0;
    for (let i = 0; i < active.length; i += 1) {
      for (let j = i + 1; j < active.length; j += 1) {
        const a = active[i].booking;
        const b = active[j].booking;
        if (a.hubId === b.hubId && a.bayId === b.bayId &&
          Date.parse(a.startIso) < Date.parse(b.endIso) && Date.parse(b.startIso) < Date.parse(a.endIso)) overlaps += 1;
      }
    }
    return overlaps;
  }

  private isBooked(hubId: string, bayId: string, start: number, end: number, before?: FakeBooking): boolean {
    const limit = before ? this.bookings.indexOf(before) : this.bookings.length;
    return this.bookings.slice(0, limit).some(({ booking, cancelled }) => !cancelled &&
      booking.hubId === hubId && booking.bayId === bayId &&
      Date.parse(booking.startIso) < end && start < Date.parse(booking.endIso));
  }
}

export class FakeMessaging implements MessagingPort {
  readonly sent: EtaNoticeDto[] = [];
  readonly corrections: CorrectionNoticeDto[] = [];
  attempts = 0;

  constructor(private readonly failure?: Error) {}

  dispatchStakeholderNotice(idempotencyKey: string, _recipient: string, notice: EtaNoticeDto): Promise<SagaStepResult> {
    this.attempts += 1;
    if (this.failure) return Promise.reject(this.failure);
    this.sent.push(notice);
    return Promise.resolve({
      stepOrder: 0, toolName: 'dispatchStakeholderNotice', idempotencyKey, status: 'SUCCEEDED',
      externalReferenceId: 'msg-' + idempotencyKey.slice(0, 12), executedAtIso: new Date().toISOString(),
    });
  }

  sendSupersedingCorrectionNotice(notice: CorrectionNoticeDto): Promise<void> {
    this.corrections.push(notice);
    return Promise.resolve();
  }
}

/**
 * Deterministic stand-in for the Gemini planner: calls every discovery tool through the real solver toolbox,
 * then ranks preferred strategies first (max 3). forcedIds simulates a model that returns unknown IDs.
 */
export class RankingPlanner implements MitigationPlannerPort {
  calls = 0;
  constructor(private readonly preferred: MitigationStrategyType[] = [], private readonly forcedIds?: string[]) {}

  async planWithTools(shipment: ShipmentRecord, risk: CorridorRiskReport, toolbox: PlannerToolbox): Promise<MitigationCandidateRanking> {
    await toolbox.runStandardDiscovery();
    return this.rankCandidates(shipment, risk, toolbox.candidates());
  }

  rankCandidates(_shipment: ShipmentRecord, _risk: CorridorRiskReport, candidates: MitigationCandidate[]): Promise<MitigationCandidateRanking> {
    this.calls += 1;
    if (this.forcedIds) return Promise.resolve({ rankedCandidateIds: this.forcedIds });
    const priority = (type: MitigationStrategyType): number => {
      const index = this.preferred.indexOf(type);
      return index === -1 ? this.preferred.length : index;
    };
    const ordered = candidates.slice().sort((a, b) => priority(a.strategyType) - priority(b.strategyType));
    return Promise.resolve({ rankedCandidateIds: Array.from(new Set(ordered.map((item) => item.candidateId))).slice(0, 3) });
  }
}

export class FakeResources implements ResourceDiscoveryPort {
  constructor(private readonly hubs: ColdStorageHub[] = [], private readonly relays: RelayCandidate[] = []) {}
  findColdStorageCrossDocks(): Promise<ColdStorageHub[]> {
    return Promise.resolve(structuredClone(this.hubs));
  }
  queryStandbyFleetCandidates(): Promise<RelayCandidate[]> {
    return Promise.resolve(structuredClone(this.relays));
  }
}

export interface WeatherProfile { precipitationMmPerHr: number; windSpeedKph: number; ambientTempC: number }

export class FakeWeather implements WeatherPort {
  calls = 0;
  constructor(private readonly profile: WeatherProfile) {}
  sampleWaypointWeather(point: GeoPoint, label: string): Promise<WaypointWeatherSample> {
    this.calls += 1;
    return Promise.resolve({
      point, label, ...this.profile, segmentDelayMins: 0, segmentExcursionDeltaMins: 0, conditionSummary: 'eval',
    });
  }
}

/** Routing fake driven by a drive-time function; returning undefined makes the provider fail. */
export class FakeRouting implements RoutingPort {
  calls = 0;
  constructor(private readonly durationFor: (origin: GeoPoint, destination: GeoPoint) => number | undefined = () => undefined) {}
  extractCorridorWaypoints(origin: GeoPoint, destination: GeoPoint): Promise<{ polyline: string; waypoints: CorridorWaypoint[]; durationMins?: number }> {
    this.calls += 1;
    const durationMins = this.durationFor(origin, destination);
    if (durationMins === undefined) return Promise.reject(new ExternalIntegrationError('Routing provider unavailable in eval'));
    return Promise.resolve({ polyline: '', waypoints: [], durationMins });
  }
}

export class FakeParser implements InboundConstraintParserPort {
  calls = 0;
  constructor(private readonly parsed: Omit<ParsedInboundConstraint, 'shipmentId'>) {}
  parseInboundConstraint(shipment: ShipmentRecord): Promise<ParsedInboundConstraint> {
    this.calls += 1;
    return Promise.resolve({ shipmentId: shipment.shipmentId, ...this.parsed });
  }
}

const unusedRelayAssignment: RelayAssignmentPort = {
  assignRelayTransfer: () => Promise.reject(new ExternalIntegrationError('Relay assignment is not used in eval')),
  releaseRelayTransfer: () => Promise.resolve(),
};

export const FLOOD_WEATHER: WeatherProfile = { precipitationMmPerHr: 25, windSpeedKph: 30, ambientTempC: 20 };
export const MODERATE_RAIN: WeatherProfile = { precipitationMmPerHr: 12.5, windSpeedKph: 0, ambientTempC: 8 };
export const CLEAR_WEATHER: WeatherProfile = { precipitationMmPerHr: 0, windSpeedKph: 10, ambientTempC: 6 };

export function evalShipment(shipmentId: string, remainingExcursionMins = 180): ShipmentRecord {
  return {
    shipmentId, version: 0, workflowState: 'MONITORING', driverId: 'DRIVER-EVAL', vehicleId: 'TRUCK-EVAL',
    waypoints: [
      { lat: 8.98, lng: 38.75, label: 'Addis Ababa' },
      { lat: 8.55, lng: 39.27, label: 'Adama' },
      { lat: 8.4, lng: 39.48, label: 'Modjo' },
    ],
    coldChain: {
      isColdChain: true, commodityName: 'Vaccines', minTempC: 2, maxTempC: 8, remainingExcursionMins, cargoValueUsd: 125000,
    },
    stops: [
      {
        stopId: 'STOP-1', sequence: 1, hubId: 'BOLE', hubName: 'Bole Logistics Hub', location: { lat: 8.98, lng: 38.79 },
        scheduledArrivalIso: minutesFromNow(60), windowEndIso: minutesFromNow(240), assignedBayId: 'BAY_1',
        requiresReefer: true, latePenaltyUsd: 2500, serviceDurationMins: 45, status: 'PENDING',
      },
      {
        stopId: 'STOP-2', sequence: 2, hubId: 'ADAMA', hubName: 'Adama Cold Store', location: { lat: 8.55, lng: 39.27 },
        scheduledArrivalIso: minutesFromNow(180), windowEndIso: minutesFromNow(360), assignedBayId: 'BAY_A1',
        requiresReefer: true, latePenaltyUsd: 1800, serviceDurationMins: 45, status: 'PENDING',
      },
    ],
    mitigationOptions: [], stakeholderEmails: ['warehouse@example.test'], updatedAtIso: new Date().toISOString(),
  };
}

export interface StackOptions {
  weather?: WeatherProfile;
  calendar?: FakeCalendar;
  messaging?: FakeMessaging;
  planner?: MitigationPlannerPort;
  resources?: FakeResources;
  routing?: FakeRouting;
  parser?: FakeParser;
  nodeEnv?: 'test' | 'development' | 'production';
  autopilot?: boolean;
}

/** Real services over in-memory repositories and the fakes above. */
export function buildStack(options: StackOptions = {}) {
  const config = { ...evalConfig(options.nodeEnv), autopilot: { minorChanges: options.autopilot ?? false } };
  const repo = new InMemoryShipmentRepository();
  const ledger = new InMemoryLedgerRepository();
  const eventLog = new InMemoryEventLogRepository();
  const stream = new RecordingStream(eventLog);
  const calendar = options.calendar ?? new FakeCalendar();
  const messaging = options.messaging ?? new FakeMessaging();
  const planner = options.planner ?? new RankingPlanner();
  const resources = options.resources ?? new FakeResources();
  const routing = options.routing ?? new FakeRouting();
  const weather = new FakeWeather(options.weather ?? CLEAR_WEATHER);
  const fsm = new FsmService(repo, stream);
  const telemetry = new TelemetryService(weather, routing, config, stream, repo);
  const verifier = new PolicyVerifierService();
  const solver = new SolverService(config, calendar, planner, resources, routing, verifier, stream);
  const saga = new SagaService(config, ledger, calendar, messaging, unusedRelayAssignment, resources, fsm, stream);
  const sagaRuns = { count: 0 };
  const executeMitigation = saga.executeMitigation.bind(saga);
  saga.executeMitigation = (...args) => {
    sagaRuns.count += 1;
    return executeMitigation(...args);
  };
  const workflow = new MitigationWorkflowService(repo, config, fsm, telemetry, solver, saga, stream);
  const dispatch = new DispatchController(repo, telemetry, workflow, solver, config, eventLog);
  const parser = options.parser ?? new FakeParser({ requiresReplan: false, summary: 'no change' });
  const webhooks = new WebhooksController(config, repo, parser, fsm, telemetry, workflow);
  const seed = async (shipment: ShipmentRecord): Promise<ShipmentRecord> => repo.saveWithOptimisticLock(shipment, 0);
  const load = async (shipmentId: string): Promise<ShipmentRecord> => {
    const found = await repo.findById(shipmentId);
    if (!found) throw new Error('Eval shipment ' + shipmentId + ' disappeared');
    return found;
  };
  return {
    config, repo, ledger, eventLog, stream, calendar, messaging, planner, resources, routing, weather, parser,
    fsm, telemetry, verifier, solver, saga, sagaRuns, workflow, dispatch, webhooks, seed, load,
  };
}

export type EvalStack = ReturnType<typeof buildStack>;
