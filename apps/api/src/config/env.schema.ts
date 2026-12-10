import { z } from 'zod';

const FirestoreModeSchema = z.enum(['memory', 'emulator', 'firestore']);
const EmailProviderSchema = z.enum(['console', 'gmail', 'sendgrid']);
const LogLevelSchema = z.enum(['debug', 'info', 'warn', 'error']);

export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    LOG_LEVEL: LogLevelSchema.default('info'),
    CORS_ORIGINS: z.string().default('http://localhost:5173'),

    WEBHOOK_HMAC_SECRET: z
      .string()
      .min(16)
      .default('dev-only-insecure-hmac-secret-change-in-prod'),
    DISPATCHER_API_KEY: z.string().optional(),
    DISPATCHER_USERS: z.string().optional(),

    FIRESTORE_MODE: FirestoreModeSchema.default('memory'),
    GCP_PROJECT_ID: z.string().min(1).default('fleetpulse-dev-project'),
    FIRESTORE_EMULATOR_HOST: z.string().optional(),

    GEMINI_API_KEY: z.string().optional(),
    GEMINI_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),

    OPENROUTESERVICE_API_KEY: z.string().optional(),
    OPENWEATHERMAP_API_KEY: z.string().optional(),
    WEATHER_CACHE_TTL_MINUTES: z.coerce.number().int().min(1).max(180).default(30),

    GOOGLE_CALENDAR_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    GOOGLE_CALENDAR_BAY_MAP: z.string().optional(),
    GOOGLE_CALENDAR_REEFER_BAY_IDS: z.string().optional(),
    CROSS_DOCK_MAX_DETOUR_KM: z.coerce.number().min(1).max(250).default(50),

    DEMO_SEED_SHIPMENT: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),

    AUTOPILOT_MINOR_CHANGES: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
    MONITORING_SCAN_INTERVAL_MINUTES: z.coerce.number().int().min(0).max(1440).default(15),

    EMAIL_PROVIDER: EmailProviderSchema.default('console'),
    SENDGRID_API_KEY: z.string().optional(),
    EMAIL_FROM_ADDRESS: z.string().email().default('dispatch@example.com'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production') {
      if (env.FIRESTORE_MODE !== 'firestore') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['FIRESTORE_MODE'],
          message: 'FIRESTORE_MODE=firestore is required in production',
        });
      }
      if (env.GCP_PROJECT_ID === 'fleetpulse-dev-project') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['GCP_PROJECT_ID'],
          message: 'GCP_PROJECT_ID must be set to the production project ID',
        });
      }
      if (!env.GEMINI_API_KEY || /replace-with|change-me|example/i.test(env.GEMINI_API_KEY)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['GEMINI_API_KEY'],
          message: 'GEMINI_API_KEY is required for production mitigation planning',
        });
      }
      if (!env.GOOGLE_CALENDAR_ENABLED) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['GOOGLE_CALENDAR_ENABLED'],
          message: 'Google Calendar bay availability must be enabled in production',
        });
      }
      if (!env.OPENROUTESERVICE_API_KEY || /replace-with|change-me|example/i.test(env.OPENROUTESERVICE_API_KEY)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['OPENROUTESERVICE_API_KEY'],
          message: 'OPENROUTESERVICE_API_KEY is required in production',
        });
      }
      if (!env.OPENWEATHERMAP_API_KEY || /replace-with|change-me|example/i.test(env.OPENWEATHERMAP_API_KEY)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['OPENWEATHERMAP_API_KEY'],
          message: 'OPENWEATHERMAP_API_KEY is required in production',
        });
      }
      if (/dev-only|replace-with|change-me/i.test(env.WEBHOOK_HMAC_SECRET)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['WEBHOOK_HMAC_SECRET'],
          message: 'WEBHOOK_HMAC_SECRET must be replaced with a secure secret in production',
        });
      }
      if (
        !env.DISPATCHER_API_KEY ||
        env.DISPATCHER_API_KEY.length < 32 ||
        /dev-|replace-with|change-me/i.test(env.DISPATCHER_API_KEY)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DISPATCHER_API_KEY'],
          message: 'DISPATCHER_API_KEY must be a non-development secret of at least 32 characters in production',
        });
      }
      if (env.CORS_ORIGINS.split(',').some((origin) => origin.trim() === '*')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['CORS_ORIGINS'],
          message: 'Wildcard CORS origins are not allowed in production',
        });
      }
    }

    if (env.NODE_ENV === 'production' && env.DEMO_SEED_SHIPMENT) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['DEMO_SEED_SHIPMENT'], message: 'DEMO_SEED_SHIPMENT must be disabled in production' });
    }

    if (env.FIRESTORE_MODE === 'emulator' && !env.FIRESTORE_EMULATOR_HOST) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['FIRESTORE_EMULATOR_HOST'],
        message: 'FIRESTORE_EMULATOR_HOST is required when FIRESTORE_MODE=emulator',
      });
    }

    if (env.GOOGLE_CALENDAR_ENABLED && !env.GOOGLE_CALENDAR_BAY_MAP) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GOOGLE_CALENDAR_BAY_MAP'],
        message: 'GOOGLE_CALENDAR_BAY_MAP is required when GOOGLE_CALENDAR_ENABLED=true',
      });
    }

    if (env.EMAIL_PROVIDER === 'sendgrid' && !env.SENDGRID_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SENDGRID_API_KEY'],
        message: 'SENDGRID_API_KEY is required when EMAIL_PROVIDER=sendgrid',
      });
    }
  });

export type ValidatedEnv = z.infer<typeof EnvSchema>;
