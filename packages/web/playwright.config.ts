import { defineConfig, devices } from '@playwright/test';

// The e2e runs the real static export (packages/web/out, built by `pnpm e2e`) behind the dev fixture server
// (scripts/dev/mock_api.py --static), the way the Python server will serve it: one origin, /api/v2/* next to the pages.
// There is no shared server here: e2e/fixtures.ts starts one mock per worker on free ports and resets it before
// every test, so specs that write (most of them) never see each other's data and no port is fixed.
// The specs run in English (--lang en: English UI and the mock's English fictional data).
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  outputDir: 'test-results',
  use: {
    trace: 'retain-on-failure',
    colorScheme: 'dark',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
