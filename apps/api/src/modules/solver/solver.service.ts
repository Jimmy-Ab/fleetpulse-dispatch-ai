import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  MitigationOptionSchema,
  isBayBlockedAt,
  isVehiclePositionFresh,
  type CorridorRiskReport,
  type HubBayScheduleDto,
  type MitigationCandidate,
  type MitigationOption,
  type PlannerCandidateSummary,
  type PlannerToolResult,
  type RelayCandidate,
  type ShipmentRecord,
} from '@fleetpulse/shared';
import { ExternalIntegrationError } from '../../common/errors/domain.exception';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import {
  BAY_CAPACITY_PORT,
  MITIGATION_PLANNER_PORT,
  RESOURCE_DISCOVERY_PORT,
  ROUTING_PORT,
} from '../../integrations/integration-tokens';
import type { BayCapacityPort } from '../../integrations/contracts/calendar.port';
import type { MitigationPlannerPort, PlannerStopWindow, PlannerToolbox } from '../../integrations/contracts/mitigation-planner.port';
import type { ResourceDiscoveryPort } from '../../integrations/contracts/resource-discovery.port';
import type { RoutingPort } from '../../integrations/contracts/routing.port';
import { StreamService } from '../stream/stream.service';
import { PolicyVerifierService } from './policy-verifier.service';

const DOCK_DURATION_MINS = 60;
const MAX_SHIFT_MINS = 60;
const SHIFT_INCREMENT_MINS = 30;
const MAX_STOPS_TO_PLAN = 3;
const MAX_OPTIONS = 3;
const MAX_CANDIDATES_TO_RANK = 100;
const WINDOW_TOLERANCE_MINS = 5;

