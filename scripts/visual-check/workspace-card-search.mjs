// node scripts/visual-check/workspace-card-search.mjs <output-directory>
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../unified-dashboard/", import.meta.url));
const require = createRequire(resolve(root, "package.json"));
const { chromium, expect } = require("@playwright/test");
const check = expect.configure({ timeout: 20000 });
const { createServer } = await import(
  new URL("../../unified-dashboard/node_modules/vite/dist/node/index.js", import.meta.url)
);
const output = resolve(process.argv[2]);
mkdirSync(output, { recursive: true });
process.env.VITE_API_BASE = "http://127.0.0.1:1";
const entry = `
import "./globals.css";
import "./v3/v3-visual-system.css";
import "./v3/v3-selection-policy.css";
import { createRoot } from "react-dom/client";
import { I18nextProvider, setI18n } from "react-i18next";
import { dashboardI18n } from "./components/config/admin-translation";
import { DialoguesReviewPage } from "./v3/DialoguesReviewPage";

setI18n(dashboardI18n);
dashboardI18n.changeLanguage("en").then(() => {
  createRoot(document.getElementById("root")).render(
    <I18nextProvider i18n={dashboardI18n}><DialoguesReviewPage /></I18nextProvider>,
  );
});
`;
const server = await createServer({
  root,
  server: { host: "127.0.0.1", port: 0 },
  plugins: [{
    name: "workspace-card-search-example",
    enforce: "pre",
    load(id) {
      if (id === resolve(root, "client/main.tsx")) return entry;
    },
  }],
});
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });

async function screenshot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: resolve(output, name + ".png"), animations: "disabled" });
}

try {
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, colorScheme: theme, reducedMotion: "reduce" });
    const url = new URL("/dialogues?sample=search", server.resolvedUrls.local[0]);
    await page.goto(url.href);
    const dialog = page.getByRole("dialog");
    const input = dialog.locator(".search-desk-input input");
    await check(input).toBeFocused();
    await check(page.locator("html")).toHaveClass(theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b).*$/);
    await input.fill("Release");
    await check(dialog.locator('[data-card-id="sample-card-search"]')).toBeVisible();
    await screenshot(page, `all-desktop-${theme}`);
    await dialog.locator(".search-desk-scopes").nth(1).getByRole("button").nth(1).click();
    const preview = dialog.locator(".search-desk-preview");
    const snippet = preview.locator(".search-desk-source-text");
    await check(snippet).toContainText("Release the dashboard");
    assert.equal(await snippet.evaluate(node => getComputedStyle(node).userSelect), "text");
    assert.equal(await dialog.locator(".search-desk-row button").first().evaluate(node => getComputedStyle(node).userSelect), "none");
    await screenshot(page, `cards-desktop-${theme}`);
    const box = await snippet.boundingBox();
    assert(box);
    await page.mouse.move(box.x + 2, box.y + box.height / 4);
    await page.mouse.down();
    await page.mouse.move(box.x + 95, box.y + box.height / 4, { steps: 8 });
    await page.mouse.up();
    assert.match(await page.evaluate(() => window.getSelection()?.toString() ?? ""), /Release/i);
    await page.setViewportSize({ width: 360, height: 844 });
    await check(input).toHaveValue("Release");
    await check(preview).toHaveCount(0);
    const overflow = await dialog.evaluate(node => {
      const list = node.querySelector(".search-desk-list");
      return [node, list, ...node.querySelectorAll(".search-desk-scopes, .search-desk-controls, .v3-run-open")].map(element => [element.className, element.scrollWidth, element.clientWidth]).filter(([, scroll, width]) => scroll > width + 1);
    });
    await screenshot(page, `cards-360-${theme}`);
    assert.deepEqual(overflow, []);
    const filter = dialog.locator(".search-desk-controls > button").last();
    await filter.click();
    const folder = page.locator(".search-desk-filter-body select").first();
    await check(folder).toBeFocused();
    await page.keyboard.press("Tab");
    await check(page.locator('input[name="card-status"]').first()).toBeFocused();
    await page.keyboard.press("Escape");
    await check(filter).toBeFocused();
    await page.keyboard.press("Escape");
    await check(dialog).not.toBeVisible();
    if (theme === "light") {
      await page.setViewportSize({ width: 1366, height: 900 });
      url.searchParams.set("searchDeskState", "loading");
      await page.goto(url.href);
      await dialog.locator(".search-desk-scopes").nth(1).getByRole("button").nth(1).click();
      await input.fill("Release");
      await check(dialog.locator('[data-slot="frame-loading"]')).toBeVisible();
      await screenshot(page, "cards-loading-light");
      url.searchParams.set("searchDeskState", "error");
      await page.goto(url.href);
      await input.fill("Release");
      const alert = dialog.getByRole("alert").filter({ hasText: "Card search failed." });
      await check(alert.getByRole("button", { name: "Retry" })).toBeVisible();
      await screenshot(page, "cards-error-light");
    }
    await page.close();
  }
  writeFileSync(resolve(output, "operations.md"), [
    "# Workspace card search",
    "",
    "14. Search opens with input focus. The filters popover focuses Folder and restores focus to the filter trigger on close.",
    "15. Tab moves from Folder to the first status checkbox. Escape closes the filters and then closes search.",
    "16. At 360 px, the long card title fits the row and neither the dialog nor the list scrolls horizontally.",
    "17. The delayed request displays the standard loader. An HTTP 503 displays the card error and Retry in the list.",
    "18. Resizing from desktop to 360 px preserves the query and hides the desktop preview.",
    "",
    "Dragging across the desktop preview excerpt selects its text. The result-row button suppresses text selection.",
    "",
  ].join("\n"));
} finally {
  await browser.close();
  await server.close();
}
