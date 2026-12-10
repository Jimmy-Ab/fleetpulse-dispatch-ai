import { Inject, Injectable } from '@nestjs/common';
import { GoogleAuth } from 'google-auth-library';
import type { BaySlot } from '@fleetpulse/shared';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { ExternalIntegrationError } from '../../common/errors/domain.exception';
import type { CalendarPort } from '../contracts/calendar.port';
import type { DockBookingDto, SagaStepResult } from '@fleetpulse/shared';

interface GoogleCalendarEventsResponse {
  items?: Array<{ status?: unknown }>;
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
    if (!this.config.calendar.enabled) {
      throw new ExternalIntegrationError('Google Calendar bay availability is disabled');
    }
    const startMs = Date.parse(windowStartIso);
    if (!Number.isFinite(startMs) || !Number.isFinite(durationMins) || durationMins <= 0) {
      throw new ExternalIntegrationError('Bay availability query has an invalid time window');
    }
    const windowEndIso = new Date(startMs + durationMins * 60_000).toISOString();
    const bays = Object.entries(this.config.calendar.bayCalendarMap).filter(([key]) => {
      const separator = key.indexOf(':');
      return separator < 0 || key.slice(0, separator) === hubId;
    });
    if (bays.length === 0) {
      throw new ExternalIntegrationError('No Google Calendar bays are configured for the requested hub', { hubId });
    }

    const token = await this.getAccessToken();
    return Promise.all(bays.map(async ([configuredKey, calendarId]): Promise<BaySlot> => {
      const separator = configuredKey.indexOf(':');
      const bayId = separator >= 0 ? configuredKey.slice(separator + 1) : configuredKey;
      const isReeferEquipped = this.config.calendar.reeferBayIds.has(configuredKey) ||
        this.config.calendar.reeferBayIds.has(bayId);
      if (requiresReefer && !isReeferEquipped) {
        return { hubId, bayId, calendarId, isReeferEquipped, windowStartIso, windowEndIso, isAvailable: false };
      }
      const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
      url.searchParams.set('timeMin', windowStartIso);
      url.searchParams.set('timeMax', windowEndIso);
      url.searchParams.set('singleEvents', 'true');
      url.searchParams.set('maxResults', '2500');
      let response: Response;
      try {
        response = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(8_000),
        });
      } catch (error) {
        throw new ExternalIntegrationError('Google Calendar availability request failed', {
          provider: 'google-calendar',
          cause: error instanceof Error ? error.name : 'unknown',
        });
      }
      if (!response.ok) {
        throw new ExternalIntegrationError('Google Calendar returned an unsuccessful response', {
          provider: 'google-calendar', status: response.status, hubId, bayId,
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
          provider: 'google-calendar', hubId, bayId,
        });
      }
      return {
        hubId, bayId, calendarId, isReeferEquipped, windowStartIso, windowEndIso,
        isAvailable: !(data.items ?? []).some((event) => event.status !== 'cancelled'),
      };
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
      description: `FleetPulse idempotent reservation for ${booking.shipmentId}.`,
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
      return this.bookingResult(idempotencyKey, existing.id ?? idempotencyKey);
    }
    if (response.status === 409) {
      const existing = await this.getEvent(bayCalendarId, idempotencyKey, token);
      if (existing.extendedProperties?.private?.fleetpulseIdempotencyKey === idempotencyKey) {
        return this.bookingResult(idempotencyKey, existing.id ?? idempotencyKey);
      }
    } else if (response.ok) {
      const created = await response.json() as { id?: unknown; extendedProperties?: { private?: Record<string, string> } };
      if (created.extendedProperties?.private?.fleetpulseIdempotencyKey !== idempotencyKey) {
        throw new ExternalIntegrationError('Calendar booking response did not confirm its idempotency key');
      }
      return this.bookingResult(idempotencyKey, typeof created.id === 'string' ? created.id : idempotencyKey);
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
    if (!response.ok && response.status !== 404) {
      throw new ExternalIntegrationError('Google Calendar failed to cancel the dock reservation', {
        provider: 'google-calendar', status: response.status,
      });
    }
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
