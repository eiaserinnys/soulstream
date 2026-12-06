import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openSettings } from "./agent-profile-assembly-guides-helpers";
import { expect, test, type Locator, type Page } from "./test";

const output = path.resolve("../.local/always-load-tools-shots/after");
const WIDTHS = [1440, 360] as const;

async function open(page: Page, width: number, theme: "dark" | "light" = "dark", sample: "worst" | "follow-node" = "worst") {
  await openSettings(page, { width, height: 900, theme, category: "에이전트 프로필" });
  const url = new URL(page.url());
  url.searchParams.set("toolLimits", sample);
  await page.goto(url.toString());
  await expect(page.getByRole("heading", { name: "설정", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "에이전트 프로필", exact: true }).click();
  await page.getByRole("tab", { name: "편집" }).click();
  const section = page.getByTestId("agent-profile-tool-limits");
  await expect(section).toBeVisible();
  return section;
}

async function capture(page: Page, name: string) {
  mkdirSync(output, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(output, `${name}.png`), animations: "disabled", timeout: 30_000 });
}

const measureCaps = (deletes: Locator, field: string) => deletes.evaluateAll((buttons, selector) => buttons.map(button => {
  const row = button.parentElement!.parentElement!;
  const input = row.querySelector(selector)!.getBoundingClientRect();
  const cap = button.getBoundingClientRect();
  return {
    slot: button.getAttribute("data-slot"), text: button.textContent, icons: button.querySelectorAll("svg").length,
    width: cap.width, height: cap.height, right: cap.right, rowRight: row.getBoundingClientRect().right,
    centerDelta: Math.abs((cap.top + cap.bottom) / 2 - (input.top + input.bottom) / 2),
  };
}), field);

function expectRowCaps(rows: Awaited<ReturnType<typeof measureCaps>>) {
  for (const row of rows) {
    expect(row.slot).toBe("dashboard-icon-cap");
    expect(row.text).toBe("");
    expect(row.icons).toBe(1);
    expect([row.width, row.height]).toEqual([32, 32]);
    expect(row.centerDelta, "원과 같은 줄 입력의 세로 가운데 차").toBeLessThanOrEqual(1);
    expect(Math.abs(row.right - row.rowRight), "원 오른쪽 끝 = 줄 오른쪽 끝").toBeLessThanOrEqual(1);
  }
}

const atomDeletes = (root: Locator) => root.locator('button[aria-label^="Atom 컨텍스트 "][aria-label$=" 삭제"]');
const atomFields = (root: Locator) => root.getByLabel("Atom node UUID", { exact: true });

const toolInputs = (section: Locator, list: string) => section.locator(`input[aria-label^="${list} "]`);
const exact = (section: Locator, name: string) => section.getByLabel(name, { exact: true });
const addButton = (section: Locator, list: string) => section.getByRole("button", { name: `${list}: 도구 추가`, exact: true });
const alignTop = (target: Locator) => target.evaluate(element => element.scrollIntoView({ block: "start" }));
const alignBottom = (target: Locator) => target.evaluate(element => element.scrollIntoView({ block: "end" }));

const measureRows = (section: Locator, list: string) => toolInputs(section, list).evaluateAll(inputs => inputs.map((input, index) => {
  const remove = document.querySelector(`button[aria-label="${input.getAttribute("aria-label")} 삭제"]`)!;
  const row = remove.parentElement!.getBoundingClientRect();
  const box = input.getBoundingClientRect();
  const button = remove.getBoundingClientRect();
  return {
    slot: remove.getAttribute("data-slot"),
    text: remove.textContent,
    icons: remove.querySelectorAll("svg").length,
    capRight: button.right,
    capWidth: button.width,
    capHeight: button.height,
    rowHeight: row.height,
    inputHeight: box.height,
    centerDelta: Math.abs((button.top + button.bottom) / 2 - (box.top + box.bottom) / 2),
    pitch: inputs[index + 1] ? inputs[index + 1]!.getBoundingClientRect().top - box.top : null,
  };
}));

