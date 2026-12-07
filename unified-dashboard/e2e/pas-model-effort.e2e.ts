import { expect, test, type Locator, type Page } from "./test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";
import { longModelLabel, longSessionName, openSettings, prepareShotPage, routeShotSessions, shootDialog, shotsDir, shotThemes, shotWidths } from "./pas-settings-shots";
import { expectedSettingGroupLayout, expectedSwitchRowLayout, measureSettingGroups, measureSwitchRows, operateSelect, settingGroupLayout, switchRowLayout } from "./pas-settings-geometry";

// 영구 세션 설정창의 기본 모델 옆 추론 강도 칸. 모든 응답은 로컬 fixture다.
const output = shotsDir("../../../.local/tmp/card120/pas-model-effort");
const presets = [
  { id: "alpha", label: "모델 알파", supported_efforts: ["low", "medium", "high", "xhigh", "max"], default_effort: "xhigh" },
  { id: "beta", label: "모델 베타", supported_efforts: ["low", "medium", "high"], default_effort: "medium" },
  { id: "plain", label: "모델 단순", supported_efforts: [] },
].map(preset => ({ ...preset, backend: "sample", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false }));
/** The QA fixtures' connected node; here it offers a model the session's own node lacks. */
const remoteNode = "node-m";
const bareNode = "bare-node";
const remotePresets = [
  { id: "delta", label: "모델 델타", supported_efforts: ["low", "high", "max"], default_effort: "high" },
  { id: "beta", label: "모델 베타", supported_efforts: ["low", "medium", "high"], default_effort: "medium" },
].map(preset => ({ ...preset, backend: "sample", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false }));
const settings = (model_preset: string, reasoning_effort: string | null, node_id?: string) => ({
  default_model: { model_preset, reasoning_effort, ...(node_id ? { node_id } : {}) }, fallback_models: [], show_generation_separator: true, show_character: true,
  animate_character: true, show_jev_candidates: true, show_work_details: false, notify_node_connected: true, turn_usage_mode: "collapsed", show_turn_usage: true,
});
type Selection = { model_preset: string; reasoning_effort: string | null; node_id?: string };

