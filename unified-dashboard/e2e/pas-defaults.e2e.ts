import { expect, test, type Locator } from "./test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";
import { longModelLabel, openSettings, prepareShotPage, settingsLanguages, shootDialog, shotNodes, shotsDir, shotThemes, shotWidths, type SettingsLanguage } from "./pas-settings-shots";
import { expectFooterAtEnd, expectSelectableText, expectUnselectableChrome, footerWidths } from "./pas-settings-footer";
import { expectedModelRowLayout, expectedSwitchRowLayout, measureModelRows, measureSwitchRows, operateSelect, modelRowLayout, switchRowLayout } from "./pas-settings-geometry";

// 실제 설정창 검수 시나리오를 리포 시험으로 옮긴다. 모든 응답은 로컬 fixture다.
const output = shotsDir("../../../.local/tmp/card1836/pas-defaults-web/shots");
const presets = [
  { id: "alpha", label: "모델 알파", supported_efforts: ["low", "high"] },
  { id: "beta", label: "모델 베타", supported_efforts: ["medium", "high"] },
  { id: "gamma", label: "모델 감마", supported_efforts: ["high"] },
  { id: "delta", label: "모델 델타", supported_efforts: [] },
].map(preset => ({ ...preset, backend: "sample", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false }));
const settingsValue = () => ({ model_preset: "alpha", fallback_models: [
  { model_preset: "beta", reasoning_effort: "medium" },
  { model_preset: "gamma", reasoning_effort: "high" },
  { model_preset: "delta", reasoning_effort: null },
] });
type Value = ReturnType<typeof settingsValue>;
const footerNames = ["대체 추가", "다시 불러오기", "저장"];
async function measure(form: Locator) {
  const measured = await measureModelRows(form, footerNames);
  const stacked = await form.evaluate(() => window.innerWidth < 640);
  const { rows, footer } = measured;
  return {
    layout: modelRowLayout(measured, stacked),
    between: rows.slice(1).map((row, index) => row.box.top - rows[index]!.box.bottom),
    below: rows.map(row => row.selects[0]!.top - row.nameBox.bottom),
    toFooter: footer[0]!.top - rows.at(-1)!.box.bottom,
    buttonCenters: rows.map(row => row.buttons.map(button => button.top + button.height / 2)),
  };
}
function expectAttached(result: Awaited<ReturnType<typeof measure>>, names: string[], missingModel = false) {
  expect(result.layout).toEqual({ ...expectedModelRowLayout(names), equalRowHeights: !missingModel });
  for (const gap of result.between) expect(gap).toBeCloseTo(24, 0);
  for (const gap of result.below) {
    expect(gap).toBeGreaterThanOrEqual(8);
    expect(gap).toBeLessThan(24);
  }
  expect(result.toFooter).toBeCloseTo(16, 0);
}
const allRows = ["기본", "대체 1", "대체 2", "대체 3"];