async function measure(section: Locator) {
  return section.evaluate(root => {
    const editor = document.querySelector('[data-testid="agent-profile-editor"]')!.getBoundingClientRect();
    const textLines = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return new Set(Array.from(range.getClientRects(), rect => Math.round(rect.top))).size;
    };
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width, height: rect.height };
    };
    const controls = Array.from(root.querySelectorAll("input[aria-label], button"), element => {
      const text = element.querySelector('[data-slot="select-value"]') ?? element;
      return {
        name: element.getAttribute("aria-label") ?? element.textContent ?? "",
        kind: element.tagName === "INPUT" ? "input" : "button",
        lines: element.tagName === "INPUT" ? 1 : textLines(text),
        cut: element.tagName === "INPUT" ? false : text.scrollWidth > text.clientWidth + 1,
        ...box(element),
      };
    });
    const notes = Array.from(root.querySelectorAll("p"), element => ({
      cut: element.scrollWidth > element.clientWidth + 1, ...box(element),
    }));
    const scroller = root.parentElement!;
    return {
      viewport: document.documentElement.clientWidth,
      document: document.documentElement.scrollWidth,
      scroller: { scrollWidth: scroller.scrollWidth, clientWidth: scroller.clientWidth },
      editor: { left: editor.left, right: editor.right },
      controls,
      notes,
    };
  });
}

function expectInside(result: Awaited<ReturnType<typeof measure>>) {
  expect(result.document).toBeLessThanOrEqual(result.viewport);
  expect(result.scroller.scrollWidth).toBeLessThanOrEqual(result.scroller.clientWidth);
  expect(result.notes).toHaveLength(1);
  for (const item of [...result.controls, ...result.notes]) {
    expect(item.left).toBeGreaterThanOrEqual(result.editor.left - 0.5);
    expect(item.right).toBeLessThanOrEqual(Math.min(result.editor.right, result.viewport) + 0.5);
  }
  for (const note of result.notes) expect(note.cut).toBe(false);
  for (const control of result.controls) {
    expect(control.lines, control.name).toBe(1);
    expect(control.cut, control.name).toBe(false);
    if (control.kind === "input") expect(control.width, control.name).toBeGreaterThanOrEqual(160);
  }
}

