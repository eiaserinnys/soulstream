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
const server = await createServer({ root, server: { host: "127.0.0.1", port: 5297 } });
await server.listen();
const browser = await chromium.launch();
const log = ["# AI account setup", "", "Captured with fixture accounts and intercepted requests. Each link shows one viewport.", ""];
try {
  if (process.argv.includes("--nodes")) {
    for (const [width, theme] of [[1280, "dark"], [360, "light"]]) {
      await checkSettings("/", "viewer", width, theme, "nodes");
      await checkSettings("/", "claude", width, theme, "nodes");
    }
  } else {
    await checkConnections();
  }
  await writeFile(resolve(out, "operations.md"), log.join("\n") + "\n");
  console.log(log.filter(line => line.includes(".png")).length, "captures passed");
} finally {
  await browser.close();
  await server.close();
}

async function checkConnections() {
  await checkSettings("/", "claude", 1280, "dark");
  await checkSettings("/persistent", "antigravity", 360, "light");
  await checkSettings("/", "codex", 360, "dark");
  for (const theme of ["light", "dark"]) for (const width of [1280, 360]) {
    for (const scene of ["startup-admin", "startup-codex", "connections-admin", "connections-claude"]) {
      const page = await browser.newPage({ viewport: { width, height: width === 360 ? 800 : 900 }, colorScheme: theme });
      page.setDefaultTimeout(10000);
      page.on("pageerror", error => console.error(error));
      const admin = scene.endsWith("admin");
      let ready;
      const release = new Promise(resolve => { ready = resolve; });
      let revoked = false, refreshes = 0;
      const accounts = ["alex", "mina", "sam"].map((id, i) => ({
        id, email: id + "@example.test", enabled: true, priority: i + 1, auth_state: "ok",
        usage: { five_hour: null, seven_day: null }, active_sessions: 0, plan: "Max",
        ...admin ? {} : { can_manage: !revoked, can_use: i !== 0 },
      }));
      const provider = { status: "not_configured", quotas: [], login_supported: true };
      await page.route("**/api/**", async route => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        const send = json => route.fulfill({ json });
        if (path.endsWith("/auth/config")) return send({ authEnabled: true });
        if (path.endsWith("/auth/status")) {
          if (revoked) refreshes++;
          return send({ authenticated: true, user: { email: "manager@example.test", isAdmin: admin,
            canManageAccounts: !revoked, manageableBackends: revoked ? [] : ["claude"] } });
        }
        if (path.endsWith("/claude-auth/logins")) return send({ login_id: "mock", state: "url_ready", auth_url: "https://example.test/" });
        if (path.endsWith("/backend-setup")) await release;
        if (path.endsWith("/backend-setup")) return send({ show: true, nodes: [{ name: "Studio", system: "linux", sandbox: true,
          backends: (admin ? ["claude","codex","antigravity"] : ["codex"]).map(id => ({ id, accounts: [], state: "not_connected" })) }] });
        if (path.endsWith("/account-roles")) return send({ claude: ["Default users"], accounts: accounts.map(({ id }, i) => ({
          backend: "claude", key: id, allowed: i === 2 ? [] : ["Research","Default users"], denied: i ? [] : ["Engineering"], allowedByBackend: ["Default users"],
        })) });
        if (path.endsWith("/usage/summary")) return send({ generatedAt: new Date().toISOString(), nodes: [{ nodeId: "Studio",
          providers: { claude: { ...provider, status: "auto", accounts }, codex: provider, antigravity: provider, opencode_go: null } }] });
        if (path.endsWith("/antigravity-backend")) return send({ value: { enabled: true }, version: 1 });
        if (path.endsWith("/central/settings")) return send({ effective: [], default_receive: false });
        if (path.endsWith("/claude-auth/accounts")) return send({ mode: "pool", accounts, pool: null, scoped_pools: {} });
        if (req.method() === "PATCH") {
          revoked = true;
          return route.fulfill({ status: 403, json: { code: "BACKEND_SETUP_DENIED" } });
        }
        return send({});
      });
      async function capture(name, action) {
        const file = name + "-" + page.viewportSize().width + "-" + theme + ".png";
        await page.evaluate(() => document.fonts.ready);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.screenshot({ path: resolve(out, file), animations: "disabled" });
        log.push("- [" + file + "](" + file + ") " + action);
      }
      await page.goto(server.resolvedUrls.local[0] + "mockups/backend-setup/frame.html?" + theme + "&" + scene);
      if (scene.startsWith("startup")) {
        if (admin && width === 360 && theme === "light") {
          await page.getByText("Checking AI backends…").waitFor();
          await capture("loading", "Delay the first read. Check the loading frame.");
        }
        ready();
        await page.getByText("Skip for now").waitFor();
        assert.equal(await page.getByText(/New members assigned/).count(), admin ? 1 : 0);
        assert.equal(await page.locator("[data-provider-id]").count(), admin ? 3 : 1);
        await capture(scene, admin ? "Admin sees the Default users guidance." : "Only Codex appears, without Admin guidance.");
      } else {
        ready();
        await page.getByTestId("claude-pool-row-header").click();
        const first = page.locator('[data-account-id="alex"]');
        await first.getByText(/Denied for Engineering/).waitFor();
        assert.equal(await first.getByText("You can't use this account").count(), admin ? 0 : 1);
        assert.equal(await page.locator("[data-account-id]").count(), 3);
        await first.scrollIntoViewIfNeeded();
        await capture(scene, "Expand Claude and inspect role names and controls.");
        if (admin && width === 1280 && theme === "light") {
          const opener = page.getByTestId("claude-pool-row-header").getByRole("button", { name: "Add", exact: true });
          await opener.click();
          const sheet = page.getByTestId("claude-login-sheet");
          const input = sheet.locator("input");
          await input.waitFor();
          assert(await input.evaluate(el => el === document.activeElement));
          await input.fill("sample");
          await page.setViewportSize({ width: 360, height: 800 });
          assert.equal(await input.inputValue(), "sample");
          await sheet.getByText(/Default users will be able/).waitFor();
          await sheet.scrollIntoViewIfNeeded();
          await capture("sheet-resized", "Adding Claude focuses the code field. Narrow to 360px with text intact.");
          await page.keyboard.press("Tab");
          assert(await sheet.evaluate(el => el.contains(document.activeElement)));
          await page.keyboard.press("Escape");
          await sheet.waitFor({ state: "detached" });
          assert(await opener.evaluate(el => el === document.activeElement));
          log.push("- Tab stayed in the sheet. Escape returned focus to Add.");
        }
        if (!admin) {
          await first.getByRole("switch").click();
          const error = first.locator("..").getByText(/Your setup permission was removed/);
          await error.waitFor();
          await first.getByRole("switch").waitFor({ state: "detached" });
          assert.equal(refreshes, 1);
          await error.scrollIntoViewIfNeeded();
          assert(await error.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
          await capture("revoked", "Refuse the switch change. The message stays visible and access refreshes once.");
        }
      }
      await page.close();
    }
  }
}