test("실제 설정창의 로딩, 편집, 실패와 반응형 배치", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 1500 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.addInitScript(() => { if (!localStorage.getItem("soul-dashboard-theme")) localStorage.setItem("soul-dashboard-theme", "dark"); localStorage.setItem("ls.webglGlass", "0"); });
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, timelineEventCount: 1 });
  await page.route("**/api/auth/config", route => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
  await page.route("**/api/auth/status", route => route.fulfill({ json: { authenticated: true, user: { email: "qa@example.test", name: "QA", isAdmin: true } } }));
  await page.route("**/api/user/preferences", route => route.fulfill({ json: { preferences: { chatFontSize: 17 }, hasBackground: false } }));
  await page.route("**/api/health", route => route.fulfill({ json: { healthy: true, ready: true, draining: false, build_id: "dev" } }));
  await page.route("**/api/config/settings", route => route.fulfill({ json: { categories: [] } }));
  await page.route("**/api/persistent-sessions", route => route.fulfill({ json: { sessions: [], total: 0, create_defaults: { node_id: "primary-node" } } }));
  await page.route("**/api/nodes/primary-node/model-presets", route => route.fulfill({ json: { model_presets: presets } }));

  let value: Value = { model_preset: "alpha", fallback_models: [] }, source = "catalog", version = 1;
  let getStatus = 200, putStatus = 200, holdGet = true, releaseGet!: () => void;
  const gate = new Promise<void>(resolve => { releaseGet = resolve; });
  await page.route("**/api/admin/settings/persistent-defaults", async route => {
    if (route.request().method() === "PUT") {
      if (putStatus === 409) return route.fulfill({ status: 409, json: { message: "version conflict" } });
      if (putStatus === 422) return route.fulfill({ status: 422, json: { detail: { error: { message: "대체 모델 값이 잘못되었습니다." } } } });
      value = route.request().postDataJSON().value as Value; source = "settings"; version += 1;
      return route.fulfill({ json: { value, source, version } });
    }
    if (holdGet) await gate;
    if (getStatus !== 200) return route.fulfill({ status: getStatus, body: "upstream unavailable" });
    return route.fulfill({ json: { value, source, version } });
  });
  const form = page.getByRole("form", { name: "영구 세션 기본 모델" });
  const dialog = page.locator(".config-dialog:visible").first();
  async function shot(name: string) {
    await expect(page.getByText("Failed to fetch settings")).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    await dialog.screenshot({ path: path.join(output, name), animations: "disabled" });
  }
  async function reload() {
    await form.getByRole("button", { name: "다시 불러오기" }).click();
  }
  await page.goto("/");
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("button", { name: "영구 세션 기본 모델", exact: true }).click();
  await expect(form.getByText("불러오는 중…")).toBeVisible();
  await expect(form.getByRole("button", { name: "다시 불러오기" })).toHaveCount(0);
  await expect(form.getByRole("button", { name: "저장", exact: true })).toHaveCount(0);
  await shot("loading.png");
  holdGet = false; releaseGet();
  await expect(form.getByText("카탈로그 기본값을 쓰는 중")).toBeVisible();
  await expect(dialog.getByText("새 영구 세션이 쓸 기본 모델과 대체 순서를 정합니다. 이미 있는 세션은 바뀌지 않습니다.")).toBeVisible();
  expectAttached(await measure(form), ["기본"]);
  await shot("wide-catalog.png");

  value = settingsValue(); source = "settings";
  await reload();
  await expect(form.getByText("저장한 설정을 쓰는 중")).toBeVisible();
  await expect(form.locator("fieldset")).toHaveCount(4);
  await expect(form.getByRole("button", { name: "대체 추가" })).toBeDisabled();
  const widths = await Promise.all([form.getByLabel("기본 모델").boundingBox(), form.getByLabel("대체 1 모델").boundingBox()]);
  expect(Math.abs(widths[0]!.x - widths[1]!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(widths[0]!.width - widths[1]!.width)).toBeLessThanOrEqual(1);
  const wideGeometry = await measure(form);
  expectAttached(wideGeometry, allRows);
  await shot("wide-settings.png");

  await form.getByRole("button", { name: "대체 2 위로" }).click();
  await form.getByRole("button", { name: "저장", exact: true }).click();
  await expect(form.getByRole("status")).toHaveText("저장했습니다.");
  await form.getByRole("button", { name: "저장", exact: true }).scrollIntoViewIfNeeded();
  await shot("saved.png");
  await form.getByRole("button", { name: "대체 1 제거" }).click();
  await expect(form.getByRole("status")).toHaveCount(0);
  putStatus = 409;
  await form.getByRole("button", { name: "저장", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("다른 곳에서 먼저 바뀌었습니다");
  await expect(form.getByRole("button", { name: "저장", exact: true })).toBeDisabled();
  await form.getByRole("button", { name: "저장", exact: true }).scrollIntoViewIfNeeded();
  await shot("conflict.png");
  putStatus = 422; await reload();
  await form.getByRole("button", { name: "대체 1 제거" }).click();
  await form.getByRole("button", { name: "저장", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("대체 모델 값이 잘못되었습니다.");

  getStatus = 503; await reload();
  await expect(form.getByRole("alert")).toHaveText("기본 모델 설정을 불러오지 못했습니다 (503)");
  await expect(form.getByRole("button", { name: "저장", exact: true })).toBeDisabled();
  await shot("load-failed.png");
  getStatus = 200; putStatus = 200; value = { ...settingsValue(), model_preset: "retired-model-2025" };
  await reload();
  await expect(form.getByLabel("기본 모델")).toHaveText("retired-model-2025");
  await expect(form.getByText("이 노드 목록에 없음")).toHaveCount(1);
  await expect(form.getByLabel("기본 모델")).not.toContainText("이 노드 목록에 없음");
  expectAttached(await measure(form), allRows, true);
  await shot("missing-model.png");

  await page.setViewportSize({ width: 360, height: 1800 });
  await expect.poll(async () => (await measure(form)).layout.buttonsOnLine).toBe(true);
  expectAttached(await measure(form), allRows, true);
  value = settingsValue(); await reload();
  await page.setViewportSize({ width: 360, height: 1800 });
  await expect(form.getByText("저장한 설정을 쓰는 중")).toBeVisible();
  await expect(form.getByLabel("기본 모델")).toHaveText("모델 알파");
  await expect(form).toHaveAttribute("aria-busy", "false");
  const geometry = await measure(form);
  expectAttached(geometry, allRows);
  await shot("narrow-settings.png");
  const model = form.getByLabel("기본 모델");
  await model.focus(); await model.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape"); await expect(model).toBeFocused();
  await page.keyboard.press("Tab"); await expect(form.getByRole("combobox", { name: "기본 추론 강도" })).toBeFocused();
  for (const name of ["대체 1 위로", "대체 1 아래로", "대체 1 제거"]) {
    await page.keyboard.press("Tab"); await expect(form.getByRole("button", { name })).toBeFocused();
  }
  await page.keyboard.press("Tab"); await expect(form.getByLabel("대체 1 모델")).toBeFocused();
  await form.getByRole("button", { name: "대체 2 위로" }).click();
  await page.setViewportSize({ width: 1280, height: 1500 });
  await expect(form.getByLabel("대체 1 모델")).toContainText("모델 감마");
  await page.setViewportSize({ width: 360, height: 1800 });
  await expect(form.getByLabel("대체 1 모델")).toContainText("모델 감마");
  await page.setViewportSize({ width: 1280, height: 1500 });
  value = settingsValue(); await reload();
  await page.evaluate(() => localStorage.setItem("soul-dashboard-theme", "light"));
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.reload();
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("button", { name: "영구 세션 기본 모델", exact: true }).click();
  await expect(form.getByText("저장한 설정을 쓰는 중")).toBeVisible();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await shot("light-settings.png");
  writeFileSync(path.join(output, "operations.md"), `# 실제 설정창 조작 결과\n\n| 항목 | 결과 | 근거 |\n| --- | --- | --- |\n| 14 | 통과 | 선택기를 Esc로 닫은 뒤 연 단추로 초점이 돌아왔다. |\n| 15 | 통과 | 360px에서 Tab은 기본 모델, 기본 추론 강도, 대체 1의 위로·아래로·제거, 대체 1 모델 순서이며 Esc로 목록을 닫았다. |\n| 16 | 통과 | 360px 아이콘 단추 세로 가운데 ${JSON.stringify(geometry.buttonCenters)}, 가로 넘침 없음. |\n| 17 | 통과 | 409, 422, 503 오류와 다시 불러오기를 확인했다. |\n| 18 | 통과 | 순서를 바꾼 뒤 360→1280→360px 전환에도 초안이 유지됐다. |\n\n| 대상 | 여는 법 | 첫 초점 | Enter | Esc | 닫은 뒤 초점 |\n| --- | --- | --- | --- | --- | --- |\n| 모델 선택 | 선택 단추 | 열린 목록 | 열기 | 닫기 | 선택 단추 |\n\n간격: 넓은 폭 이름-고르기 ${JSON.stringify(wideGeometry.below)}px, 행 사이 ${JSON.stringify(wideGeometry.between)}px; 360px 이름-고르기 ${JSON.stringify(geometry.below)}px, 행 사이 ${JSON.stringify(geometry.between)}px.\n\n명령: corepack pnpm -C unified-dashboard exec playwright test --config playwright.pas-defaults.config.ts\n`);
});

const sceneRows = [
  { model_preset: "claude-sigma", reasoning_effort: "xhigh" },
  { model_preset: "codex-6.2-quebec", reasoning_effort: "high" },
  { model_preset: "gemini-4-papa", reasoning_effort: null },
  { model_preset: "opencode-flash-free", reasoning_effort: null },
];
const defaultScenes = [
  { name: "defaults-one", rows: 1 },
  { name: "defaults-three", rows: 3 },
  { name: "defaults-max", rows: 4 },
  { name: "defaults-loading", rows: 1, hold: true },
  { name: "defaults-failed", rows: 1, status: 503 },
] as const;

test("화면 캡처: 영구 세션 기본 모델 탭", async ({ browser }) => {
  test.setTimeout(480_000);
  for (const theme of shotThemes) for (const width of shotWidths) {
    for (const scene of defaultScenes) {
      const context = await browser.newContext({ locale: "ko-KR", serviceWorkers: "block" });
      const page = await context.newPage();
      await prepareShotPage(page, width, theme);
      await page.route("**/api/persistent-sessions", route => route.fulfill({ json: { sessions: [], total: 0, create_defaults: { node_id: shotNodes[0] } } }));
      await page.route("**/api/admin/settings/persistent-defaults", async route => {
        if ("hold" in scene) return;
        if ("status" in scene) return route.fulfill({ status: scene.status, body: "upstream unavailable" });
        const [first, ...rest] = sceneRows.slice(0, scene.rows);
        return route.fulfill({ json: { value: { ...first, fallback_models: rest }, source: "settings", version: 3 } });
      });
      const dialog = await openSettings(page, "영구 세션 기본 모델");
      const form = dialog.getByRole("form", { name: "영구 세션 기본 모델" });
      if ("hold" in scene) await expect(form.getByText("불러오는 중…")).toBeVisible();
      else if ("status" in scene) await expect(form.getByRole("alert")).toBeVisible();
      else await expect(form.getByRole("combobox", { name: scene.rows === 4 ? "대체 3 모델" : "기본 모델", exact: true })).toContainText(scene.rows === 4 ? longModelLabel : "Claude - Opus");
      await shootDialog(page, output, `${scene.name}-${width}-${theme}`, { full: true });
      await context.close();
    }
  }
});

test("화면 캡처: 설정 행을 함께 쓰는 화면과 읽기 탭", async ({ browser }) => {
  test.setTimeout(240_000);
  const rows: Record<string, unknown> = {};
  for (const theme of shotThemes) for (const width of shotWidths) {
    const context = await browser.newContext({ locale: "ko-KR", serviceWorkers: "block" });
    const page = await context.newPage();
    await prepareShotPage(page, width, theme);
    const dialog = await openSettings(page, "화면과 읽기");
    const row = dialog.getByTestId("config-field-row").filter({ hasText: "영구" }).first();
    await row.scrollIntoViewIfNeeded();
    rows[`${width}-${theme}`] = await row.evaluate((element) => {
      const label = element.querySelector(":scope > div > div > :first-child")!;
      const control = element.children[1]!;
      const box = (node: Element) => { const r = node.getBoundingClientRect(); return [r.x, r.width, r.height].map(Math.round); };
      return { row: box(element), label: box(label), labelFont: getComputedStyle(label).font, control: box(control), padding: getComputedStyle(element).padding };
    });
    await shootDialog(page, output, `appearance-${width}-${theme}`);
    await context.close();
  }
  writeFileSync(path.join(output, "appearance-rows.json"), `${JSON.stringify(rows, null, 2)}\n`);
});

test("모델 순서 행은 이름 아래 한 줄에 고르기와 아이콘 단추를 두고, 좁으면 단추를 이름 줄 끝에 둔다", async ({ browser }) => {
  test.setTimeout(240_000);
  const measurements: Record<string, unknown> = {};
  for (const width of [1440, 768, 390, 360]) {
    const context = await browser.newContext({ locale: "ko-KR", serviceWorkers: "block" });
    const page = await context.newPage();
    await prepareShotPage(page, width, "dark");
    await page.route("**/api/persistent-sessions", route => route.fulfill({ json: { sessions: [], total: 0, create_defaults: { node_id: shotNodes[0] } } }));
    const [first, ...rest] = sceneRows;
    await page.route("**/api/admin/settings/persistent-defaults", route => route.fulfill({ json: { value: { ...first, fallback_models: rest }, source: "settings", version: 3 } }));
    const dialog = await openSettings(page, "영구 세션 기본 모델");
    const form = dialog.getByRole("form", { name: "영구 세션 기본 모델" });
    await expect(form.getByRole("button", { name: "저장", exact: true })).toBeVisible();
    await expect(form).toContainText(longModelLabel);
    const measured = await measureModelRows(form, ["대체 추가", "다시 불러오기", "저장"]);
    measurements[width] = measured;
    expect(modelRowLayout(measured, width < 640), `${width}: ${JSON.stringify(measured)}`).toEqual(expectedModelRowLayout(["기본", "대체 1", "대체 2", "대체 3"]));
    if (width === 1440 || width === 360) {
      for (const label of ["기본 모델", "기본 추론 강도"]) {
        measurements[`popup-${label}-${width}`] = await operateSelect(form.getByRole("combobox", { name: label, exact: true }));
      }
      for (const [pressed, focused] of [["대체 1 아래로", "대체 2 아래로"], ["대체 2 아래로", "대체 3 위로"], ["대체 3 제거", "대체 2 제거"], ["대체 2 제거", "대체 1 제거"]]) {
        await form.getByRole("button", { name: pressed, exact: true }).click();
        await expect(form.getByRole("button", { name: focused, exact: true })).toBeFocused();
      }
      await form.getByRole("button", { name: "대체 1 제거", exact: true }).click();
      await expect(form.getByRole("combobox", { name: "기본 모델", exact: true })).toBeFocused();
    }
    await context.close();
  }
  writeFileSync(path.join(output, "default-model-rows.json"), `${JSON.stringify(measurements, null, 2)}\n`);
});

test("바닥 단추는 네 언어 모두 한 줄 끝 정렬이다", async ({ browser }) => {
  const measurements: Record<string, unknown> = {};
  test.setTimeout(240_000);
  const [first, ...rest] = sceneRows.slice(0, 3);
  for (const language of Object.keys(settingsLanguages) as SettingsLanguage[]) {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    await prepareShotPage(page, 1440, "dark");
    await page.route("**/api/persistent-sessions", route => route.fulfill({ json: { sessions: [], total: 0, create_defaults: { node_id: shotNodes[0] } } }));
    await page.route("**/api/admin/settings/persistent-defaults", route => route.fulfill({ json: { value: { ...first, fallback_models: rest }, source: "settings", version: 3 } }));
    const dialog = await openSettings(page, settingsLanguages[language].defaults, language);
    const form = dialog.locator("form");
    await expect(form.locator("fieldset")).toHaveCount(3);
    for (const width of footerWidths) {
      await page.setViewportSize({ width, height: 900 });
      measurements[`${language} ${width}`] = await expectFooterAtEnd(form, 3, width, `${language} ${width}`);
      await shootDialog(page, output, `defaults-footer-${language}-${width}`, { full: true });
    }
    await context.close();
  }
  writeFileSync(path.join(output, "defaults-footer.json"), `${JSON.stringify(measurements, null, 2)}\n`);
});

test("오류 문구는 끌어 선택되고 행 이름과 단추는 선택되지 않는다", async ({ browser }) => {
  test.setTimeout(240_000);
  const [first, ...rest] = sceneRows.slice(0, 3);
  const payload = { value: { ...first, fallback_models: rest }, source: "settings", version: 3 };
  for (const width of [1440, 360]) {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    await prepareShotPage(page, width, "dark");
    let getStatus = 503, putStatus = 409;
    await page.route("**/api/persistent-sessions", route => route.fulfill({ json: { sessions: [], total: 0, create_defaults: { node_id: shotNodes[0] } } }));
    await page.route("**/api/admin/settings/persistent-defaults", route => {
      if (route.request().method() === "PUT") {
        return route.fulfill({ status: putStatus, json: { detail: { error: { message: "대체 모델 값이 잘못되었습니다." } } } });
      }
      return getStatus === 200 ? route.fulfill({ json: payload }) : route.fulfill({ status: getStatus, body: "upstream unavailable" });
    });
    const dialog = await openSettings(page, "영구 세션 기본 모델");
    const form = dialog.locator("form");
    const alert = form.getByRole("alert");
    const reload = form.getByRole("button", { name: "다시 불러오기" });
    const save = form.getByRole("button", { name: "저장", exact: true });
    await expect(alert).toContainText("(503)");
    await expectSelectableText(alert, `load ${width}`);
    await shootDialog(page, output, `defaults-error-load-${width}`, { full: true });
    getStatus = 200;
    for (const [status, name, text] of [[409, "conflict", "다른 곳에서 먼저 바뀌었습니다"], [422, "rejected", "대체 모델 값이 잘못되었습니다."]] as const) {
      putStatus = status;
      await reload.click();
      await form.getByRole("button", { name: "대체 1 제거" }).click();
      await save.click();
      await expect(alert).toContainText(text);
      await expectSelectableText(alert, `${name} ${width}`);
      await shootDialog(page, output, `defaults-error-${name}-${width}`, { full: true });
    }
    await expectUnselectableChrome(form);
    await context.close();
  }
});

test("화면과 읽기의 스위치는 모든 폭에서 이름표와 같은 줄 오른쪽 끝이다", async ({ browser }) => {
  test.setTimeout(240_000);
  for (const width of shotWidths) {
    const context = await browser.newContext({ locale: "ko-KR", serviceWorkers: "block" });
    const page = await context.newPage();
    await prepareShotPage(page, width, "dark");
    const dialog = await openSettings(page, "화면과 읽기");
    const row = dialog.getByTestId("config-field-row").filter({ hasText: "영구" }).first();
    await row.scrollIntoViewIfNeeded();
    const measured = await measureSwitchRows(dialog.locator(".config-detail"));
    expect(switchRowLayout(measured), `${width}: ${JSON.stringify(measured)}`).toEqual(expectedSwitchRowLayout(["시작할 때 영구 세션으로 열기"]));
    await context.close();
  }
});
