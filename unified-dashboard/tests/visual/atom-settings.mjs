import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const [base, output] = process.argv.slice(2);
if (!base || !output) throw new Error("Usage: node tests/visual/atom-settings.mjs <dashboard-url> <output-directory>");
await mkdir(output, { recursive: true });
const branch = { id: "branch", label: "Engineering / Handbook", ancestorIds: ["engineering"] };
const catalog = {
  version: 2, enabled: true,
  folders: [{ id: "folder", name: "Engineering" }, { id: "other-folder", name: "Operations" }],
  mappings: [{ folderId: "folder", branchId: branch.id, branchTitle: branch.label }],
};
const states = {
  disconnected: { enabled: true, state: "disconnected", version: null },
  connected: { ...catalog, state: "connected", issuer: "none" },
  unavailable: { ...catalog, state: "unavailable" },

};
const status = {
  disconnected: "Disconnected", connected: "Atom is responding.", unavailable: "Atom isn’t responding to the saved key.",
};

const browser = await chromium.launch({ executablePath: process.env.ATOM_VISUAL_CHROMIUM });
const results = [];
try {
  for (const width of [1440, 390]) {
    for (const [stateName, data] of Object.entries(states)) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, locale: "en", serviceWorkers: "block", reducedMotion: "reduce" });
      await page.addInitScript(() => {
        localStorage.setItem("soul-language", "en");
        localStorage.setItem("ls.webglGlass", "0");
        Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {
          addEventListener() {}, removeEventListener() {}, register: async () => ({ update: async () => {}, addEventListener() {} }),
        } });
      });
      await page.route("**/api/health", route => route.fulfill({ json: { healthy: true, ready: true, draining: false, build_id: "dev" } }));
      await page.route("**/api/status", route => route.fulfill({ json: { status: "ok" } }));
      await page.route("**/api/bootstrap", route => route.fulfill({ json: {} }));
      await page.route("**/api/auth/**", route => route.fulfill({ json: { authenticated: true, user: { email: "qa@example.test", name: "QA", isAdmin: true } } }));
      await page.route("**/api/admin/atom", route => route.fulfill({ json: data }));
      await page.route("**/api/admin/atom/branches", route => route.fulfill({ json: [{ id: "engineering", title: "Engineering", hasChildren: true }] }));
      await page.route("**/api/admin/atom/branches?parent=engineering", route => route.fulfill({ json: [{ id: branch.id, title: "Handbook", hasChildren: false }] }));
      await page.goto(new URL("/dialogues?sample=settings&atomVisual", base).href);
      page.on("pageerror", error => console.error(error.message));
      await page.getByTestId("config-category-nav").getByRole("button", { name: "Atom", exact: true }).click();
      const connection = page.getByRole("region", { name: "Connection", exact: true });
      await connection.getByText(status[stateName], { exact: true }).waitFor();
      const popup = page.locator('[data-slot="dialog-popup"]');
      await popup.screenshot({ path: join(output, `${stateName}-${width}.png`) });
      const overflow = await popup.evaluate(dialog => dialog.scrollWidth > dialog.clientWidth + 1);
      if (overflow) throw new Error(`${stateName} at ${width}px overflows horizontally`);
      if (stateName === "connected") {
        const branchSelect = page.getByLabel("Atom branch");
        await branchSelect.selectOption("engineering");
        await page.getByRole("button", { name: "Browse child branches", exact: true }).click();
        await branchSelect.locator('option[value="branch"]').waitFor({ state: "attached" });
        await page.getByRole("button", { name: "Up one level", exact: true }).click();
        await page.getByRole("button", { name: "Change", exact: true }).click();
        const folder = page.getByLabel("Soulstream folder");
        if (await folder.inputValue() !== "folder") throw new Error("Mapping edit did not load the saved folder");
        await folder.selectOption("other-folder");
        await page.setViewportSize({ width: width === 390 ? 1440 : 390, height: 900 });
        if (await folder.inputValue() !== "other-folder") throw new Error("Resizing lost the mapping draft");
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        await page.setViewportSize({ width, height: 900 });
        let fail = false;
        const preview = {
          fingerprint: "f".repeat(64),
          changes: [{ subject: "user", email: "alex@example.test", node_id: branch.id, before: "read", after: "none", direction: "loss" }],
          retained: [{ subject: "user", email: "morgan@example.test", node_id: branch.id, before: "read", after: "read",
            access: "read", api_access_ends: true, reasons: ["own_grant"] }],
          accounts: [], everyone: [], shortfalls: [], problems: [],
        };
        const details = { preview, version: 2, branches: [{ id: branch.id, label: branch.label, folder: "Engineering" }] };
        await page.route("**/api/admin/atom/sync/preview", route => fail
          ? route.fulfill({ status: 502, json: { code: "unavailable" } })
          : route.fulfill({ json: { ...details, state: "preview" } }));
        await page.route("**/api/admin/atom/sync/apply", route => route.fulfill({
          json: { ...details, state: "applied", at: "2026-12-25T05:00:00Z" },
        }));
        const sync = page.getByRole("region", { name: "Permission sync" });
        const start = sync.getByRole("button", { name: "Sync now" });
        const apply = sync.getByRole("button", { name: "Apply permissions" });
        const capture = async (frame, target) => {
          await target.scrollIntoViewIfNeeded();
          if (await popup.evaluate(dialog => dialog.scrollWidth > dialog.clientWidth + 1)) {
            throw new Error(`${frame} at ${width}px overflows horizontally`);
          }
          await popup.screenshot({ path: join(output, `sync-${frame}-${width}.png`) });
        };
        await start.click();
        await sync.getByText(/morgan@example.test/).waitFor();
        if (!(await apply.isDisabled())) throw new Error("Apply enabled before acknowledgment");
        await capture("preview", sync.getByText(/morgan@example.test/));
        await sync.getByRole("checkbox").check();
        await apply.click();
        await sync.getByText("Permissions applied.", { exact: true }).waitFor();
        await capture("result", sync.getByText("Permissions applied.", { exact: true }));
        fail = true;
        await start.click();
        await capture("failure", sync.getByRole("alert"));
        results.push(`- Permission sync at ${width}px: confirmed loss acknowledgment, then captured preview, result and failure.`);
      }
      if (stateName === "unavailable") {
        const retry = page.waitForRequest(request => request.url().endsWith("/api/admin/atom"));
        await page.getByRole("button", { name: "Retry", exact: true }).click();
        await retry;
      }
      results.push(`- ${stateName} at ${width}px: rendered without horizontal dialog overflow.`);
      await page.close();
    }
  }
  await writeFile(join(output, "operations.md"), [
    "# Atom settings visual checks", "", ...results, "",
    "The edit interaction loaded the current folder, preserved a changed selection during resize, and cancelled the edit.",
    "Retry issued a new request when Atom was unavailable.",
  ].join("\n"));
} finally {
  await browser.close();
}
