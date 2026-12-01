import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openSettings, NARROW, WIDE } from "./agent-profile-assembly-guides-helpers";
import { expect, test, type Page } from "./test";

const builder = "6e0cc4f8-e92a-4153-bfb5-c7b26990d7de";
const reviewer = "e8b4ba9a-33d8-4a96-82c0-ab917734b0ce";
const missing = "22222222-2222-4222-8222-222222222222";
const children = [{ id: builder, card: { title: "구현자용" } }, { id: reviewer, card: { title: "검수자용" } }];
const longTitle = "작업 범위를 확인하고 변경 내역을 교차 검증하는 세션에 지정하는 검수자용 목록";
const listPath = "**/api/atom/tool-policy-lists";
const selectionPath = "**/api/agent-profiles/*/tool-policy";
const artifacts = process.env.TOOL_POLICY_ARTIFACTS ?? path.resolve("../.local/tool-policy-captures");

async function open(page: Page, viewport: typeof WIDE | typeof NARROW) {
  await openSettings(page, {
    ...viewport, theme: viewport === WIDE ? "light" : "dark",
    category: "에이전트 프로필", toolPolicyVisual: true,
  });
}

async function capture(page: Page, name: string) {
  const section = page.getByTestId("agent-tool-policy");
  await section.scrollIntoViewIfNeeded();
  await expect(section).toBeVisible();
  const width = await section.evaluate(element => {
    const frame = element.getBoundingClientRect();
    const select = element.querySelector("select")?.getBoundingClientRect();
    const button = element.querySelector("button")?.getBoundingClientRect();
    return {
      scroll: element.scrollWidth, client: element.clientWidth,
      selectInset: select ? select.left - frame.left : null,
      buttonInset: select && button ? frame.right - button.right : null,
      controlGap: select && button ? button.left - select.right : null,
    };
  });
  expect(width.scroll).toBeLessThanOrEqual(width.client + 1);
  if (width.selectInset !== null && width.buttonInset !== null && width.controlGap !== null) {
    expect(Math.abs(width.selectInset)).toBeLessThanOrEqual(1);
    expect(Math.abs(width.buttonInset)).toBeLessThanOrEqual(1);
    expect(width.controlGap).toBeGreaterThan(0);
  }
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(artifacts, `${name}.png`), animations: "disabled" });
  return width;
}

test("saves and clears tool policies for central and node profiles", async ({ page, request }) => {
  await open(page, WIDE);
  const backend = process.env.TOOL_POLICY_E2E_BACKEND;
  const saved = new Map<string, string | null>();
  const writes: Array<[string, string | null]> = [];
  await page.route(listPath, async route => {
    if (!backend) return route.fulfill({ json: { children } });
    const response = await request.get(backend + "/api/atom/tool-policy-lists");
    return route.fulfill({ status: response.status(), body: await response.text(), contentType: "application/json" });
  });
  await page.route(selectionPath, async route => {
    const intercepted = route.request();
    const pathname = new URL(intercepted.url()).pathname;
    if (intercepted.method() === "PUT") {
      const { atom_node_id } = intercepted.postDataJSON();
      writes.push([pathname, atom_node_id]);
      saved.set(pathname, atom_node_id);
    }
    if (backend) {
      const response = await request.fetch(backend + pathname, {
        method: intercepted.method(), data: intercepted.postDataJSON() ?? undefined,
      });
      return route.fulfill({ status: response.status(), body: await response.text(), contentType: "application/json" });
    }
    return route.fulfill({ json: { atom_node_id: saved.get(pathname) ?? null } });
  });

  const picker = page.getByRole("combobox", { name: "금지 목록" });
  const save = page.getByRole("button", { name: "목록 저장" });
  let wide;
  for (const [agent, label, list] of [
    ["roselin", "검수 프로필", builder],
    ["node-sample", "노드 전용 검수 프로필", reviewer],
  ]) {
    await page.locator("aside button").filter({ has: page.getByText(label, { exact: true }) }).click();
    await page.getByRole("tab", { name: "편집" }).click();
    await expect(picker.locator("option")).toHaveText(["없음", "구현자용", "검수자용"]);
    await expect(picker).toHaveValue("");
    await picker.selectOption(list!);
    await picker.focus();
    await page.keyboard.press("Tab");
    await expect(save).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText("목록을 저장했습니다.")).toBeVisible();
    await expect(save).toBeFocused();
    if (agent === "roselin") wide = await capture(page, "wide-central");
    if (backend && agent === "roselin") {
      const result = await request.post(backend + "/verify-session", { data: { expected: list } });
      expect(result.ok(), await result.text()).toBe(true);
    }
    await page.getByRole("tab", { name: "구성" }).click();
    await page.getByRole("tab", { name: "편집" }).click();
    await expect(picker).toHaveValue(list!);
    await picker.selectOption("");
    await save.click();
    await expect(page.getByText("목록을 저장했습니다.")).toBeVisible();
    if (backend && agent === "roselin") {
      const result = await request.post(backend + "/verify-session", { data: { expected: null } });
      expect(result.ok(), await result.text()).toBe(true);
    }
    await page.getByRole("tab", { name: "구성" }).click();
    await page.getByRole("tab", { name: "편집" }).click();
    await expect(picker).toHaveValue("");
  }
  expect(writes).toEqual([
    ["/api/agent-profiles/roselin/tool-policy", builder],
    ["/api/agent-profiles/roselin/tool-policy", null],
    ["/api/agent-profiles/node-sample/tool-policy", reviewer],
    ["/api/agent-profiles/node-sample/tool-policy", null],
  ]);
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(path.join(artifacts, "operations-selection.md"), [
    "# 목록 선택과 해제", "",
    "- 중앙 프로필과 노드 설정 프로필에서 두 카드 제목과 「없음」을 확인했다.",
    "- 선택 칸에서 Tab을 누르니 「목록 저장」으로 이동했고 Enter로 저장했다.",
    "- 각 프로필의 편집을 다시 열어 선택과 해제를 확인했다.",
    `- 넓은 화면에서 섹션/스크롤 너비는 ${wide?.client}/${wide?.scroll}px, 양 끝 차이는 ${wide?.selectInset}/${wide?.buttonInset}px이다.`,
    ...(backend ? ["- 화면에서 저장·해제한 직후 각각 새 Claude SDK 세션에서 `gh --version`을 확인했다."] : []),
  ].join("\n") + "\n");
});