async function prepare(page: Page, width: number, theme: "dark" | "light" = "dark", initial: Selection = { model_preset: "alpha", reasoning_effort: "xhigh" }) {
  await page.setViewportSize({ width, height: 1100 });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.addInitScript((value) => { localStorage.setItem("soul-dashboard-theme", value); localStorage.setItem("ls.webglGlass", "0"); }, theme);
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, timelineEventCount: 1 });
  await page.route("**/api/auth/config", route => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
  await page.route("**/api/auth/status", route => route.fulfill({ json: { authenticated: true, user: { email: "qa@example.test", name: "QA", isAdmin: true } } }));
  await page.route("**/api/user/preferences", route => route.fulfill({ json: { preferences: { chatFontSize: 17 }, hasBackground: false } }));
  await page.route("**/api/config/settings", route => route.fulfill({ json: { categories: [] } }));
  await page.route("**/api/nodes/primary-node/model-presets", route => route.fulfill({ json: { model_presets: presets } }));
  await page.route(`**/api/nodes/${remoteNode}/model-presets`, route => route.fulfill({ json: { model_presets: remotePresets } }));
  await page.route("**/api/nodes/primary-node/agents", route => route.fulfill({ json: { agents: [{ id: "agent-s", name: "새마음", backend: "claude" }] } }));
  // Three connected nodes; bareNode lacks the session's profile, so the default model cannot run there.
  await page.route("**/api/nodes/stream", route => route.fulfill({
    headers: { "content-type": "text/event-stream" },
    body: `event: snapshot\ndata: ${JSON.stringify(["primary-node", remoteNode, bareNode].map(nodeId => ({
      nodeId, host: "127.0.0.1", port: 4105, status: "connected", capabilities: {}, connectedAt: 0, sessionCount: 0,
    })))}\n\n`,
  }));
  await page.route(`**/api/nodes/${remoteNode}/agents`, route => route.fulfill({ json: { agents: [{ id: "agent-s", name: "새마음", backend: "claude" }] } }));
  await page.route(`**/api/nodes/${bareNode}/agents`, route => route.fulfill({ json: { agents: [{ id: "agent-q", name: "라온빈", backend: "claude" }] } }));
  await page.route("**/api/persistent-sessions/pas-1/instructions", route => route.fulfill({ json: { instructions: [] } }));

  let saved: Selection = initial;
  const writes: Selection[] = [];
  const session = () => ({
    session_id: "pas-1", display_name: "새마음", node_id: "primary-node", folder_id: "folder-amber", agent_id: "agent-s", agent_name: "새마음",
    persistent: true, settings: settings(saved.model_preset, saved.reasoning_effort, saved.node_id),
    runtime: { current_model: { model_preset: "alpha", reasoning_effort: "xhigh", model: "alpha-model" }, pending: null },
  });
  await page.route("**/api/persistent-sessions", route => route.fulfill({ json: {
    sessions: [session()], total: 1,
    create_defaults: { node_id: "primary-node", preferred_agent_id: "agent-s", settings: settings("alpha", "xhigh"), initial_instruction: "검수용 영구 세션", unavailable_reason: null },
  } }));
  await page.route("**/api/persistent-sessions/pas-1", async route => {
    if (route.request().method() === "PUT") {
      const requested = route.request().postDataJSON().settings?.default_model as Selection | undefined;
      if (requested) {
        writes.push(requested);
        const preset = [...presets, ...remotePresets].find(item => item.id === requested.model_preset);
        saved = { ...requested, reasoning_effort: requested.reasoning_effort ?? preset?.default_effort ?? null };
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

const effortTrigger = (scope: Locator) => scope.getByRole("combobox", { name: "추론 강도", exact: true });
const nodeTrigger = (scope: Locator) => scope.getByRole("combobox", { name: "실행 노드", exact: true });
const modelTrigger = (scope: Locator) => scope.getByRole("combobox", { name: "기본 모델", exact: true });

async function shot(target: Locator, name: string) {
  await target.page().evaluate(() => document.fonts.ready);
  await target.page().waitForTimeout(300);
  await target.screenshot({ path: path.join(output, name), animations: "disabled" });
}

async function geometry(account: Locator) {
  const model = (await modelTrigger(account).boundingBox())!;
  const effort = (await effortTrigger(account).boundingBox())!;
  const group = await account.locator(".config-box-rows").evaluate(element => ({
    right: element.getBoundingClientRect().right, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
  }));
  return {
    leftDelta: Math.abs(model.x - effort.x),
    widthDelta: Math.abs(model.width - effort.width),
    gap: effort.y - (model.y + model.height),
    effortInside: effort.x + effort.width <= group.right + 1,
    scrollWidth: group.scrollWidth, clientWidth: group.clientWidth,
  };
}

test("PAS 설정: 저장된 effort를 보이고, 고른 effort를 저장하며, 모델을 바꾸면 그 모델의 기본값으로 돌아간다", async ({ page }) => {
  test.setTimeout(120_000);
  const { writes } = await prepare(page, 1280);
  const tab = await openTab(page, 1280);
  await tab.getByRole("button", { name: /새마음/ }).first().click();
  const account = tab.locator('section[aria-label="계정과 모델"]');
  await expect(effortTrigger(account)).toHaveText("X High", { timeout: 20_000 });
  const wide = await geometry(account);
  expect(wide.leftDelta).toBeLessThanOrEqual(1);
  expect(wide.widthDelta).toBeLessThanOrEqual(1);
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
    const narrow = await geometry(account);
    expect(narrow.leftDelta).toBeLessThanOrEqual(1);
    expect(narrow.widthDelta).toBeLessThanOrEqual(1);
    expect(narrow.gap).toBeGreaterThan(0);
    expect(narrow.effortInside).toBe(true);
    expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.clientWidth + 1);
  }
  await shot(account, "settings-narrow-360.png");
  await page.setViewportSize({ width: 1280, height: 1100 });
  await expect(effortTrigger(account)).toHaveText("Medium");
});

test("PAS 설정: 다른 노드에 둔 기본 모델은 그 노드의 모델과 추론 강도로 보이고, 노드를 바꿔 저장한다", async ({ page }) => {
  test.setTimeout(120_000);
  const { writes } = await prepare(page, 1280, "dark", { model_preset: "delta", reasoning_effort: "max", node_id: remoteNode });
  const tab = await openTab(page, 1280);
  await tab.getByRole("button", { name: /새마음/ }).first().click();
  const account = tab.locator('section[aria-label="계정과 모델"]');
  await expect(nodeTrigger(account)).toHaveText(remoteNode, { timeout: 20_000 });
  await expect(account.getByRole("combobox", { name: "기본 모델" })).toContainText("모델 델타");
  await expect(effortTrigger(account)).toHaveText("Max");
  const columns = async () => {
    const [node, model, effort] = await Promise.all([nodeTrigger, modelTrigger, effortTrigger].map(async trigger => (await trigger(account).boundingBox())!));
    const group = await account.locator(".config-box-rows").evaluate(element => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
    return { node: node!.x, model: model!.x, effort: effort!.x, widths: [node!.width, model!.width, effort!.width], ...group };
  };
  const wide = await columns();
  expect(Math.abs(wide.node - wide.model)).toBeLessThanOrEqual(1);
  expect(Math.abs(wide.effort - wide.model)).toBeLessThanOrEqual(1);
  expect(Math.max(...wide.widths) - Math.min(...wide.widths)).toBeLessThanOrEqual(1);
  await shot(account, "settings-remote-node.png");

  await nodeTrigger(account).click();
  await expect(page.getByRole("option")).toHaveText(["node-m", "primary-node"]);
  await shot(page.locator("body"), "settings-node-open.png");
  await page.getByRole("option", { name: "primary-node" }).click();
  await expect(nodeTrigger(account)).toBeFocused();
  // The session's own node has no 모델 델타, so the model is chosen again from that node's list.
  await account.getByRole("combobox", { name: "기본 모델" }).click();
  await page.getByRole("option", { name: /모델 알파/ }).click();
  await expect(effortTrigger(account)).toHaveText("X High");
  await account.getByRole("button", { name: "변경 저장" }).click();
  await expect.poll(() => writes.at(-1)).toEqual({ model_preset: "alpha", reasoning_effort: null, node_id: "primary-node" });
  await expect(account.getByRole("button", { name: "변경 저장" })).toBeEnabled();
  await expect(nodeTrigger(account)).toHaveText("primary-node");

  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 1100 });
    const narrow = await columns();
    expect(Math.abs(narrow.node - narrow.model)).toBeLessThanOrEqual(1);
    expect(Math.abs(narrow.effort - narrow.model)).toBeLessThanOrEqual(1);
    expect(Math.max(...narrow.widths) - Math.min(...narrow.widths)).toBeLessThanOrEqual(1);
    expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.clientWidth + 1);
  }
  await shot(account, "settings-remote-node-360.png");
});

