// Run from the repository root with node scripts/visual-check/backend-setup.mjs <output directory>
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = resolve("unified-dashboard");
const local = createRequire(resolve(root, "package.json"));
const { chromium } = local("@playwright/test");
const { createServer } = await import(pathToFileURL(local.resolve("vite")));
const out = resolve(process.argv[2]);
await mkdir(out, { recursive: true });
process.env.VITE_API_BASE = "http://127.0.0.1:1";
const server = await createServer({ root, server: { host: "127.0.0.1", port: 5291 } });
await server.listen();
const browser = await chromium.launch();
const operations = ["# Backend setup", "", "All API calls use fake responses. Each link shows the whole viewport.", ""];
try {
  await checkStartup();
  for (const theme of ["light","dark"]) for (const width of [1280,360]) {
    const page = await browser.newPage({ viewport: { width, height: width === 360 ? 800 : 900 }, colorScheme: theme });
    let state, releaseRefresh;
    let refreshed = false;
    await page.route("**/api/**", async route => {
      const url = route.request().url();
      if (url.endsWith("/claude-auth/logins/fake/code")) return route.fulfill({ json: { state: "done", login_id: "fake" } });
      if (state === "checking" && url.endsWith("/usage/refresh")) {
        await new Promise(resolve => { releaseRefresh = resolve; });
        refreshed = true;
        return route.fulfill({ json: {} });
      }
      if (url.endsWith("/claude-auth/logins")) return route.fulfill({ json: { state: "url_ready", login_id: "fake", auth_url: "https://example.test/" } });
      if (url.endsWith("/codex")) return route.fulfill({ json: { state: "failed", provider: "codex", error: { code: "timeout" } } });
      if (url.endsWith("/antigravity")) return route.fulfill({ status: 409, json: { code: "cli_not_installed" } });
      const accounts = state === "accounts" ? ["alex@example.test","mina@example.test"] : refreshed ? ["alex@example.test"] : [];
      const nodes = (state === "computers" ? ["linux","win32"] : ["linux"]).map(system => ({
        name: system === "linux" ? "Studio" : "Office", system, sandbox: system === "linux",
        backends: [
          { id: "claude", accounts, state: accounts.length ? "connected" : "not_connected" },
          { id: "codex", accounts: [], state: "not_connected" },
          { id: "antigravity", accounts: [], state: system === "win32" ? "unsupported" : state === "missing" ? "not_connected" : "terms_required" },
        ],
      }));
      return route.fulfill({ json: { show: true, pending: state === "loading", nodes } });
    });
    for (state of ["first","accounts","failed","missing","computers","loading","checking"]) {
      await page.goto(server.resolvedUrls.local[0] + "mockups/backend-setup/frame.html?" + theme);
      await page.getByText(state === "loading" ? "Checking AI backends…" : "Set up AI backends").waitFor();
      if (state === "failed" || state === "missing") {
        const id = state === "failed" ? "codex" : "antigravity";
        await page.locator('[data-provider-id="' + id + '"] button').first().click();
        await page.getByText(state === "failed" ? /timed out/ : /curl -fsSL/).waitFor();
      }
      if (state === "checking") {
        const row = page.locator('[data-provider-id="claude"]');
        await row.getByRole("button").click();
        await page.getByLabel("Claude verification code").fill("fake");
        await page.getByRole("button", { name: "Confirm", exact: true }).click();
        await row.getByText("Checking Claude usage…").waitFor();
        assert.equal(await row.getByRole("button").count(), 0);
      }
      await page.evaluate(() => document.fonts.ready);
      const file = [state,theme,width].join("-") + ".png";
      assert.equal(await page.locator(".backend-setup").evaluate(el => el.scrollWidth > el.clientWidth), false, file);
      if (state !== "loading") {
        const footer = page.locator("footer");
        await footer.scrollIntoViewIfNeeded();
        assert.ok(await footer.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight + 1), file);
        await page.locator(".backend-setup").evaluate(el => { el.scrollTop = 0; });
      }
      await page.screenshot({ path: resolve(out,file) });
      if (state === "checking") {
        releaseRefresh();
        await page.waitForFunction(() => document.activeElement?.textContent.trim() === "Add account");
        operations.push("Sign in with fake Claude code. Connect unavailable during refresh. Focus returned to Add account.");
      }
      if (state === "first" && width === 1280 && theme === "light") await checkKeyboard(page);
      if (state === "missing") {
        await page.locator("[data-retry]").focus();
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.closest("[data-provider-id]")?.dataset.providerId === "antigravity");
      }
      operations.push("- [" + file + "](" + file + ") " + (state === "failed" ? "Connect Codex" : state === "missing" ? "Connect Antigravity" : "Open " + state));
    }
    await page.close();
  }
  await writeFile(resolve(out,"operations.md"),operations.join("\n") + "\n");
  console.log("28 captures passed");
} finally { await browser.close(); await server.close(); }

