// Must be the first import in main.ts so Sentry can instrument everything loaded after it.
import './config/load-env-file';
import * as Sentry from '@sentry/nestjs';

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV ?? 'development',
    tracesSampleRate: 0.1,
    // Never send customer/staff personal data to Sentry.
    sendDefaultPii: false,
  });
}