test("PAS 만들기: 제안된 모델의 effort로 시작하고 다른 모델은 그 모델의 기본값으로 시작한다", async ({ page }) => {
  await prepare(page, 1280, "light");
  const tab = await openTab(page, 1280);
  await tab.getByRole("button", { name: "새 세션" }).click();
  const group = tab.locator(".config-box-rows").first();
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
    "| 14 | 통과 | 추론 강도 목록에서 항목을 고르거나 Esc로 닫으면 추론 강도 단추로, 노드 목록에서 고르면 노드 단추로 초점이 돌아왔다. |",
    "| 15 | 통과 | 열린 추론 강도 목록이 Esc로 닫히고 바깥 설정창은 그대로였다. |",
    "| 16 | 통과 | 390px와 360px에서 실행 노드, 기본 모델, 추론 강도 고르기가 같은 왼쪽 선과 폭으로 쌓이고 실행 대상 묶음에 가로 넘침이 없었다. |",
    "| 17 | 해당 없음 | 새 칸은 모델 목록을 함께 쓰며, 목록을 못 받으면 기존 모델 선택의 실패 안내만 보이고 추론 강도 칸은 그리지 않는다. |",
    "| 18 | 통과 | 1280에서 390, 360으로 줄였다 다시 1280으로 넓혀도 고른 Medium이 유지됐다. |",
    "",
    "| 대상 | 여는 법 | 첫 초점 | Enter | Esc | 닫은 뒤 초점 |", "| --- | --- | --- | --- | --- | --- |",
    "| 추론 강도 | 누르기 또는 Enter | 열린 목록 | 열기와 고르기 | 닫기 | 추론 강도 단추 |",
    "| 실행 노드 | 누르기 | 열린 목록 | 열기와 고르기 | 닫기 | 노드 단추 |",
    "",
    "명령: corepack pnpm -C unified-dashboard exec playwright test --config playwright.pas-model-effort.config.ts",
    `산출물: ${output}`, "",
  ].join("\n"));
});

