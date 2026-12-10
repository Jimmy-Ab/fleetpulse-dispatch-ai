import { EnvSchema, type ValidatedEnv } from './env.schema';

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AppConfig {
  nodeEnv: ValidatedEnv['NODE_ENV'];
  port: number;
  logLevel: ValidatedEnv['LOG_LEVEL'];
  corsOrigins: string[];
  security: {
    webhookHmacSecret: string;
    dispatcherApiKey?: string;
  };
  firestore: {
    mode: ValidatedEnv['FIRESTORE_MODE'];
    projectId: string;
    emulatorHost?: string;
  };
  ai: {
    geminiApiKey?: string;
    geminiModel: string;
  };
  telemetry: {
    orsApiKey?: string;
    owmApiKey?: string;
    weatherCacheTtlMinutes: number;
  };
  solver: {
    crossDockMaxDetourKm: number;
  };
  calendar: {
    enabled: boolean;
    bayCalendarMap: Record<string, string>;
    reeferBayIds: Set<string>;
  };
  demo: {
    seedShipment: boolean;
  };
  messaging: {
    provider: ValidatedEnv['EMAIL_PROVIDER'];
    sendgridApiKey?: string;
    fromAddress: string;
  };
}

function parseBayCalendarMap(raw?: string): Record<string, string> {
  if (!raw || raw.trim() === '') {
    return {};
  }
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('GOOGLE_CALENDAR_BAY_MAP must map hubId:bayId keys to calendar IDs');
  }
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(parsed)) {
    if (typeof val !== 'string' || val.trim() === '') {
      throw new Error(`Invalid calendar ID for bay "${key}" in GOOGLE_CALENDAR_BAY_MAP`);
    }
    result[key] = val;
  }
  return result;
}

/**
 * Loads and validates process environment variables at startup.
 * Throws a descriptive error immediately if required configuration is invalid.
 */
export function loadAppConfig(sourceEnv: Record<string, string | undefined> = process.env): AppConfig {
  const result = EnvSchema.safeParse(sourceEnv);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Environment validation failed: ${formatted}`);
  }

  const env = result.data;
  return {
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    logLevel: env.LOG_LEVEL,
    corsOrigins: env.CORS_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    security: {
      webhookHmacSecret: env.WEBHOOK_HMAC_SECRET,
      dispatcherApiKey: env.DISPATCHER_API_KEY,
    },
    firestore: {
      mode: env.FIRESTORE_MODE,
      projectId: env.GCP_PROJECT_ID,
      emulatorHost: env.FIRESTORE_EMULATOR_HOST,
    },
    ai: {
      geminiApiKey: env.GEMINI_API_KEY,
      geminiModel: env.GEMINI_MODEL,
    },
    telemetry: {
      orsApiKey: env.OPENROUTESERVICE_API_KEY,
      owmApiKey: env.OPENWEATHERMAP_API_KEY,
      weatherCacheTtlMinutes: env.WEATHER_CACHE_TTL_MINUTES,
    },
    solver: {
      crossDockMaxDetourKm: env.CROSS_DOCK_MAX_DETOUR_KM,
    },
    calendar: {
      enabled: env.GOOGLE_CALENDAR_ENABLED,
      bayCalendarMap: parseBayCalendarMap(env.GOOGLE_CALENDAR_BAY_MAP),
      reeferBayIds: new Set((env.GOOGLE_CALENDAR_REEFER_BAY_IDS ?? '').split(',').map((id) => id.trim()).filter(Boolean)),
    },
    demo: { seedShipment: env.DEMO_SEED_SHIPMENT },
    messaging: {
      provider: env.EMAIL_PROVIDER,
      sendgridApiKey: env.SENDGRID_API_KEY,
      fromAddress: env.EMAIL_FROM_ADDRESS,
    },
  };
}
