import { expect, test, type Locator, type Page } from "./test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";

test("485 E1 production ConfigModal flow with controlled statistics transport", async ({ page }) => {
  test.setTimeout(120_000);
  const evidenceDir = path.resolve("../.local/artifacts/485-e1-browser");
  const shotsDir = path.resolve("../.local/shots");
  mkdirSync(evidenceDir, { recursive: true });
  mkdirSync(shotsDir, { recursive: true });
  const errors: string[] = [];
  const requests: Array<{ method: string; path: string; query: Array<[string, string]>; status: number; responseBody: string; responseSha256: string }> = [];
  let responseMode: "ok" | "server-error" | "forbidden" = "ok";
  let holdNextFilteredOverview = false;
  let markFilteredOverviewHeld: (() => void) | null = null;
  let releaseFilteredOverview: (() => void) | null = null;
  const rawErrorMarker = "485-controlled-transport-error-body";
  const saveTranscript = () => writeFileSync(path.join(evidenceDir, "api-transcript.json"), JSON.stringify({
    transport: "Playwright-controlled local response fixtures; the deployed statistics API was not contacted",
    requests,
  }, null, 2));

  await page.clock.install({ time: new Date("2026-10-20T03:00:00.000Z") });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.addInitScript(() => {
    localStorage.setItem("soul-dashboard-theme", "dark");
    localStorage.setItem("ls.webglGlass", "0");
  });
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, timelineEventCount: 1 });
  await page.route("**/api/auth/config", route => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
  await page.route("**/api/auth/status", route => route.fulfill({ json: { authenticated: true, user: { email: "qa@example.test", name: "QA", isAdmin: true } } }));
  const preferences = { appearance: "dark", chatFontSize: 17, wallpaper: { mode: "plain" } };
  await page.route("**/api/user/preferences", route => route.fulfill({ json: { preferences, hasBackground: false, backgroundUrl: null } }));
  await page.route("**/api/config/settings", route => route.fulfill({ json: { categories: [] } }));
  await page.route("**/api/session-statistics**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const isDay = /^\/api\/session-statistics\/days\/\d{4}-\d{2}-\d{2}$/.test(url.pathname);
    const status = responseMode === "forbidden" ? 403 : responseMode === "server-error" ? 503 : 200;
    const response = status === 200
      ? JSON.stringify(isDay ? dayFixture() : overviewFixture(url.searchParams))
      : JSON.stringify({ error: rawErrorMarker, detail: "controlled test fixture" });
    requests.push({
      method: request.method(),
      path: url.pathname,
      query: [...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b)),
      status,
      responseBody: response,
      responseSha256: createHash("sha256").update(response).digest("hex"),
    });
    saveTranscript();
    if (!isDay && holdNextFilteredOverview && url.searchParams.has("model")) {
      holdNextFilteredOverview = false;
      markFilteredOverviewHeld?.();
      await new Promise<void>(resolve => { releaseFilteredOverview = resolve; });
    }
    await route.fulfill({ status, contentType: "application/json", body: response });
  });
  page.on("pageerror", error => {
    errors.push(error.stack ?? error.message);
    writeFileSync(path.join(evidenceDir, "browser-errors.json"), JSON.stringify(errors, null, 2));
  });

  let documentRequests = 0;
  page.on("request", request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentRequests++; });
  await page.goto("/");
  if (process.env.COMPONENTS_REVIEW_BUILD === "1") {
    await expect.poll(() => documentRequests).toBe(2);
    await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state)).toBe("activated");
    await expect(page.getByTestId("v3-global-toolbar")).toBeVisible();
  } else await expect(page.getByTestId("v3-global-toolbar")).toBeVisible({ timeout: 90_000 });
  await page.getByTestId("v3-global-toolbar").getByRole("button", { name: "설정", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "설정" })).toBeVisible();
  await dialog.getByTestId("config-category-nav").getByRole("button", { name: "세션 통계" }).click();
  await expect(dialog.getByRole("heading", { name: "세션 통계" })).toBeVisible();
  const stats = dialog.locator(".usage-stats-tab");
  await expect(stats.locator("[data-bucket-index]")).toHaveCount(7);
  await expect(stats.locator(".usage-stats-share-list").filter({ hasText: "모델 미상" })).toContainText("모델 미상");
  await expectCacheReadToggle(stats, "캐시 포함");
  await expectCacheSplitSummary(stats);
  await expect(stats.locator(".usage-stats-axis-label")).toHaveText("140");
  const initialModelRow = stats.locator(".usage-stats-share-list").filter({ hasText: "모델 미상" }).locator(".usage-stats-share-row");
  await expect(initialModelRow.locator(".usage-stats-share-value")).toHaveText("140");
  await stats.getByRole("group", { name: "캐시 읽기" }).getByRole("button", { name: "캐시 제외" }).click();
  await expectCacheReadToggle(stats, "캐시 제외");
  await expect(stats.locator(".usage-stats-axis-label")).toHaveText("100");
  await expect(initialModelRow.locator(".usage-stats-share-value")).toHaveText("100");
  await stats.getByRole("group", { name: "캐시 읽기" }).getByRole("button", { name: "캐시 포함" }).click();
  await expectCacheReadToggle(stats, "캐시 포함");
  await expect(stats.locator(".usage-stats-axis-label")).toHaveText("140");
  await expect(initialModelRow.locator(".usage-stats-share-value")).toHaveText("140");
  await expectCacheSplitSummary(stats);
  if (process.env.COMPONENTS_REVIEW_BUILD === "1") expect(requests).toHaveLength(1);
  else {
    expect(requests.length).toBeGreaterThan(0);
    expect(new Set(requests.map(request => JSON.stringify(request.query))).size).toBe(1);
    requests.splice(1);
  }
  expect(requests[0]?.path).toBe("/api/session-statistics");
  expect(requests[0]?.query).toContainEqual(["anchor", "2026-10-20"]);
  expect(requests[0]?.query).toContainEqual(["timezone", "Asia/Seoul"]);
  await captureStats("1440-overview");

  holdNextFilteredOverview = true;
  const filteredOverviewHeld = new Promise<void>(resolve => { markFilteredOverviewHeld = resolve; });
  try {
    await chooseStatsOption(dialog, page, "모델", "원문 모델");
    await filteredOverviewHeld;
    expect(requests).toHaveLength(2);
    await expect(stats.getByRole("combobox", { name: "모델" })).toContainText("원문 모델");
    await expect(stats.locator(".usage-stats-summary > .usage-stats-share-list")).toHaveCount(0);
    await expect(stats.locator(".usage-stats-summary-metric").first()).toContainText("캐시 읽기 포함");
    await expect(stats.locator(".usage-stats-summary-metric").nth(1)).toContainText("캐시 읽기 포함");
    await stats.getByRole("combobox", { name: "모델" }).click();
    await expect(page.getByRole("option", { name: "공급자 미확인 · 원문 모델", exact: true })).toBeVisible();
    expect(requests).toHaveLength(2);
    await page.keyboard.press("Escape");
  } finally {
    releaseFilteredOverview?.();
  }
  await expect(stats.locator(".usage-stats-share-list").filter({ hasText: "vendor/team:model:v2" })).toContainText("vendor/team:model:v2");
  await expectCacheReadToggle(stats, "캐시 포함");
  await expectCacheSplitSummary(stats);
  expect(requests).toHaveLength(2);
  expect(requests[1]?.query).toContainEqual(["provider", "unknown"]);
  expect(requests[1]?.query).toContainEqual(["model", "vendor/team:model:v2"]);

  await chooseStatsOption(dialog, page, "폴더", "가상 프로젝트");
  await expect(stats.locator(".usage-stats-share-list").filter({ hasText: "vendor/team:model:v2" })).toContainText("vendor/team:model:v2");
  await expectCacheReadToggle(stats, "캐시 포함");
  await expectCacheSplitSummary(stats);
  expect(requests).toHaveLength(3);
  expect(requests[2]?.query).toContainEqual(["project_ids", "folder-amber"]);

  const filterRequestCount = requests.length;
  await stats.getByRole("group", { name: "보기" }).getByRole("button", { name: "폴더별" }).click();
  await expectCacheReadToggle(stats, "캐시 포함");
  const projectChart = stats.locator('.usage-stats-chart[aria-label="폴더별 사용량"]');
  await expect(projectChart).toHaveCount(1);
  const projectSegment = projectChart.locator(".usage-stats-stack-segment").first();
  expect(await projectSegment.evaluate(element => (element as HTMLElement).style.backgroundColor))
    .toBe("var(--usage-stats-project-1)");
  const namedProjectRow = stats.locator(".usage-stats-share-list .usage-stats-share-row").filter({ hasText: "가상 프로젝트" });
  await expect(namedProjectRow).toHaveCount(1);
  await expect(namedProjectRow.locator(".usage-stats-share-fill")).toHaveCount(1);
  expect(await namedProjectRow.evaluate(element => (element as HTMLElement).style.getPropertyValue("--usage-stats-row-color")))
    .toBe("var(--usage-stats-project-1)");
  await dialog.getByRole("group", { name: "표시 값" }).getByRole("button", { name: "정가" }).click();
  await expectCacheReadToggle(stats, "캐시 포함");
  await expect(stats.locator(".usage-stats-axis-label")).toHaveText("$4.80");
  expect(requests).toHaveLength(filterRequestCount);
  await expect(stats.getByRole("combobox", { name: "모델" })).toContainText("원문 모델");
  await expect(stats.getByRole("combobox", { name: "폴더" })).toContainText("가상 프로젝트");
  const dayButton = stats.locator('[data-bucket-index="1"]');
  await expect(dayButton).toBeEnabled();
  await dayButton.click();
  await expect(stats.locator(".usage-stats-input-material")).toContainText("툴 호출 4회");
  await expectCacheReadToggle(stats, "캐시 포함");
  expect(requests).toHaveLength(filterRequestCount + 1);
  expect(requests.at(-1)?.path).toBe("/api/session-statistics/days/2026-10-20");
  expect(requests.at(-1)?.query).toContainEqual(["provider", "unknown"]);
  expect(requests.at(-1)?.query).toContainEqual(["model", "vendor/team:model:v2"]);
  expect(requests.at(-1)?.query).toContainEqual(["project_ids", "folder-amber"]);
  const inputRows = stats.locator(".usage-stats-input-material .usage-stats-share-row");
  await expect(inputRows).toHaveCount(3);
  await expect(inputRows.nth(0)).toContainText("시스템 프롬프트");
  await expect(stats.locator(".usage-stats-input-total")).toHaveText("27,331자");
  await expect(inputRows.nth(0)).toContainText("27,323+자");
  await expect(inputRows.nth(1)).toContainText("분류 미확인");
  await expect(inputRows.nth(2)).toContainText("하네스 내부 입력");
  await expect(inputRows.nth(2)).toContainText("관측 안 됨");
  await captureStats("1440-day-detail");

  await stats.locator(".usage-stats-date-chip").click();
  await expect(stats.getByText("막대에서 날짜를 고르세요", { exact: true })).toBeVisible();
  expect(requests).toHaveLength(filterRequestCount + 1);

  responseMode = "server-error";
  await dialog.getByRole("group", { name: "통계 기간" }).getByRole("button", { name: "월간" }).click();
  await expect(stats.getByText("통계를 불러오지 못했습니다.")).toBeVisible();
  await expect(stats.getByText(rawErrorMarker)).toHaveCount(0);
  await expect(stats.locator(".usage-stats-summary")).toHaveCount(0);
  await captureStats("1440-error");
  responseMode = "ok";
  await stats.getByRole("button", { name: "다시 불러오기" }).click();
  await expect(stats.locator("[data-bucket-index]")).toHaveCount(31);
  await expectCacheReadToggle(stats, "캐시 포함");

  responseMode = "forbidden";
  await dialog.getByRole("combobox", { name: "모델" }).click();
  await page.getByRole("option", { name: "공급자 미확인", exact: true }).click();
  await expect(stats.getByText("이 통계를 볼 권한이 없습니다.")).toBeVisible();
  await expect(stats.getByText(rawErrorMarker)).toHaveCount(0);
  await expect(stats.locator(".usage-stats-summary")).toHaveCount(0);
  await expect(stats.locator(".usage-stats-share-list")).toHaveCount(0);
  await captureStats("1440-forbidden");

  await dialog.getByRole("button", { name: "완료" }).click();
  await expect(dialog).toBeHidden();
  responseMode = "ok";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("v3-global-toolbar").getByRole("button", { name: "설정", exact: true }).click();
  const narrowDialog = page.getByRole("dialog");
  await expect(narrowDialog.getByRole("heading", { name: "설정" })).toBeVisible();
  await expect(narrowDialog.locator(".config-layout")).toBeVisible();
  const allSettings = narrowDialog.getByRole("button", { name: "모든 설정" });
  if (await allSettings.isVisible()) await allSettings.click();
  await narrowDialog.getByTestId("config-category-nav").getByRole("button", { name: "세션 통계" }).click();
  const narrowStats = narrowDialog.locator(".usage-stats-tab");
  await expect(narrowStats.locator("[data-bucket-index]")).toHaveCount(7);
  await expect(narrowStats.locator(".usage-stats-share-list").filter({ hasText: "모델 미상" })).toContainText("모델 미상");
  await expectCacheSplitSummary(narrowStats);
  await expectNoStatsHorizontalOverflow(narrowDialog, narrowStats);
  await captureStats("390-overview");
  await narrowStats.locator('[data-bucket-index="1"]').click();
  await expect(narrowStats.locator(".usage-stats-input-material")).toContainText("툴 호출 4회");
  await expectNoStatsHorizontalOverflow(narrowDialog, narrowStats);
  await captureStats("390-day-detail");
  await narrowDialog.getByRole("button", { name: "완료" }).click();
  await expect(narrowDialog).toBeHidden();
  expect(errors).toEqual([]);
  saveTranscript();
  writeFileSync(path.join(evidenceDir, "browser-errors.json"), JSON.stringify(errors, null, 2));

  async function captureStats(name: string) {
    await page.evaluate(() => document.fonts.ready);
    if (name.endsWith("day-detail")) {
      await page.locator(".usage-stats-input-material").evaluate(element => element.scrollIntoView({ block: "nearest", behavior: "instant" }));
    }
    await page.screenshot({ path: path.join(evidenceDir, name + ".png"), fullPage: true });
    if (name === "1440-overview" || name === "390-overview") {
      await page.screenshot({ path: path.join(shotsDir, `web-${name}.png`), fullPage: true });
    }
    const metrics = await page.evaluate(() => {
      const rect = (selector: string) => {
        const element = document.querySelector(selector);
        return element ? element.getBoundingClientRect().toJSON() : null;
      };
      const dialogElement = document.querySelector('[role="dialog"]');
      const statsElement = document.querySelector(".usage-stats-tab");
      return {
        viewport: { width: innerWidth, height: innerHeight },
        dialog: rect('[role="dialog"]'),
        stats: rect(".usage-stats-tab"),
        controls: rect(".usage-stats-controls"),
        chart: rect(".usage-stats-chart"),
        summary: rect(".usage-stats-summary"),
        inputMaterial: rect(".usage-stats-input-material"),
        dialogClientWidth: dialogElement?.clientWidth ?? null,
        dialogScrollWidth: dialogElement?.scrollWidth ?? null,
        statsClientWidth: statsElement?.clientWidth ?? null,
        statsScrollWidth: statsElement?.scrollWidth ?? null,
      };
    });
    writeFileSync(path.join(evidenceDir, name + "-metrics.json"), JSON.stringify(metrics, null, 2));
  }
});

