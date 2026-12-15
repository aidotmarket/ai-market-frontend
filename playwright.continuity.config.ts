import { defineConfig } from '@playwright/test';

const scratch = process.env.KD_BRIDGE_JOB_SCRATCH;

export default defineConfig({
  testDir: './tests',
  testMatch: 'continuity-checkpoint.playwright.spec.ts',
  workers: 1,
  outputDir: scratch ? `${scratch}/playwright-continuity` : 'test-results',
  use: { browserName: 'chromium', channel: 'chrome', headless: true, serviceWorkers: 'block' },
});
