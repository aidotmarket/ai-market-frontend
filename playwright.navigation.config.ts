import { defineConfig } from '@playwright/test';

const port = process.env.KD_BRIDGE_PORT_BASE ?? '4187';
const externalBaseURL = process.env.AUTH_BACK_BASE_URL;
const baseURL = externalBaseURL || `http://127.0.0.1:${port}`;
const scratch = process.env.KD_BRIDGE_JOB_SCRATCH;

export default defineConfig({
  testDir: './tests',
  testMatch: [
    'sell-data-navigation.playwright.spec.ts',
    'auth-back-navigation.playwright.spec.ts',
    'new-request-form.playwright.spec.ts',
    'seller-dashboard-navigation.playwright.spec.ts',
  ],
  timeout: 60_000,
  workers: 1,
  outputDir: scratch ? `${scratch}/playwright-navigation` : 'test-results',
  use: {
    baseURL,
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 900 },
    storageState: { cookies: [], origins: [] },
  },
  webServer: externalBaseURL ? undefined : {
    command: `npm run dev -- --hostname 127.0.0.1 --port ${port}`,
    env: { NEXT_PUBLIC_API_URL: baseURL },
    url: `${baseURL}/pricing`,
    timeout: 120_000,
  },
});