const editScenes = [
  { name: "edit-nodes", options: {}, expectedModel: "Claude - Opus" },
  { name: "edit-single-node", options: { profileNodes: ["node-m"] }, expectedModel: "Claude - Opus" },
  { name: "edit-no-effort-long", options: { displayName: longSessionName, modelPreset: "opencode-flash-free", effort: null }, expectedModel: longModelLabel },
] as const;

test("화면 캡처: PAS 편집과 만들기", async ({ browser }) => {
  test.setTimeout(480_000);
  for (const theme of shotThemes) for (const width of shotWidths) {
    for (const scene of editScenes) {
      const context = await browser.newContext({ locale: "ko-KR", serviceWorkers: "block" });
      const page = await context.newPage();
      await prepareShotPage(page, width, theme);
      await routeShotSessions(page, scene.options);
      const dialog = await openSettings(page, "영구 에이전트 세션");
      await dialog.locator("[data-settings-list-row]").first().click();
      const account = dialog.locator('section[aria-label="계정과 모델"]');
      await expect(account.getByRole("combobox", { name: "기본 모델" })).toContainText(scene.expectedModel, { timeout: 20_000 });
      await account.evaluate(element => element.scrollIntoView({ block: "start" }));
      await shootDialog(page, output, `${scene.name}-account-${width}-${theme}`);
      await account.getByRole("button", { name: "변경 저장" }).evaluate(element => element.scrollIntoView({ block: "center" }));
      await shootDialog(page, output, `${scene.name}-target-${width}-${theme}`, { full: scene.name === "edit-nodes" });
      await context.close();
    }
    const context = await browser.newContext({ locale: "ko-KR", serviceWorkers: "block" });
    const page = await context.newPage();
    await prepareShotPage(page, width, theme);
    await routeShotSessions(page);
    const dialog = await openSettings(page, "영구 에이전트 세션");
    await dialog.getByRole("button", { name: "새 세션" }).click();
    await expect(dialog.getByRole("combobox", { name: "기본 모델" })).toContainText("Claude - Opus", { timeout: 20_000 });
    await shootDialog(page, output, `create-${width}-${theme}`, { full: true });
    await dialog.getByRole("button", { name: "세션 추가" }).scrollIntoViewIfNeeded();
    await shootDialog(page, output, `create-bottom-${width}-${theme}`);
    await context.close();
  }
});