@Injectable()
export class SolverService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(BAY_CAPACITY_PORT) private readonly bayCapacity: BayCapacityPort,
    @Inject(MITIGATION_PLANNER_PORT) private readonly planner: MitigationPlannerPort,
    @Inject(RESOURCE_DISCOVERY_PORT) private readonly resourceDiscovery: ResourceDiscoveryPort,
    @Inject(ROUTING_PORT) private readonly routing: RoutingPort,
    private readonly policyVerifier: PolicyVerifierService,
    private readonly streamService: StreamService,
  ) {}

  async generateMitigationOptions(
    shipment: ShipmentRecord,
    riskReport: CorridorRiskReport,
  ): Promise<MitigationOption[]> {
    if (riskReport.shipmentId !== shipment.shipmentId) {
      throw new ExternalIntegrationError('Risk report does not belong to the requested shipment');
    }
    if (!riskReport.requiresMitigation) return [];

    const stops = shipment.stops
      .filter((stop) => stop.status === 'PENDING' || stop.status === 'EN_ROUTE')
      .sort((a, b) => Date.parse(a.windowEndIso) - Date.parse(b.windowEndIso))
      .slice(0, MAX_STOPS_TO_PLAN);
    if (stops.length === 0) {
      this.emitDraft(shipment.shipmentId, []);
      return [];
    }

    const toolbox = this.createToolbox(shipment, riskReport, stops);
    const ranking = await this.planner.planWithTools(shipment, riskReport, toolbox);
    const candidateById = toolbox.registry;
    if (ranking.rankedCandidateIds.length === 0) {
      const failure = toolbox.firstFailure();
      if (candidateById.size === 0 && failure) throw failure;
      this.emitDraft(shipment.shipmentId, []);
      return [];
    }
    if (
      ranking.rankedCandidateIds.length > MAX_OPTIONS ||
      new Set(ranking.rankedCandidateIds).size !== ranking.rankedCandidateIds.length ||
      ranking.rankedCandidateIds.some((id) => !candidateById.has(id))
    ) {
      throw new ExternalIntegrationError('Mitigation planner returned unknown or duplicate candidate IDs');
    }

    const options: MitigationOption[] = [];
    for (const [index, candidateId] of ranking.rankedCandidateIds.entries()) {
      const candidate = candidateById.get(candidateId);
      if (!candidate) continue;
      const stop = shipment.stops.find((item) => item.stopId === candidate.stopId);
      if (!stop) continue;
      const proposedEtaMs = Date.parse(candidate.etaIso);
      const slaPreserved = proposedEtaMs <= Date.parse(stop.windowEndIso);
      const rationale = ranking.rationales?.[candidateId]?.trim();
      const option = MitigationOptionSchema.parse({
        optionId: (['OPTION_A', 'OPTION_B', 'OPTION_C'] as const)[index],
        strategyType: candidate.strategyType,
        title: optionTitle(candidate),
        targetHubId: candidate.hubId,
        assignedBayId: candidate.bayId,
        proposedEtaIso: candidate.etaIso,
        projectedSpoilageRiskPct: calculateSpoilageRiskPct(
          shipment.coldChain.isColdChain,
          candidate.projectedExcursionMins,
          shipment.coldChain.remainingExcursionMins,
        ),
        estimatedCostUsd: candidate.estimatedCostUsd,
        slaPreserved,
        verifierPassed: false,
        verifierNotes: [],
        targetStopId: stop.stopId,
        projectedExcursionMins: candidate.projectedExcursionMins,
        estimatedDelayMins: candidate.estimatedDelayMins,
        crossDockArrivalIso: candidate.crossDockArrivalIso,
        crossDockLocation: candidate.coldStorageHub?.location,
        reChillDurationMins: candidate.reChillDurationMins,
        relayVehicleId: candidate.relayVehicleId,
        relayHandoverEtaIso: candidate.relayCandidate?.estimatedRendezvousEtaIso,
        rendezvousPoint: candidate.rendezvousPoint,
        plannedStopSequence: candidate.plannedStopSequence,
        plannedStopAppointments: candidate.plannedStopAppointments,
        ...(rationale ? { plannerRationale: rationale.slice(0, 600) } : {}),
        sagaSteps: [],
      });
      const verification = this.policyVerifier.verifyOption(shipment, option, candidate);
      this.streamService.emit({
        eventId: randomUUID(),
        shipmentId: shipment.shipmentId,
        type: 'POLICY_VERIFIER_RESULT',
        timestampIso: new Date().toISOString(),
        payload: { optionId: option.optionId, passed: verification.passed, notes: verification.notes },
      });
      if (verification.passed) {
        options.push({ ...option, verifierPassed: true, verifierNotes: verification.notes });
      }
    }
    this.emitDraft(shipment.shipmentId, options);
    return options;
  }

  /**
   * Read-only bay timeline for each pending stop hub, from an hour ago until two hours past the latest
   * delivery window (capped at 12 hours), for the console multi-bay view.
   */
  async getBaySchedule(shipment: ShipmentRecord): Promise<HubBayScheduleDto[]> {
    const pending = shipment.stops.filter((stop) => stop.status === 'PENDING' || stop.status === 'EN_ROUTE');
    const startMs = Date.now() - 60 * 60_000;
    const latestWindowEndMs = Math.max(...pending.map((stop) => Date.parse(stop.windowEndIso)).filter(Number.isFinite), startMs);
    const windowStartIso = new Date(startMs).toISOString();
    const windowEndIso = new Date(Math.min(latestWindowEndMs + 2 * 60 * 60_000, startMs + 12 * 60 * 60_000)).toISOString();
    const hubs = new Map(pending.map((stop) => [stop.hubId, stop.hubName]));
    return Promise.all([...hubs].map(async ([hubId, hubName]) => ({
      hubId, hubName, windowStartIso, windowEndIso,
      bays: await this.bayCapacity.listBayBookings(hubId, windowStartIso, windowEndIso),
    })));
  }

  /**
   * Read-only discovery tools for the planner (spec 3.1 and 6). Arguments from the model are validated
   * and clamped here; every candidate is built by server code and kept in the registry for verification.
   */
  private createToolbox(
    shipment: ShipmentRecord,
    riskReport: CorridorRiskReport,
    stops: ShipmentRecord['stops'],
  ): PlannerToolbox & { registry: Map<string, MitigationCandidate>; firstFailure(): ExternalIntegrationError | undefined } {
    const registry = new Map<string, MitigationCandidate>();
    const failures: ExternalIntegrationError[] = [];
    const stopWindows: PlannerStopWindow[] = stops.map((stop) => {
      const baselineMs = baselineEtaMs(stop, riskReport);
      return {
        stopId: stop.stopId,
        hubId: stop.hubId,
        hubName: stop.hubName,
        baselineEtaIso: new Date(baselineMs).toISOString(),
        latestWindowStartIso: new Date(baselineMs + MAX_SHIFT_MINS * 60_000).toISOString(),
        windowEndIso: stop.windowEndIso,
        requiresReefer: stop.requiresReefer,
        latePenaltyUsd: stop.latePenaltyUsd,
        ...(stop.assignedBayId ? { assignedBayId: stop.assignedBayId } : {}),
      };
    });
    const keep = (found: MitigationCandidate[]): MitigationCandidate[] => {
      for (const candidate of found) registry.set(candidate.candidateId, candidate);
      return found;
    };
    const run = async (toolName: string, args: Record<string, unknown>, round: number): Promise<PlannerToolResult> => {
      const startedAt = Date.now();
      let result: PlannerToolResult;
      try {
        result = await this.runDiscoveryTool(shipment, riskReport, stops, toolName, args, keep);
      } catch (error) {
        if (!(error instanceof ExternalIntegrationError)) throw error;
        failures.push(error);
        result = { ok: false, summary: `${toolName} failed: ${error.message}`, candidates: [] };
      }
      this.streamService.emit({
        eventId: randomUUID(),
        shipmentId: shipment.shipmentId,
        type: 'PLANNER_TOOL_CALL',
        timestampIso: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        payload: { round, toolName, arguments: args, ok: result.ok, summary: result.summary, candidateCount: result.candidates.length },
      });
      return result;
    };
    return {
      stopWindows,
      registry,
      firstFailure: () => failures[0],
      execute: run,
      candidates: () => selectCandidatesToRank([...registry.values()]),
      runStandardDiscovery: async () => {
        for (const stop of stops) {
          for (let shiftMins = 0; shiftMins <= MAX_SHIFT_MINS; shiftMins += SHIFT_INCREMENT_MINS) {
            const windowStartIso = new Date(baselineEtaMs(stop, riskReport) + shiftMins * 60_000).toISOString();
            await run('checkHubBayCapacity', { hubId: stop.hubId, windowStartIso }, 0);
          }
        }
        await run('evaluateStopResequence', {}, 0);
        await run('findColdStorageCrossDocks', {}, 0);
        await run('queryStandbyFleetCandidates', {}, 0);
      },
    };
  }

  private async runDiscoveryTool(
    shipment: ShipmentRecord,
    riskReport: CorridorRiskReport,
    stops: ShipmentRecord['stops'],
    toolName: string,
    args: Record<string, unknown>,
    keep: (found: MitigationCandidate[]) => MitigationCandidate[],
  ): Promise<PlannerToolResult> {
    const summarize = (found: MitigationCandidate[], empty: string): PlannerToolResult => ({
      ok: true,
      summary: found.length > 0 ? `${found.length} candidate(s) found` : empty,
      candidates: found.map(toPlannerSummary),
    });
    switch (toolName) {
      case 'getCorridorWeatherTelemetry':
        return {
          ok: true,
          summary: `${riskReport.overallRisk} risk: ${riskReport.projectedTotalDelayMins} min delay, `
            + `${riskReport.projectedExcursionDeltaMins} min thermal exposure across ${riskReport.waypointSamples.length} waypoints`,
          candidates: [],
          data: { riskReport },
        };
      case 'checkHubBayCapacity': {
        const stop = stops.find((item) => item.hubId === args.hubId);
        if (!stop) {
          return { ok: false, summary: `hubId must be one of: ${stops.map((item) => item.hubId).join(', ')}`, candidates: [] };
        }
        const baselineMs = baselineEtaMs(stop, riskReport);
        const requestedMs = typeof args.windowStartIso === 'string' ? Date.parse(args.windowStartIso) : Number.NaN;
        const rawShift = Math.round((requestedMs - baselineMs) / 60_000);
        if (!Number.isFinite(rawShift) || rawShift < -WINDOW_TOLERANCE_MINS || rawShift > MAX_SHIFT_MINS + WINDOW_TOLERANCE_MINS) {
          return {
            ok: false,
            summary: `windowStartIso must be between ${new Date(baselineMs).toISOString()} and ${new Date(baselineMs + MAX_SHIFT_MINS * 60_000).toISOString()}`,
            candidates: [],
          };
        }
        const shiftMins = Math.min(MAX_SHIFT_MINS, Math.max(0, rawShift));
        const requestedDuration = typeof args.durationMins === 'number' && Number.isFinite(args.durationMins)
          ? Math.min(240, Math.max(0, args.durationMins)) : 0;
        const found = await this.discoverBayShift(shipment, riskReport, stop, shiftMins, requestedDuration, args.requiresReefer === true);
        if (typeof found === 'string') return { ok: true, summary: found, candidates: [] };
        return summarize(keep(found), 'No open matching bay in that window');
      }
      case 'evaluateStopResequence':
        return summarize(keep(await this.buildResequenceCandidates(shipment, riskReport, stops)),
          'No feasible stop order with confirmed bays was found');
      case 'findColdStorageCrossDocks': {
        const requested = typeof args.maxDetourKm === 'number' && Number.isFinite(args.maxDetourKm) ? args.maxDetourKm : Number.POSITIVE_INFINITY;
        const found = await this.discoverCrossDocks(shipment, riskReport, stops[0], Math.max(0, Math.min(requested, this.configuredMaxDetourKm())));
        if (typeof found === 'string') return { ok: true, summary: found, candidates: [] };
        return summarize(keep(found), 'No partner cold-storage hub with an open reefer bay is within the detour limit');
      }
      case 'queryStandbyFleetCandidates': {
        const found = await this.discoverRelays(
          shipment,
          riskReport,
          stops[0],
          typeof args.requiredVolumeM3 === 'number' && Number.isFinite(args.requiredVolumeM3) ? args.requiredVolumeM3 : 0,
          args.requiresReefer === true,
        );
        if (typeof found === 'string') return { ok: true, summary: found, candidates: [] };
        return summarize(keep(found), 'No standby truck meets volume, refrigeration, and hours-of-service limits');
      }
      default:
        return { ok: false, summary: `Unknown tool ${toolName}; use one of the declared discovery tools`, candidates: [] };
    }
  }

  /** Bay-shift candidates for one stop and window; a string explains why the window is not applicable. */
  private async discoverBayShift(
    shipment: ShipmentRecord,
    riskReport: CorridorRiskReport,
    stop: ShipmentRecord['stops'][number],
    shiftMins: number,
    requestedDurationMins: number,
    requestedReefer: boolean,
  ): Promise<MitigationCandidate[] | string> {
    const etaIso = new Date(baselineEtaMs(stop, riskReport) + shiftMins * 60_000).toISOString();
    const projectedExcursionMins = riskReport.projectedExcursionDeltaMins + shiftMins;
    if (shipment.coldChain.isColdChain && projectedExcursionMins >= shipment.coldChain.remainingExcursionMins) {
      return 'That window would exceed the cargo thermal excursion buffer';
    }
    const needsReefer = stop.requiresReefer || requestedReefer;
    const slots = await this.bayCapacity.checkBayCapacity(
      stop.hubId,
      etaIso,
      Math.max(stop.serviceDurationMins ?? DOCK_DURATION_MINS, requestedDurationMins),
      needsReefer,
    );
    const candidates: MitigationCandidate[] = [];
    for (const slot of slots) {
      if (!slot.isAvailable || (needsReefer && !slot.isReeferEquipped) || slot.hubId !== stop.hubId ||
        isBayBlockedAt(stop, slot.bayId, etaIso)) {
        continue;
      }
      candidates.push({
        candidateId: ['BAY_SHIFT', stop.stopId, slot.bayId, etaIso].join('|'),
        strategyType: 'BAY_SHIFT',
        stopId: stop.stopId,
        hubId: stop.hubId,
        hubName: stop.hubName,
        bayId: slot.bayId,
        calendarId: slot.calendarId,
        etaIso,
        windowEndIso: stop.windowEndIso,
        shiftMins,
        estimatedCostUsd: Date.parse(etaIso) <= Date.parse(stop.windowEndIso) ? 0 : Math.max(0, stop.latePenaltyUsd),
        projectedExcursionMins,
        estimatedDelayMins: riskReport.projectedTotalDelayMins + shiftMins,
        isReeferEquipped: slot.isReeferEquipped,
        requiresReefer: stop.requiresReefer,
        baySlot: slot,
      });
    }
    return candidates;
  }

  /** Spoilage-prevention diversions (spec 2.1); a string explains why the tool does not apply. */
  private async discoverCrossDocks(
    shipment: ShipmentRecord,
    riskReport: CorridorRiskReport,
    targetStop: ShipmentRecord['stops'][number],
    maxDetourKm: number,
  ): Promise<MitigationCandidate[] | string> {
    const corridor = corridorForDiscovery(shipment, riskReport);
    const remainingRouteMins = shipment.remainingRouteDurationMins;
    if (!shipment.coldChain.isColdChain) return 'Not applicable: the cargo is not temperature controlled';
    if (!isVehiclePositionFresh(shipment)) return 'Not applicable: the vehicle position is older than 15 minutes';
    if (corridor.length < 2 || !Number.isFinite(remainingRouteMins) || (remainingRouteMins ?? 0) <= 0) {
      return 'Not applicable: no measured corridor or remaining route duration';
    }
    const hubs = await this.resourceDiscovery.findColdStorageCrossDocks(corridor, maxDetourKm);
    const candidates: MitigationCandidate[] = [];
    for (const hub of hubs) {
      if (
        !hub.isAvailable ||
        hub.availableReeferBays <= 0 ||
        hub.minTempC > shipment.coldChain.minTempC ||
        hub.maxTempC < shipment.coldChain.maxTempC ||
        hub.detourMins < 0 ||
        hub.reChillDurationMins <= 0
      ) continue;
      const excursionAtHub = excursionThroughPoint(riskReport, hub.location) + hub.detourMins;
      if (excursionAtHub > shipment.coldChain.remainingExcursionMins) continue;
      const scheduled = Date.parse(targetStop.scheduledArrivalIso);
      const baseStopEtaMs = baselineEtaMs(targetStop, riskReport);
      const crossDockArrivalMs = Math.max(
        Date.now(),
        baseStopEtaMs - remainingRouteMins! * 60_000 + hub.detourMins * 60_000,
      );
      const crossDockArrivalIso = new Date(crossDockArrivalMs).toISOString();
      const finalEtaIso = new Date(
        crossDockArrivalMs + (hub.reChillDurationMins + remainingRouteMins!) * 60_000,
      ).toISOString();
      const slots = await this.bayCapacity.checkBayCapacity(hub.hubId, crossDockArrivalIso, hub.reChillDurationMins, true);
      for (const slot of slots) {
        if (!slot.isAvailable || !slot.isReeferEquipped || slot.hubId !== hub.hubId) continue;
        candidates.push({
          candidateId: ['CROSS_DOCK', targetStop.stopId, hub.hubId, slot.bayId, crossDockArrivalIso].join('|'),
          strategyType: 'COLD_STORAGE_CROSS_DOCK',
          stopId: targetStop.stopId,
          hubId: hub.hubId,
          hubName: hub.name,
          bayId: slot.bayId,
          calendarId: slot.calendarId,
          etaIso: finalEtaIso,
          windowEndIso: targetStop.windowEndIso,
          shiftMins: hub.detourMins,
          estimatedCostUsd: hub.crossDockFeeUsd +
            (Date.parse(finalEtaIso) > Date.parse(targetStop.windowEndIso) ? Math.max(0, targetStop.latePenaltyUsd) : 0),
          projectedExcursionMins: excursionAtHub,
          estimatedDelayMins: Math.max(0, (Date.parse(finalEtaIso) - Math.max(Date.now(), scheduled)) / 60_000),
          crossDockArrivalIso,
          reChillDurationMins: hub.reChillDurationMins,
          coldStorageHub: hub,
          isReeferEquipped: slot.isReeferEquipped,
          requiresReefer: true,
          baySlot: slot,
        });
      }
    }
    return candidates;
  }

  /** Mid-route relay handovers (spec 2.3); a string explains why the tool does not apply. */
  private async discoverRelays(
    shipment: ShipmentRecord,
    riskReport: CorridorRiskReport,
    targetStop: ShipmentRecord['stops'][number],
    requestedVolumeM3: number,
    requestedReefer: boolean,
  ): Promise<MitigationCandidate[] | string> {
    const remainingRouteMins = shipment.remainingRouteDurationMins;
    if (!isVehiclePositionFresh(shipment)) return 'Not applicable: the vehicle position is older than 15 minutes';
    if (shipment.cargoVolumeM3 === undefined || shipment.cargoVolumeM3 <= 0) return 'Not applicable: cargo volume is unknown';
    if (!Number.isFinite(remainingRouteMins) || (remainingRouteMins ?? 0) <= 0) {
      return 'Not applicable: no measured remaining route duration';
    }
    const incidentSample = riskReport.waypointSamples
      .slice()
      .sort((a, b) => b.segmentDelayMins - a.segmentDelayMins)[0];
    const incidentPoint = incidentSample?.point ?? targetStop.location;
    const relayCandidates = await this.resourceDiscovery.queryStandbyFleetCandidates(
      incidentPoint,
      Math.max(shipment.cargoVolumeM3, requestedVolumeM3),
      shipment.coldChain.isColdChain || requestedReefer,
    );
    const candidates: MitigationCandidate[] = [];
    for (const relay of relayCandidates) {
      if (!isRelayCandidateEligible(relay, shipment, Date.now(), remainingRouteMins!)) continue;
      const rendezvousMs = Date.parse(relay.estimatedRendezvousEtaIso);
      const finalEtaIso = new Date(
        rendezvousMs + (relay.handoverDurationMins + remainingRouteMins!) * 60_000,
      ).toISOString();
      const projectedExcursionMins = excursionThroughPoint(riskReport, relay.suggestedRendezvousPoint) +
        relay.handoverDurationMins;
      if (shipment.coldChain.isColdChain && projectedExcursionMins > shipment.coldChain.remainingExcursionMins) {
        continue;
      }
      const slots = await this.bayCapacity.checkBayCapacity(
        targetStop.hubId,
        finalEtaIso,
        targetStop.serviceDurationMins ?? DOCK_DURATION_MINS,
        targetStop.requiresReefer,
      );
      for (const slot of slots) {
        if (!slot.isAvailable || (targetStop.requiresReefer && !slot.isReeferEquipped) ||
          isBayBlockedAt(targetStop, slot.bayId, finalEtaIso)) continue;
        candidates.push({
          candidateId: ['RELAY', targetStop.stopId, relay.vehicleId, finalEtaIso].join('|'),
          strategyType: 'FLEET_RELAY',
          stopId: targetStop.stopId,
          hubId: targetStop.hubId,
          hubName: targetStop.hubName,
          bayId: slot.bayId,
          calendarId: slot.calendarId,
          etaIso: finalEtaIso,
          windowEndIso: targetStop.windowEndIso,
          shiftMins: 0,
          estimatedCostUsd: relay.estimatedCostUsd +
            (Date.parse(finalEtaIso) > Date.parse(targetStop.windowEndIso) ? Math.max(0, targetStop.latePenaltyUsd) : 0),
          projectedExcursionMins,
          estimatedDelayMins: Math.max(0, (Date.parse(finalEtaIso) - Math.max(Date.now(), Date.parse(targetStop.scheduledArrivalIso))) / 60_000),
          relayVehicleId: relay.vehicleId,
          rendezvousPoint: relay.suggestedRendezvousPoint,
          relayCandidate: relay,
          isReeferEquipped: slot.isReeferEquipped,
          requiresReefer: targetStop.requiresReefer,
          baySlot: slot,
        });
      }
    }
    return candidates;
  }

  private async buildResequenceCandidates(
    shipment: ShipmentRecord,
    riskReport: CorridorRiskReport,
    stops: ShipmentRecord['stops'],
  ): Promise<MitigationCandidate[]> {
    const actionableStops = shipment.stops.filter((stop) => stop.status === 'PENDING' || stop.status === 'EN_ROUTE');
    if (
      stops.length < 2 ||
      stops.length !== actionableStops.length ||
      stops.some((stop) => stop.status !== 'PENDING') ||
      !isVehiclePositionFresh(shipment) ||
      (shipment.coldChain.isColdChain && (!Number.isFinite(shipment.remainingRouteDurationMins) ||
        (shipment.remainingRouteDurationMins ?? 0) <= 0))
    ) return [];

    const locations = [shipment.currentLocation!, ...stops.map((stop) => stop.location)];
    const durationByPair = new Map<string, number>();
    try {
      const requests: Array<Promise<void>> = [];
      for (let from = 0; from < locations.length; from += 1) {
        for (let to = 1; to < locations.length; to += 1) {
          if (from === to) continue;
          const origin = locations[from];
          const destination = locations[to];
          const fromKey = from === 0 ? 'ORIGIN' : stops[from - 1].stopId;
          const toKey = stops[to - 1].stopId;
          requests.push(this.routing.extractCorridorWaypoints(origin, destination, 2).then((route) => {
            if (Number.isFinite(route.durationMins) && (route.durationMins ?? 0) >= 0) {
              durationByPair.set(`${fromKey}|${toKey}`, route.durationMins!);
            }
          }));
        }
      }
      await Promise.all(requests);
    } catch {
      return [];
    }

    const currentOrder = stops.slice().sort((a, b) => a.sequence - b.sequence).map((stop) => stop.stopId);
    const permutations = stopPermutations(stops);
    const now = Date.now();
    const candidates: MitigationCandidate[] = [];
    for (const order of permutations) {
      if (order.map((stop) => stop.stopId).every((stopId, index) => stopId === currentOrder[index])) continue;
      const departureMs = now + riskReport.projectedTotalDelayMins * 60_000;
      let cursorMs = departureMs;
      let previousKey = 'ORIGIN';
      let feasible = true;
      const appointments: NonNullable<MitigationCandidate['plannedStopAppointments']> = [];
      const slots: NonNullable<MitigationCandidate['resequenceBaySlots']> = [];
      for (const stop of order) {
        const driveMins = durationByPair.get(`${previousKey}|${stop.stopId}`);
        if (driveMins === undefined) { feasible = false; break; }
        cursorMs += driveMins * 60_000;
        const scheduledMs = Date.parse(stop.scheduledArrivalIso);
        if (Number.isFinite(scheduledMs)) cursorMs = Math.max(cursorMs, scheduledMs);
        const arrivalIso = new Date(cursorMs).toISOString();
        const baySlots = await this.bayCapacity.checkBayCapacity(
          stop.hubId, arrivalIso, stop.serviceDurationMins ?? DOCK_DURATION_MINS, stop.requiresReefer,
        );
        const slot = baySlots.find((item) => item.isAvailable && item.hubId === stop.hubId &&
          (!stop.requiresReefer || item.isReeferEquipped) &&
          Date.parse(arrivalIso) >= Date.parse(item.windowStartIso) &&
          Date.parse(arrivalIso) < Date.parse(item.windowEndIso));
        if (!slot || isBayBlockedAt(stop, slot.bayId, arrivalIso)) { feasible = false; break; }
        appointments.push({ stopId: stop.stopId, hubId: stop.hubId, bayId: slot.bayId, arrivalIso });
        slots.push(slot);
        if (cursorMs > Date.parse(stop.windowEndIso)) { feasible = false; break; }
        const serviceMins = stop.serviceDurationMins ?? DOCK_DURATION_MINS;
        cursorMs += serviceMins * 60_000;
        previousKey = stop.stopId;
      }
      if (!feasible || appointments.length !== stops.length) continue;
      const elapsedMins = (cursorMs - departureMs) / 60_000;
      const baselineRouteMins = shipment.remainingRouteDurationMins ?? elapsedMins;
      const projectedExcursionMins = riskReport.projectedExcursionDeltaMins +
        Math.max(0, elapsedMins - baselineRouteMins);
      if (shipment.coldChain.isColdChain && projectedExcursionMins >= shipment.coldChain.remainingExcursionMins) continue;
      const firstStop = order[0];
      const firstAppointment = appointments[0];
      const finalEta = Date.parse(appointments.at(-1)!.arrivalIso);
      candidates.push({
        candidateId: ['RESEQUENCE', ...order.map((stop) => stop.stopId), firstAppointment.bayId].join('|'),
        strategyType: 'BAY_SHIFT_RESEQUENCE',
        stopId: firstStop.stopId,
        hubId: firstStop.hubId,
        hubName: firstStop.hubName,
        bayId: firstAppointment.bayId,
        calendarId: slots[0].calendarId,
        etaIso: firstAppointment.arrivalIso,
        windowEndIso: firstStop.windowEndIso,
        shiftMins: Math.max(0, Math.round((finalEta - Date.parse(firstStop.scheduledArrivalIso)) / 60_000)),
        estimatedCostUsd: 0,
        projectedExcursionMins,
        estimatedDelayMins: Math.max(0, (finalEta - Date.parse(order[order.length - 1].scheduledArrivalIso)) / 60_000),
        plannedStopSequence: order.map((stop) => stop.stopId),
        plannedStopAppointments: appointments,
        resequenceBaySlots: slots,
        isReeferEquipped: slots[0].isReeferEquipped,
        requiresReefer: firstStop.requiresReefer,
        baySlot: slots[0],
      });
    }
    return candidates;
  }

  private emitDraft(shipmentId: string, options: MitigationOption[]): void {
    this.streamService.emit({
      eventId: randomUUID(),
      shipmentId,
      type: 'PLANNER_OPTIONS_DRAFTED',
      timestampIso: new Date().toISOString(),
      payload: { options },
    });
  }

  private configuredMaxDetourKm(): number {
    return this.config.solver.crossDockMaxDetourKm;
  }
}

