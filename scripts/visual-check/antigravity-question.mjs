// Run from the repository root with node scripts/visual-check/antigravity-question.mjs <output directory>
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
const server = await createServer({ root, server: { host: "127.0.0.1", port: 5347 } });
await server.listen();
const browser = await chromium.launch();
const operations = ["# Antigravity account question", ""];
try {
  for (const theme of ["light", "dark"])
    for (const width of [1280, 360]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
      page.setDefaultTimeout(5000);
      const question = { roles: ["Engineering", "Research"], retained: ["Default users"] };
      let late = false;
      await page.route("**/api/**", (route) => {
        const url = route.request().url();
        if (url.endsWith("/code")) {
          late = false;
          return route.fulfill({
            status: 409,
            json: { code: "account_choice_required", account_question: question },
          });
        }
        if (url.includes("agent-logins"))
          return route.fulfill({
            json: {
              provider: "antigravity",
              login_id: "fake",
              state: "url_ready",
              expects_code: true,
              auth_url: "https://example.test",
              account_question: late ? undefined : question,
            },
          });
        return route.fulfill({
          json: {
            show: true,
            pending: false,
            nodes: [
              {
                name: "Studio",
                system: "linux",
                sandbox: true,
                backends: [{ id: "antigravity", accounts: [], state: "not_connected" }],
              },
            ],
          },
        });
      });
      const input = page.locator("input:not([type=radio])").first(),
        radios = page.getByRole("radio");
      async function open() {
        await page.goto(server.resolvedUrls.local[0] + "mockups/backend-setup/frame.html?" + theme);
        await page.locator('[data-provider-id="antigravity"] button').first().click();
        await input.waitFor();
        await page.waitForFunction(() => document.activeElement?.tagName === "INPUT");
        await input.fill("sample-code-1234");
      }
      async function capture(state) {
        await radios.last().waitFor();
        assert.equal(await input.inputValue(), "sample-code-1234");
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const file = theme + "-" + width + "-" + state + ".png";
        await page.screenshot({ path: resolve(out, file) });
        operations.push("[" + file + "](" + file + ")");
      }
      await open();
      await capture("question");
      await input.press("Tab");
      assert(await radios.first().evaluate((el) => el === document.activeElement));
      await page.keyboard.press("ArrowDown");
      assert(await radios.last().isChecked());
      await capture("different");
      await page.setViewportSize({ width: width === 360 ? 1280 : 360, height: 900 });
      assert.equal(await input.inputValue(), "sample-code-1234");
      assert(await radios.last().isChecked());
      await page.setViewportSize({ width, height: 900 });
      late = true;
      await open();
      await input.press("Enter");
      await capture("409");
      assert.equal(await page.locator("input:checked").count(), 0);
      await input.press("Escape");
      await input.waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.tagName === "BUTTON");
      operations.push(
        "Code received focus on open. Escape closed the sheet. Focus after closing: " +
          (await page.evaluate(() => document.activeElement?.tagName)),
      );
      operations.push(
        theme +
          " " +
          width +
          "px. Tab moved from code to Same. ArrowDown selected Different. Resizing retained both fields. HTTP 409 preserved the code with both choices clear.",
      );
      await page.close();
    }
  await writeFile(resolve(out, "operations.md"), operations.join("\n\n"));
} finally {
  await browser.close();
  await server.close();
}
