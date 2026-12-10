import { Inject, Injectable, type LoggerService } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';

const SENSITIVE_KEY_PARTS = ['authorization', 'apikey', 'secret', 'token', 'password', 'credential'];

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[_-]/g, '');
  return SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part));
}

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
    return this.redactValue(input, new WeakSet<object>(), 0) as Record<string, unknown>;
  }

  private redactValue(value: unknown, seen: WeakSet<object>, depth: number): unknown {
    if (depth > 6 || value === null || typeof value !== 'object') {
      return value;
    }
    if (seen.has(value)) {
      return '[REDACTED]';
    }
    seen.add(value);
    if (Array.isArray(value)) {
      return value.map((item) => this.redactValue(item, seen, depth + 1));
    }
    const clean: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      clean[key] = isSensitiveKey(key) ? '[REDACTED]' : this.redactValue(nested, seen, depth + 1);
    }
    return clean;
  }
}
