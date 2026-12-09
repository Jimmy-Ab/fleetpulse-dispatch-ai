import { Inject, Injectable, type LoggerService } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';

const REDACTED_KEYS = new Set(['authorization', 'x-api-key', 'apikey', 'secret', 'token']);

@Injectable()
export class StructuredLoggerService implements LoggerService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  log(message: string, context?: string | Record<string, unknown>): void {
    this.emit('INFO', message, context);
  }

  error(message: string, traceOrMeta?: string | Record<string, unknown>, context?: string): void {
    const meta =
      typeof traceOrMeta === 'string' ? { trace: traceOrMeta, context } : traceOrMeta;
    this.emit('ERROR', message, meta);
  }

  warn(message: string, context?: string | Record<string, unknown>): void {
    this.emit('WARNING', message, context);
  }

  debug(message: string, context?: string | Record<string, unknown>): void {
    if (this.config.logLevel === 'debug') {
      this.emit('DEBUG', message, context);
    }
  }

  private emit(
    severity: 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR',
    message: string,
    context?: string | Record<string, unknown>,
  ): void {
    const meta =
      typeof context === 'string'
        ? { context }
        : context
          ? this.redactObject(context)
          : undefined;

    const payload = {
      severity,
      message,
      timestamp: new Date().toISOString(),
      ...(meta ?? {}),
    };

    if (this.config.nodeEnv === 'production') {
      process.stdout.write(`${JSON.stringify(payload)}\n`);
    } else if (severity === 'ERROR') {
      console.error(JSON.stringify(payload));
    } else {
      console.log(JSON.stringify(payload));
    }
  }

  private redactObject(input: Record<string, unknown>): Record<string, unknown> {
    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (REDACTED_KEYS.has(key.toLowerCase())) {
        clean[key] = '[REDACTED]';
      } else {
        clean[key] = value;
      }
    }
    return clean;
  }
}