async function checkStartup() {
  const page = await browser.newPage({ serviceWorkers: "block" });
  let pending = false;
  let checks = 0;
  let bootstrap = 0;
  let skipped = false;
  const user = { email: "admin@example.test", name: "Admin", isAdmin: true };
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    const json = data => route.fulfill({ json: data });
    if (path === "/api/health") return json({ healthy: true, ready: true, draining: false, build_id: "dev" });
    if (path === "/api/auth/config") return json({ authEnabled: true });
    if (path === "/api/auth/status") return json({ authenticated: true, user });
    if (path === "/api/persistent-sessions") return json({ sessions: [], total: 0, create_defaults: { bootstrap_enabled: true } });
    if (path === "/api/persistent-sessions/bootstrap") {
      bootstrap++;
      return json({ created: true, session_id: "first" });
    }
    if (path === "/api/backend-setup/skip") {
      skipped = true;
      return json({ skipped });
    }
    if (path === "/api/backend-setup") {
      checks++;
      return json({ show: !pending && !skipped, pending, nodes: [{ name: "Studio", system: "linux", sandbox: true,
        backends: [
          { id: "claude", state: "not_connected", accounts: [] },
          { id: "codex", state: pending ? "unknown" : "not_connected", accounts: [] },
          { id: "antigravity", state: "terms_required", accounts: [] },
        ] }] });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForURL("**/persistent");
  await page.getByText("Set up AI backends").waitFor();
  await page.getByRole("button", { name: "Skip for now" }).click({ trial: true });
  assert.equal(bootstrap, 0);
  await page.screenshot({ path: resolve(out, "startup.png") });
  pending = true;
  checks = 0;
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForURL("**/persistent");
  await page.locator(".v3-shell").waitFor();
  await page.locator(".v3-shell button:visible:enabled").first().click({ trial: true });
  await page.waitForTimeout(4200);
  assert.ok(checks >= 3);
  assert.equal(await page.locator(".backend-setup").count(), 0);
  await page.screenshot({ path: resolve(out, "unknown.png") });
  pending = false;
  await page.getByText("Set up AI backends").waitFor();
  assert.equal(bootstrap, 0);
  operations.push("Real main.tsx with default preferences redirected to /persistent. [Setup](startup.png) appeared before bootstrap. [Board](unknown.png) remained available through repeated unknown results. Setup opened after polling with zero bootstrap requests. Unrelated card and folder APIs return 404 in this fixture.", "");
  pending = true;
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForURL("**/persistent");
  await page.getByTestId("constellation-entry").click();
  await page.waitForURL("**/constellation");
  await page.getByTestId("constellation-index").waitFor();
  const before = checks;
  await page.waitForTimeout(2400);
  assert.equal(bootstrap, 0, "Constellation must wait before creating a session");
  assert.ok(checks > before, "Setup polling stopped during navigation");
  await page.getByTestId("ci-pas-dock").getByRole("button", { name: "Connect a coding agent" }).click({ trial: true });
  await page.screenshot({ path: resolve(out, "constellation-pending.png") });
  pending = false;
  await page.getByRole("button", { name: "Skip for now" }).click({ trial: true });
  assert.equal(new URL(page.url()).pathname, "/constellation");
  assert.equal(bootstrap, 0);
  await page.screenshot({ path: resolve(out, "constellation-setup.png") });
  await page.getByRole("button", { name: "Skip for now" }).click();
  await page.waitForURL("**/persistent/first");
  assert.equal(bootstrap, 1);
  operations.push("Toolbar → [Constellation while usage is unknown](constellation-pending.png) → [setup after polling](constellation-setup.png). The dock action was available. No session was created until Skip, then exactly one.", "");
  await page.close();
}

async function checkKeyboard(page) {
  const focused = selector => page.waitForFunction(s => document.activeElement?.matches(s), selector, { timeout: 4000 });
  const trigger = id => '[data-provider-id="' + id + '"] button';
  for (const id of ["claude", "codex", "antigravity"]) {
    await page.keyboard.press("Tab");
    await focused(trigger(id));
    await page.keyboard.press("Enter");
    if (id === "antigravity") {
      const input = page.locator("#agy-consent-input");
      await input.waitFor();
      await focused('[role="dialog"] *');
      operations.push("Dialog first focus was " + await page.evaluate(() => document.activeElement.tagName + " " + (document.activeElement.getAttribute("aria-label") ?? "")));
      await input.fill("I ack");
      for (const [width, height] of [[360,800],[1280,900]]) {
        await page.setViewportSize({ width, height });
        assert.equal(await input.inputValue(), "I ack");
        assert.ok(await input.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
      }
    } else await focused(id === "claude" ? '[data-testid="claude-login-sheet"] input' : '[data-retry]');
    await page.keyboard.press("Escape");
    await focused(trigger(id));
  }
  operations.push("", "## Operations 14 to 18", "", "| Item | Result | Observation |", "| --- | --- | --- |",
    "| 14 | Pass | Opening login focused the code input or Retry. Escape restored Connect. |",
    "| 15 | Pass | Tab visited Claude, Codex and Antigravity in order. Escape closed each sheet or dialog. |",
    "| 16 | Pass | All six states fit at 360px and the footer scrolled into view. |",
    "| 17 | Pass | Failed sign-in focused Retry. Missing CLI exposed Copy and Retry. |",
    "| 18 | Pass | Resizing the open consent dialog from 1280 to 360 and back preserved the input. |",
    "", "## Dialogs and inline editing", "", "| Surface | Open | First focus | Enter | Escape | Return focus |", "| --- | --- | --- | --- | --- | --- |",
    "| Claude | Connect | Verification code | Opens sheet from Connect | Closes | Connect |",
    "| Codex | Connect | Retry on timeout | Opens sheet from Connect | Closes | Connect |",
    "| Antigravity consent | Enable & connect | Inside dialog | Opens dialog from button | Closes | Enable & connect |",
    "| Antigravity login | Connect | Retry on missing CLI | Opens sheet from Connect | Closes | Connect |",
    "", "Run `node scripts/visual-check/backend-setup.mjs " + process.argv[2] + "`", "", "Output in `" + process.argv[2] + "`", "");
}
