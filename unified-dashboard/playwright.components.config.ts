import { defineConfig, devices } from "@playwright/test";
import { realpathSync } from "node:fs";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "components-review.e2e.ts",
  workers: process.env.CI ? 3 : 2,
  fullyParallel: true,
  retries: 0,
  timeout: 60_000,
  reporter: [["list"]],
  outputDir: "../.local/artifacts/20261001-components-full-page/results",
  use: { ...devices["Desktop Chrome"], baseURL: "http://127.0.0.1:4198" },
  webServer: {
    command: `node "${realpathSync("node_modules/vite/bin/vite.js")}" preview --host 127.0.0.1 --port 4198 --strictPort`,
    wait: { stdout: /Local:.*4198/ },
    timeout: 60_000,
  },
});
