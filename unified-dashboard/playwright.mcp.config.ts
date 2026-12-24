import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "mcp-settings-visual.e2e.ts",
  workers: 1,
  reporter: "list",
  outputDir: "../.local/artifacts/mcp-settings-visual",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:4197",
    launchOptions: process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
  },
  webServer: {
    command: "node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 4197 --strictPort",
    url: "http://127.0.0.1:4197",
    env: { VITE_API_BASE: "http://127.0.0.1:1" },
    reuseExistingServer: process.env.MCP_VISUAL_EXTERNAL_SERVER === "1",
  },
});
