import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const [base, output, ...requestedStates] = process.argv.slice(2);
if (!base || !output) throw new Error("Usage: node tests/visual/atom-settings.mjs <dashboard-url> <output-directory>");
await mkdir(output, { recursive: true });
const branch = { id: "branch", label: "Engineering / Handbook", ancestorIds: ["engineering"] };
const catalog = {
  version: 2, enabled: true,
  folders: [{ id: "folder", name: "Engineering" }, { id: "other-folder", name: "Operations" }],
  mappings: [{ folderId: "folder", branchId: branch.id, branchTitle: branch.label }],
  people: [{ id: "alex", name: "Alex Kim", email: "alex@example.test", admin: false }, { id: "owner", name: "Sam Lee", email: "sam@example.test", admin: true }],
  groups: [{ id: "support", name: "Support" }],
  profiles: [
    { id: "builders", name: "Builders", agents: ["Implementer", "Reviewer"], enabled: false, current: "shared", follow: { kind: "nobody", id: null, name: null, state: "ok" } },
    { id: "helpdesk", name: "Help desk", agents: ["Ticket helper"], enabled: true, current: "shared", follow: { kind: "group", id: "support", name: "Support", state: "ok" } },
    { id: "research", name: "Research", agents: ["Researcher"], enabled: true, current: "own", follow: { kind: "user", id: "morgan", name: "Morgan Park", state: "disabled" } },
  ],
};
const autoSync = { enabled: true, available: true, lastSyncAt: "2026-12-25T05:00:00Z", behindSince: null, error: null, problems: [] };
const states = {
  autoUnavailable: { ...catalog, state: "connected", issuer: "same", importDecision: "skipped",
    autoSync: { ...autoSync, enabled: false, available: false, lastSyncAt: null } },
  autoCurrent: { ...catalog, state: "connected", issuer: "same", importDecision: "skipped",
    autoSync, lastSyncAt: autoSync.lastSyncAt },
  autoBehind: { ...catalog, state: "unavailable", importDecision: "skipped", lastSyncAt: autoSync.lastSyncAt,
    autoSync: { ...autoSync, behindSince: "2026-12-25T05:01:00Z", error: "unavailable",
      problems: [{ problem: "email_in_use", email: "morgan@example.test" }] } },
  disconnected: { enabled: true, state: "disconnected", version: null },
  connected: { ...catalog, state: "connected", issuer: "none" },
  unavailable: { ...catalog, state: "unavailable" },

};
const status = {
  autoUnavailable: "Atom is responding.", autoCurrent: "Atom is responding.",
  autoBehind: "Atom isn’t responding to the saved key.",
  disconnected: "Disconnected", connected: "Atom is responding.", unavailable: "Atom isn’t responding to the saved key.",
};

