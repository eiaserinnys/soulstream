import { expect, test } from './test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { installV3VisualQaRoutes } from './v3-visual-fixtures';

for (const width of [390, 1440]) {
  test(`activation keeps settings and filters at ${width}px`, async ({ page, request }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    let documents = 0;
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', req => { if (req.isNavigationRequest() && req.frame() === page.mainFrame()) documents++; });
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.addInitScript(() => {
      localStorage.setItem('soul-language', 'ko');
      localStorage.setItem('ls.webglGlass', '0');
      (window as typeof window & { documentId: string }).documentId = crypto.randomUUID();
    });
    await installV3VisualQaRoutes(page, { unifiedFolderView: true, timelineEventCount: 1 });
    await page.route('**/api/auth/config', route => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
    await page.route('**/api/auth/status', route => route.fulfill({ json: { authenticated: true, user: { email: 'qa@example.test', name: 'QA', isAdmin: true } } }));
    await page.route('**/api/user/preferences', route => route.fulfill({ json: { preferences: { appearance: 'dark', chatFontSize: 17, wallpaper: { mode: 'plain' } }, hasBackground: false, backgroundUrl: null } }));
    await page.route('**/api/config/settings', route => route.fulfill({ json: { categories: [] } }));
    await page.route('**/api/session-statistics**', route => route.fulfill({ json: overviewFixture(new URL(route.request().url()).searchParams) }));
    await page.goto('/');
    await page.getByTestId('v3-global-toolbar').getByRole('button', { name: '설정', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: '설정', exact: true })).toBeVisible();
    const documentId = await page.evaluate(() => (window as typeof window & { documentId: string }).documentId);
    const initialDocuments = documents;
    const allSettings = dialog.getByRole('button', { name: '모든 설정' });
    if (await allSettings.isVisible()) await allSettings.click();
    await dialog.getByTestId('config-category-nav').getByRole('button', { name: '세션 통계' }).click();
    const stats = dialog.locator('.usage-stats-tab');
    await dialog.getByRole('group', { name: '통계 기간' }).getByRole('button', { name: '월간' }).click();
    await stats.getByRole('combobox', { name: '모델' }).click();
    await page.getByRole('option', { name: '공급자 미확인 · 원문 모델', exact: true }).click();
    await stats.getByRole('combobox', { name: '폴더' }).click();
    await page.getByRole('option', { name: '가상 프로젝트', exact: true }).click();
    await expect.poll(async () => (await request.get('/__test/waiting-sw')).text()).toBe('waiting');
    await request.get('/__test/release-sw');
    const banner = page.locator('[data-sw-update-banner]');
    await expect(banner).toContainText('새 버전이 나왔습니다');
    expect(documents).toBe(initialDocuments);
    expect(await page.evaluate(() => (window as typeof window & { documentId: string }).documentId)).toBe(documentId);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('group', { name: '통계 기간' }).getByRole('button', { name: '월간' })).toHaveAttribute('aria-pressed', 'true');
    await expect(stats.getByRole('combobox', { name: '모델' })).toContainText('원문 모델');
    await expect(stats.getByRole('combobox', { name: '폴더' })).toContainText('가상 프로젝트');
    const assertNoOverlap = async (control: import('@playwright/test').Locator) => {
      const bannerBox = (await banner.boundingBox())!;
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x + box!.width <= bannerBox.x || bannerBox.x + bannerBox.width <= box!.x || box!.y + box!.height <= bannerBox.y || bannerBox.y + bannerBox.height <= box!.y).toBe(true);
    };
    for (const control of [dialog.getByRole('button', { name: '완료' }), dialog.getByRole('button', { name: '닫기' }), dialog.locator('.usage-stats-controls')]) {
      await assertNoOverlap(control);
    }
    if (width === 390) {
      await dialog.getByRole('button', { name: '모든 설정' }).click();
      await assertNoOverlap(dialog.getByTestId('config-category-nav'));
      await dialog.getByTestId('config-category-nav').getByRole('button', { name: '세션 통계' }).click();
    } else await assertNoOverlap(dialog.getByTestId('config-category-nav'));
    const shots = path.resolve('../.local/shots');
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, `web-config-banner-${width}.png`) });
    const otherWidth = width === 390 ? 1440 : 390;
    await page.setViewportSize({ width: otherWidth, height: otherWidth === 390 ? 844 : 1000 });
    for (const control of [dialog.getByRole('button', { name: '완료' }), dialog.getByRole('button', { name: '닫기' }), dialog.locator('.usage-stats-controls')]) {
      await assertNoOverlap(control);
    }
    await page.screenshot({ path: path.join(shots, `web-config-banner-${width}-resized-${otherWidth}.png`) });
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await dialog.getByRole('button', { name: '닫기' }).focus();
    for (let index = 0; index < 15; index++) {
      await page.keyboard.press('Tab');
      expect(await dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(documents).toBe(initialDocuments);
    await page.getByTestId('v3-global-toolbar').getByRole('button', { name: '설정', exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '완료' }).click();
    await expect(dialog).toBeHidden();
    expect(documents).toBe(initialDocuments);
    await banner.locator('[data-sw-update-action]').click();
    await expect.poll(() => documents).toBe(initialDocuments + 1);
    await expect(page.getByTestId('v3-global-toolbar')).toBeVisible();
    expect(errors).toEqual([]);
  });
}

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
