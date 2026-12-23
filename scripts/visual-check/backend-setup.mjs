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
  for (const theme of ["light","dark"]) for (const width of [1280,360]) {
    const page = await browser.newPage({ viewport: { width, height: width === 360 ? 800 : 900 }, colorScheme: theme });
    let state;
    await page.route("**/api/**", route => {
      const url = route.request().url();
      if (url.endsWith("/codex")) return route.fulfill({ json: { state: "failed", provider: "codex", error: { code: "timeout" } } });
      if (url.endsWith("/antigravity")) return route.fulfill({ status: 409, json: { code: "cli_not_installed" } });
      const accounts = state === "accounts" ? ["alex@example.test","mina@example.test"] : [];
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
    for (state of ["first","accounts","failed","missing","computers","loading"]) {
      await page.goto(server.resolvedUrls.local[0] + "mockups/backend-setup/frame.html?" + theme);
      await page.getByText(state === "loading" ? "Checking AI backends…" : "Set up AI backends").waitFor();
      if (state === "failed" || state === "missing") {
        const id = state === "failed" ? "codex" : "antigravity";
        await page.locator('[data-provider-id="' + id + '"] button').first().click();
        await page.getByText(state === "failed" ? /timed out/ : /curl -fsSL/).waitFor();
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
      operations.push("- [" + file + "](" + file + ") " + (state === "failed" ? "Connect Codex" : state === "missing" ? "Connect Antigravity" : "Open " + state));
    }
    await page.close();
  }
  await writeFile(resolve(out,"operations.md"),operations.join("\n") + "\n");
  console.log("24 captures passed");
} finally { await browser.close(); await server.close(); }