function corridorForDiscovery(shipment: ShipmentRecord, riskReport: CorridorRiskReport): import('@fleetpulse/shared').CorridorWaypoint[] {
  const sampled = riskReport.waypointSamples.map((sample) => ({ ...sample.point, label: sample.label }));
  return sampled.length >= 2 ? sampled : shipment.waypoints;
}

function excursionThroughPoint(
  riskReport: CorridorRiskReport,
  point: { lat: number; lng: number },
): number {
  if (riskReport.waypointSamples.length === 0) return riskReport.projectedExcursionDeltaMins;
  let nearestIndex = 0;
  let nearestDistance = Number.POSITIVE_INFINITY;
  riskReport.waypointSamples.forEach((sample, index) => {
    const distance = Math.hypot(sample.point.lat - point.lat, sample.point.lng - point.lng);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestIndex = index;
    }
  });
  return riskReport.waypointSamples
    .slice(0, nearestIndex + 1)
    .reduce((total, sample) => total + sample.segmentExcursionDeltaMins, 0);
}

function isRelayCandidateEligible(
  relay: RelayCandidate,
  shipment: ShipmentRecord,
  nowEpochMs: number,
  remainingRouteMins: number,
): boolean {
  if (!relay.isAvailable || !shipment.cargoVolumeM3 || relay.availableVolumeM3 < shipment.cargoVolumeM3) return false;
  if (shipment.coldChain.isColdChain && !relay.isReeferEquipped) return false;
  const rendezvousMs = Date.parse(relay.estimatedRendezvousEtaIso);
  if (!Number.isFinite(rendezvousMs) || rendezvousMs < nowEpochMs) return false;
  const requiredHosMins = (rendezvousMs - nowEpochMs) / 60_000 +
    relay.handoverDurationMins + remainingRouteMins;
  return relay.remainingHosMins >= requiredHosMins;
}

