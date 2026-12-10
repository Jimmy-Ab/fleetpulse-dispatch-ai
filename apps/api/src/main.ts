import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/errors/all-exceptions.filter';
import { StructuredLoggerService } from './common/logging/structured-logger.service';
import { APP_CONFIG, type AppConfig } from './config/app.config';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });

  const config = app.get<AppConfig>(APP_CONFIG);
  const logger = app.get(StructuredLoggerService);

  app.useLogger(logger);
  app.use(helmet());
  app.enableCors({
    origin: config.corsOrigins,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-api-key', 'x-correlation-id', 'x-fleetpulse-action-token'],
  });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new AllExceptionsFilter(logger));
  app.enableShutdownHooks();

  await app.listen(config.port);
  logger.log(`FleetPulse API listening on port ${config.port}`, {
    nodeEnv: config.nodeEnv,
    firestoreMode: config.firestore.mode,
  });
}

void bootstrap();
