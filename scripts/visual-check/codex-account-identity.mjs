// Run from the dashboard with corepack pnpm --dir unified-dashboard exec node ../scripts/visual-check/codex-account-identity.mjs <output>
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
 import {RolesAndGroups} from "./components/RolesAndGroups";
 import {AccessExplainTab} from "./components/AccessExplainTab";
 const state=location.search.slice(1);
 const catalog={roles:[{id:"sample",name:"Developers",entries:[],backendEntries:[{kind:"backend_account",backendId:"codex",accountKey:"node:Studio",level:"use",effect:"allow",identityState:state}]}],groups:[],assignments:[]};
 dashboardI18n.changeLanguage("en").then(()=>createRoot(document.getElementById("root")).render(
 <I18nextProvider i18n={dashboardI18n}><main className="bg-background text-foreground mx-auto max-w-4xl p-4">{state==="explain"?<AccessExplainTab request={fetch}/>:<RolesAndGroups request={fetch} folders={[]} users={[]} catalog={catalog} reload={async()=>{}}/>}</main></I18nextProvider>));
 `;
      },
    },
  ],
});
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const operations = [
  "# Codex account permissions",
  "",
  "Open Developers in Roles or inspect Codex Use for the sample member in Access explanation. All requests use local fixtures.",
  "",
];
try {
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    page.setDefaultTimeout(15000);
    await page.route("**/api/**", (route) => {
      const url = route.request().url();
      const json = url.includes("summary")
        ? {
            nodes: [
              {
                nodeId: "Studio",
                providers: { codex: { status: "auto" }, claude: { accounts: [] }, antigravity: null },
              },
            ],
          }
        : url.includes("accounts")
          ? { accounts: [] }
          : url.includes("subjects")
            ? { agentProfiles: [], sessions: [], savedAccounts: [] }
            : url.includes("explain?")
              ? {
                  allowed: false,
                  scope: { kind: "accounts", accountIds: [] },
                  roles: [],
                  staleCodex: { state: "different", node: "Studio" },
                }
              : { users: [{ id: "u", email: "member@example.test" }], folders: [] };
      return route.fulfill({ json });
    });
    for (const state of ["different", "unknown", "current", "explain"]) {
      await page.goto(server.resolvedUrls.local[0] + "?" + state);
      await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      if (state === "explain") {
        await page.locator("select").nth(0).selectOption("u");
        await page.locator("select").nth(5).selectOption("codex");
        await page.getByText("Stale Codex account grant (different login on Studio)").waitFor();
      } else {
        await page.getByRole("combobox", { name: "Edit or create" }).click();
        await page.getByRole("option", { name: "Developers" }).click();
        const row = page.locator('[data-rule-row="codex:node:studio"]');
        await row.waitFor();
        await page.getByText(/If this computer uses an API key/).waitFor();
        if (state === "different") await row.getByText("Update to current").waitFor();
        if (state === "unknown") await row.getByText(/can't be read/).waitFor();
        if (state === "current") assert.equal(await row.getByText(/Inactive/).count(), 0);
      }
      for (const width of [1280, 360]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.evaluate(async () => {
          await document.fonts.ready;
          window.scrollTo(0, 0);
        });
        const path = width + "-" + theme + "-" + state + ".png";
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), path);
        await page.screenshot({ path: resolve(output, path), fullPage: true, animations: "disabled" });
        operations.push("- [" + path + "](" + path + ")");
      }
    }
    await page.close();
  }
  await writeFile(resolve(output, "operations.md"), operations.join("\n") + "\n");
  console.log("16 captures passed");
} finally {
  await browser.close();
  await server.close();
}
