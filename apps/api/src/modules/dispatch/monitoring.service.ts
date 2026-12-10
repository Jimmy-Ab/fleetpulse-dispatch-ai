import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { MonitoringScanResultDto, MonitoringScanShipmentResultDto, MonitoringStatusDto } from '@fleetpulse/shared';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { SHIPMENT_REPOSITORY, type ShipmentRepository } from '../../common/persistence/shipment.repository';
import { DEMO_SHIPMENT_ID } from '../../common/persistence/demo-seed.service';
import { StructuredLoggerService } from '../../common/logging/structured-logger.service';
import { TelemetryService } from '../telemetry/telemetry.service';
import { AUTOPILOT_MAX_DELAY_MINS, MitigationWorkflowService } from './mitigation-workflow.service';

const DEMO_FEED_CHECK_MS = 5 * 60_000;
const DEMO_FEED_REFRESH_AGE_MS = 10 * 60_000;

/**
 * Spec 3.1 "scheduled checks or manual scans": evaluates every shipment in MONITORING through the same
 * planning workflow a dispatcher uses. In production, Cloud Scheduler can call POST /api/monitoring/scan
 * instead of (or as well as) the in-process interval, because Cloud Run may throttle idle instances.
 */
@Injectable()
export class MonitoringService implements OnModuleInit, OnModuleDestroy {
  private readonly timers: NodeJS.Timeout[] = [];
  private running?: Promise<MonitoringScanResultDto>;
  private lastScan?: MonitoringScanResultDto;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SHIPMENT_REPOSITORY) private readonly shipments: ShipmentRepository,
    private readonly workflow: MitigationWorkflowService,
    private readonly telemetry: TelemetryService,
    private readonly logger: StructuredLoggerService,
  ) {}

  onModuleInit(): void {
    if (this.config.nodeEnv === 'test') return;
    const intervalMins = this.config.monitoring.scanIntervalMinutes;
    if (intervalMins > 0) this.every(intervalMins * 60_000, () => this.scan('SCHEDULE'));
    if (this.demoFeedEnabled()) this.every(DEMO_FEED_CHECK_MS, () => this.refreshDemoPosition());
  }

  onModuleDestroy(): void {
    for (const timer of this.timers) clearInterval(timer);
  }

  status(): MonitoringStatusDto {
    return {
      intervalMinutes: this.config.monitoring.scanIntervalMinutes,
      autopilotEnabled: this.config.autopilot.minorChanges,
      autopilotMaxDelayMins: AUTOPILOT_MAX_DELAY_MINS,
      ...(this.lastScan ? { lastScan: this.lastScan } : {}),
    };
  }

  /** Overlapping triggers share the scan already in progress. */
  scan(trigger: MonitoringScanResultDto['trigger']): Promise<MonitoringScanResultDto> {
    this.running ??= this.runScan(trigger).finally(() => { this.running = undefined; });
    return this.running;
  }

  private async runScan(trigger: MonitoringScanResultDto['trigger']): Promise<MonitoringScanResultDto> {
    const startedAtIso = new Date().toISOString();
    if (this.demoFeedEnabled()) {
      await this.refreshDemoPosition().catch((error: unknown) => this.logger.warn('Demo position refresh failed', {
        error: error instanceof Error ? error.message : 'Unknown error',
      }));
    }
    const results: MonitoringScanShipmentResultDto[] = [];
    for (const shipment of await this.shipments.listAll()) {
      if (shipment.workflowState !== 'MONITORING') {
        results.push({ shipmentId: shipment.shipmentId, outcome: 'SKIPPED', workflowState: shipment.workflowState, detail: `Not monitored while ${shipment.workflowState}` });
        continue;
      }
      try {
        const plan = await this.workflow.planMitigation(shipment.shipmentId);
        const outcome = plan.autoExecuted ? 'AUTO_EXECUTED'
          : plan.workflowState === 'AWAITING_APPROVAL' ? 'AWAITING_APPROVAL'
            : plan.riskReport.requiresMitigation ? 'NO_OPTION' : 'LOW_RISK';
        results.push({ shipmentId: shipment.shipmentId, outcome, workflowState: plan.workflowState, detail: `${plan.riskReport.overallRisk} risk, ${plan.options.length} verified option(s)` });
      } catch (error) {
        const latest = await this.shipments.findById(shipment.shipmentId);
        const detail = error instanceof Error ? error.message : 'Unknown error';
        results.push({ shipmentId: shipment.shipmentId, outcome: 'FAILED', workflowState: latest?.workflowState ?? shipment.workflowState, detail });
        this.logger.warn('Monitoring scan failed for shipment', { shipmentId: shipment.shipmentId, error: detail });
      }
    }
    this.lastScan = { startedAtIso, finishedAtIso: new Date().toISOString(), trigger, results };
    this.logger.log('Monitoring scan finished', {
      trigger, shipments: results.length, attention: results.filter((item) => item.outcome !== 'SKIPPED' && item.outcome !== 'LOW_RISK').length,
    });
    return this.lastScan;
  }

  private demoFeedEnabled(): boolean {
    return this.config.demo.seedShipment && this.config.nodeEnv !== 'production';
  }

  /**
   * Demo stand-in for a vehicle telematics feed: re-reports the parked demo truck so its position stays fresher
   * than the 15-minute rule that cross-dock, relay and resequencing options require. Never runs in production.
   */
  private async refreshDemoPosition(): Promise<void> {
    const shipment = await this.shipments.findById(DEMO_SHIPMENT_ID);
    if (!shipment?.currentLocation || shipment.workflowState !== 'MONITORING') return;
    const observedAtMs = Date.parse(shipment.currentLocationObservedAtIso ?? '');
    if (Number.isFinite(observedAtMs) && Date.now() - observedAtMs < DEMO_FEED_REFRESH_AGE_MS) return;
    await this.telemetry.recordVehiclePosition(DEMO_SHIPMENT_ID, {
      location: shipment.currentLocation,
      observedAtIso: new Date().toISOString(),
      ...(shipment.remainingRouteDurationMins ? { remainingRouteDurationMins: shipment.remainingRouteDurationMins } : {}),
    });
  }

  private every(ms: number, task: () => Promise<unknown>): void {
    const timer = setInterval(() => {
      task().catch((error: unknown) => this.logger.warn('Scheduled monitoring task failed', {
        error: error instanceof Error ? error.message : 'Unknown error',
      }));
    }, ms);
    timer.unref();
    this.timers.push(timer);
  }
}
