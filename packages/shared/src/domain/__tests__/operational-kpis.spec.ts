import { describe, expect, it } from 'vitest';
import type { MitigationOption } from '../mitigation.types';
import type { ShipmentRecord } from '../shipment.types';
import { summarizeOperationalKpis } from '../operational-kpis';

function shipment(overrides: Partial<ShipmentRecord> = {}): ShipmentRecord {
  return {
    shipmentId: 'SHIP-1',
    version: 1,
    workflowState: 'MONITORING',
    driverId: 'DRIVER-1',
    vehicleId: 'TRUCK-1',
    waypoints: [],
    coldChain: {
      isColdChain: true,
      commodityName: 'Vaccines',
      minTempC: 2,
      maxTempC: 8,
      remainingExcursionMins: 90,
      cargoValueUsd: 14000,
    },
    stops: [],
    mitigationOptions: [],
    updatedAtIso: '2026-12-10T08:00:00.000Z',
    ...overrides,
  };
}

function option(overrides: Partial<MitigationOption> = {}): MitigationOption {
  return {
    optionId: 'OPTION_A',
    strategyType: 'BAY_SHIFT',
    title: 'Move to Bay 2',
    targetHubId: 'BOLE',
    targetStopId: 'STOP-1',
    assignedBayId: 'BAY_2',
    proposedEtaIso: '2026-12-10T12:00:00.000Z',
    projectedSpoilageRiskPct: 0,
    estimatedCostUsd: 0,
    slaPreserved: true,
    verifierPassed: true,
    verifierNotes: [],
    sagaSteps: [],
    ...overrides,
  };
}

describe('summarizeOperationalKpis', () => {
  it('counts active shipments, cold-chain exposure, avoided bays, and SLA preservation', () => {
    const summary = summarizeOperationalKpis([
      shipment({
        workflowState: 'AWAITING_APPROVAL',
        stops: [
          {
            stopId: 'STOP-1',
            sequence: 1,
            hubId: 'BOLE',
            hubName: 'Bole',
            location: { lat: 8.9, lng: 38.7 },
            scheduledArrivalIso: '2026-12-10T10:00:00.000Z',
            windowEndIso: '2026-12-10T14:00:00.000Z',
            assignedBayId: 'BAY_1',
            requiresReefer: true,
            latePenaltyUsd: 100,
            status: 'PENDING',
            operationalConstraints: { blockedBays: [{ bayId: 'BAY_1' }] },
          },
        ],
        mitigationOptions: [option(), option({ optionId: 'OPTION_B', slaPreserved: false, verifierPassed: false })],
      }),
      shipment({ shipmentId: 'SHIP-2', workflowState: 'COMPLETED', coldChain: { ...shipment().coldChain, cargoValueUsd: 99 } }),
    ]);

    expect(summary).toEqual({
      activeShipments: 1,
      atRiskColdChainValueUsd: 14000,
      bayConflictsPrevented: 1,
      slaPreservationRatePct: 100,
    });
  });

  it('reports full SLA preservation when no verified plan exists', () => {
    expect(summarizeOperationalKpis([shipment()]).slaPreservationRatePct).toBe(100);
    expect(summarizeOperationalKpis([]).activeShipments).toBe(0);
  });
});
