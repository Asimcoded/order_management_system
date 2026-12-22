// Creates and updates one test database per Jest worker, once, before the integration suites.
const { exec } = require('node:child_process');
const { resolve } = require('node:path');
const { promisify } = require('node:util');
const { Client } = require('pg');

const run = promisify(exec);

module.exports = async ({ maxWorkers }) => {
  require('./load-test-env');
  const base = new URL(process.env.TEST_MIGRATION_DATABASE_URL);
  const urls = Array.from({ length: maxWorkers }, (_, i) => {
    const url = new URL(base);
    if (i > 0) url.pathname += `_w${i + 1}`;
    return url;
  });

  const client = new Client({ connectionString: base.toString() });
  await client.connect();
  try {
    for (const url of urls.slice(1)) {
      const name = url.pathname.slice(1);
      const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [
        name,
      ]);
      if (!rowCount) await client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`);
    }
  } finally {
    await client.end();
  }

  // The first one alone: it creates the app role, which all databases share
  const migrate = (url) =>
    run('npx prisma migrate deploy', {
      cwd: resolve(__dirname, '..'),
      env: {
        ...process.env,
        DATABASE_URL: url.toString(),
        MIGRATION_DATABASE_URL: url.toString(),
      },
    });
  await migrate(urls[0]);
  await Promise.all(urls.slice(1).map(migrate));
};