for (const width of WIDTHS) {
  for (const theme of ["dark", "light"] as const) {
    test(`tool limits worst data ${width} ${theme}`, async ({ page }) => {
      const section = await open(page, width, theme);
      await expect(section.getByRole("heading", { name: "도구 제한", exact: true })).toBeVisible();
      await expect(section).toContainText("Codex는 MCP 도구 금지와 Bash 항목만");
      await expect(exact(section, "허용 도구")).toHaveText("직접 정함");
      await expect(toolInputs(section, "허용 도구")).toHaveCount(0);
      await expect(exact(section, "금지 도구")).toHaveText("직접 정함");
      await expect(toolInputs(section, "금지 도구")).toHaveCount(40);
      await expect(exact(section, "처음부터 싣는 도구")).toHaveText("직접 정함");
      await expect(toolInputs(section, "처음부터 싣는 도구")).toHaveCount(8);
      await expect(exact(section, "처음부터 싣는 도구 1")).toHaveValue("mcp__soulstream__delete_worktree_branch");
      await expect(exact(section, "권한 모드")).toHaveText("dontAsk");
      await alignTop(section);
      expectInside(await measure(section));
      const triggers = await Promise.all(["허용 도구", "금지 도구", "처음부터 싣는 도구", "권한 모드"].map(name => exact(section, name).boundingBox()));
      for (const box of triggers) {
        expect(Math.abs(box!.x - triggers[0]!.x), "고르기 단추 왼쪽 끝선").toBeLessThanOrEqual(1);
        expect(Math.abs(box!.width - triggers[0]!.width), "고르기 단추 폭").toBeLessThanOrEqual(1);
      }
      const triggerRight = triggers[0]!.x + triggers[0]!.width;
      const alwaysRows = await measureRows(section, "처음부터 싣는 도구");
      expect(alwaysRows.filter(row => Math.abs(row.rowHeight - row.inputHeight) > 0.1), "줄 높이 = 입력 높이").toHaveLength(0);
      expect(alwaysRows.filter(row => row.centerDelta > 1), "삭제 단추와 입력의 세로 가운데 차 1px 이하").toHaveLength(0);
      expect(alwaysRows.filter(row => Math.abs(row.capRight - triggerRight) > 1), "삭제 원 오른쪽 끝 = 고르기 단추 오른쪽 끝").toHaveLength(0);
      const deletes = section.locator('button[aria-label$=" 삭제"]');
      await expect(deletes).toHaveCount(48);
      const caps = await deletes.evaluateAll(buttons => buttons.map(button => ({
        slot: button.getAttribute("data-slot"), text: button.textContent, icons: button.querySelectorAll("svg").length,
        width: button.getBoundingClientRect().width, height: button.getBoundingClientRect().height,
      })));
      expect(caps.filter(cap => cap.slot !== "dashboard-icon-cap" || cap.text !== "" || cap.icons !== 1), "삭제는 글자 없는 아이콘 캡").toHaveLength(0);
      expect(caps.filter(cap => cap.width !== 32 || cap.height !== 32), "작은 아이콘 캡 32x32").toHaveLength(0);
      const gaps = await section.evaluate(root => {
        const gap = (list: string, previous: string) => root.querySelector(`[aria-label="${list}"]`)!.getBoundingClientRect().top
          - root.querySelector(`button[aria-label="${previous}: 도구 추가"]`)!.getBoundingClientRect().bottom;
        return { deny: gap("금지 도구", "허용 도구"), always: gap("처음부터 싣는 도구", "금지 도구") };
      });
      expect(Math.abs(gaps.deny - gaps.always), "금지 도구 끝에서 새 칸 머리까지 = 허용 도구 끝에서 금지 도구 머리까지").toBeLessThanOrEqual(1);
      await expect(section.locator("p").first()).toHaveCSS("word-break", "keep-all");
      const listRows = await measureRows(section, "금지 도구");
      expect(listRows.filter(row => Math.abs(row.rowHeight - row.inputHeight) > 0.1), "줄 높이 = 입력 높이").toHaveLength(0);
      expect(listRows.filter(row => row.centerDelta > 1), "삭제 단추와 입력의 세로 가운데 차 1px 이하").toHaveLength(0);
      expect(listRows.filter(row => Math.abs(row.capRight - triggerRight) > 1), "삭제 원 오른쪽 끝 = 고르기 단추 오른쪽 끝").toHaveLength(0);
      await capture(page, `tool-limits-top-${width}-${theme}`);
      await exact(section, "처음부터 싣는 도구").evaluate(element => element.scrollIntoView({ block: "center" }));
      await capture(page, `tool-limits-junction-${width}-${theme}`);
      await alignBottom(section);
      await capture(page, `tool-limits-bottom-${width}-${theme}`);
    });
  }
}

for (const width of WIDTHS) {
  test(`always-loaded tools unset ${width}`, async ({ page }) => {
    const section = await open(page, width, "dark", "follow-node");
    await expect(exact(section, "처음부터 싣는 도구")).toHaveText("미설정");
    await expect(toolInputs(section, "처음부터 싣는 도구")).toHaveCount(0);
    await alignBottom(section);
    await capture(page, `always-load-unset-${width}-dark`);
  });
}

