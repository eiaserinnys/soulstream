import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "oidc-login-visual.e2e.ts",
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { ...devices["Desktop Chrome"], baseURL: "http://127.0.0.1:4199", launchOptions: process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {} },
  webServer: { command: "node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 4199 --strictPort", url: "http://127.0.0.1:4199", env: { ...process.env, VITE_API_BASE: "http://127.0.0.1:5200" }, reuseExistingServer: true, timeout: 60000 },
});
