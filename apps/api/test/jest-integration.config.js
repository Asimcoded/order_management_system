/** Integration tests: real PostgreSQL (TEST_DATABASE_URL) and Redis. Run with --runInBand. */
/** @type {import('jest').Config} */
module.exports = {
  rootDir: '.',
  testRegex: '.*\\.int-spec\\.ts$',
  moduleFileExtensions: ['js', 'json', 'ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/../tsconfig.json' }] },
  testEnvironment: 'node',
  globalSetup: '<rootDir>/global-setup.js',
  setupFiles: ['<rootDir>/setup-env.js'],
  testTimeout: 30000,
};