for (const width of WIDTHS) {
  for (const theme of ["dark", "light"] as const) {
    test(`alias delete icon ${width} ${theme}`, async ({ page }) => {
      const section = await open(page, width, theme);
      const editor = page.getByTestId("agent-profile-editor");
      const add = editor.getByRole("button", { name: "별칭 추가", exact: true });
      const ids = editor.getByLabel("별칭 ID", { exact: true });
      await add.click();
      await expect(ids.nth(0)).toBeFocused();
      await add.click();
      await expect(ids.nth(1)).toBeFocused();
      await editor.getByLabel("별칭 프리셋", { exact: true }).first().fill("sample-preset-with-a-fairly-long-name");
      const deletes = editor.locator('button[aria-label^="별칭 "][aria-label$=" 삭제"]');
      await expect(deletes).toHaveCount(2);
      await editor.getByRole("heading", { name: "별칭", exact: true }).evaluate(element => element.scrollIntoView({ block: "start" }));
      const triggerRight = await exact(section, "권한 모드").evaluate(element => element.getBoundingClientRect().right);
      const rows = await measureCaps(deletes, 'input[aria-label="별칭 프리셋"]');
      expectRowCaps(rows);
      for (const row of rows) expect(Math.abs(row.right - triggerRight), "원 오른쪽 끝 = 도구 제한 고르기 단추 오른쪽 끝").toBeLessThanOrEqual(1);
      await capture(page, `alias-delete-${width}-${theme}`);
    });

    test(`atom context delete icon ${width} ${theme}`, async ({ page }) => {
      await open(page, width, theme);
      const editor = page.getByTestId("agent-profile-editor");
      const fields = atomFields(editor);
      const before = await fields.count();
      expect(before).toBeGreaterThan(0);
      await expect(atomDeletes(editor)).toHaveCount(before);
      await editor.getByRole("heading", { name: "Atom 컨텍스트", exact: true }).evaluate(element => element.scrollIntoView({ block: "start" }));
      expectRowCaps(await measureCaps(atomDeletes(editor), 'input[type="number"]'));
      await capture(page, `atom-delete-${width}-${theme}`);

      const add = editor.getByRole("button", { name: "소스 추가", exact: true });
      await add.click();
      await expect(fields.nth(before)).toBeFocused();
      await exact(editor, `Atom 컨텍스트 ${before + 1} 삭제`).click();
      await expect(fields.nth(before - 1)).toBeFocused();
      for (let number = before; number > 0; number -= 1) await exact(editor, `Atom 컨텍스트 ${number} 삭제`).click();
      await expect(add).toBeFocused();
    });

    test(`bundle editor atom delete icon ${width} ${theme}`, async ({ page }) => {
      await open(page, width, theme);
      await page.getByRole("button", { name: "컨텍스트 번들 편집" }).click();
      await page.getByRole("button", { name: "공통 지침과 긴 이름을 가진 검수용 번들" }).click();
      const bundle = page.getByTestId("context-bundle-editor");
      await expect(atomDeletes(bundle).first()).toBeVisible();
      await atomDeletes(bundle).first().evaluate(element => element.scrollIntoView({ block: "center" }));
      expectRowCaps(await measureCaps(atomDeletes(bundle), 'input[type="number"]'));
      await capture(page, `bundle-atom-delete-${width}-${theme}`);
    });
  }
}

for (const width of WIDTHS) {
  test(`tool limits follow node default ${width}`, async ({ page }) => {
    const section = await open(page, width, "dark", "follow-node");
    for (const name of ["허용 도구", "금지 도구", "처음부터 싣는 도구", "권한 모드"]) await expect(exact(section, name)).toHaveText("미설정");
    const aliases = section.locator("xpath=preceding-sibling::section[1]");
    await expect(aliases.getByRole("heading", { name: "별칭", exact: true })).toBeAttached();
    const save = page.getByRole("button", { name: "프로필 저장" });
    await alignBottom(save);
    await expect(exact(section, "처음부터 싣는 도구")).toBeInViewport();
    await expect(exact(section, "권한 모드")).toBeInViewport();
    await expect(save).toBeInViewport();
    await capture(page, `tool-limits-follow-node-${width}-dark`);
  });
}

