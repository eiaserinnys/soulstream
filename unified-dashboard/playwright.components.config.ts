import { defineConfig, devices } from "@playwright/test";
import { realpathSync } from "node:fs";

const isCI = Boolean(process.env.CI);
const vite = `node "${realpathSync("node_modules/vite/bin/vite.js")}"`;
const serverArgs = "--host 127.0.0.1 --port 4198 --strictPort";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "components-review.e2e.ts",
  workers: isCI ? 3 : 2,
  fullyParallel: true,
  retries: 0,
  timeout: 60_000,
  reporter: [["list"]],
  outputDir: "../.local/artifacts/20261001-components-full-page/results",
  use: { ...devices["Desktop Chrome"], baseURL: "http://127.0.0.1:4198" },
  webServer: isCI
    ? {
        command: `${vite} preview ${serverArgs}`,
        wait: { stdout: /Local:.*4198/ },
        timeout: 60_000,
      }
    : {
        command: `${vite} ${serverArgs}`,
        url: "http://127.0.0.1:4198",
        env: { VITE_API_BASE: "http://127.0.0.1:5200" },
        timeout: 60_000,
      },
});