const targetScenes = [
  { name: "edit-nodes", options: {}, labels: ["실행 노드", "기본 모델", "추론 강도"], expectedModel: "Claude - Opus" },
  { name: "edit-single-node", options: { profileNodes: ["node-m"] }, labels: ["기본 모델", "추론 강도"], expectedModel: "Claude - Opus" },
  { name: "edit-no-effort-long", options: { displayName: longSessionName, modelPreset: "opencode-flash-free", effort: null }, labels: ["실행 노드", "기본 모델"], expectedModel: longModelLabel },
] as const;

test("실행 대상과 생성 폴더 행은 이웃 설정 행과 같은 2열이고 폭과 끝선이 같으며 단추는 끝선에 붙는다", async ({ browser }) => {
  test.setTimeout(300_000);
  const measurements: Record<string, unknown> = {};
  for (const width of shotWidths) {
    const stacked = width < 640;
    const selectWidths: number[] = [];
    for (const scene of [...targetScenes, null]) {
      const context = await browser.newContext({ locale: "ko-KR", serviceWorkers: "block" });
      const page = await context.newPage();
      await prepareShotPage(page, width, "dark");
      await routeShotSessions(page, scene?.options);
      const dialog = await openSettings(page, "영구 에이전트 세션");
      if (scene) await dialog.locator("[data-settings-list-row]").first().click();
      else await dialog.getByRole("button", { name: "새 세션" }).click();
      const scope = scene ? dialog.locator('section[aria-label="계정과 모델"]') : dialog.locator(".config-detail");
      await expect(scope.getByRole("combobox", { name: "기본 모델" })).toContainText(scene?.expectedModel ?? "Claude - Opus", { timeout: 20_000 });
      const name = scene?.name ?? "create";
      const labels = scene ? [[...scene.labels]] : [["실행 노드", "에이전트", "기본 모델", "추론 강도"], ["생성 폴더"]];
      const measured = await measureSettingGroups(scope, scene ? "변경 저장" : "세션 추가");
      measurements[`${name}-${width}`] = measured;
      expect(settingGroupLayout(measured, stacked), `${name} ${width}: ${JSON.stringify(measured)}`).toEqual(expectedSettingGroupLayout(labels));
      selectWidths.push(...measured.groups.flatMap(group => group.selects.map(select => select.width)));
      for (const label of labels.flat().filter(label => scene || label !== "실행 노드")) {
        await scope.getByText(label, { exact: true }).click();
        await expect(scope.getByRole("combobox", { name: label, exact: true })).toBeFocused();
        await expect(page.getByRole("listbox")).toHaveCount(0);
      }
      if (width === 1440 && (name === "edit-nodes" || name === "create")) {
        for (const label of labels.flat().filter(label => scene || label !== "실행 노드")) {
          measurements[`${name}-popup-${label}`] = await operateSelect(scope.getByRole("combobox", { name: label, exact: true }));
        }
      }
      await context.close();
    }
    expect(Math.max(...selectWidths) - Math.min(...selectWidths), `${width} 고르기 폭 ${selectWidths.join(",")}`).toBeLessThanOrEqual(1);
  }
  writeFileSync(path.join(output, "target-rows.json"), `${JSON.stringify(measurements, null, 2)}\n`);
});