test("keeps a missing selection visible and can retry the list on a narrow screen", async ({ page }) => {
  await open(page, NARROW);
  let releaseList!: () => void;
  const pendingList = new Promise<void>(resolve => { releaseList = resolve; });
  let failed = false;
  let selected: string | null = missing;
  let writes = 0;
  await page.route(listPath, async route => {
    if (!failed) {
      await pendingList;
      failed = true;
      return route.fulfill({ status: 503, json: {} });
    }
    return route.fulfill({ json: { children: [children[0], { id: reviewer, card: { title: longTitle } }] } });
  });
  await page.route(selectionPath, route => {
    if (route.request().method() === "PUT") {
      selected = route.request().postDataJSON().atom_node_id;
      writes += 1;
    }
    return route.fulfill({ json: { atom_node_id: selected } });
  });
  await page.getByRole("tab", { name: "편집" }).click();
  const section = page.getByTestId("agent-tool-policy");
  const picker = section.getByRole("combobox");
  try {
    await expect(section.getByRole("status", { name: "금지 목록을 불러오는 중" })).toBeVisible();
    await capture(page, "narrow-loading");
  } finally {
    releaseList();
  }
  await expect(section.getByText("금지 목록을 불러오지 못했습니다.")).toBeVisible();
  await expect(section.getByRole("button", { name: "목록 저장" })).toHaveCount(0);
  await capture(page, "narrow-error");
  await section.getByRole("button", { name: "다시 시도" }).click();
  await expect(picker).toBeFocused();
  await expect(picker).toHaveValue(missing);
  await expect(picker.locator("option:checked")).toHaveText("찾을 수 없는 목록");
  expect(writes).toBe(0);
  const narrow = await capture(page, "narrow-unavailable");
  await picker.selectOption(reviewer);
  await expect(picker.locator("option:checked")).toHaveText(longTitle);
  await capture(page, "narrow-long-title");
  await page.setViewportSize(WIDE);
  await expect(picker).toHaveValue(reviewer);
  await page.setViewportSize(NARROW);
  await expect(picker).toHaveValue(reviewer);
  await picker.selectOption("");
  await section.getByRole("button", { name: "목록 저장" }).click();
  await expect(section.getByText("목록을 저장했습니다.")).toBeVisible();
  expect(writes).toBe(1);
  await capture(page, "narrow-cleared");
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(path.join(artifacts, "operations-retry.md"), [
    "# 로딩, 실패, 찾을 수 없는 목록", "",
    "- 목록을 읽는 도중에는 로더가 표시되고, 실패하면 다시 시도할 수 있다.",
    "- 로딩과 실패 사이 저장 요청은 0회였다. 재시도에 성공하자 선택 칸에 초점이 갔다.",
    "- 기존 값은 「찾을 수 없는 목록」으로 표시됐다. 「없음」 저장 때만 한 번 값을 썼다.",
    `- 좁은 화면에서 섹션/스크롤 너비는 ${narrow.client}/${narrow.scroll}px, 양 끝 차이는 ${narrow.selectInset}/${narrow.buttonInset}px이다.`,
    "- 긴 카드를 선택한 채 360px에서 1440px로 바꿨다가 돌아와도 선택이 유지됐다.",
  ].join("\n") + "\n");
});
