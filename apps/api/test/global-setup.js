// Brings the test database schema up to date once before the integration suite.
const { execSync } = require('node:child_process');
const { resolve } = require('node:path');

module.exports = async () => {
  require('./load-test-env');
  execSync('npx prisma migrate deploy', {
    cwd: resolve(__dirname, '..'),
    env: process.env,
    stdio: 'pipe',
  });
};
