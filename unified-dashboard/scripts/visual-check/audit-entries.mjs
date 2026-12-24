import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

const [base, output] = process.argv.slice(2);
if (!base || !output) throw new Error("Usage: node audit-entries.mjs <Vite URL> <capture directory>");
await mkdir(output, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox"], executablePath: process.env.AUDIT_VISUAL_CHROMIUM });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, serviceWorkers: "block" });
  await page.route("**/api/**", route => route.fulfill({ json: {} }));
  await page.route("**/api/auth/config", route => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
  await page.route("**/api/auth/status", route => route.fulfill({ json: {
    authenticated: true, user: { email: "qa@example.test", name: "QA", isAdmin: true },
  } }));
  await page.route("**/api/health", route => route.fulfill({ json: { healthy: true, ready: true, draining: false, build_id: "dev" } }));
  await page.route("**/api/nodes", route => route.fulfill({ json: { nodes: [] } }));
  const entry = {
    id: "1", occurred_at: "2026-12-22T08:30:00Z", entry_type: "change", channel: "haniel",
    action: "haniel.apply", result: "allowed", actor_label: "Haniel operator",
    subject_user_id: "10000000-0000-4000-8000-000000000003",
    reported_by: { agent: "Deployment agent", person: "Dana" },
    item_id: "document-1", item_title: "Node configuration ".repeat(9),
    item_link: "document", item_link_id: "document-1",
  };
  let calls = 0;
  await page.route("**/api/audit/entries?**", async route => {
    calls += 1;
    if (calls === 1) await new Promise(resolve => setTimeout(resolve, 1000));
    if (calls === 2) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: { entries: [entry], next_before: null } });
  });
  let exportCalls = 0;
  await page.route("**/api/audit/entries.csv?**", route => {
    exportCalls += 1;
    if (exportCalls === 1) return route.fulfill({ status: 422, json: { code: "audit_export_limit", limit: 5000 } });
    return route.fulfill({ contentType: "text/csv", body: "id,action\r\n1,haniel.apply\r\n" });
  });
  await page.goto(new URL("/dialogues?sample=settings&auditVisual=1", base).href);
  const audit = page.getByRole("button", { name: /^(감사 로그|Audit log)$/ });
  await audit.click();
  const form = page.locator("form").filter({ has: page.locator('[name="channel"]') });
  const actor = page.getByText("Haniel operator", { exact: false });
  await page.locator('[aria-busy="true"]').waitFor();
  await page.screenshot({ path: resolve(output, "loading.png") });
  await actor.waitFor();
  await page.getByText(entry.subject_user_id, { exact: false }).waitFor();
  await page.screenshot({ path: resolve(output, "wide.png") });
  const person = form.locator('[name="user_id"]');
  await person.focus();
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("name")), "agent_profile_id");

  const channel = form.locator('[name="channel"]');
  await channel.selectOption("haniel");
  const search = form.getByRole("button", { name: /^(검색|Search)$/ });
  await search.click();
  await page.getByRole("alert").waitFor();
  await page.screenshot({ path: resolve(output, "error.png") });
  await page.getByRole("alert").getByRole("button").click();
  await actor.waitFor();
  const exportButton = form.getByRole("button", { name: /CSV/ });
  await exportButton.click();
  await page.getByRole("alert").filter({ hasText: /검색 범위를 좁혀|Narrow your filters/ }).waitFor();
  await page.screenshot({ path: resolve(output, "export-limit.png") });
  const download = page.waitForEvent("download");
  await exportButton.click();
  assert.equal((await download).suggestedFilename(), "audit-entries.csv");

  await page.setViewportSize({ width: 360, height: 800 });
  await form.waitFor();
  assert.equal(await channel.inputValue(), "haniel");
  const panel = page.locator('[data-slot="dialog-panel-scroll"]').filter({ has: form });
  assert(await panel.evaluate(node => node.scrollWidth <= node.clientWidth));
  const overflowing = await form.evaluate(node => node.scrollWidth > node.clientWidth);
  assert.equal(overflowing, false);
  await page.screenshot({ path: resolve(output, "narrow.png") });
  await actor.scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve(output, "narrow-results.png") });
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await channel.inputValue(), "haniel");

  const atomUrl = "https://atom.example.test/app";
  for (const atomAvailable of [true, false]) {
    await page.route("**/api/status", route => route.fulfill({ json: {
      atom_enabled: atomAvailable, atom_public_url: atomAvailable ? atomUrl : null,
    } }));
    await page.goto(new URL("/dialogues?sample=settings&auditVisual=1", base).href);
    await audit.click();
    await actor.waitFor();
    const atomLink = page.getByRole("link", { name: "Atom", exact: true });
    if (atomAvailable) {
      await atomLink.waitFor();
      assert.equal(await atomLink.getAttribute("href"), atomUrl);
      assert.equal(await atomLink.getAttribute("target"), "_blank");
      await atomLink.focus();
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("name")), "user_id");
    } else {
      assert.equal(await atomLink.count(), 0);
    }

    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 1300 : 900 });
      assert(await panel.evaluate(node => node.scrollWidth <= node.clientWidth));
      const state = atomAvailable ? "available" : "off";
      await page.screenshot({ path: resolve(output, ["atom", state, width].join("-") + ".png") });
    }
    await page.unroute("**/api/status");
  }

  await writeFile(resolve(output, "operations.md"), [
    "# Audit Settings checks",
    "",
    "- The Atom link targets a new tab. Tab moved from Atom to person ID.",
    "- Both Atom states stayed within the panel at 1440px and 390px.",
    "- Tab moved from person ID to agent ID. The panel uses native selects and has no custom menu.",
    "- The panel stayed within 360px and kept the filter after resizing back to 1280px.",
    "- A delayed response showed loading. A failed response was replaced after retry.",
    "- The target account ID appeared. Oversized CSV showed filter guidance and retry downloaded the expected filename.",
  ].join("\n") + "\n");
} finally {
  await browser.close();
}