test("tool limits focus, keyboard, failure and resize", async ({ page }) => {
  test.setTimeout(240_000);
  const rows: string[][] = [];
  const dialogs: string[][] = [];
  for (const width of WIDTHS) {
    const section = await open(page, width);
    const dialog = page.getByRole("dialog");
    const listbox = page.getByRole("listbox");

    await addButton(section, "금지 도구").click();
    await expect(exact(section, "금지 도구 41")).toBeFocused();
    await exact(section, "금지 도구 41 삭제").click();
    await expect(exact(section, "금지 도구 40")).toBeFocused();
    await exact(section, "금지 도구 1 삭제").click();
    await expect(exact(section, "금지 도구 1")).toBeFocused();
    await expect(toolInputs(section, "금지 도구")).toHaveCount(39);
    const aliasAdd = page.getByTestId("agent-profile-editor").getByRole("button", { name: "별칭 추가", exact: true });
    const aliasIds = page.getByTestId("agent-profile-editor").getByLabel("별칭 ID", { exact: true });
    await aliasAdd.click();
    await expect(aliasIds.nth(0)).toBeFocused();
    await aliasAdd.click();
    await expect(aliasIds.nth(1)).toBeFocused();
    await exact(page.getByTestId("agent-profile-editor"), "별칭 1 삭제").click();
    await expect(page.getByTestId("agent-profile-editor").getByLabel("별칭 ID", { exact: true })).toBeFocused();
    await exact(page.getByTestId("agent-profile-editor"), "별칭 1 삭제").click();
    await expect(aliasAdd).toBeFocused();
    const editorRoot = page.getByTestId("agent-profile-editor");
    const sources = atomFields(editorRoot);
    const sourceCount = await sources.count();
    await editorRoot.getByRole("button", { name: "소스 추가", exact: true }).click();
    await expect(sources.nth(sourceCount)).toBeFocused();
    await exact(editorRoot, `Atom 컨텍스트 ${sourceCount + 1} 삭제`).click();
    await expect(sources.nth(sourceCount - 1)).toBeFocused();
    await addButton(section, "처음부터 싣는 도구").click();
    await expect(exact(section, "처음부터 싣는 도구 9")).toBeFocused();
    await exact(section, "처음부터 싣는 도구 9 삭제").click();
    await expect(exact(section, "처음부터 싣는 도구 8")).toBeFocused();
    await expect(toolInputs(section, "처음부터 싣는 도구")).toHaveCount(8);
    await addButton(section, "허용 도구").click();
    await expect(exact(section, "허용 도구 1")).toBeFocused();
    await exact(section, "허용 도구 1 삭제").click();
    await expect(addButton(section, "허용 도구")).toBeFocused();
    await exact(section, "권한 모드").click();
    await page.getByRole("option", { name: "plan", exact: true }).click();
    await expect(listbox).toBeHidden();
    await expect(exact(section, "권한 모드")).toBeFocused();
    rows.push([`14 누른 뒤 초점 (${width})`, "통과", "추가 → 새 입력 「금지 도구 41」, 41 삭제 → 「금지 도구 40」, 1 삭제 → 「금지 도구 1」, 「별칭 추가」 → 새 별칭 ID 입력, 1 삭제 → 남은 별칭 ID 입력, 마지막 삭제 → 「별칭 추가」, 「소스 추가」 → 새 줄 Atom node UUID, 그 줄 삭제 → 앞 줄 Atom node UUID(줄이 없으면 「소스 추가」: atom context delete icon 장면), 「처음부터 싣는 도구」 추가 → 새 입력 9, 9 삭제 → 8, 마지막 항목 삭제 → 「도구 추가」, 권한 모드 고름 → 고르기 단추"]);

    await exact(section, "허용 도구").focus();
    const order = ["허용 도구: 도구 추가", "금지 도구", "금지 도구 1", "금지 도구 1 삭제", "금지 도구 2"];
    for (const name of order) {
      await page.keyboard.press("Tab");
      await expect(name.endsWith("도구 추가") ? addButton(section, "허용 도구") : exact(section, name)).toBeFocused();
    }
    await exact(section, "권한 모드").focus();
    await page.keyboard.press("Enter");
    const selected = page.getByRole("option", { name: "plan", exact: true });
    await expect(selected).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(listbox).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(exact(section, "권한 모드")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(selected).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("option", { name: "dontAsk", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(listbox).toBeHidden();
    await expect(exact(section, "권한 모드")).toHaveText("dontAsk");
    await expect(exact(section, "권한 모드")).toBeFocused();
    rows.push([`15 Tab과 Esc (${width})`, "통과", `Tab 순서: 허용 도구 → ${order.join(" → ")}. 열린 고르기는 Esc로 닫히고 설정 창은 남는다`]);
    dialogs.push([`고르기 팝업 「권한 모드」 (${width}, 허용·금지 도구 고르기도 같은 부품)`, "Enter 또는 누름", "고른 값(plan)", "강조한 값을 고르고 닫음", "팝업만 닫힘, 설정 창 유지", "고르기 단추"]);

    await alignTop(section);
    const row = (await measureRows(section, "금지 도구"))[0]!;
    rows.push([`목록 줄 간격 (${width})`, "통과", `줄 높이 ${row.rowHeight}px, 입력 높이 ${row.inputHeight}px, 삭제 단추와 입력의 세로 가운데 차 ${row.centerDelta}px, 다음 줄까지 ${row.pitch}px`]);
    const geometry = await measure(section);
    expectInside(geometry);
    const inputs = geometry.controls.filter(control => control.kind === "input");
    rows.push([`16 최소 폭 넘침 (${width})`, "통과", `문서 ${geometry.document}/${geometry.viewport}px, 편집 칸 ${geometry.scroller.scrollWidth}/${geometry.scroller.clientWidth}px, 컨트롤 ${geometry.controls.length}개 최대 오른쪽 끝 ${Math.max(...geometry.controls.map(control => control.right)).toFixed(1)}px ≤ 편집 칸 ${geometry.editor.right.toFixed(1)}px, 입력 최소 폭 ${Math.min(...inputs.map(control => control.width)).toFixed(1)}px. 긴 도구 이름은 입력 안에서 가로로 스크롤된다`]);

    await page.evaluate(() => { const url = new URL(location.href); url.searchParams.set("profileSave", "failure"); history.replaceState(null, "", url); });
    const save = page.getByRole("button", { name: "프로필 저장" });
    await save.click();
    const alert = page.getByTestId("agent-profile-editor").getByRole("alert");
    await expect(alert).toContainText("프로필을 저장하지 못했습니다.");
    await expect(toolInputs(section, "금지 도구")).toHaveCount(39);
    await alignBottom(alert);
    await capture(page, `tool-limits-save-failure-${width}-dark`);
    await page.evaluate(() => { const url = new URL(location.href); url.searchParams.delete("profileSave"); history.replaceState(null, "", url); });
    await save.click();
    await expect(page.getByTestId("agent-profile-editor").getByRole("status")).toHaveText("프로필을 저장했습니다.");
    await expect(toolInputs(section, "금지 도구")).toHaveCount(39);
    await expect(exact(section, "허용 도구")).toHaveText("직접 정함");
    rows.push([`17 오류 상태 (${width})`, "통과", "PUT 실패 → 저장 단추 위 실패 안내, 고친 값 39개 유지. 같은 단추로 다시 저장 → 「프로필을 저장했습니다.」"]);

    const other = width === 1440 ? 360 : 1440;
    await exact(section, "금지 도구 1").fill("Bash(sample:*)");
    await alignTop(section);
    await exact(section, "금지 도구").click();
    await expect(listbox).toBeVisible();
    await page.setViewportSize({ width: other, height: 900 });
    await expect(listbox).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(exact(section, "금지 도구")).toBeFocused();
    await expect(exact(section, "금지 도구 1")).toHaveValue("Bash(sample:*)");
    await alignTop(section);
    expectInside(await measure(section));
    rows.push([`18 창 크기 바꾸기 (${width} → ${other})`, "통과", "열린 고르기 팝업은 닫혀 옛 자리에 남지 않고 초점은 고르기 단추, 설정 창과 고친 값 유지, 바뀐 폭에서도 넘침 없음"]);

    await page.setViewportSize({ width, height: 900 });
    await exact(section, "금지 도구 1").focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await expect(exact(section, "금지 도구 1")).toHaveValue("Bash(sample:*)");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    dialogs.push([`목록 줄 입력 (${width})`, "「도구 추가」 또는 줄 누름", "새 줄 입력", "아무 일 없음(저장은 「프로필 저장」)", "설정 창이 닫힘(같은 탭 별칭 줄 입력과 같은 기존 동작)", "재지 않음(설정 창 자체의 기존 동작)"]);

    await open(page, width);
    await page.getByRole("button", { name: "컨텍스트 번들 편집" }).click();
    await page.getByRole("button", { name: "공통 지침과 긴 이름을 가진 검수용 번들" }).click();
    const bundle = page.getByTestId("context-bundle-editor");
    const bundleSources = atomFields(bundle);
    await expect(bundleSources.first()).toBeVisible();
    const bundleCount = await bundleSources.count();
    const bundleAdd = bundle.getByRole("button", { name: "소스 추가", exact: true });
    await bundleAdd.click();
    await expect(bundleSources.nth(bundleCount)).toBeFocused();
    await exact(bundle, `Atom 컨텍스트 ${bundleCount + 1} 삭제`).click();
    await expect(bundleSources.nth(bundleCount - 1)).toBeFocused();
    for (let number = bundleCount; number > 0; number -= 1) await exact(bundle, `Atom 컨텍스트 ${number} 삭제`).click();
    await expect(bundleAdd).toBeFocused();
    rows.push([`14 번들 편집 화면 누른 뒤 초점 (${width})`, "통과", "「소스 추가」 → 새 줄 Atom node UUID, 그 줄 삭제 → 앞 줄 Atom node UUID, 줄을 모두 삭제 → 「소스 추가」"]);
  }

  const table = (header: string[], body: string[][]) => [
    `| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`, ...body.map(row => `| ${row.join(" | ")} |`),
  ].join("\n");
  mkdirSync(output, { recursive: true });
  writeFileSync(path.join(output, "operations.md"), `# 에이전트 프로필 편집 탭 「처음부터 싣는 도구」 칸과 목록, 별칭, Atom 컨텍스트 줄 삭제 아이콘 단추 조작 결과

시각 검수 스크립트 \`unified-dashboard/e2e/agent-profile-assembly-tool-limits.e2e.ts\`가 재서 쓴다. 최악 데이터: 긴 이름의 금지 도구 40개, 처음부터 싣는 도구 8개(\`mcp__soulstream__delete_worktree_branch\` 포함), 허용 도구 직접 정함 0개, 권한 모드 dontAsk.

## 14번부터 18번

${table(["항목 (폭)", "결과", "근거"], rows)}

13번(로딩)은 해당 없음: 이 절은 프로필 목록을 받은 뒤에만 서고 따로 기다리는 데이터가 없다.

## 대화상자와 줄 안 편집

${table(["대상", "여는 법", "첫 초점", "Enter", "Esc", "닫은 뒤 초점"], dialogs)}

## 실행 명령과 산출물 경로

- 실행: \`cd unified-dashboard && corepack pnpm exec playwright test --config playwright.agent-profile-assembly.config.ts e2e/agent-profile-assembly-tool-limits.e2e.ts\`
- 산출물: 워크트리 \`.local/always-load-tools-shots/after/\`(tool-limits-top·bottom-{1440,360}-{dark,light}.png, always-load-unset-{1440,360}-dark.png, tool-limits-save-failure-{1440,360}-dark.png, tool-limits-follow-node-{1440,360}-dark.png, tool-limits-junction-{1440,360}-{dark,light}.png, alias-delete-{1440,360}-{dark,light}.png, atom-delete-{1440,360}-{dark,light}.png, bundle-atom-delete-{1440,360}-{dark,light}.png, operations.md)
`);
});
