import { defineConfig } from "@playwright/test";
import smoke from "./playwright.smoke.config";
export default defineConfig({ ...smoke, testMatch: ["chat-ui-display.e2e.ts", "chat-ui-live.e2e.ts", "chat-ui.e2e.ts", "smoke.e2e.ts", "components-review.e2e.ts", "action-failure.e2e.ts"],
  timeout: 60_000, retries: 0, outputDir: "../../../.local/artifacts/pas-web-w4/results",
  use: { ...smoke.use, locale: "ko-KR", viewport: { width: 1440, height: 1000 }, permissions: ["clipboard-read", "clipboard-write"] },
  webServer: { ...smoke.webServer, reuseExistingServer: false, env: { VITE_API_BASE: "http://127.0.0.1:9" } } });
