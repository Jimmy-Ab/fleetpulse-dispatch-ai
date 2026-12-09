import type { BaySlot, DockBookingDto, SagaStepResult } from '@fleetpulse/shared';

export interface CalendarPort {
  checkBayCapacity(
    hubId: string,
    windowStartIso: string,
    durationMins: number,
    requiresReefer: boolean,
  ): Promise<BaySlot[]>;

  reserveDockBay(
    idempotencyKey: string,
    bayCalendarId: string,
    booking: DockBookingDto,
  ): Promise<SagaStepResult>;

  cancelDockBay(bayCalendarId: string, eventId: string): Promise<void>;
}
