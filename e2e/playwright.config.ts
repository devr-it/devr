import { defineConfig, devices } from '@playwright/test';

/*
 * The golden path and its fast smoke part, run against a Studio that is
 * already running in team mode (see e2e/README.md). No webServer here: CI and
 * people start the Studio (and the app host) themselves, so the same file works
 * for a local build, a Docker install or a staging server.
 *
 *   pnpm exec playwright test -c e2e/playwright.config.ts --grep @smoke   # no AI key needed
 *   pnpm exec playwright test -c e2e/playwright.config.ts                 # everything
 */

const baseURL = process.env.DEVR_E2E_BASE_URL || 'http://localhost:5298';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  outputDir: './test-results',
  fullyParallel: false,
  workers: 1,

  // No blanket retries: a retried AI build costs money and hides real breakage. Network calls retry in the spec.
  retries: 0,
  timeout: 2 * 60_000,
  expect: { timeout: 20_000 },
  reporter: process.env.CI
    ? [['list'], ['html', { outputFolder: './playwright-report', open: 'never' }], ['github']]
    : [['list'], ['html', { outputFolder: './playwright-report', open: 'never' }]],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
    permissions: ['clipboard-read', 'clipboard-write'],
    viewport: { width: 1440, height: 900 },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
});
