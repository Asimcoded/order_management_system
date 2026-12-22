// Points the app and migrations at the TEST database. Shared by global setup and every test file.
const { existsSync } = require('node:fs');
const { resolve } = require('node:path');
const { config } = require('dotenv');

const rootEnv = resolve(__dirname, '../../../.env');
if (existsSync(rootEnv)) config({ path: rootEnv, quiet: true });

for (const name of ['TEST_DATABASE_URL', 'TEST_MIGRATION_DATABASE_URL', 'REDIS_URL']) {
  if (!process.env[name]) throw new Error(`${name} must be set to run integration tests`);
}

// Suites run side by side: each Jest worker has its own database (made in global-setup.js) and
// its own Redis database, because every suite starts by emptying both.
const worker = Number(process.env.JEST_WORKER_ID || 1);
if (worker > 1) {
  for (const name of ['TEST_DATABASE_URL', 'TEST_MIGRATION_DATABASE_URL']) {
    const url = new URL(process.env[name]);
    url.pathname += `_w${worker}`;
    process.env[name] = url.toString();
  }
}

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = process.env.LOG_LEVEL_TEST || 'silent';
process.env.BASE_DOMAIN = 'brewops.test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MIGRATION_DATABASE_URL = process.env.TEST_MIGRATION_DATABASE_URL;
process.env.SENTRY_DSN = '';
process.env.JWT_ACCESS_SECRET = 'integration-test-access-token-secret-000';
process.env.SMTP_URL = '';
process.env.APP_URL_TEMPLATE = 'http://{sub}.brewops.test';
process.env.WEB_URL_TEMPLATE = 'http://{sub}.web.brewops.test';
// Local SeaweedFS (docker compose), separate bucket from development
process.env.S3_ENDPOINT = process.env.S3_ENDPOINT || 'http://localhost:9000';
process.env.S3_PUBLIC_ENDPOINT = '';
process.env.S3_BUCKET = 'brewops-test';
process.env.S3_ACCESS_KEY_ID = process.env.S3_ACCESS_KEY_ID || 'brewops-local';
process.env.S3_SECRET_ACCESS_KEY = process.env.S3_SECRET_ACCESS_KEY || 'brewops-local-secret';
process.env.S3_FORCE_PATH_STYLE = 'true';
process.env.S3_AUTO_CREATE_BUCKET = 'true';
process.env.MEDIA_PUBLIC_URL = '';
// Separate Redis database so tests can flush it without touching development data
process.env.REDIS_URL = process.env.REDIS_URL.replace(/\/\d*$/, '') + `/${16 - worker}`;
// Online payments: tests start the payment simulator on this port. No SMS provider.
process.env.RAZORPAY_API_URL = 'http://localhost:4019';
process.env.SECRETS_ENCRYPTION_KEYS = 'integration-test-secrets-encryption-key-0';
process.env.MSG91_AUTH_KEY = '';
process.env.JOB_RETRY_DELAY_MS = '50';
