import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import components from "../playwright.components.config";

export default defineConfig({ ...components, testDir: ".", testMatch: "card-dot.e2e.ts", workers: 1, retries: 0, timeout: 90_000,
  expect: { timeout: 20_000 },
  outputDir: resolve(process.env.CARD_DOT_SHOTS ?? ".local/card-dot-shots", "../playwright-results"),
  webServer: { ...components.webServer as object, cwd: fileURLToPath(new URL("..", import.meta.url)) },
});
