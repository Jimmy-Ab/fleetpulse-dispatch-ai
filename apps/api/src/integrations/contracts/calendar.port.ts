import type { BayScheduleRowDto, BaySlot, DockBookingDto, SagaStepResult } from '@fleetpulse/shared';

export interface BayCapacityPort {
  checkBayCapacity(
    hubId: string,
    windowStartIso: string,
    durationMins: number,
    requiresReefer: boolean,
  ): Promise<BaySlot[]>;
  /** Read-only bookings per configured bay at a hub, for the console bay timeline. */
  listBayBookings(hubId: string, windowStartIso: string, windowEndIso: string): Promise<BayScheduleRowDto[]>;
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
