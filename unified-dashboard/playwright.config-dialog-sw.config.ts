import { defineConfig } from '@playwright/test';
import components from './playwright.components.config';

export default defineConfig({
  ...components,
  testMatch: 'config-dialog-sw.e2e.ts',
  outputDir: '../.local/artifacts/config-dialog-sw-results',
  use: { ...components.use, baseURL: 'http://127.0.0.1:4201', serviceWorkers: 'allow', trace: 'retain-on-failure' },
  webServer: { command: 'node e2e/config-dialog-sw.server.mjs', url: 'http://127.0.0.1:4201', reuseExistingServer: false, timeout: 60_000 },
});
