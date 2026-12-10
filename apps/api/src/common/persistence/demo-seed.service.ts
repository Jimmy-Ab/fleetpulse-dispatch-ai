import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { ShipmentRecord } from '@fleetpulse/shared';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { SHIPMENT_REPOSITORY, type ShipmentRepository } from './shipment.repository';

@Injectable()
export class DemoSeedService implements OnModuleInit {
  private readonly logger = new Logger(DemoSeedService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SHIPMENT_REPOSITORY) private readonly shipments: ShipmentRepository,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.config.demo.seedShipment || this.config.nodeEnv === 'production') return;
    const shipmentId = 'DEMO-COLD-CHAIN-001';
    if (await this.shipments.findById(shipmentId)) return;

    const now = Date.now();
    const etaOne = new Date(now + 2 * 60 * 60_000);
    const etaTwo = new Date(now + 4 * 60 * 60_000);
    const shipment: ShipmentRecord = {
      shipmentId, version: 0, workflowState: 'MONITORING', driverId: 'DRIVER-ADDIS-01', vehicleId: 'REEFER-TRUCK-01',
      currentLocation: { lat: 8.9806, lng: 38.7578 }, currentLocationObservedAtIso: new Date(now).toISOString(),
      cargoVolumeM3: 12, remainingRouteDurationMins: 260,
      waypoints: [
        { lat: 8.9806, lng: 38.7578, label: 'Addis Ababa' },
        { lat: 8.5500, lng: 39.2700, label: 'Adama' },
        { lat: 8.4000, lng: 39.4800, label: 'Modjo' },
      ],
      coldChain: { isColdChain: true, commodityName: 'Vaccines', minTempC: 2, maxTempC: 8, remainingExcursionMins: 180, cargoValueUsd: 125000 },
      stops: [
        { stopId: 'DEMO-STOP-ADAMA', sequence: 1, hubId: 'ADAMA', hubName: 'Adama Cold Store', location: { lat: 8.5500, lng: 39.2700 }, scheduledArrivalIso: etaOne.toISOString(), windowEndIso: new Date(etaOne.getTime() + 2 * 60 * 60_000).toISOString(), assignedBayId: 'ADAMA-BAY-1', requiresReefer: true, latePenaltyUsd: 2500, serviceDurationMins: 45, status: 'PENDING' },
        { stopId: 'DEMO-STOP-MODJO', sequence: 2, hubId: 'MODJO', hubName: 'Modjo Distribution Hub', location: { lat: 8.4000, lng: 39.4800 }, scheduledArrivalIso: etaTwo.toISOString(), windowEndIso: new Date(etaTwo.getTime() + 2 * 60 * 60_000).toISOString(), assignedBayId: 'MODJO-BAY-2', requiresReefer: true, latePenaltyUsd: 1800, serviceDurationMins: 45, status: 'PENDING' },
      ],
      mitigationOptions: [], stakeholderEmails: ['warehouse@example.test'], updatedAtIso: new Date(now).toISOString(),
    };
    await this.shipments.saveWithOptimisticLock(shipment, 0);
    this.logger.log('Seeded local demo shipment ' + shipmentId);
  }
}