test("usage statistics mockup captures controls and eleven model colors", async ({ page }) => {
  test.setTimeout(120_000);
  const fixtureDir = path.resolve(".local/usage-stats-mockup");
  const shotsDir = path.resolve("../.local/shots");
  mkdirSync(fixtureDir, { recursive: true });
  mkdirSync(shotsDir, { recursive: true });
  const entry = path.join(fixtureDir, "frame.tsx");
  writeFileSync(entry, `
import React from "react";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@soulstream/i18n";
import { mockApi } from "../../mockups/_shell/mock-env";
import { mountMockup } from "../../mockups/_shell/MockupShell";
import "../../client/components/config/config-layout.css";
import "../../client/v3/v3-card-board.css";
import { UsageStatsTab } from "../../client/components/usage-stats/UsageStatsTab";
import { buildUsageStatsOverview } from "../../../packages/soul-ui/src/lib/usage-stats-fixtures";
const models = Array.from({ length: 11 }, (_, index) => "fixture-model-" + (index + 1));
mockApi({ "GET /api/session-statistics": ({ url }) => {
  const provider = url.searchParams.get("provider");
  const overview = buildUsageStatsOverview({ period: url.searchParams.get("period"), anchor: url.searchParams.get("anchor"), provider, model: null, project_ids: [] });
  overview.options.model_rosters = overview.options.model_rosters.filter(item => item.provider !== "claude");
  overview.options.model_rosters.push({ provider: "claude", models });
  overview.options.models = overview.options.models.filter(item => item.provider !== "claude");
  overview.options.models.push(...models.map(model => ({ provider: "claude", model, backend: "claude", label: model })));
  if (provider === "claude") {
    const row = overview.by_model.find(item => item.model !== null);
    const point = overview.series.find(item => item.provider === "claude");
    if (row && point) {
      overview.by_model = models.map(model => ({ ...row, model, model_label: model, attribution: "model" }));
      overview.series = models.map(model => ({ ...point, model, label: model }));
    }
  }
  return overview;
} });
mountMockup(React.createElement(I18nextProvider, { i18n: createI18n("ko") },
  React.createElement("div", { className: "config-dialog usage-stats-review-sample max-w-5xl" }, React.createElement(UsageStatsTab))));
`);
  const moduleUrl = `/@fs/${entry}`;
  await page.route("**/mockups/proof-343/frame.html*", route => route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="ko"><head><meta name="viewport" content="width=device-width, initial-scale=1"><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type; window.__vite_plugin_react_preamble_installed__=true;</script></head><body><div id="root"></div><script type="module" src="${moduleUrl}"></script></body></html>` }));
  await page.clock.setFixedTime(new Date("2026-10-18T03:00:00.000Z"));
  page.setDefaultTimeout(10_000);
  const failures: string[] = [];
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1900 });
    try {
      await page.goto("/mockups/proof-343/frame.html?theme=light&glass=css", { waitUntil: "commit" });
      const stats = page.locator(".usage-stats-tab");
      await expect(stats.getByRole("group", { name: "보기" })).toBeVisible({ timeout: 90_000 });
      await stats.getByRole("combobox", { name: "모델" }).click();
      await page.getByRole("option", { name: "Claude", exact: true }).click();
      const rows = stats.locator(".usage-stats-share-row").filter({ hasText: "fixture-model-" });
      await expect(rows).toHaveCount(11);
      if (width === 1440) {
        const stacks = stats.locator(".usage-stats-stack");
        expect(await stacks.count()).toBeGreaterThan(0);
        const radii = await stacks.evaluateAll(elements => {
          const probe = document.createElement("div");
          probe.style.borderRadius = "var(--radius-mark)";
          document.body.append(probe);
          const mark = parseFloat(getComputedStyle(probe).borderTopLeftRadius);
          probe.remove();
          return elements.map(element => ({ actual: parseFloat(getComputedStyle(element).borderTopLeftRadius), mark }));
        });
        expect(radii.every(({ actual, mark }) => actual <= mark)).toBe(true);
        await stats.locator(".usage-stats-chart").first().screenshot({ path: path.join(shotsDir, "web-bars-1440.png") });
      }
      const result = await stats.evaluate(element => {
        const groups = ["보기", "표시 값", "캐시 읽기"].map(name => element.querySelector(`[role="group"][aria-label="${name}"]`));
        const surfaces = groups.map(group => {
          const style = getComputedStyle(group!);
          let parent = group!.parentElement;
          while (parent && getComputedStyle(parent).backgroundColor === "rgba(0, 0, 0, 0)") parent = parent.parentElement;
          return { background: style.backgroundColor, parent: parent ? getComputedStyle(parent).backgroundColor : null,
            outline: parseFloat(style.outlineWidth), outlineColor: style.outlineColor };
        });
        const filters = element.querySelector(".usage-stats-filters");
        const ordered = [...groups, filters].every((item, index, items) => index === 0 || Boolean((items[index - 1]?.compareDocumentPosition(item!) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING));
        const labels = groups.flatMap(group => Array.from(group?.querySelectorAll("button") ?? []).map(button => {
          const range = document.createRange(); range.selectNodeContents(button);
          const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
          return { text: button.textContent, lines: new Set(rects.map(rect => Math.round(rect.top))).size, overflow: button.scrollWidth > button.clientWidth + 1 };
        }));
        const colors = Array.from(element.querySelectorAll(".usage-stats-share-row"))
          .filter(row => row.textContent?.includes("fixture-model-"))
          .map(row => getComputedStyle(row.querySelector(".usage-stats-share-fill")!).backgroundColor);
        return { ordered, labels, colors, surfaces };
      });
      expect(result.ordered).toBe(true);
      expect(result.labels).toHaveLength(6);
      expect(result.labels.every(label => label.lines === 1 && !label.overflow)).toBe(true);
      expect(new Set(result.colors).size).toBe(11);
      expect(result.surfaces.every(surface => surface.outline > 0 && surface.outlineColor !== surface.parent
        || surface.background !== "rgba(0, 0, 0, 0)" && surface.background !== surface.parent)).toBe(true);
    } catch (error) {
      failures.push(`${width}px: ${String(error)}`);
    } finally {
      await page.screenshot({ path: path.join(shotsDir, `web-${width}-model-colors.png`), fullPage: true });
    }
  }
  expect(failures).toEqual([]);
});

function statsMetrics(totalTokens: number, cost = totalTokens / 25) {
  return {
    input_total: totalTokens + 40, cache_read: 40, cache_write: 0, output_total: 0,
    reasoning_output: null, total_tokens: totalTokens, provider_total_tokens: totalTokens + 40, ordinary_input: totalTokens,
    reference_cost_usd: cost,
    reference_cost_breakdown: {
      cache_read: { known_cost_usd: cost / 2, is_partial: false },
      non_cache: { known_cost_usd: cost / 2, is_partial: false },
    },
  };
}

function statsCoverage() {
  return {
    usage_complete_events: 1, usage_partial_events: 0, terminal_missing_usage: 0,
    ended_input_without_usage: 0, missing_usage_turns: 0, pending_inputs: 0,
    priced_events: 1, unpriced_events: 0, priced_total_tokens: 100,
    unpriced_total_tokens: null, unknown_total_token_events: 0,
    unattributed_missing_usage: false,
    token_partials: {
      total_tokens: false, provider_total_tokens: false, ordinary_input: false, cache_read: false,
    },
  };
}

function statsAggregate(totalTokens: number) {
  return { metrics: statsMetrics(totalTokens), coverage: statsCoverage(), is_partial: false };
}

function summaryAggregate() {
  return {
    metrics: {
      input_total: 1_263_000_000,
      cache_read: 1_230_000_000,
      cache_write: 2_000_000,
      output_total: 9_000_000,
      reasoning_output: null,
      total_tokens: 42_000_000,
      provider_total_tokens: 1_272_000_000,
      ordinary_input: 31_000_000,
      reference_cost_usd: 1_234.56,
      reference_cost_breakdown: {
        cache_read: { known_cost_usd: 1_234.56, is_partial: true },
        non_cache: { known_cost_usd: 0, is_partial: false },
      },
    },
    coverage: {
      ...statsCoverage(),
      usage_partial_events: 1,
      unpriced_events: 1,
      priced_total_tokens: 636_000_000,
      token_partials: {
        total_tokens: true, provider_total_tokens: false, ordinary_input: true, cache_read: true,
      },
    },
    is_partial: true,
  };
}

function overviewFixture(query: URLSearchParams) {
  const period = query.get("period") ?? "week";
  const monthly = period === "month";
  const selectedModel = query.get("model");
  const since = monthly ? "2026-10-01" : "2026-10-19";
  const until = monthly ? "2026-11-01" : "2026-10-26";
  const modelRow = {
    provider: "unknown", backend: "custom", model: selectedModel,
    attribution: "model", metrics: statsMetrics(100), coverage: statsCoverage(), is_partial: false,
  };
  return {
    schema_version: 1,
    generated_at: "2026-10-20T03:00:00.000Z",
    as_of: "2026-10-20T03:00:00.000Z",
    range: { period, since, until, effective_until: "2026-10-21", timezone: "Asia/Seoul", bucket: "day" },
    policies: { date_attribution: "recorded_terminal", project_attribution: "current_folder", price_version: "api-list-usd-2026-10-19-v1" },
    projection_status: { state: "ready", covered_since: "2026-10-01" },
    totals: summaryAggregate(),
    by_model: [modelRow],
    by_project: [
      { project_id: "folder-amber", label: "가상 프로젝트", ...statsAggregate(100) },
      { project_id: null, label: "미분류", ...statsAggregate(20) },
    ],
    series: [
      { bucket_start: "2026-10-20", provider: "unknown", model: selectedModel, label: selectedModel ?? "모델 미상", metrics: statsMetrics(100) },
      { bucket_start: "2026-10-20", project_id: "folder-amber", label: "가상 프로젝트", metrics: statsMetrics(100) },
      { bucket_start: "2026-10-20", project_id: null, label: "미분류", metrics: statsMetrics(20) },
    ],
    options: {
      providers: [{ provider: "unknown", label: "공급자 미확인" }],
      models: [
        { provider: "unknown", model: "vendor/team:model:v2", backend: "custom", label: "원문 모델" },
        { provider: "unknown", model: null, backend: "custom", label: "모델 미상" },
      ],
      projects: [{ project_id: "folder-amber", label: "가상 프로젝트" }],
      project_roster: [],
      model_rosters: [{ provider: "unknown", models: ["vendor/team:model:v2", null] }],
    },
  };
}

function dayFixture() {
  return {
    schema_version: 1,
    date: "2026-10-20",
    generated_at: "2026-10-20T03:00:00.000Z",
    as_of: "2026-10-20T03:00:00.000Z",
    totals: statsAggregate(100),
    by_model: [{ provider: "unknown", backend: "custom", model: "vendor/team:model:v2", attribution: "model", ...statsAggregate(100) }],
    by_project: [{ project_id: "folder-amber", label: "가상 프로젝트", ...statsAggregate(100) }],
    input_material: {
      basis: "observed_input_material", unit: "approximate_tokens", estimate_method: "utf16_chars_div4_ceil_v1", method: "combined_visible",
      observed_approximate_tokens: 6_833,
      observed_chars_utf16: 27_331,
      parts: [
        { category: "system_prompt", source_key: "system", raw_chars_utf16: 27_323, approximate_tokens: 6_831, share: 6_831 / 6_833, measurement: "estimate" },
        { category: "system_prompt", source_key: "history", raw_chars_utf16: null, approximate_tokens: null, share: null, measurement: "unobserved" },
        { category: "future_payload", source_key: "future", raw_chars_utf16: 8, approximate_tokens: 2, share: 2 / 6_833, measurement: "estimate" },
        { category: "harness_internal", source_key: null, raw_chars_utf16: null, approximate_tokens: null, share: null, measurement: "unobserved" },
      ],
      calibration: { status: "not_comparable", sample_count: 0, factor: null, reasons: ["missing_source_token_breakdown"] },
      coverage: { complete_samples: 1, partial_samples: 1, manifest_only_samples: 0, missing_samples: 0 },
    },
    tool_calls: 4,
  };
}

async function chooseStatsOption(dialog: Locator, page: Page, field: string, option: string) {
  await dialog.getByRole("combobox", { name: field }).click();
  await page.locator('[data-slot="select-positioner"]:not([hidden]) [data-slot="select-item"]').filter({ hasText: option }).last().click();
}

async function expectCacheSplitSummary(stats: Locator) {
  const summary = stats.locator(".usage-stats-summary");
  await expect(summary.locator(".usage-stats-summary-metric").first()).toContainText("12.7억");
  await expect(summary.locator(".usage-stats-summary-metric").first()).toContainText("캐시 읽기 12.3억+ 포함");
  await expect(summary.locator(".usage-stats-summary-metric").nth(1)).toContainText("캐시 읽기 $1,234.56+ 포함");
  await expect(summary.locator(".usage-stats-share-list")).toHaveCount(0);
  await expect(summary.locator(".usage-stats-summary-meta")).toContainText("기록 토큰 50% 환산");
}

async function expectCacheReadToggle(stats: Locator, selected: "캐시 제외" | "캐시 포함") {
  const group = stats.getByRole("group", { name: "캐시 읽기" });
  await expect(group.getByRole("button", { name: selected })).toHaveAttribute("aria-pressed", "true");
  const other = selected === "캐시 제외" ? "캐시 포함" : "캐시 제외";
  await expect(group.getByRole("button", { name: other })).toHaveAttribute("aria-pressed", "false");
}

async function expectNoStatsHorizontalOverflow(dialog: Locator, stats: Locator) {
  const widths = await Promise.all([
    dialog.evaluate(element => ({ client: element.clientWidth, scroll: element.scrollWidth })),
    stats.evaluate(element => ({ client: element.clientWidth, scroll: element.scrollWidth })),
  ]);
  expect(widths[0]!.scroll).toBeLessThanOrEqual(widths[0]!.client + 1);
  expect(widths[1]!.scroll).toBeLessThanOrEqual(widths[1]!.client + 1);
}