const browser = await chromium.launch({ executablePath: process.env.ATOM_VISUAL_CHROMIUM });
const results = [];
try {
  for (const width of [1440, 390]) {
    for (const [stateName, state] of Object.entries(states)) {
      if (requestedStates.length && !requestedStates.includes(stateName)) continue;
      let data = state;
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
      await page.route("**/api/admin/atom/auto-sync", async route => {
        if (route.request().method() === "PUT") {
          const { enabled, version } = route.request().postDataJSON();
          if (version !== data.version) throw new Error("Auto-sync saved the wrong connection version");
          data = { ...data, autoSync: { ...data.autoSync, enabled } };
          await route.fulfill({ status: 204 });
        } else {
          await route.fulfill({ json: data.autoSync ?? null });
        }
      });
      await page.route("**/api/admin/atom/branches", route => route.fulfill({ json: [{ id: "engineering", title: "Engineering", hasChildren: true }] }));
      await page.route("**/api/admin/atom/branches?parent=engineering", route => route.fulfill({ json: [{ id: branch.id, title: "Handbook", hasChildren: false }] }));
      await page.goto(new URL("/dialogues?sample=settings&atomVisual", base).href);
      page.on("pageerror", error => console.error(error.message));
      await page.getByTestId("config-category-nav").getByRole("button", { name: "Atom", exact: true }).click();
      const connection = page.getByRole("region", { name: "Connection", exact: true });
      await connection.getByText(status[stateName], { exact: true }).waitFor();
      const popup = page.locator('[data-slot="dialog-popup"]');
      if (stateName.startsWith("auto")) {
        const sync = page.getByRole("region", { name: "Permission sync" });
        const toggle = sync.getByRole("switch", { name: "Auto-sync" });
        await toggle.waitFor();
        if (await toggle.isDisabled() !== (stateName === "autoUnavailable")) throw new Error("Auto-sync availability mismatch");
        if (await toggle.getAttribute("aria-checked") !== String(stateName !== "autoUnavailable")) throw new Error("Auto-sync switch state mismatch");
        const label = stateName === "autoUnavailable" ? /Run Sync now successfully/
          : stateName === "autoCurrent" ? /Atom is up to date/ : /Atom has been behind since/;
        await sync.getByText(label).waitFor();
        if (stateName === "autoBehind") await sync.getByText(/morgan@example.test/).waitFor();
        await sync.scrollIntoViewIfNeeded();
      }
      await popup.screenshot({ path: join(output, `${stateName}-${width}.png`) });
      if (stateName === "autoCurrent") {
        const toggle = page.getByRole("switch", { name: "Auto-sync" });
        await toggle.focus();
        await toggle.press("Space");
        await page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="Auto-sync"]')?.getAttribute("aria-checked") === "false");
        if (!await toggle.evaluate(element => element === document.activeElement)) throw new Error("Switch lost keyboard focus");
        await page.setViewportSize({ width: width === 390 ? 1440 : 390, height: 900 });
        if (await toggle.getAttribute("aria-checked") !== "false") throw new Error("Resizing reset Auto-sync");
        await page.setViewportSize({ width, height: 900 });
        results.push("- Auto-sync was turned off with Space, kept focus, and stayed off after resizing.");
      }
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
        const agentKeys = page.getByRole("region", { name: "Agent keys" });
        const editBuilders = agentKeys.getByRole("button", { name: "Change Builders" });
        await agentKeys.getByText("Uses its own key.", { exact: true }).scrollIntoViewIfNeeded();
        await popup.screenshot({ path: join(output, `keys-list-${width}.png`) });
        await editBuilders.click();
        const own = agentKeys.getByRole("checkbox", { name: "Own Atom key" });
        await own.press("Space");
        const follow = agentKeys.getByLabel("Follows the access of");
        const save = agentKeys.getByRole("button", { name: "Save", exact: true });
        if (!(await save.isDisabled())) throw new Error("Own key can be saved without choosing whose access it follows");
        await follow.selectOption("user:alex");
        await page.setViewportSize({ width: width === 390 ? 1440 : 390, height: 900 });
        if (await follow.inputValue() !== "user:alex") throw new Error("Resizing lost the own key draft");
        await page.setViewportSize({ width, height: 900 });
        await save.scrollIntoViewIfNeeded();
        await popup.screenshot({ path: join(output, `keys-edit-${width}.png`) });
        if (await popup.evaluate(dialog => dialog.scrollWidth > dialog.clientWidth + 1)) throw new Error(`Agent keys at ${width}px overflow horizontally`);
        await page.route("**/api/admin/atom/profile-key", route => route.fulfill({ status: 204 }));
        const saved = page.waitForRequest("**/api/admin/atom/profile-key");
        await save.click();
        const { follow: sent } = (await saved).postDataJSON();
        if (sent.kind !== "user" || sent.id !== "alex") throw new Error("Own key saved the wrong person");
        await follow.waitFor({ state: "detached" });
        results.push(`- Agent keys at ${width}px: turned a key on with the keyboard, kept the draft through a resize, and saved the chosen person.`);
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
        const people = [details.preview, details.keys];
        const keyRow = { wholeTree: false, grants: [{ node_id: branch.id, level: "read" }], follow: { kind: "group", name: "Support", state: "ok" } };
        const helpdesk = { ...keyRow, agentId: "helpdesk", profile: "Help desk", agents: ["Ticket helper"] };
        details.keys = [{ ...helpdesk, action: "move" }, { ...keyRow, agentId: "research", profile: "Research", agents: ["Researcher"], action: "stay" }];
        details.preview = { ...preview, changes: [...preview.changes,
          { subject: "key", agent_id: "research", node_id: branch.id, before: "write", after: "read", direction: "loss" }] };
        await start.click();
        await sync.getByText(/Research \(Researcher\)/).waitFor();
        if (!(await apply.isDisabled())) throw new Error("Apply enabled before acknowledging agent losses");
        await capture("keys-lose", sync.getByRole("button", { name: "Apply permissions" }));
        details.keys = [
          { ...keyRow, agentId: "copy", profile: "Research copy", agents: ["Field researcher"], action: "move", losesSandbox: true,
            wholeTree: true, grants: [], follow: { kind: "user", name: "Sam Lee", state: "ok" } },
          { ...keyRow, agentId: "research", profile: "Research", agents: ["Researcher"], action: "return", losesSandbox: true },
        ];
        details.preview = { ...preview, changes: [], retained: [] };
        await start.click();
        await sync.getByText(/Research copy \(Field researcher\) · Sandboxed sessions lose Atom/).waitFor();
        if (!(await apply.isDisabled())) throw new Error("Apply enabled before acknowledging lost sandbox access");
        await capture("keys-sandbox", apply);
        details.keys = [{ ...helpdesk, action: "stay", grants: [] }];
        details.preview = { ...preview, changes: [], retained: [
          { subject: "key", agent_id: "helpdesk", node_id: branch.id, before: "read", after: "read", access: "read", reasons: ["own_grant"] }] };
        await start.click();
        await sync.getByRole("listitem").filter({ hasText: /Help desk \(Ticket helper\) · .* · Manual grant/ }).waitFor();
        if (await apply.isDisabled()) throw new Error("A key that keeps access was treated as a loss");
        await capture("keys-keep", apply);
        [details.preview, details.keys] = people;
        await start.click();
        await sync.getByText(/morgan@example.test/).waitFor();
        await sync.getByRole("checkbox").check();
        await apply.click();
        await sync.getByText("Permissions applied.", { exact: true }).waitFor();
        await capture("result", sync.getByText("Permissions applied.", { exact: true }));
        fail = true;
        await start.click();
        await capture("failure", sync.getByRole("alert"));
        results.push(`- Permission sync at ${width}px: listed agent losses before people, required acknowledgment for lost sandbox access, showed a key that keeps access by hand, confirmed loss acknowledgment, then captured preview, result and failure.`);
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
    ...(!requestedStates.length || requestedStates.includes("connected")
      ? ["The edit interaction loaded the current folder, preserved a changed selection during resize, and cancelled the edit."] : []),
    ...(!requestedStates.length || requestedStates.includes("unavailable")
      ? ["Retry issued a new request when Atom was unavailable."] : []),
  ].join("\n"));
} finally {
  await browser.close();
}
