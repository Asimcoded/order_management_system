// Points the app and migrations at the TEST database. Shared by global setup and every test file.
const { existsSync } = require('node:fs');
const { resolve } = require('node:path');
const { config } = require('dotenv');

const rootEnv = resolve(__dirname, '../../../.env');
if (existsSync(rootEnv)) config({ path: rootEnv, quiet: true });

for (const name of ['TEST_DATABASE_URL', 'TEST_MIGRATION_DATABASE_URL', 'REDIS_URL']) {
  if (!process.env[name]) throw new Error(`${name} must be set to run integration tests`);
}

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = process.env.LOG_LEVEL_TEST || 'silent';
process.env.BASE_DOMAIN = 'brewops.test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MIGRATION_DATABASE_URL = process.env.TEST_MIGRATION_DATABASE_URL;
process.env.SENTRY_DSN = '';