function optionTitle(candidate: MitigationCandidate): string {
  if (candidate.strategyType === 'COLD_STORAGE_CROSS_DOCK') {
    return `${candidate.hubName} cross-dock via ${candidate.bayId}`;
  }
  if (candidate.strategyType === 'FLEET_RELAY') {
    return `Relay with ${candidate.relayVehicleId} to ${candidate.hubName}`;
  }
  if (candidate.strategyType === 'BAY_SHIFT_RESEQUENCE') {
    return `Resequence ${candidate.plannedStopSequence?.join(' → ') ?? 'stops'} via measured route times`;
  }
  return `${candidate.hubName}, ${candidate.bayId}`;
}

function selectCandidatesToRank(candidates: MitigationCandidate[]): MitigationCandidate[] {
  const groups = new Map<MitigationCandidate['strategyType'], MitigationCandidate[]>([
    ['BAY_SHIFT', []],
    ['BAY_SHIFT_RESEQUENCE', []],
    ['COLD_STORAGE_CROSS_DOCK', []],
    ['FLEET_RELAY', []],
  ]);
  for (const candidate of candidates) groups.get(candidate.strategyType)?.push(candidate);

  const rankedSet: MitigationCandidate[] = [];
  const perStrategyLimit = Math.floor(MAX_CANDIDATES_TO_RANK / groups.size);
  for (const group of groups.values()) rankedSet.push(...group.splice(0, perStrategyLimit));
  if (rankedSet.length < MAX_CANDIDATES_TO_RANK) {
    const selected = new Set(rankedSet);
    rankedSet.push(...candidates.filter((candidate) => !selected.has(candidate)).slice(0, MAX_CANDIDATES_TO_RANK - rankedSet.length));
  }
  return rankedSet;
}

