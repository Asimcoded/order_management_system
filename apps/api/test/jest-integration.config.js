/** Integration tests: real PostgreSQL and Redis, a separate database of each per worker. */
/** @type {import('jest').Config} */
module.exports = {
  rootDir: '.',
  testRegex: '.*\\.int-spec\\.ts$',
  moduleFileExtensions: ['js', 'json', 'ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/../tsconfig.json' }] },
  testEnvironment: 'node',
  globalSetup: '<rootDir>/global-setup.js',
  setupFiles: ['<rootDir>/setup-env.js'],
  maxWorkers: 3,
  testTimeout: 30000,
};
