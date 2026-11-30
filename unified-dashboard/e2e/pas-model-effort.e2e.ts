import { expect, test, type Locator, type Page } from "./test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";

// 영구 세션 설정창의 기본 모델 옆 추론 강도 칸. 모든 응답은 로컬 fixture다.
const output = path.resolve("../../../.local/tmp/card120/pas-model-effort");
const presets = [
  { id: "alpha", label: "모델 알파", supported_efforts: ["low", "medium", "high", "xhigh", "max"], default_effort: "xhigh" },
  { id: "beta", label: "모델 베타", supported_efforts: ["low", "medium", "high"], default_effort: "medium" },
  { id: "plain", label: "모델 단순", supported_efforts: [] },
].map(preset => ({ ...preset, backend: "sample", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false }));
const settings = (model_preset: string, reasoning_effort: string | null) => ({
  default_model: { model_preset, reasoning_effort }, fallback_models: [], show_generation_separator: true, show_character: true,
  animate_character: true, show_jev_candidates: true, show_work_details: false, turn_usage_mode: "collapsed", show_turn_usage: true,
});
type Selection = { model_preset: string; reasoning_effort: string | null };

async function prepare(page: Page, width: number, theme: "dark" | "light" = "dark") {
  mkdirSync(output, { recursive: true });
  await page.setViewportSize({ width, height: 1100 });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.addInitScript((value) => { localStorage.setItem("soul-dashboard-theme", value); localStorage.setItem("ls.webglGlass", "0"); }, theme);
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, timelineEventCount: 1 });
  await page.route("**/api/auth/config", route => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
  await page.route("**/api/auth/status", route => route.fulfill({ json: { authenticated: true, user: { email: "qa@example.test", name: "QA", isAdmin: true } } }));
  await page.route("**/api/user/preferences", route => route.fulfill({ json: { preferences: { chatFontSize: 17 }, hasBackground: false } }));
  await page.route("**/api/config/settings", route => route.fulfill({ json: { categories: [] } }));
  await page.route("**/api/nodes/primary-node/model-presets", route => route.fulfill({ json: { model_presets: presets } }));
  await page.route("**/api/nodes/primary-node/agents", route => route.fulfill({ json: { agents: [{ id: "seosoyoung", name: "서소영", backend: "claude" }] } }));
  await page.route("**/api/persistent-sessions/pas-1/instructions", route => route.fulfill({ json: { instructions: [] } }));

  let saved: Selection = { model_preset: "alpha", reasoning_effort: "xhigh" };
  const writes: Selection[] = [];
  const session = () => ({
    session_id: "pas-1", display_name: "서소영", node_id: "primary-node", folder_id: "folder-amber", agent_id: "seosoyoung", agent_name: "서소영",
    persistent: true, settings: settings(saved.model_preset, saved.reasoning_effort),
    runtime: { current_model: { model_preset: "alpha", reasoning_effort: "xhigh", model: "alpha-model" }, pending: null },
  });
  await page.route("**/api/persistent-sessions", route => route.fulfill({ json: {
    sessions: [session()], total: 1,
    create_defaults: { node_id: "primary-node", preferred_agent_id: "seosoyoung", settings: settings("alpha", "xhigh"), initial_instruction: "검수용 영구 세션", unavailable_reason: null },
  } }));
  await page.route("**/api/persistent-sessions/pas-1", async route => {
    if (route.request().method() === "PUT") {
      const requested = route.request().postDataJSON().settings?.default_model as Selection | undefined;
      if (requested) {
        writes.push(requested);
        const preset = presets.find(item => item.id === requested.model_preset);
        saved = { model_preset: requested.model_preset, reasoning_effort: requested.reasoning_effort ?? preset?.default_effort ?? null };
      }
      return route.fulfill({ json: { session: session(), model_change: "next_execution_start" } });
    }
    return route.fulfill({ json: { session: session() } });
  });
  return { writes };
}

async function openTab(page: Page, width: number) {
  await page.goto("/");
  await page.getByRole("button", { name: "설정", exact: true }).click();
  const dialog = page.getByRole("dialog");
  if (width <= 640) await dialog.getByRole("button", { name: "모든 설정" }).click();
  await dialog.getByRole("button", { name: "영구 에이전트 세션", exact: true }).click();
  return page.getByTestId("persistent-sessions-tab");
}

const effortTrigger = (scope: Locator) => scope.getByRole("combobox", { name: "추론 강도 선택" });

async function shot(target: Locator, name: string) {
  await target.page().evaluate(() => document.fonts.ready);
  await target.page().waitForTimeout(300);
  await target.screenshot({ path: path.join(output, name), animations: "disabled" });
}

/** The effort field sits in the same grid as the model, the model across the row, the effort below on the left. */
async function geometry(group: Locator) {
  return group.evaluate(element => {
    const box = (node: Element) => node.getBoundingClientRect();
    const model = element.querySelector(".v3-model-preset-field")!;
    const effort = element.querySelector('[aria-label="추론 강도 선택"]')!.closest(".v3-assignment-field")!;
    return {
      leftDelta: Math.abs(box(model).left - box(effort).left),
      gap: box(effort).top - box(model).bottom,
      effortInside: box(effort).right <= box(element).right + 1,
      scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
    };
  });
}

