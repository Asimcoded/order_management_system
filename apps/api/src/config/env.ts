import { z } from 'zod';

const csv = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  BASE_DOMAIN: z.string().min(1),
  CORS_ORIGINS: csv,
  TRUST_PROXY: z.string().default('loopback'),
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\//, 'must be a postgresql:// connection string'),
  REDIS_URL: z.string().regex(/^rediss?:\/\//, 'must be a redis:// connection string'),
  SENTRY_DSN: z
    .string()
    .optional()
    .transform((value) => value || undefined),

  // --- Auth ---
  /** HMAC key for access tokens. Generate with: openssl rand -base64 48 */
  JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
  /** Secure cookies need HTTPS; browsers also allow them on http://localhost and *.localhost. */
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),

  // --- Email ---
  /** e.g. smtp://localhost:1025 (Mailpit). Empty = emails are only written to the log. */
  SMTP_URL: z
    .string()
    .optional()
    .transform((value) => value || undefined),
  MAIL_FROM: z.string().default('BrewOps <no-reply@brewops.local>'),
  /** Dashboard address used in emails; {sub} becomes the café slug or "admin". */
  APP_URL_TEMPLATE: z
    .string()
    .regex(/\{sub\}/, 'must contain {sub}')
    .default('http://{sub}.localhost:3001'),
});

export type Env = z.infer<typeof envSchema>;

export const ENV = Symbol('ENV');

export class InvalidEnvironmentError extends Error {
  override name = 'InvalidEnvironmentError';
}

/** Validate configuration once at startup; refuse to start with a clear message (TC-DEP-11). */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new InvalidEnvironmentError(
      `Invalid environment configuration:\n${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}