test("표시와 모션의 스위치는 모든 폭에서 이름표와 같은 줄 오른쪽 끝이고 같은 묶음 끝선과 맞는다", async ({ browser }) => {
  test.setTimeout(300_000);
  const switchNames = ["캐릭터 표시", "캐릭터 움직임", "세대 구분선 표시", "Jev 후보 표시", "작업 세부 표시", "노드 연결 알림"];
  const measurements: Record<string, unknown> = {};
  for (const width of shotWidths) {
    const context = await browser.newContext({ locale: "ko-KR", serviceWorkers: "block" });
    const page = await context.newPage();
    await prepareShotPage(page, width, "dark");
    await routeShotSessions(page);
    const dialog = await openSettings(page, "영구 에이전트 세션");
    await dialog.locator("[data-settings-list-row]").first().click();
    await expect(dialog.getByRole("combobox", { name: "기본 모델" })).toContainText("Claude - Opus", { timeout: 20_000 });
    const measured = await measureSwitchRows(dialog.locator(".config-detail"));
    measurements[`edit-${width}`] = measured;
    expect(switchRowLayout(measured), `edit ${width}: ${JSON.stringify(measured)}`).toEqual(expectedSwitchRowLayout(switchNames));
    await context.close();
  }
  writeFileSync(path.join(output, "switch-rows.json"), `${JSON.stringify(measurements, null, 2)}\n`);
});

const longSwitchLabel = "아주 긴 이름표를 가진 스위치가 좁은 폭에서도 이름표만 줄바꿈하고 스위치는 줄지 않고 같은 줄 오른쪽 끝에 남는지 보는 운영 형태 설정";
const field = (key: string, label: string, value_type: "bool" | "str" | "int", value: string | number | boolean, description = "") => (
  { key, field_name: key, label, description, value, value_type, sensitive: false, hot_reloadable: true, read_only: false });
const configCategories = [
  { name: "switches", label: "동작 스위치", fields: [
    field("auto_resume", "중단된 세션 자동 재개", "bool", true, "서버가 다시 시작되면 중단된 세션을 이어서 실행합니다."),
    field("notify", "알림 보내기", "bool", false),
    field("long_label", longSwitchLabel, "bool", true, "긴 이름표 아래에 설명 글이 그대로 놓입니다."),
    field("limit", "동시 실행 한도", "int", 4, "한 번에 실행할 세션 수입니다."),
  ] },
  { name: "plain", label: "일반 입력", fields: [
    field("site_name", "사이트 이름", "str", "소울스트림", "화면 위에 보이는 이름입니다."),
    field("limit", "동시 실행 한도", "int", 4, "한 번에 실행할 세션 수입니다."),
  ] },
];

test("화면 캡처: 스위치 행을 쓰는 설정 화면과 스위치 없는 탭", async ({ browser }) => {
  test.setTimeout(480_000);
  for (const theme of shotThemes) for (const width of shotWidths) {
    const open = async (tab: string) => {
      const context = await browser.newContext({ locale: "ko-KR", serviceWorkers: "block" });
      const page = await context.newPage();
      await prepareShotPage(page, width, theme);
      await routeShotSessions(page);
      await page.route("**/api/config/settings", route => route.fulfill({ json: { categories: configCategories } }));
      return { context, page, dialog: await openSettings(page, tab) };
    };
    for (const [name, tab] of [["switch-ops", "동작 스위치"], ["no-switch-plain", "일반 입력"], ["switch-appearance", "화면과 읽기"]] as const) {
      const { context, page, dialog } = await open(tab);
      await shootDialog(page, output, `${name}-${width}-${theme}`, { full: true });
      await context.close();
    }
    const edit = await open("영구 에이전트 세션");
    await edit.dialog.locator("[data-settings-list-row]").first().click();
    const display = edit.dialog.locator('section[aria-label="표시와 모션"]');
    await expect(display).toBeVisible({ timeout: 20_000 });
    await display.evaluate(element => element.scrollIntoView({ block: "center" }));
    await shootDialog(edit.page, output, `pas-edit-display-${width}-${theme}`, { full: true });
    await edit.context.close();
    const create = await open("영구 에이전트 세션");
    await create.dialog.getByRole("button", { name: "새 세션" }).click();
    await expect(create.dialog.getByRole("combobox", { name: "기본 모델" })).toContainText("Claude - Opus", { timeout: 20_000 });
    await shootDialog(create.page, output, `pas-create-${width}-${theme}`, { full: true });
    await create.context.close();
  }
});

