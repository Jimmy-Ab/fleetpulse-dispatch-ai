import { z } from 'zod';
import { EnvSchema, type ValidatedEnv } from './env.schema';

const ConfiguredUserSchema = z.object({
  username: z.string().regex(/^[A-Za-z0-9._-]{2,64}$/, 'username must be 2-64 letters, digits, dot, dash or underscore'),
  displayName: z.string().trim().min(1).max(80),
  role: z.enum(['VIEWER', 'DISPATCHER']),
  passwordHash: z.string().regex(/^scrypt\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/, 'passwordHash must come from npm run hash-password'),
});
export type ConfiguredUser = z.infer<typeof ConfiguredUserSchema>;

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
  auth: {
    /** Console accounts from DISPATCHER_USERS; empty outside production enables local demo accounts. */
    users: ConfiguredUser[];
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
  autopilot: {
    /** Auto-execute a top-ranked minor bay shift (< 30 min delay) without dispatcher approval. */
    minorChanges: boolean;
  };
  monitoring: {
    /** Scheduled corridor scan interval; 0 disables the in-process schedule. */
    scanIntervalMinutes: number;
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
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('GOOGLE_CALENDAR_BAY_MAP must be a JSON object mapping hubId:bayId keys to calendar IDs');
  }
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

function parseUsers(raw: string | undefined, nodeEnv: ValidatedEnv['NODE_ENV']): ConfiguredUser[] {
  let parsed: unknown = [];
  if (raw && raw.trim() !== '') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('DISPATCHER_USERS must be a JSON array of {username, displayName, role, passwordHash}');
    }
  }
  const result = z.array(ConfiguredUserSchema).safeParse(parsed);
  if (!result.success) {
    throw new Error(`DISPATCHER_USERS is invalid: ${result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`);
  }
  const names = result.data.map((user) => user.username.toLowerCase());
  if (new Set(names).size !== names.length) throw new Error('DISPATCHER_USERS contains a duplicate username');
  if (nodeEnv === 'production' && !result.data.some((user) => user.role === 'DISPATCHER')) {
    throw new Error('DISPATCHER_USERS must define at least one DISPATCHER account in production');
  }
  return result.data;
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
    auth: { users: parseUsers(env.DISPATCHER_USERS, env.NODE_ENV) },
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
    autopilot: { minorChanges: env.AUTOPILOT_MINOR_CHANGES },
    monitoring: { scanIntervalMinutes: env.MONITORING_SCAN_INTERVAL_MINUTES },
    messaging: {
      provider: env.EMAIL_PROVIDER,
      sendgridApiKey: env.SENDGRID_API_KEY,
      fromAddress: env.EMAIL_FROM_ADDRESS,
    },
  };
}
