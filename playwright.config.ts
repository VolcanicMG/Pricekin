// Placeholder (qa owns). @playwright/test is not installed yet: depguard's typosquat gate
// blocks it (false positive). Once installed, switch to `defineConfig` from '@playwright/test'.
const config = {
  testDir: './e2e',
  use: { baseURL: process.env.APP_ORIGIN ?? 'http://127.0.0.1:3000' },
};

export default config;
