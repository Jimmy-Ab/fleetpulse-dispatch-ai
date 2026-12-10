import { Inject, Injectable } from '@nestjs/common';
import { GoogleAuth } from 'google-auth-library';
import type { BayBookingDto, BayScheduleRowDto, BaySlot } from '@fleetpulse/shared';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { ExternalIntegrationError } from '../../common/errors/domain.exception';
import type { CalendarPort } from '../contracts/calendar.port';
import type { DockBookingDto, SagaStepResult } from '@fleetpulse/shared';

interface CalendarEvent {
  id?: string;
  status?: unknown;
  created?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  extendedProperties?: { private?: Record<string, string> };
}

interface GoogleCalendarEventsResponse {
  items?: CalendarEvent[];
  nextPageToken?: string;
}

@Injectable()
export class GoogleCalendarAdapter implements CalendarPort {
  private readonly auth = new GoogleAuth({
    scopes: ['https://www.googleapis.com/auth/calendar.events'],
  });

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async checkBayCapacity(
    hubId: string,
    windowStartIso: string,
    durationMins: number,
    requiresReefer: boolean,
  ): Promise<BaySlot[]> {
    const startMs = Date.parse(windowStartIso);
    if (!Number.isFinite(startMs) || !Number.isFinite(durationMins) || durationMins <= 0) {
      throw new ExternalIntegrationError('Bay availability query has an invalid time window');
    }
    const windowEndIso = new Date(startMs + durationMins * 60_000).toISOString();
    const bays = this.baysForHub(hubId);
    const token = await this.getAccessToken();
    return Promise.all(bays.map(async ({ bayId, calendarId, isReeferEquipped }): Promise<BaySlot> => {
      if (requiresReefer && !isReeferEquipped) {
        return { hubId, bayId, calendarId, isReeferEquipped, windowStartIso, windowEndIso, isAvailable: false };
      }
      const items = await this.listEvents(calendarId, windowStartIso, windowEndIso, token, { hubId, bayId });
      return { hubId, bayId, calendarId, isReeferEquipped, windowStartIso, windowEndIso, isAvailable: items.length === 0 };
    }));
  }

  /** Read-only bay timeline for the console (spec 5, multi-bay timeline view). */
  async listBayBookings(hubId: string, windowStartIso: string, windowEndIso: string): Promise<BayScheduleRowDto[]> {
    const bays = this.baysForHub(hubId);
    const token = await this.getAccessToken();
    return Promise.all(bays.map(async ({ bayId, calendarId, isReeferEquipped }) => {
      const items = await this.listEvents(calendarId, windowStartIso, windowEndIso, token, { hubId, bayId });
      const bookings = items.flatMap((event): BayBookingDto[] => {
        const startIso = event.start?.dateTime ?? event.start?.date;
        const endIso = event.end?.dateTime ?? event.end?.date;
        if (!startIso || !endIso) return [];
        const shipmentId = event.extendedProperties?.private?.fleetpulseIdempotencyKey
          ? event.extendedProperties.private.shipmentId
          : undefined;
        return [{
          startIso: new Date(startIso).toISOString(),
          endIso: new Date(endIso).toISOString(),
          source: event.extendedProperties?.private?.fleetpulseIdempotencyKey ? 'FLEETPULSE' : 'EXTERNAL',
          ...(shipmentId ? { shipmentId } : {}),
        }];
      });
      return { bayId, isReeferEquipped, bookings };
    }));
  }

