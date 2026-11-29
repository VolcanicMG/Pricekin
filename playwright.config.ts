import { defineConfig, devices } from '@playwright/test';

/**
 * e2e runs against the compose stack through nginx (the only public entry, H6/H7).
 * `__Host-` cookies need a secure context: use https, or http://localhost (Chromium treats it as secure).
 * APP_ORIGIN in the stack's .env must equal E2E_BASE_URL, or every mutation fails CSRF (H5).
 * Flows share one fresh database (first-run setup happens once), so they run serially in one worker.
 */
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost';

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    // The compose nginx serves a self-signed test cert (deploy/certs, never committed).
    ignoreHTTPSErrors: baseURL.startsWith('https:'),
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'network', testMatch: /network\.spec\.ts/ },
    { name: 'wishlist', testMatch: /wishlist\.spec\.ts/, use: { ...devices['Desktop Chrome'] } },
    { name: 'tracking', testMatch: /tracking\.spec\.ts/, use: { ...devices['Desktop Chrome'] } },
    { name: 'saved-search', testMatch: /saved-search\.spec\.ts/, use: { ...devices['Desktop Chrome'] } },
    { name: 'overflow', testMatch: /overflow\.spec\.ts/, use: { ...devices['Desktop Chrome'], viewport: { width: 320, height: 640 } } },
  ],
});
