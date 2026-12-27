// node scripts/visual-check/team-search.mjs <output-directory>
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../../unified-dashboard/", import.meta.url));
const require = createRequire(resolve(root, "package.json"));
const { chromium, expect } = require("@playwright/test");
const { createServer } = await import(
  new URL("../../unified-dashboard/node_modules/vite/dist/node/index.js", import.meta.url)
);
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
process.env.VITE_API_BASE = "http://127.0.0.1:1";
const entry = `
import "./globals.css";
import "./v3/v3-visual-system.css";
import "./v3/v3-selection-policy.css";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { setI18n } from "react-i18next";
import { dashboardI18n } from "./components/config/admin-translation";
import { V3SearchModal } from "./v3/V3SearchModal";
setI18n(dashboardI18n);
function Example(){
  const [open, setOpen] = useState(false);
  return <><button onClick={() => setOpen(true)}>Search</button>
    <V3SearchModal open={open} onOpenChange={setOpen} sessions={[]}
      plannerFolders={[{ projectPageId: "another-page" }]} onOpenTarget={async () => true} onOpenSession={() => true} /></>;
}
dashboardI18n.changeLanguage("en").then(() => createRoot(document.getElementById("root")).render(<Example/>));
`;
const server = await createServer({
  root,
  server: { host: "127.0.0.1", port: 0 },
  plugins: [
    {
      name: "team-search-example",
      enforce: "pre",
      load(id) {
        if (id === resolve(root, "client/main.tsx")) return entry;
      },
    },
  ],
});
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, reducedMotion: "reduce" });
  page.on("pageerror", (e) => console.error(e));
  const results = ["atom", "document", "page", "card", "session"].map((kind, i) => ({
    kind,
    id: String(i),
    title: [
      "Release notes for the international design and engineering teams — launch checklist and rollout",
      "Release checklist",
      "Release planning",
      "Review migration",
      "Release handover",
    ][i],
    excerpt:
      "After checking translations and desktop navigation, release the dashboard and record the decision in the project notes.",
    ...(i
      ? { folder_name: "Product engineering", updated_at: "2026-09-03T08:12:00Z" }
      : {
          path: ["Engineering", "Dashboard", "International teams", "Deployment and operations"],
          node_id: "node",
          may_be_out_of_date: true,
        }),
  }));
  const koreanResults = results.map((hit) => ({
    ...hit,
    excerpt: "대시보드에서 번역 상태와 데스크톱 탐색, 모바일 검색 결과를 확인한 다음 프로젝트 기록에 배포 결정을 남깁니다.",
  }));
  let loaded;
  const wait = new Promise((resolve) => {
    loaded = resolve;
  });
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== "/api/team-search")
      return route.fulfill({ json: { atom_public_url: "https://atom.example" } });
    const term = url.searchParams.get("q");
    if (term === "release") await wait;
    if (term === "failure") return route.fulfill({ status: 504, json: {} });
    const missing = term === "missing";
    return route.fulfill({
      json: {
        results: term === "배포" ? koreanResults : term === "absent" ? [] : missing ? results.slice(1) : results,
        sources: missing ? [{ kind: "atom", status: "partial", reason: "disconnected" }] : [],
      },
    });
  });
  await page.goto(server.resolvedUrls.local[0]);
  const launch = page.getByRole("button", { name: "Search", exact: true });
  const press = (key) => page.keyboard.press(key);
  const field = page.locator(".search-desk-input input");
  const shot = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: resolve(out, name + ".png"), animations: "disabled" });
  };
  const focus = async (locator) => {
    await expect(locator).toBeFocused();
    assert(await locator.evaluate((el) => el.matches(":focus-visible")));
  };
  await launch.click();
  await expect(field).toBeFocused();
  await shot("sessions-dark");
  await press("Shift+Tab");
  const team = page.getByRole("button", { name: "Team knowledge" });
  await focus(team);
  await shot("switch-dark");
  await press("Enter");
  await expect(field).toBeFocused();
  await field.fill("release");
  await expect(page.locator('[data-slot="frame-loading"]')).toBeVisible();
  await shot("loading-dark");
  loaded();
  const rows = page.locator(".v3-run-open");
  const checkMatch = async (term) => {
    const row = rows.first();
    const mark = row.locator(".v3-run-card-turn mark");
    await expect(mark).toHaveText(term);
    await expect(mark).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    assert(await mark.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return [el.closest(".v3-run-card-turn"), el.closest(".v3-run-open")].every((parent) => {
        const bounds = parent.getBoundingClientRect();
        return box.left >= bounds.left && box.right <= bounds.right &&
          box.top >= bounds.top && box.bottom <= bounds.bottom;
      });
    }), `Clipped ${term} at ${page.viewportSize().width}px`);
  };
  // Let React install the input key handler for the newly rendered selection.
  const settle = () => page.evaluate(() => new Promise((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect(rows).toHaveCount(5);
  await expect(page.locator("aside .team-excerpt")).toHaveText(results[0].excerpt);
  await checkMatch("release");
  await settle();
  await press("ArrowDown");
  await expect(page.locator("aside h2")).toHaveText("Release checklist");
  await settle();
  await press("ArrowUp");
  await expect(page.locator("aside h2")).toHaveText(results[0].title);
  await press("Tab");
  await press("Tab");
  await focus(rows.first());
  await shot("mixed-dark");
  await press("ArrowDown");
  await focus(rows.nth(1));
  for (let i = 0; i < 4; i++) await press("Tab");
  await focus(page.locator("aside button"));
  await press("Shift+Tab");
  await press("ArrowUp");
  await press("ArrowUp");
  await press("ArrowUp");
  await expect(page.locator("aside h2")).toHaveText("Release checklist");
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await shot("preview-light");
  await rows.nth(2).click();
  await expect(page.locator("aside button")).toHaveCount(0);
  await expect(page.locator("aside .team-excerpt")).toHaveCSS("user-select", "text");
  await field.fill("배포");
  await checkMatch("배포");
  await shot("desktop-ko-light");
  await field.fill("missing");
  await expect(rows).toHaveCount(4);
  await shot("missing-light");
  await page.setViewportSize({ width: 360, height: 844 });
  await expect(field).toHaveValue("missing");
  await field.fill("release");
  await expect(rows).toHaveCount(5);
  await checkMatch("release");
  assert(await page.locator(".search-desk-list").evaluate((el) => el.scrollWidth <= el.clientWidth));
  await rows.nth(2).click();
  await expect(page.locator(".team-excerpt")).toBeVisible();
  await expect(page.locator(".team-excerpt")).toHaveCSS("user-select", "text");
  await shot("phone-light");
  await rows.nth(2).click();
  await expect(rows.nth(2)).toBeFocused();
  await field.fill("배포");
  await checkMatch("배포");
  await shot("phone-ko-light");
  await field.fill("absent");
  await expect(page.getByText("No results", { exact: true })).toBeVisible();
  await shot("empty-light");
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await field.fill("failure");
  const retry = page.getByRole("button", { name: "Retry" });
  await expect(retry).toBeVisible();
  await press("Tab");
  await press("Tab");
  await focus(retry);
  await shot("failure-dark");
  await press("Escape");
  await expect(launch).toBeFocused();
  await press("Enter");
  await expect(team).toHaveAttribute("aria-pressed", "true");
  await expect(field).toHaveValue("failure");
  await page.getByRole("button", { name: "Sessions", exact: true }).click();
  await expect(field).toBeFocused();
  const operations = [
    "14. Switching modes focused the input. Closing the inline preview kept row focus. Escape returned focus to Search.",
    "15. Tab reached the switch, results, Open and Retry. Arrows moved the selection. Reopening retained mode and query.",
    "16. English and Korean matches fit inside the excerpt and row at 1366px and 360px. The list at 360px had no horizontal overflow with long titles and paths.",
    "17. The delayed response displayed FrameLoading. HTTP 504 displayed Retry.",
    "18. Resizing from 1366 to 360 preserved the query and switched to the compact layout.",
  ];
  writeFileSync(resolve(out, "operations.md"), operations.join("\n") + "\n");
  console.log("Eleven captures and keyboard checks passed");
} finally {
  await browser.close();
  await server.close();
}