async function checkSettings(path, backend, width, theme, tab = "connections") {
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme, reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(15000);
  const email = "manager@example.test";
  await page.addInitScript(({ email, theme }) => {
    localStorage.setItem("soul-language", "en");
    localStorage.setItem("soul-dashboard-theme", theme);
    localStorage.setItem("soulstream-pas-device:" + email, JSON.stringify({ startScreen: "board" }));
  }, { email, theme });
  const node = { nodeId: "Studio", status: "connected", capabilities: {}, sessionCount: 0 };
  const account = { id: "alex", email: "alex@example.test", enabled: true, priority: 1, auth_state: "ok",
    usage: { five_hour: null, seven_day: null }, active_sessions: 0, can_use: true, can_manage: backend === "claude" };
  let revoked = false;
  const manages = backend !== "viewer";
  const changed = [];
  await page.route("**/api/**", route => {
    const req = route.request();
    const url = new URL(req.url()).pathname;
    const send = json => route.fulfill({ json });
    const stream = (event, data) => route.fulfill({ contentType: "text/event-stream", body: "event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n" });
    if (url.endsWith("/auth/config")) return send({ authEnabled: true });
    if (url.endsWith("/auth/status")) return send({ authenticated: true, user: {
      email, name: manages ? "Manager" : "Viewer", isAdmin: false, canManageAccounts: manages && !revoked, manageableBackends: manages && !revoked ? [backend] : [],
    } });
    if (url === "/api/health") return send({ healthy: true, ready: true, draining: false, build_id: "dev" });
    if (url === "/api/status") return send({ status: "ok" });
    if (url === "/api/backend-setup") return send({ show: false, pending: false, nodes: [] });
    if (url === "/api/nodes/stream") return stream("snapshot", [node]);
    if (url === "/api/nodes") return send({ nodes: [node] });
    if (url === "/api/sessions/stream") return stream("session_list", { type: "session_list", sessions: [], total: 0 });
    if (url === "/api/sessions") return send({ sessions: [], total: 0 });
    if (url === "/api/persistent-sessions") return send({ sessions: [], total: 0, create_defaults: {
      node_id: "Studio", settings: {}, bootstrap_enabled: true, unavailable_reason: "no model",
    } });
    if (url.endsWith("/account-roles")) return send({ accounts: [] });
    if (url.endsWith("/usage/summary")) return send({ generatedAt: new Date().toISOString(), nodes: [{ nodeId: "Studio",
      providers: { claude: { status: "auto", quotas: [], accounts: [account] }, codex: backend === "codex" ? { status: "not_configured", quotas: [], login_supported: true, can_manage: !revoked } : null, antigravity: null, opencode_go: null } }] });
    if (url.endsWith("/central/settings")) return send({ effective: [], default_receive: false });
    if (url.endsWith("/claude-auth/accounts") || url.endsWith("/central/accounts"))
      return send({ mode: "pool", accounts: [account], pool: null, scoped_pools: {} });
    if (tab === "nodes" && req.method() === "PATCH" && url.endsWith("/accounts/alex")) {
      changed.push(url);
      return send({ mode: "pool", accounts: [{ ...account, enabled: false }], pool: null, scoped_pools: {} });
    }
    if (url.endsWith("/agent-logins/codex")) return send({ login_id: "test", provider: "codex", state: "requested" });
    if ((req.method() === "GET" && url.endsWith("/agent-logins/test")) ||
        (req.method() === "PATCH" && url.endsWith("/accounts/alex")) ||
        (req.method() === "PUT" && url.endsWith("/antigravity-backend"))) {
      revoked = true;
      return route.fulfill({ status: 403, json: { code: "BACKEND_SETUP_DENIED" } });
    }
    if (url.endsWith("/antigravity-backend")) return send({ value: { enabled: true }, version: 1 });
    return send({});
  });
  await page.goto(new URL(path, server.resolvedUrls.local[0]).href, { waitUntil: "domcontentloaded" });
  await page.getByTestId("config-button").first().click();
  const dialog = page.locator(".config-dialog");
  await dialog.locator(".config-layout").waitFor();
  const back = dialog.locator(".config-back");
  if (await back.isVisible()) await back.click();
  const nav = dialog.getByTestId("config-category-nav");
  if (tab === "nodes") {
    await nav.getByRole("button", { name: "Nodes", exact: true }).click();
    const nodeCard = dialog.getByTestId("node-card");
    await nodeCard.getByText("Studio", { exact: true }).click();
    const central = dialog.getByTestId("claude-central-pool-card");
    const row = card => card.locator('[data-account-id="alex"]');
    if (manages) {
      await dialog.getByTestId("claude-central-pool-header").click();
      for (const card of [central, nodeCard]) {
        await card.getByTestId("claude-pool-row-header").click();
        await row(card).getByRole("switch").waitFor();
      }
    } else {
      await row(nodeCard).waitFor();
      assert.equal(await row(nodeCard).getByRole("button").count(), 0);
      assert.equal(await nodeCard.getByTestId("claude-central-receive-switch").count(), 0);
      assert.equal(await central.count(), 0);
    }
    const file = "nodes-" + backend + "-" + width + "-" + theme + ".png";
    await page.screenshot({ path: resolve(out, file), animations: "disabled" });
    if (manages) {
      for (const card of [central, nodeCard]) {
        await row(card).getByRole("switch").focus();
        await Promise.all([
          page.waitForResponse(response => response.request().method() === "PATCH" && response.ok()),
          page.keyboard.press("Space"),
        ]);
      }
      assert.deepEqual(changed, ["/api/claude-auth/central/accounts/alex", "/api/nodes/Studio/claude-auth/accounts/alex"]);
    }
    log.push("- [" + file + "](" + file + ") " + (manages
      ? "Space on each account switch sent a PATCH to its own account endpoint."
      : "The node account remains visible without controls. The central pool card is hidden."));
    await page.close();
    return;
  }
  await nav.getByRole("button", { name: /AI connections/ }).click();
  if (backend === "claude") await dialog.getByTestId("claude-pool-row-header").click();
  const control = backend === "claude" ? dialog.locator('[data-account-id="alex"]').getByRole("switch")
    : dialog.getByTestId(backend === "codex" ? "agent-login-button-codex" : "antigravity-backend-switch");
  if (backend !== "codex") await control.focus();
  const original = await dialog.elementHandle();
  const refreshed = page.waitForResponse(response => revoked && response.url().endsWith("/auth/status"));
  if (backend === "codex") await control.click();
  else await page.keyboard.press("Space");
  await refreshed;
  await control.waitFor({ state: "detached" });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert(await original.evaluate(el => el.isConnected), path + " Settings unmounted after the last setup grant was removed");
  const alert = dialog.getByText(/Your setup permission was removed/);
  await alert.waitFor();
  if (backend === "codex") {
    assert(await dialog.getByTestId("agent-login-sheet").isVisible(), "Codex sheet closed after poll refusal");
  } else {
    assert(await alert.evaluate(el => el === document.activeElement), backend + " refusal must receive focus");
  }
  const file = "app-" + backend + "-" + width + "-" + theme + ".png";
  await page.screenshot({ path: resolve(out, file), animations: "disabled" });
  log.push("- [" + file + "](" + file + ") Real App on " + path + ". The original Settings dialog stayed mounted after the last setup grant disappeared. " +
    (backend === "codex" ? "The refused poll left the Codex sheet and its error visible."
      : "Space on the " + backend + " switch returned 403 and the inline refusal received keyboard focus."));
  await page.close();
}
