import type { BaySlot, DockBookingDto, SagaStepResult } from '@fleetpulse/shared';

export interface BayCapacityPort {
  checkBayCapacity(
    hubId: string,
    windowStartIso: string,
    durationMins: number,
    requiresReefer: boolean,
  ): Promise<BaySlot[]>;
}

/** Mutating calendar capabilities are consumed by SagaService only. */
export interface CalendarPort extends BayCapacityPort {
  reserveDockBay(
    idempotencyKey: string,
    bayCalendarId: string,
    booking: DockBookingDto,
  ): Promise<SagaStepResult>;
  cancelDockBay(bayCalendarId: string, eventId: string): Promise<void>;
}
