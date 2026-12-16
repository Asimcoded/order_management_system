import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests (TASKS P0-11). Expects:
 *   - infrastructure running (pnpm infra:up), migrated and seeded (pnpm db:deploy && pnpm db:seed)
 *   - apps built (pnpm build)
 * Playwright then starts the API, website and dashboard itself.
 */
const isCI = !!process.env.CI;

// Local runs read the seed accounts from the root .env (CI sets them as job variables).
try {
  process.loadEnvFile('.env');
} catch {
  // no .env: rely on the environment
}

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'pnpm --filter @brewops/api start',
      url: 'http://localhost:4000/api/v1/health',
      reuseExistingServer: !isCI,
      timeout: 60_000,
    },
    {
      command: 'pnpm --filter @brewops/web start',
      url: 'http://localhost:3000',
      reuseExistingServer: !isCI,
      timeout: 60_000,
    },
    {
      command: 'pnpm --filter @brewops/dashboard start',
      url: 'http://localhost:3001',
      reuseExistingServer: !isCI,
      timeout: 60_000,
    },
  ],
});