function stopPermutations(stops: ShipmentRecord['stops']): ShipmentRecord['stops'][] {
  if (stops.length <= 1) return [stops];
  return stops.flatMap((stop, index) =>
    stopPermutations([...stops.slice(0, index), ...stops.slice(index + 1)]).map((rest) => [stop, ...rest]),
  );
}

function calculateSpoilageRiskPct(
  isColdChain: boolean,
  projectedExcursionMins: number,
  remainingExcursionMins: number,
): number {
  if (!isColdChain) return 0;
  if (remainingExcursionMins <= 0) return projectedExcursionMins > 0 ? 100 : 0;
  return Math.min(100, Math.round((projectedExcursionMins / remainingExcursionMins) * 100));
}

/** Projected arrival at a stop with the corridor delay applied and no extra shift. */
function baselineEtaMs(stop: ShipmentRecord['stops'][number], riskReport: CorridorRiskReport): number {
  const scheduled = Date.parse(stop.scheduledArrivalIso);
  return Math.max(Date.now(), Number.isFinite(scheduled) ? scheduled : Date.now()) + riskReport.projectedTotalDelayMins * 60_000;
}

function toPlannerSummary(candidate: MitigationCandidate): PlannerCandidateSummary {
  return {
    candidateId: candidate.candidateId,
    strategyType: candidate.strategyType,
    stopId: candidate.stopId,
    hubName: candidate.hubName,
    bayId: candidate.bayId,
    etaIso: candidate.etaIso,
    estimatedDelayMins: Math.round(candidate.estimatedDelayMins),
    estimatedCostUsd: candidate.estimatedCostUsd,
    projectedExcursionMins: Math.round(candidate.projectedExcursionMins),
    slaPreserved: Date.parse(candidate.etaIso) <= Date.parse(candidate.windowEndIso),
  };
}