  async reserveDockBay(
    idempotencyKey: string,
    bayCalendarId: string,
    booking: DockBookingDto,
  ): Promise<SagaStepResult> {
    if (!this.config.calendar.enabled || booking.eventId && booking.eventId !== idempotencyKey) {
      throw new ExternalIntegrationError('Calendar booking configuration or idempotency ID is invalid');
    }
    const token = await this.getAccessToken();
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(bayCalendarId)}/events`);
    url.searchParams.set('sendUpdates', 'none');
    const eventBody = {
      id: idempotencyKey,
      summary: `FleetPulse shipment ${booking.shipmentId} dock reservation`,
      description: [
        `FleetPulse idempotent reservation for ${booking.shipmentId}.`,
        booking.actionToken
          ? `Hub staff: to block this bay or suggest another, reply to the FleetPulse notice email and keep this action token in the reply: ${booking.actionToken}`
          : undefined,
      ].filter(Boolean).join('\n\n'),
      start: { dateTime: booking.startIso },
      end: { dateTime: booking.endIso },
      extendedProperties: { private: { fleetpulseIdempotencyKey: idempotencyKey, shipmentId: booking.shipmentId } },
    };
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(eventBody),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      const existing = await this.getEvent(bayCalendarId, idempotencyKey, token).catch(() => null);
      if (existing?.extendedProperties?.private?.fleetpulseIdempotencyKey !== idempotencyKey) {
        throw new ExternalIntegrationError('Calendar booking request failed; the event may require reconciliation', {
          provider: 'google-calendar', shipmentId: booking.shipmentId,
          cause: error instanceof Error ? error.name : 'unknown',
        });
      }
      return this.confirmExclusive(bayCalendarId, booking, idempotencyKey, existing.id ?? idempotencyKey, token);
    }
    if (response.status === 409) {
      const existing = await this.getEvent(bayCalendarId, idempotencyKey, token);
      if (existing.extendedProperties?.private?.fleetpulseIdempotencyKey === idempotencyKey) {
        return this.confirmExclusive(bayCalendarId, booking, idempotencyKey, existing.id ?? idempotencyKey, token);
      }
    } else if (response.ok) {
      const created = await response.json() as { id?: unknown; extendedProperties?: { private?: Record<string, string> } };
      if (created.extendedProperties?.private?.fleetpulseIdempotencyKey !== idempotencyKey) {
        throw new ExternalIntegrationError('Calendar booking response did not confirm its idempotency key');
      }
      return this.confirmExclusive(bayCalendarId, booking, idempotencyKey, typeof created.id === 'string' ? created.id : idempotencyKey, token);
    }
    throw new ExternalIntegrationError('Google Calendar rejected the dock reservation', {
      provider: 'google-calendar', status: response.status, shipmentId: booking.shipmentId,
    });
  }

  async cancelDockBay(bayCalendarId: string, eventId: string): Promise<void> {
    const token = await this.getAccessToken();
    const existing = await this.getEvent(bayCalendarId, eventId, token).catch((error: unknown) => {
      if (isCalendarNotFound(error)) return null;
      throw error;
    });
    if (!existing) return;
    if (existing.extendedProperties?.private?.fleetpulseIdempotencyKey !== eventId) {
      throw new ExternalIntegrationError('Refusing to cancel a calendar event not owned by this FleetPulse reservation');
    }
    const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(bayCalendarId)}/events/${encodeURIComponent(eventId)}`;
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'DELETE', headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000),
      });
    } catch (error) {
      throw new ExternalIntegrationError('Google Calendar cancellation request failed', {
        provider: 'google-calendar', cause: error instanceof Error ? error.name : 'unknown',
      });
    }
    if (!response.ok && response.status !== 404 && response.status !== 410) {
      throw new ExternalIntegrationError('Google Calendar failed to cancel the dock reservation', {
        provider: 'google-calendar', status: response.status,
      });
    }
  }

  /**
   * Calendar inserts cannot be conditional, so two approvals can race past the capacity check.
   * After inserting, the earliest-created overlapping booking keeps the bay; a later one deletes itself and fails.
   */
  private async confirmExclusive(
    calendarId: string,
    booking: DockBookingDto,
    idempotencyKey: string,
    eventId: string,
    token: string,
  ): Promise<SagaStepResult> {
    let items: CalendarEvent[];
    try {
      items = await this.listEvents(calendarId, booking.startIso, booking.endIso, token, { shipmentId: booking.shipmentId });
    } catch {
      await this.cancelDockBay(calendarId, eventId);
      throw new ExternalIntegrationError('Dock reservation was withdrawn because bay exclusivity could not be confirmed', {
        provider: 'google-calendar', shipmentId: booking.shipmentId,
      });
    }
    const own = items.find((event) => event.extendedProperties?.private?.fleetpulseIdempotencyKey === idempotencyKey);
    const rank = (event: { id?: string; created?: string }): string => `${event.created ?? ''}|${event.id ?? ''}`;
    // A missing own event means it was cancelled (e.g. a retry after losing). Non-FleetPulse events always block;
    // between FleetPulse bookings the earliest created wins.
    const loses = !own || items.some((event) => event !== own &&
      (!event.extendedProperties?.private?.fleetpulseIdempotencyKey || rank(event) < rank(own)));
    if (loses) {
      await this.cancelDockBay(calendarId, eventId);
      throw new ExternalIntegrationError('Dock bay was booked concurrently by another reservation', {
        provider: 'google-calendar', shipmentId: booking.shipmentId,
      });
    }
    return this.bookingResult(idempotencyKey, eventId);
  }

  private baysForHub(hubId: string): Array<{ bayId: string; calendarId: string; isReeferEquipped: boolean }> {
    if (!this.config.calendar.enabled) {
      throw new ExternalIntegrationError('Google Calendar bay availability is disabled');
    }
    const bays = Object.entries(this.config.calendar.bayCalendarMap).flatMap(([configuredKey, calendarId]) => {
      const separator = configuredKey.indexOf(':');
      if (separator >= 0 && configuredKey.slice(0, separator) !== hubId) return [];
      const bayId = separator >= 0 ? configuredKey.slice(separator + 1) : configuredKey;
      const isReeferEquipped = this.config.calendar.reeferBayIds.has(configuredKey) || this.config.calendar.reeferBayIds.has(bayId);
      return [{ bayId, calendarId, isReeferEquipped }];
    });
    if (bays.length === 0) {
      throw new ExternalIntegrationError('No Google Calendar bays are configured for the requested hub', { hubId });
    }
    return bays;
  }

  /** Non-cancelled events overlapping [timeMin, timeMax); fails closed when the answer would be partial. */
  private async listEvents(
    calendarId: string, timeMin: string, timeMax: string, token: string, context: Record<string, unknown>,
  ): Promise<CalendarEvent[]> {
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
    url.searchParams.set('timeMin', timeMin);
    url.searchParams.set('timeMax', timeMax);
    url.searchParams.set('singleEvents', 'true');
    url.searchParams.set('maxResults', '2500');
    let response: Response;
    try {
      response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000) });
    } catch (error) {
      throw new ExternalIntegrationError('Google Calendar availability request failed', {
        provider: 'google-calendar', cause: error instanceof Error ? error.name : 'unknown',
      });
    }
    if (!response.ok) {
      throw new ExternalIntegrationError('Google Calendar returned an unsuccessful response', {
        provider: 'google-calendar', status: response.status, ...context,
      });
    }
    let data: GoogleCalendarEventsResponse;
    try {
      data = (await response.json()) as GoogleCalendarEventsResponse;
    } catch {
      throw new ExternalIntegrationError('Google Calendar returned invalid JSON', { provider: 'google-calendar' });
    }
    if (data.nextPageToken) {
      throw new ExternalIntegrationError('Google Calendar availability is ambiguous because the result set is paginated', {
        provider: 'google-calendar', ...context,
      });
    }
    return (data.items ?? []).filter((event) => event.status !== 'cancelled');
  }

  private async getEvent(calendarId: string, eventId: string, token: string): Promise<{
    id?: string;
    extendedProperties?: { private?: Record<string, string> };
  }> {
    const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;
    const response = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000) });
    if (response.status === 404) throw new ExternalIntegrationError('Calendar event was not found', { status: 404 });
    if (!response.ok) throw new ExternalIntegrationError('Google Calendar event lookup failed', { status: response.status });
    return await response.json() as { id?: string; extendedProperties?: { private?: Record<string, string> } };
  }

  private bookingResult(idempotencyKey: string, eventId: string): SagaStepResult {
    return {
      stepOrder: 0, toolName: 'reserveHubDockBay', idempotencyKey, status: 'SUCCEEDED',
      externalReferenceId: eventId, executedAtIso: new Date().toISOString(),
    };
  }

  private async getAccessToken(): Promise<string> {
    try {
      const client = await this.auth.getClient();
      const tokenResult = await client.getAccessToken();
      const token = typeof tokenResult === 'string' ? tokenResult : tokenResult.token;
      if (!token) throw new Error('empty access token');
      return token;
    } catch (error) {
      throw new ExternalIntegrationError('Google Calendar credentials are unavailable', {
        provider: 'google-calendar',
        cause: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
}

function isCalendarNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'metadata' in error &&
    typeof (error as { metadata?: unknown }).metadata === 'object' &&
    (error as { metadata?: { status?: unknown } }).metadata?.status === 404;
}
