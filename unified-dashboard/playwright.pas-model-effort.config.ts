import { defineConfig, devices } from "@playwright/test";
import { realpathSync } from "node:fs";

export default defineConfig({
  testDir: "./e2e", testMatch: "pas-model-effort.e2e.ts", workers: 1, retries: 0,
  timeout: 120_000, reporter: "list",
  outputDir: "../../../.local/tmp/card120/pas-model-effort/results",
  use: { ...devices["Desktop Chrome"], serviceWorkers: "block", baseURL: "http://127.0.0.1:4238" },
  webServer: {
    command: `node "${realpathSync("node_modules/vite/bin/vite.js")}" --host 127.0.0.1 --port 4238 --strictPort`,
    url: "http://127.0.0.1:4238", reuseExistingServer: false,
    env: { VITE_API_BASE: "http://127.0.0.1:5299" }, timeout: 60_000,
  },
});