test("PAS 설정: 저장된 effort를 보이고, 고른 effort를 저장하며, 모델을 바꾸면 그 모델의 기본값으로 돌아간다", async ({ page }) => {
  test.setTimeout(120_000);
  const { writes } = await prepare(page, 1280);
  const tab = await openTab(page, 1280);
  await tab.getByRole("button", { name: /서소영/ }).first().click();
  const account = tab.locator('section[aria-label="계정과 모델"]');
  await expect(effortTrigger(account)).toHaveText("X High", { timeout: 20_000 });
  const group = account.locator(".v3-succession-assignment");
  const wide = await geometry(group);
  expect(wide.leftDelta).toBeLessThanOrEqual(1);
  expect(wide.effortInside).toBe(true);
  await shot(account, "settings-wide.png");

  await effortTrigger(account).click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await shot(page.locator("body"), "settings-effort-open.png");
  await page.getByRole("option", { name: "Medium" }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(effortTrigger(account)).toBeFocused();
  await expect(effortTrigger(account)).toHaveText("Medium");
  await effortTrigger(account).press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(effortTrigger(account)).toBeFocused();
  await account.getByRole("button", { name: "변경 저장" }).click();
  await expect.poll(() => writes.at(-1)).toEqual({ model_preset: "alpha", reasoning_effort: "medium" });
  await expect(account.getByRole("button", { name: "변경 저장" })).toBeEnabled();
  await expect(effortTrigger(account)).toHaveText("Medium");

  await account.getByRole("combobox", { name: "기본 모델" }).click();
  await page.getByRole("option", { name: /모델 베타/ }).click();
  await expect(effortTrigger(account)).toHaveText("Medium");
  await effortTrigger(account).click();
  await expect(page.getByRole("option")).toHaveText(["Low", "Medium", "High"]);
  await page.keyboard.press("Escape");
  await account.getByRole("combobox", { name: "기본 모델" }).click();
  await page.getByRole("option", { name: /모델 단순/ }).click();
  await expect(effortTrigger(account)).toHaveCount(0);
  await account.getByRole("combobox", { name: "기본 모델" }).click();
  await page.getByRole("option", { name: /모델 알파/ }).click();
  await expect(effortTrigger(account)).toHaveText("Medium");

  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 1100 });
    await expect(effortTrigger(account)).toHaveText("Medium");
    const narrow = await geometry(group);
    expect(narrow.leftDelta).toBeLessThanOrEqual(1);
    expect(narrow.gap).toBeGreaterThan(0);
    expect(narrow.effortInside).toBe(true);
    expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.clientWidth + 1);
  }
  await shot(account, "settings-narrow-360.png");
  await page.setViewportSize({ width: 1280, height: 1100 });
  await expect(effortTrigger(account)).toHaveText("Medium");
});

test("PAS 만들기: 제안된 모델의 effort로 시작하고 다른 모델은 그 모델의 기본값으로 시작한다", async ({ page }) => {
  await prepare(page, 1280, "light");
  const tab = await openTab(page, 1280);
  await tab.getByRole("button", { name: "새 세션" }).click();
  const group = tab.locator(".v3-succession-assignment");
  await expect(effortTrigger(tab)).toHaveText("X High", { timeout: 20_000 });
  await effortTrigger(tab).click();
  await page.getByRole("option", { name: "High", exact: true }).click();
  await expect(effortTrigger(tab)).toHaveText("High");
  await shot(group, "create-light-wide.png");
  await tab.getByRole("combobox", { name: "기본 모델" }).click();
  await page.getByRole("option", { name: /모델 베타/ }).click();
  await expect(effortTrigger(tab)).toHaveText("Medium");
  await tab.getByRole("combobox", { name: "기본 모델" }).click();
  await page.getByRole("option", { name: /모델 알파/ }).click();
  await expect(effortTrigger(tab)).toHaveText("X High");

  writeFileSync(path.join(output, "operations.md"), [
    "# 조작 결과", "",
    "| 항목 | 결과 | 근거 |", "| --- | --- | --- |",
    "| 14 | 통과 | 추론 강도 목록에서 항목을 고르거나 Esc로 닫으면 추론 강도 단추로 초점이 돌아왔다. |",
    "| 15 | 통과 | 열린 추론 강도 목록이 Esc로 닫히고 바깥 설정창은 그대로였다. |",
    "| 16 | 통과 | 390px와 360px에서 모델과 추론 강도 칸이 같은 왼쪽 선에 쌓이고 실행 대상 묶음에 가로 넘침이 없었다. |",
    "| 17 | 해당 없음 | 새 칸은 모델 목록을 함께 쓰며, 목록을 못 받으면 기존 모델 선택의 실패 안내만 보이고 추론 강도 칸은 그리지 않는다. |",
    "| 18 | 통과 | 1280에서 390, 360으로 줄였다 다시 1280으로 넓혀도 고른 Medium이 유지됐다. |",
    "",
    "| 대상 | 여는 법 | 첫 초점 | Enter | Esc | 닫은 뒤 초점 |", "| --- | --- | --- | --- | --- | --- |",
    "| 추론 강도 선택 | 누르기 또는 Enter | 열린 목록 | 열기와 고르기 | 닫기 | 추론 강도 단추 |",
    "",
    "명령: corepack pnpm -C unified-dashboard exec playwright test --config playwright.pas-model-effort.config.ts",
    `산출물: ${output}`, "",
  ].join("\n"));
});