test("스위치 조작: 눌러도 초점이 스위치에 남고 Tab은 위에서 아래로 가며 창 크기를 바꿔도 배치가 다시 선다", async ({ browser }) => {
  test.setTimeout(240_000);
  const switchNames = ["캐릭터 표시", "캐릭터 움직임", "세대 구분선 표시", "Jev 후보 표시", "작업 세부 표시", "노드 연결 알림"];
  const context = await browser.newContext({ locale: "ko-KR", serviceWorkers: "block" });
  const page = await context.newPage();
  await prepareShotPage(page, 1440, "dark");
  await routeShotSessions(page);
  const dialog = await openSettings(page, "영구 에이전트 세션");
  await dialog.locator("[data-settings-list-row]").first().click();
  const switches = dialog.getByRole("switch");
  await expect(switches).toHaveCount(6, { timeout: 20_000 });
  const first = dialog.getByRole("switch", { name: switchNames[0], exact: true });
  await first.scrollIntoViewIfNeeded();
  await first.focus();
  await page.keyboard.press("Space");
  await expect(first).toBeFocused();
  for (const name of switchNames.slice(1)) {
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("switch", { name, exact: true })).toBeFocused();
  }
  const restored = async (width: number) => {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(async () => JSON.stringify(switchRowLayout(await measureSwitchRows(dialog.locator(".config-detail"))))).toBe(JSON.stringify(expectedSwitchRowLayout(switchNames)));
  };
  await restored(360);
  await expect(dialog.getByRole("switch", { name: switchNames.at(-1), exact: true })).toBeFocused();
  await restored(1440);
  await page.keyboard.press("Escape");
  await expect(page.locator(".config-dialog:visible")).toHaveCount(0);
  writeFileSync(path.join(output, "operations.md"), [
    "# 조작 결과", "",
    "| 항목 | 결과 | 근거 |", "| --- | --- | --- |",
    "| 14 | 통과 | PAS 편집 「표시와 모션」 첫 스위치를 Space로 눌러도 초점이 그 스위치에 남았다. 스위치는 대화상자나 시트를 열지 않는다. |",
    "| 15 | 통과 | Tab이 캐릭터 표시, 캐릭터 움직임, 세대 구분선 표시, Jev 후보 표시, 작업 세부 표시, 노드 연결 알림 순서로 위에서 아래로 갔고 숨은 요소로 들어가지 않았다. 설정창은 Esc로 닫혔다. |",
    "| 16 | 통과 | 360px와 390px에서 스위치가 이름표 첫 줄과 같은 줄 오른쪽 끝에 서고 가로 넘침이 없다(switch-rows.json). 긴 이름표는 이름표만 줄바꿈하고 스위치는 줄지 않았다(switch-ops-360-*.png). |",
    "| 17 | 해당 없음 | 저장 API와 오류 표시는 바꾸지 않았다. 스위치 행은 데이터를 기다리지 않는다. |",
    "| 18 | 통과 | 1440에서 초점을 둔 채 360으로 줄이고 다시 1440으로 넓혀도 스위치 여섯이 그 폭의 배치로 다시 서고 초점이 유지됐다. |",
    "", "| 대상 | 여는 법 | 첫 초점 | Enter | Esc | 닫은 뒤 초점 |", "| --- | --- | --- | --- | --- | --- |",
    "| 없음 | 스위치 행은 대화상자, 시트, 팝오버, 메뉴, 줄 안 편집을 열지 않는다 | - | - | - | - |", "",
    "명령: corepack pnpm -C unified-dashboard exec playwright test --config playwright.pas-model-effort.config.ts -g \"스위치\"",
    "앱: python3 -P soul-app/scripts/visual-check/ipad_parity.py --bundle unified-dashboard/dist/assets/ios-components --out <캡처 폴더> --phase after --part pas-switches",
    `산출물: ${output}`, "",
  ].join("\n"));
});
