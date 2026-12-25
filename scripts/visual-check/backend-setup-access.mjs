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
  await writeFile(resolve(out, "operations.md"), log.join("\n") + "\n");
  console.log(log.filter(line => line.includes(".png")).length, "captures passed");
} finally {
  await browser.close();
  await server.close();
}
