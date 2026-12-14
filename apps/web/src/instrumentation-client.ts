// Browser error tracking. Loaded only when NEXT_PUBLIC_SENTRY_DSN is set, so it costs nothing otherwise.
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  void import('@sentry/nextjs').then((Sentry) =>
    Sentry.init({ dsn, tracesSampleRate: 0.1, sendDefaultPii: false }),
  );
}
