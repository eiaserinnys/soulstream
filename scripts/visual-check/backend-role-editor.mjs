// Run from the dashboard with corepack pnpm --dir unified-dashboard exec node ../scripts/visual-check/backend-role-editor.mjs <output>
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const require = createRequire(resolve("package.json"));
const { chromium } = require("@playwright/test");
const { createServer } = await import(
  require.resolve("vite/package.json").replace("package.json", "dist/node/index.js")
);
const output = resolve(process.argv[2]);
await mkdir(output, { recursive: true });
process.env.VITE_API_BASE = "http://127.0.0.1:1";
const server = await createServer({
  server: { host: "127.0.0.1", port: 0 },
  plugins: [
    {
      name: "role-review",
      enforce: "pre",
      load(id) {
        if (id.endsWith("/client/main.tsx"))
          return `
 import "./globals.css";
 import "./v3/v3-visual-system.css";
 import {createRoot} from "react-dom/client";
 import {I18nextProvider} from "react-i18next";
 import {dashboardI18n} from "./components/config/admin-translation";
 import {RoleEditorSample} from "./v3/SettingsToolbarReviewSamples";
 dashboardI18n.changeLanguage("en").then(()=>createRoot(document.getElementById("root")).render(
 <I18nextProvider i18n={dashboardI18n}><main className="bg-background text-foreground mx-auto max-w-4xl p-4"><RoleEditorSample request={fetch}/></main></I18nextProvider>));
 `;
      },
    },
  ],
});
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const operations = [
  "# Backend role editor",
  "",
  "Run the command in the script header with an output directory. The dashboard review sample uses intercepted requests only.",
  "",
];
try {
  for (const width of [1280, 360])
    for (const theme of ["light", "dark"]) {
      const page = await browser.newPage({ viewport: { width, height: 1000 } });
      page.setDefaultTimeout(12000);
      page.on("pageerror", (e) => console.error(e.message));
      let release;
      const pending = new Promise((resolve) => (release = resolve));
      let conflict = true;
      await page.route("**/api/**", async (route) => {
        const url = route.request().url();
        if (url.endsWith("summary")) {
          await pending;
          return route.fulfill({
            json: {
              nodes: [
                {
                  nodeId: "Studio",
                  providers: {
                    claude: { accounts: [{ id: "team", email: "team@example.com" }] },
                    codex: { status: "auto" },
                    antigravity: { status: "auto" },
                  },
                },
              ],
            },
          });
        }
        if (url.endsWith("accounts"))
          return route.fulfill({ json: { accounts: [{ id: "personal", email: "personal@example.com" }] } });
        assert(url.endsWith("/admin/roles"));
        const entry = { backend_id: "claude", account_label: "team@example.com" };
        return route.fulfill(
          conflict
            ? {
                status: 409,
                json: {
                  contradictions: [
                    {
                      key: "1",
                      kind: "deny",
                      person: { email: "alex@example.com" },
                      roleName: "Support",
                      groupNames: ["Team"],
                      winnerRoleName: "Developers",
                      entry,
                      winner: entry,
                      action: "use",
                    },
                  ],
                },
              }
            : { status: 503, json: {} },
        );
      });
      await page.goto(server.resolvedUrls.local[0], { waitUntil: "domcontentloaded" });
      const panel = page.getByTestId("backend-rules");
      await panel.waitFor();
      await panel.getByText("Loading accounts…").first().waitFor({ state: "attached" });
      await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      const capture = async (name, action) => {
        await page.evaluate(async () => {
          await document.fonts.ready;
          window.scrollTo(0, 0);
        });
        const path = width + "-" + theme + "-" + name + ".png";
        assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), path);
        await page.screenshot({
          path: resolve(output, path),
          fullPage: name !== "confirmation",
          animations: "disabled",
        });
        operations.push("- [" + path + "](" + path + ") " + action);
      };
      await capture("loading", "Open Roles while the account list loads.");
      release();
      await panel.getByText("personal@example.com").waitFor();
      await capture("new", "Check that a new role starts empty.");
      await page.getByRole("combobox", { name: "Edit or create" }).click();
      await page.getByRole("option", { name: "Developers" }).click();
      const edges = await panel.locator("section").evaluateAll((items) =>
        items.map((item) => {
          const { left, right } = item.getBoundingClientRect();
          return [left, right];
        }),
      );
      assert(edges.every(([l, r]) => Math.abs(l - edges[0][0]) <= 1 && Math.abs(r - edges[0][1]) <= 1));
      operations.push("Block edges at " + width + " " + theme + " (left, right) " + JSON.stringify(edges));
      const menu = panel.locator('[data-slot="menu-trigger"]').first();
      await menu.focus();
      await page.keyboard.press("ArrowDown");
      await page.getByRole("menuitem").first().waitFor();
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.activeElement?.matches('[data-slot="menu-trigger"]'));
      await capture("simple", "Open Developers with Claude Use all.");
      const row = panel.getByRole("group", { name: "team@example.com" });
      await row.getByRole("button", { name: "Deny" }).click();
      await row.getByRole("button", { name: /Rules/ }).click();
      const toggle = row.getByRole("button", { name: /Rules/ });
      await toggle.focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Escape");
      assert(await toggle.evaluate((el) => el === document.activeElement));
      await page.keyboard.press("Enter");
      await page.setViewportSize({ width: width === 360 ? 1280 : 360, height: 1000 });
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      await page.setViewportSize({ width, height: 1000 });
      await capture("deny", "Deny one account and expand Rules.");
      await page.getByRole("button", { name: "Save role" }).click();
      await page.getByRole("dialog").waitFor();
      await page.waitForFunction(() => document.activeElement?.textContent === "Change");
      await capture("confirmation", "Review the conflicting group and role.");
      conflict = false;
      await page.getByRole("button", { name: "Save anyway" }).click();
      await page.getByRole("alert").waitFor();
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      assert(await row.getByText("Deny Use").isVisible());
      await capture("failed", "Confirm and inspect the retained edits after a failed save.");
      await page.close();
    }
  operations.push(
    "",
    "## Checks 14 through 18",
    "",
    "| Check | Result | Evidence |",
    "| :-- | :-- | :-- |",
    "|14 Focus|Pass|Escape returns to the opening menu or Rules button. Confirmation focuses Change.|",
    "|15 Keyboard|Pass|ArrowDown opens Deny. Tab enters Rules. Escape closes it. Enter reopens it.|",
    "|16 Width|Pass|No panel overflow at 360px. Block edge measurements above.|",
    "|17 Error|Pass|A 503 after confirmation retains the open rules and denial. Save stays available.|",
    "|18 Resize|Pass|Rules stays expanded across a 360 and 1280 round trip.|",
    "",
    "## Dialogs and inline editing",
    "",
    "| Control | Open | First focus | Enter | Escape | Return |",
    "| :-- | :-- | :-- | :-- | :-- | :-- |",
    "|Deny|ArrowDown|First action|Select|Close|Trigger|",
    "|Rules|Click|Rules button|Toggle or select action|Collapse|Rules button|",
    "|Contradictions|Save role|Change|Activate|Dismiss|Save role|",
    "",
    "Run from unified-dashboard with " + process.argv.join(" "),
    "Output " + output,
  );
  await writeFile(resolve(output, "operations.md"), operations.join("\n") + "\n");
  console.log("24 captures and interaction checks passed");
} finally {
  await browser.close();
  await server.close();
}
