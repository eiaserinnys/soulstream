// Run against the local dashboard Vite server. No live account or OS notifications.
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const output = resolve(process.env.OUTPUT ?? ".local/artifacts/notifications");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  for (const [language, appearance, width, permission] of [
    ["en", "light", 1280, "default"], ["ko", "dark", 390, "granted"],
    ["ja", "dark", 1280, "denied"], ["zh-Hans", "light", 390, "unsupported"],
  ]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: appearance });
    page.setDefaultTimeout(12000);
    page.on("pageerror", error => console.error(error.message));
    const strings = JSON.parse(await readFile(new URL(`../../../packages/i18n/src/locales/${language}/settings.json`, import.meta.url), "utf8"));
    const labels = strings.notifications;
    const email = "demo@example.com";
    const auth = { config: { authEnabled: true, passwordLoginEnabled: true }, status: { authenticated: true, user: { email, name: "Demo", isAdmin: false } } };
    let failLoad = language === "en";
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const folders = [{ id: "1", name: "Design" }, { id: "2", name: "Research and development" }];
    const prefs = { categories: { need_to_intervene: true, ready_for_review: true, errors_and_auth: true, activity_updates: false, session_complete: false }, mutedFolderIds: [] };
    await page.addInitScript(({ language, permission }) => {
      localStorage.setItem("soul-language", language);
      window.Notification = permission === "unsupported" ? undefined : class {
        static permission = permission;
        static async requestPermission() { return this.permission = "granted"; }
      };
    }, { language, permission });
    await page.route("**/api/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
      const json = value => route.fulfill({ json: value });
      if (path === "/api/health") return json({ healthy: true, ready: true, draining: false, build_id: "dev" });
      if (path === "/api/bootstrap") return json({ auth, minCacheSchemaVersion: 1, folders: { folders } });
      if (path === "/api/auth/config") return json(auth.config);
      if (path === "/api/auth/status") return json(auth.status);
      if (path === "/api/user/preferences") return json({ email, preferences: { language, appearance } });
      if (path === "/api/user/preferences/notifications") {
        if (failLoad) {
          await gate;
          failLoad = false;
          return route.fulfill({ status: 503 });
        }
        if (route.request().method() === "PATCH") {
          const patch = route.request().postDataJSON();
          Object.assign(prefs.categories, patch.categories);
          if (patch.mutedFolderIds) prefs.mutedFolderIds = patch.mutedFolderIds;
        }
        return json(prefs);
      }
      return json({ folders, items: [], sessions: [], nodes: [], cards: [], categories: [], settings: {}, create_defaults: { bootstrap_enabled: false, settings: { default_model: {} } } });
    });
    const shot = state => page.screenshot({ path: resolve(output, `${language}-${appearance}-${width}-${state}.png`), animations: "disabled" });
    await page.goto(process.env.BASE_URL ?? "http://127.0.0.1:4392/");
    await page.getByRole("button", { name: strings.title, exact: true }).first().click();
    await page.locator(".config-layout").waitFor();
    if (await page.locator(".config-back").isVisible()) await page.locator(".config-back").click();
    await page.locator(".config-category-item").filter({ hasText: strings.tabs.notifications.label }).first().click();
    const panel = page.locator(".config-detail");
    const toggle = name => panel.getByRole("switch", { name, exact: true });
    await panel.getByText(labels[permission], { exact: true }).waitFor();
    if (language === "en") {
      await panel.locator('[data-slot="frame-loading"]').waitFor();
      await shot("loading");
      release();
      await panel.getByText(labels.loadError).waitFor();
      await shot("retry");
      await panel.getByRole("alert").getByRole("button").click();
    }
    await toggle("Design").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), appearance === "dark");
    assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await shot(permission);
    if (permission === "default") await panel.getByText(labels.allow).click();
    if (permission === "default" || permission === "granted") await toggle(labels.silent).click();
    if (language === "en") {
      await toggle(labels.enabled).focus();
      await page.keyboard.press("Tab");
      assert(await toggle(labels.silent).evaluate(el => el === document.activeElement));
    }
    await toggle(labels.session_complete).click();
    await toggle("Design").click();
    await panel.getByRole("switch", { name: "Design", checked: true, exact: true }).waitFor();
    assert(await toggle(labels.session_complete).isChecked());
    await toggle("Research and development").scrollIntoViewIfNeeded();
    await shot("changed");
    if (language === "en") {
      await page.setViewportSize({ width: 360, height: 810 });
      assert(await toggle("Design").isChecked());
      assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await shot("resize");
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "config-button", null, { timeout: 2000 });
    }
    console.log(language, appearance, width, permission, "passed");
    await page.close();
  }
  await writeFile(resolve(output, "operations.md"), [
    "# Notification settings",
    "14. Settings regained focus after closing the dialog.",
    "15. Tab moved from show to silent. Escape closed settings.",
    "16. No horizontal overflow at 360, 390 and 1280 px.",
    "17. The loading and retry captures show a failed request. Retry restored the controls.",
    "18. The changed folder switch stayed on after resizing from 1280 to 360 px.",
  ].join("\n"));
} finally {
  await browser.close();
}
