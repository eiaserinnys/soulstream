import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";

const [baseUrl, output] = process.argv.slice(2);
if (!baseUrl || !output) {
  throw new Error("Usage: node scripts/visual-check/ai-liveness.mjs <dashboard-url> <output-directory>");
}
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
const results = [];
try {
  for (const theme of ["light", "dark"]) {
    for (const width of [1440, 360]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
      page.setDefaultTimeout(15_000);
      await page.addInitScript(value => {
        localStorage.setItem("soul-dashboard-theme", value);
        localStorage.setItem("ls.webglGlass", "0");
      }, theme);
      await page.route("**/api/**", async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/health") return route.fulfill({ json: { healthy: true, ready: true, draining: false, build_id: "dev" } });
        if (path === "/api/usage/refresh") return route.fulfill({ status: 503, json: {} });
        if (path === "/api/auth/config") return route.fulfill({ json: { authEnabled: false } });
        if (path === "/api/auth/status") return route.fulfill({ json: { authenticated: true, user: null } });
        return route.fulfill({ json: {} });
      });
      await page.goto(new URL("/components", baseUrl).href);
      const samples = page.getByTestId("ai-liveness-review");
      const pill = samples.locator("button[data-ai-state=not_authenticated]");
      await pill.scrollIntoViewIfNeeded();
      const alignment = await pill.evaluate(button => {
        const row = button.parentElement;
        const nodes = row.querySelector(".v3-cockpit-status-nodes");
        const pillRect = button.getBoundingClientRect();
        const nodesRect = nodes.getBoundingClientRect();
        return Math.abs(pillRect.y + pillRect.height / 2 - nodesRect.y - nodesRect.height / 2);
      });
      expect(alignment).toBeLessThanOrEqual(1);
      const overflow = await samples.evaluate(element => element.scrollWidth - element.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      const settings = samples.getByTestId("config-button");
      expect(await settings.nth(0).evaluate(el => el.offsetWidth)).toBe(await settings.nth(1).evaluate(el => el.offsetWidth));
      await expect(settings.nth(0).getByTestId("ai-critical-dot")).toBeVisible();
      await expect(settings.nth(1).getByTestId("ai-critical-dot")).toHaveCount(0);
      await pill.press("Enter");
      const popup = page.locator(".v3-cockpit-ai-popup");
      await expect(popup).toBeVisible();
      const bounds = await popup.boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      await page.screenshot({ animations: "disabled", path: join(output, `${width}-${theme}-open.png`) });
      if (width === 360) {
        await popup.getByRole("button", { name: "Refresh AI status" }).click();
        await expect(popup.getByRole("status")).toHaveText("Could not refresh AI status");
        await expect(popup.getByRole("button", { name: "Refresh AI status" })).toBeEnabled();
        await page.setViewportSize({ width: 1440, height: 900 });
        await expect(popup).toBeVisible();
        await page.setViewportSize({ width, height: 900 });
        await expect(popup).toBeVisible();
        const resized = await popup.boundingBox();
        expect(resized.x).toBeGreaterThanOrEqual(0);
        expect(resized.x + resized.width).toBeLessThanOrEqual(width);
        results.push(`- 360px ${theme}. Refresh failure kept the popover open and allowed retry. The popover remained visible and within the viewport after resizing to 1440px and back.`);
      }
      await page.keyboard.press("Escape");
      await expect(popup).toBeHidden();
      await expect(pill).toBeFocused();
      await page.screenshot({ animations: "disabled", path: join(output, `${width}-${theme}-closed.png`) });
      results.push(`- ${width}px ${theme}. No horizontal overflow. Node and pill center difference ${alignment.toFixed(2)}px. Settings width equal with and without dot. Enter opened the popover and Escape restored trigger focus.`);
      await page.close();
    }
  }
} finally {
  await browser.close();
}
await writeFile(join(output, "operations.md"), `# AI liveness visual checks\n\n${results.join("\n")}\n`);
