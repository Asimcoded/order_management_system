import './instrument';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { ENV, type Env } from './config/env';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    // Webhook signatures are over the exact bytes received
    rawBody: true,
  });
  app.useLogger(app.get(Logger));
  const env = app.get<Env>(ENV);

  configureApp(app, env);
  app.enableShutdownHooks();

  await app.listen(env.API_PORT);
  app.get(Logger).log(`API listening on http://localhost:${env.API_PORT}/api (docs: /api/docs)`);
}

void bootstrap();
