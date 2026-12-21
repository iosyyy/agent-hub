import { defineConfig, devices } from '@playwright/test';

// The e2e runs the real static export (packages/web/out, built by `pnpm e2e`) behind the dev fixture server
// (scripts/dev/mock_api.py --static), the way the Python server will serve it: one origin, /api/v2/* next to the pages.
// The specs run in English (--lang en: English UI and the mock's English fictional data); e2e/lang.spec.ts uses a
// second English mock on PORT + 2 and switches it to Chinese and back, so the mock the other specs share never changes.
const PORT = Number(process.env.E2E_PORT ?? 18972);
export const EN_PORT = PORT + 2;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  outputDir: 'test-results',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    colorScheme: 'dark',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: `python3 ../../scripts/dev/mock_api.py --port ${PORT} --content-port ${PORT + 1} --static out --lang en`,
      url: `http://127.0.0.1:${PORT}/api/v2/board`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    {
      command: `python3 ../../scripts/dev/mock_api.py --port ${EN_PORT} --content-port ${EN_PORT + 1} --static out --lang en`,
      url: `http://127.0.0.1:${EN_PORT}/api/v2/board`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
  ],
});
