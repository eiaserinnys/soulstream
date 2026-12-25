import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

const [base, output] = process.argv.slice(2);
if (!base || !output) throw new Error("Usage: node connected-apps.mjs <Vite URL> <capture directory>");
await mkdir(output, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox"], executablePath: process.env.CONNECTED_APPS_VISUAL_CHROMIUM });
const longName = "ResearchAssistant".repeat(9);
const fixtures = ["MCP client", longName, "MCP client"].map((name, index) => ({
  id: String(index), name,
  connectedAt: `2026-12-2${index}T08:30:00Z`, expiresAt: `2027-12-2${index}T08:30:00Z`,
}));

async function assertFits(container) {
  const problems = await container.evaluate(root => {
    const bounds = root.getBoundingClientRect();
    const issues = [];
    if (bounds.left < -1 || bounds.right > innerWidth + 1 || root.scrollWidth > root.clientWidth + 1) {
      issues.push("Container exceeds available width");
    }
    for (const element of root.querySelectorAll("button, p, a, h2")) {
      const box = element.getBoundingClientRect();
      if (!box.height) continue;
      if (box.width < 1 || box.left < bounds.left - 1 || box.right > bounds.right + 1 || element.scrollWidth > element.clientWidth + 1) {
        if (getComputedStyle(element).display !== "inline") issues.push(element.textContent);
      }
    }
    return issues;
  });
  assert.deepEqual(problems, []);
}

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", error => console.error(error));
  page.setDefaultTimeout(10000);
  let apps = [];
  let failure = false;
  let delay = false;
  let deleted = [];
  await page.route("**/api/**", route => route.fulfill({ json: {} }));
  await page.route("**/api/auth/config", route => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
  await page.route("**/api/health", route => route.fulfill({ json: { healthy: true, ready: true, draining: false, build_id: "dev" } }));
  await page.route("**/api/nodes", route => route.fulfill({ json: { nodes: [] } }));
  await page.route("**/api/auth/status", route => route.fulfill({ json: {
    authenticated: true, user: { email: "qa@example.test", name: "QA", isAdmin: false },
  } }));
  await page.route("**/api/oauth/connected-apps**", async route => {
    if (route.request().method() === "DELETE") {
      const id = new URL(route.request().url()).pathname.split("/").at(-1);
      deleted.push(id);
      apps = apps.filter(app => app.id !== id);
      return route.fulfill({ status: 204 });
    }
    if (delay) await new Promise(resolve => setTimeout(resolve, 850));
    if (failure) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: { apps } });
  });

  const shot = name => page.screenshot({ path: resolve(output, name + ".png"), animations: "disabled" });
  async function open(width) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(new URL("/dialogues?sample=settings&connectedAppsVisual=1", base).href);
    const tab = page.getByRole("button", { name: /^(연결된 앱|Connected apps)$/ });
    await tab.click().catch(async error => {
      await shot("settings-error");
      throw error;
    });
  }

  const section = page.locator(".owned-agents");
  const empty = section.getByText(/연결된 앱이 없습니다|No connected apps/);
  const confirmation = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: /이 연결을 끊을까요|Disconnect this sign-in/ }) }).last();

  for (const width of [1440, 390]) {
    apps = [];
    await open(width);
    await empty.waitFor();
    await assertFits(section);
    await shot(`${width}-empty`);

    apps = fixtures;
    await open(width);
    await section.getByText(longName, { exact: true }).waitFor();
    await assertFits(section);
    await shot(`${width}-apps`);
    const trigger = section.getByRole("button", { name: new RegExp(longName) });
    await trigger.click();
    await confirmation.waitFor();
    await page.waitForFunction(() => /^(취소|Cancel)$/.test(document.activeElement?.textContent?.trim() ?? ""));
    await assertFits(confirmation);
    await shot(`${width}-confirmation`);
    await page.keyboard.press("Escape");
    await confirmation.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.includes("ResearchAssistant"));
    assert.deepEqual(deleted, []);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await assertFits(section);
  await section.getByRole("button", { name: new RegExp(longName) }).click();
  await confirmation.getByRole("button", { name: /^(연결 끊기|Disconnect)$/ }).click();
  await section.getByText(longName, { exact: true }).waitFor({ state: "hidden" });
  assert.deepEqual(deleted, ["1"]);

  delay = true;
  failure = true;
  await open(390);
  await section.getByRole("status", { name: /Loading connected apps|연결된 앱 불러오는 중/ }).waitFor();
  await shot("390-loading");
  const error = section.getByRole("alert");
  await error.waitFor();
  await shot("390-error");
  delay = false;
  failure = false;
  await error.getByRole("button", { name: /^(다시 시도|Retry)$/ }).click();
  await section.getByText("MCP client", { exact: true }).first().waitFor();

  await writeFile(resolve(output, "operations.md"), [
    "# Connected apps",
    "",
    "- Captured the empty list, three connections, and confirmation at 1440 px and 390 px. Measured the panel, text and button widths with a long unbroken app name.",
    "- Opening the confirmation focused Cancel. Escape closed it and returned focus to the app’s Disconnect control.",
    "- Resizing the populated section kept it visible. Confirming sent one DELETE for the selected connection and removed its row.",
    "- A delayed response showed loading. A failed response showed a retry button and retry restored the list.",
    "",
  ].join("\n"));
} finally {
  await browser.close();
}
