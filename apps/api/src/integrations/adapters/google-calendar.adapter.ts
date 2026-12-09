import { Inject, Injectable } from '@nestjs/common';
import { GoogleAuth } from 'google-auth-library';
import type { BaySlot } from '@fleetpulse/shared';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { ExternalIntegrationError } from '../../common/errors/domain.exception';
import type { BayCapacityPort } from '../contracts/calendar.port';

interface GoogleCalendarEventsResponse {
  items?: Array<{ status?: unknown }>;
  nextPageToken?: string;
}

@Injectable()
export class GoogleCalendarAdapter implements BayCapacityPort {
  private readonly auth = new GoogleAuth({
    scopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
  });

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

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
