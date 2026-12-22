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

const optionalString = z
  .string()
  .optional()
  .transform((value) => value || undefined);

const RAZORPAY_API = 'https://api.razorpay.com';
const RAZORPAY_CHECKOUT = 'https://checkout.razorpay.com/v1/checkout.js';

const booleanString = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(fallback)
    .transform((value) => value === 'true');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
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
    /**
     * Keys that sign pickup QR codes, comma-separated: the first signs, all are accepted. To rotate,
     * put a new key first and drop the old one a day later. Empty = derived from JWT_ACCESS_SECRET.
     */
    TRACKER_SIGNING_KEYS: csv.refine((keys) => keys.every((key) => key.length >= 32), {
      message: 'each key must be at least 32 characters',
    }),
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
    /** Customer website address (table QR codes); {sub} becomes the café slug. */
    WEB_URL_TEMPLATE: z
      .string()
      .regex(/\{sub\}/, 'must contain {sub}')
      .default('http://{sub}.localhost:3000'),

    // --- File storage (S3-compatible). No bucket = image uploads are switched off. ---
    /** Empty for AWS S3; e.g. http://localhost:9000 (local SeaweedFS) or the R2 endpoint */
    S3_ENDPOINT: optionalString,
    /** Address browsers upload to, when it differs from S3_ENDPOINT (e.g. inside Docker) */
    S3_PUBLIC_ENDPOINT: optionalString,
    S3_REGION: z.string().default('ap-south-1'),
    S3_BUCKET: optionalString,
    S3_ACCESS_KEY_ID: optionalString,
    S3_SECRET_ACCESS_KEY: optionalString,
    S3_FORCE_PATH_STYLE: booleanString('false'),
    /** Create the bucket on start (local development and tests only) */
    S3_AUTO_CREATE_BUCKET: booleanString('false'),
    /** Public address of stored images (a CDN in production). Empty = served by the API at /api/v1/media/ */
    MEDIA_PUBLIC_URL: optionalString,

    // --- Online payments ---
    /**
     * Encrypts cafés' gateway secrets, comma-separated: the first key encrypts, all decrypt.
     * Generate with: openssl rand -base64 48. Without it, production refuses to store gateway keys.
     */
    SECRETS_ENCRYPTION_KEYS: csv.refine((keys) => keys.every((key) => key.length >= 32), {
      message: 'each key must be at least 32 characters',
    }),
    /** Only changed to use the local payment simulator (tools/payment-simulator.cjs) */
    RAZORPAY_API_URL: z.url().default(RAZORPAY_API),
    RAZORPAY_CHECKOUT_URL: z.url().default(RAZORPAY_CHECKOUT),

    // --- SMS (MSG91). No key = messages go to the development inbox instead. ---
    MSG91_AUTH_KEY: optionalString,
    MSG91_API_URL: z.url().default('https://control.msg91.com/api/v5/flow'),
    /** DLT-approved template ids */
    MSG91_TEMPLATE_OTP: optionalString,
    MSG91_TEMPLATE_ORDER_CONFIRMED: optionalString,
    MSG91_TEMPLATE_ORDER_READY: optionalString,
    MSG91_TEMPLATE_ORDER_CANCELLED: optionalString,

    /** First wait before a failed background job is tried again; doubles each time */
    JOB_RETRY_DELAY_MS: z.coerce.number().int().min(1).default(10_000),
  })
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' ||
      (env.RAZORPAY_API_URL === RAZORPAY_API && env.RAZORPAY_CHECKOUT_URL === RAZORPAY_CHECKOUT),
    { message: 'The payment simulator can’t be used in production', path: ['RAZORPAY_API_URL'] },
  );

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
