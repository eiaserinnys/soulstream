/**
 * Visual and interaction check for the folder settings dialog, the folder context summary,
 * the reference picker and the new session dialog (card #1975).
 *
 *   FOLDER_SETTINGS_OUT=/abs/dir corepack pnpm -C unified-dashboard exec playwright test --config playwright.folder-settings.config.ts
 *
 * Captures go to FOLDER_SETTINGS_OUT/*.png and measurements to FOLDER_SETTINGS_OUT/measurements.json.
 */
import { expect, test, type Locator, type Page } from "./test";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";

const out = process.env.FOLDER_SETTINGS_OUT ?? "";
if (!path.isAbsolute(out)) throw new Error("FOLDER_SETTINGS_OUT must be an absolute path");
mkdirSync(out, { recursive: true });
const measurementsFile = path.join(out, "measurements.json");

const LONG_NODE = "프로젝트 컨텍스트에서 아주 긴 노드 제목이 말줄임으로 끊기는지 확인하는 참고 자료 제목";
const FEW_CHILDREN_PARENT = "root-0";
const atomChildren = (prefix: string) => prefix === FEW_CHILDREN_PARENT ? ["설계", "결정", "회고"].map((title, index) => ({
  id: `${prefix}-few-${index}`, card_id: `${prefix}-few-${index}-card`, card: { title, card_type: "knowledge" },
})) : [
  { id: `${prefix}-long`, card_id: `${prefix}-long-card`, card: { title: LONG_NODE, card_type: "knowledge" } },
  ...["시스템 아키텍처", "세션", "API 레퍼런스", "프론트엔드 아키텍처", "개발 가이드", "실수 사례", "운영 기록", "배포 절차",
    "검수 기준", "화면 규칙", "문구 사전", "용어집", "회고"].map((title, index) => ({
    id: `${prefix}-${index}`, card_id: `${prefix}-${index}-card`, card: { title, card_type: "knowledge" },
  })),
];

type Theme = "dark" | "light";
interface Check { name: string; ok: boolean; detail?: unknown }

async function prep(page: Page, width: number, height: number, theme: Theme) {
  await page.setViewportSize({ width, height });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.addInitScript((value) => {
    localStorage.setItem("soul-dashboard-theme", value);
    localStorage.setItem("ls.webglGlass", "0");
    if (navigator.serviceWorker) Object.defineProperty(navigator.serviceWorker, "register", { configurable: true, value: async () => ({ update: async () => {}, active: null, addEventListener: () => {} }) });
  }, theme);
  await installV3VisualQaRoutes(page);
  await page.route("**/api/auth/config", (route) => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
  await page.route("**/api/auth/status", (route) => route.fulfill({ json: { authenticated: true, user: { email: "qa@example.test", name: "QA", isAdmin: true } } }));
  await page.route("**/api/status", (route) => route.fulfill({ json: { atom_enabled: true, is_draining: false } }));
  await page.route("**/api/atom/nodes**", (route) => {
    const match = new URL(route.request().url()).pathname.match(/nodes\/([^/]+)\/children/);
    return route.fulfill({ json: { children: atomChildren(match ? match[1]! : "root") } });
  });
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, `${name}.png`), animations: "disabled" });
}

const popup = (page: Page) => page.locator('[data-slot="dialog-popup"]').last();
async function scrollDialogToEnd(page: Page) {
  await popup(page).evaluate((element) => {
    for (const candidate of element.querySelectorAll<HTMLElement>("*")) {
      if (candidate.scrollHeight > candidate.clientHeight + 1 && getComputedStyle(candidate).overflowY !== "visible") candidate.scrollTop = candidate.scrollHeight;
    }
  });
}
const footer = (page: Page) => popup(page).locator(".v3-succession-footer");

async function horizontalFit(page: Page, scope?: Locator) {
  const document = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth }));
  const box = scope ? await scope.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const overflowing = [...element.querySelectorAll<HTMLElement>("*")].filter((child) => {
      const childRect = child.getBoundingClientRect();
      return childRect.width > 0 && (childRect.right > rect.right + 1 || childRect.left < rect.left - 1);
    }).map((child) => `${child.tagName}.${child.className}`.slice(0, 80));
    return { left: rect.left, right: rect.right, innerWidth, overflowing };
  }) : null;
  return { ...document, box };
}

async function expandDisclosures(page: Page) {
  const summaries = popup(page).locator("details > summary");
  for (let index = 0; index < await summaries.count(); index++) {
    if (!await summaries.nth(index).evaluate((element) => (element.parentElement as HTMLDetailsElement).open)) await summaries.nth(index).click();
  }
}

const activeElement = (page: Page) => page.evaluate(() => {
  const element = document.activeElement as HTMLElement | null;
  return { slot: element?.dataset.slot ?? null, label: element?.getAttribute("aria-label") ?? null, text: element?.textContent?.trim() ?? "" };
});

/** Thumb and track edges of every switch in the new session's materials, with the divider's right edge. */
async function switchGeometry(page: Page) {
  return popup(page).locator(".v3-session-materials").evaluate((materials) => {
    const right = materials.getBoundingClientRect().right;
    return [...materials.querySelectorAll<HTMLElement>("[data-slot=switch]")].map((track) => {
      const t = track.getBoundingClientRect();
      const thumb = track.querySelector("[data-slot=switch-thumb]")!.getBoundingClientRect();
      return { name: track.getAttribute("aria-label"), checked: track.getAttribute("aria-checked") === "true",
        startGap: Math.round((thumb.left - t.left) * 10) / 10, endGap: Math.round((t.right - thumb.right) * 10) / 10,
        trackInsideDivider: t.right <= right + 0.5, thumbInsideTrack: thumb.left >= t.left - 0.5 && thumb.right <= t.right + 0.5 };
    });
  });
}
const switchPlaced = (geometry: Awaited<ReturnType<typeof switchGeometry>>) => geometry.every((item) => item.thumbInsideTrack && item.trackInsideDivider
  && (item.checked ? item.endGap <= 2 : item.startGap <= 2));

/** The node list keeps its own scroll and the depth and titles-only rows stay on screen. */
async function pickerFit(page: Page) {
  return popup(page).evaluate((dialog) => {
    const list = dialog.querySelector<HTMLElement>("[data-slot=atom-node-selector-panel] > div:nth-of-type(2)")!;
    const titlesOnly = dialog.querySelector(".v3-reference-picker [role=switch]")!.getBoundingClientRect();
    const depth = dialog.querySelector(".v3-reference-picker .v3-completed-periods button")!.getBoundingClientRect();
    const rowHeight = list.querySelector("div")!.getBoundingClientRect().height;
    return { listOverflow: getComputedStyle(list).overflowY, listScrolls: list.scrollHeight > list.clientHeight, listHeight: list.clientHeight,
      rowHeight, visibleRows: Math.round(list.clientHeight / rowHeight * 100) / 100, contentHeight: list.scrollHeight,
      depthBottom: Math.round(depth.bottom), titlesOnlyBottom: Math.round(titlesOnly.bottom), innerHeight };
  });
}

function record(key: string, checks: Check[], extra: Record<string, unknown> = {}) {
  const current = existsSync(measurementsFile) ? JSON.parse(readFileSync(measurementsFile, "utf8")) as Record<string, unknown> : {};
  current[key] = { checks, ...extra };
  writeFileSync(measurementsFile, `${JSON.stringify(current, null, 2)}\n`);
}

for (const theme of ["dark", "light"] as const) {
  for (const [width, height] of [[1440, 1000], [360, 780]] as const) {
    const suffix = `${width}-${theme}`;

    test(`folder page summary and settings ${suffix}`, async ({ page }) => {
      const checks: Check[] = [];
      await prep(page, width, height, theme);
      await page.goto("/?folder=folder-amber");
      const summary = page.getByTestId("v3-project-context");
      await expect(summary.locator("dt")).toHaveCount(3, { timeout: 30_000 });
      await summary.scrollIntoViewIfNeeded();
      await summary.screenshot({ path: path.join(out, `summary-folder-amber-${suffix}.png`) });
      checks.push({ name: "summary rows are instructions, references, environment", ok: (await summary.locator("dt").allTextContents()).join("|") === "지침|참고 자료|기본 실행 환경" });
      await expect(summary).toContainText("라온빈 · node-m");
      checks.push({ name: "summary shows display names", ok: !(await summary.textContent())!.includes("agent-q_codex") });
      checks.push({ name: "summary has a single settings button", ok: await summary.locator("button").count() === 1 });
      const summaryFit = await horizontalFit(page, summary);
      checks.push({ name: "16 summary has no horizontal overflow", ok: summaryFit.scrollWidth <= summaryFit.innerWidth && summaryFit.box!.overflowing.length === 0, detail: summaryFit });

      await page.goto("/?folder=rb-alpha");
      const childSummary = page.getByTestId("v3-project-context");
      await expect(childSummary.locator("dt")).toHaveCount(3, { timeout: 30_000 });
      await childSummary.scrollIntoViewIfNeeded();
      await childSummary.screenshot({ path: path.join(out, `summary-rb-alpha-${suffix}.png`) });
      const referenceLine = await childSummary.locator("dd").nth(1).textContent();
      checks.push({ name: "9 reference titles are joined with a middle dot", ok: referenceLine === "soulstream · 플래너 UX 원칙" && await childSummary.locator("dd").nth(1).locator("span").count() === 1, detail: referenceLine });

      const settings = childSummary.getByRole("button", { name: "설정" });
      await settings.click();
      await expect(popup(page).getByRole("heading", { name: "폴더 설정" })).toBeVisible();
      await expect(popup(page).locator('[data-section="references"]')).toContainText("soulstream");
      await shot(page, `settings-rb-alpha-${suffix}`);
      const focused = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
      checks.push({ name: "14 opening settings focuses the name field", ok: focused === "이름", detail: focused });
      const settingsFit = await horizontalFit(page, popup(page));
      checks.push({ name: "16 settings dialog fits the width", ok: settingsFit.scrollWidth <= settingsFit.innerWidth && settingsFit.box!.left >= 0 && settingsFit.box!.right <= settingsFit.innerWidth && settingsFit.box!.overflowing.length === 0, detail: settingsFit });
      const sectionEdges = await popup(page).locator("fieldset[data-testid='v3-project-dialog-form'] > *").evaluateAll((elements) => elements.map((element) => {
        const rect = element.getBoundingClientRect(); return [Math.round(rect.left), Math.round(rect.right)];
      }));
      checks.push({ name: "12 form blocks share left and right edges", ok: new Set(sectionEdges.map((edge) => edge.join(","))).size === 1, detail: sectionEdges });
      const toggleRow = await popup(page).locator('[data-section="guidance"] .v3-context-section-head').evaluate((head) => {
        const [label, group] = [...head.children].map((child) => child.getBoundingClientRect());
        return { labelCenter: label!.top + label!.height / 2, groupCenter: group!.top + group!.height / 2 };
      });
      checks.push({ name: "4 section label and source toggle are vertically centred", ok: Math.abs(toggleRow.labelCenter - toggleRow.groupCenter) <= 1, detail: toggleRow });
      await scrollDialogToEnd(page);
      await shot(page, `settings-rb-alpha-bottom-${suffix}`);

      const add = popup(page).locator('[data-section="references"]').getByRole("button", { name: "추가" });
      const ownRow = popup(page).getByRole("button", { name: "플래너 UX 원칙 고치기" });
      await add.focus();
      await page.keyboard.press("Tab");
      await ownRow.scrollIntoViewIfNeeded();
      const ring = await popup(page).locator('[data-section="references"]').evaluate((section) => {
        const button = section.querySelector<HTMLElement>("button.v3-reference-main")!;
        const title = button.querySelector("span")!.getBoundingClientRect();
        const head = section.querySelector(".v3-context-section-head strong")!.getBoundingClientRect();
        const inherited = section.querySelector("li[data-inherited] .v3-reference-main > span")?.getBoundingClientRect() ?? null;
        const box = button.getBoundingClientRect();
        return { focused: document.activeElement === button, shadow: getComputedStyle(button).boxShadow, gap: Math.round((title.left - box.left) * 10) / 10,
          titleLeft: Math.round(title.left * 10) / 10, headLeft: Math.round(head.left * 10) / 10, inheritedLeft: inherited ? Math.round(inherited.left * 10) / 10 : null };
      });
      await popup(page).locator('[data-section="references"]').screenshot({ path: path.join(out, `settings-row-focus-${suffix}.png`) });
      checks.push({ name: "4 own reference row ring keeps 4px or more from the title, titles line up with the heading and inherited rows",
        ok: ring.focused && ring.shadow !== "none" && ring.gap >= 4 && Math.abs(ring.titleLeft - ring.headLeft) <= 0.5
          && (ring.inheritedLeft === null || Math.abs(ring.titleLeft - ring.inheritedLeft) <= 0.5), detail: ring });

      await ownRow.click();
      await expect(popup(page).getByRole("heading", { name: "참고 자료 고치기" })).toBeVisible();
      await page.waitForTimeout(300);
      const editFocus = await activeElement(page);
      checks.push({ name: "3 editing a reference focuses the node button", ok: editFocus.slot === "atom-node-selector-trigger", detail: editFocus });
      checks.push({ name: "10 the edit picker head shows a pencil", ok: await popup(page).locator(".v3-succession-head svg.lucide-pencil").count() === 1 });
      await shot(page, `picker-edit-${suffix}`);
      await page.keyboard.press("Escape");
      await expect(popup(page).getByRole("heading", { name: "폴더 설정" })).toBeVisible();

      await add.click();
      await expect(popup(page).getByRole("heading", { name: "참고 자료 추가" })).toBeVisible();
      await expect(popup(page).getByRole("button", { name: LONG_NODE })).toBeVisible();
      await page.waitForTimeout(300);
      const addFocus = await activeElement(page);
      checks.push({ name: "3 adding a reference focuses the first row of the open node list", ok: addFocus.text === LONG_NODE, detail: addFocus });
      checks.push({ name: "10 the add picker head shows a plus", ok: await popup(page).locator(".v3-succession-head svg.lucide-plus").count() === 1 });
      const fit = await pickerFit(page);
      checks.push({ name: "11 a long node list scrolls inside its panel, shows half of the next row, and depth and titles-only stay on screen",
        ok: fit.listOverflow === "auto" && fit.listScrolls && Math.abs(fit.visibleRows - 8.5) <= 0.05
          && fit.depthBottom <= fit.innerHeight && fit.titlesOnlyBottom <= fit.innerHeight, detail: fit });
      await shot(page, `picker-browse-${suffix}`);
      await popup(page).getByRole("button", { name: "자식 보기" }).nth(1).click();
      await expect(popup(page).getByRole("button", { name: "회고", exact: true })).toBeVisible();
      const few = await pickerFit(page);
      checks.push({ name: "11 a short node list leaves no empty space under its rows",
        ok: !few.listScrolls && Math.abs(few.listHeight - few.rowHeight * 3) <= 1, detail: few });
      await shot(page, `picker-few-children-${suffix}`);
      checks.push({ name: "picker has no native select, checkbox or number field", ok: await popup(page).locator("select, input[type=number], input[type=checkbox]:not([aria-hidden=true])").count() === 0 });
      await page.keyboard.press("Escape");
      checks.push({ name: "15 Esc closes the node list first and keeps the picker", ok: await popup(page).getByRole("heading", { name: "참고 자료 추가" }).isVisible() && await popup(page).getByRole("button", { name: LONG_NODE }).count() === 0 });
      await page.keyboard.press("Escape");
      await expect(popup(page).getByRole("heading", { name: "폴더 설정" })).toBeVisible();
      checks.push({ name: "14 cancelling the picker returns focus to its add button", ok: await add.evaluate((element) => element === document.activeElement) });

      await add.click();
      await popup(page).getByRole("button", { name: LONG_NODE }).click();
      await popup(page).locator(".v3-reference-picker").getByRole("button", { name: "2", exact: true }).click();
      await popup(page).locator(".v3-reference-picker [role=switch]").click();
      await shot(page, `picker-chosen-${suffix}`);
      await footer(page).getByRole("button", { name: "추가" }).click();
      const longRow = popup(page).getByRole("button", { name: `${LONG_NODE} 고치기` });
      await expect(longRow).toBeVisible();
      await longRow.scrollIntoViewIfNeeded();
      await shot(page, `settings-long-reference-${suffix}`);
      const rowFit = await longRow.evaluate((button) => {
        const title = button.querySelector("span")!;
        const row = button.closest("li")!.getBoundingClientRect();
        const remove = button.parentElement!.querySelector('button[aria-label$="빼기"]')!.getBoundingClientRect();
        return { ellipsis: getComputedStyle(title).textOverflow, truncated: title.scrollWidth > title.clientWidth, titleWidth: title.clientWidth,
          removeInside: remove.right <= row.right + 0.5 && remove.left >= row.left, metaLines: button.querySelector("small")!.getClientRects().length };
      });
      checks.push({ name: "16 long reference title truncates with an ellipsis and keeps the remove button", ok: rowFit.ellipsis === "ellipsis" && rowFit.titleWidth > 40 && rowFit.removeInside && rowFit.metaLines === 1, detail: rowFit });

      const guidance = popup(page).locator('[data-section="guidance"]');
      await guidance.getByRole("button", { name: "직접 정하기" }).click();
      const guidanceBox = guidance.getByRole("textbox", { name: "지침" });
      await guidanceBox.fill("");
      await guidance.scrollIntoViewIfNeeded();
      await shot(page, `settings-guidance-own-empty-${suffix}`);
      checks.push({ name: "5 own instructions use the plain prompt and an empty box keeps 저장 on",
        ok: await guidanceBox.getAttribute("placeholder") === "이 폴더에서 에이전트가 따를 지침" && await footer(page).getByRole("button", { name: "저장" }).isEnabled(),
        detail: await guidanceBox.getAttribute("placeholder") });

      await page.keyboard.press("Escape");
      await expect(popup(page)).toHaveCount(0);
      checks.push({ name: "14 closing settings returns focus to the settings button", ok: await settings.evaluate((element) => element === document.activeElement) });
      record(`folder-${suffix}`, checks);
      expect(checks.filter((check) => !check.ok)).toEqual([]);
    });

    test(`new folder dialogs ${suffix}`, async ({ page }) => {
      const checks: Check[] = [];
      await prep(page, width, height, theme);
      for (const sample of ["project-create", "project-edit", "project-create-child"] as const) {
        await page.goto(`/dialogues?sample=${sample}`);
        await page.getByTestId("dialogue-sample").waitFor({ timeout: 30_000 });
        await expect(popup(page).getByRole("heading", { name: sample === "project-edit" ? "폴더 설정" : "새 폴더" })).toBeVisible();
        await expect(popup(page).locator('[data-testid="v3-project-dialog-form"]')).toBeVisible();
        await shot(page, `${sample}-${suffix}`);
        if (sample !== "project-create-child") {
          const form = popup(page).locator('[data-testid="v3-project-dialog-form"]');
          if (sample === "project-create") await form.getByRole("textbox", { name: "이름" }).fill("새 최상위 폴더");
          const state = { toggles: await form.locator("[aria-pressed]").count(), guidanceBox: await form.getByRole("textbox", { name: "지침" }).count(),
            environmentFields: await form.locator('[data-section="defaults"] label').count(), nothingInherited: await form.getByText("물려받을 값이 없습니다").count(),
            save: await footer(page).locator("button").last().isEnabled() };
          checks.push({ name: `6 ${sample}: a top-level folder shows its own instructions and environment without the inherit switch`,
            ok: state.toggles === 0 && state.guidanceBox === 1 && state.environmentFields === 3 && state.nothingInherited === 0 && state.save, detail: state });
        }
        await scrollDialogToEnd(page);
        await shot(page, `${sample}-bottom-${suffix}`);
      }
      await expect(popup(page).locator('[data-section="guidance"]')).toContainText("검수 폴더");
      record(`new-folder-${suffix}`, checks);
      expect(checks.filter((check) => !check.ok)).toEqual([]);
    });

    test(`new session ${suffix}`, async ({ page }) => {
      const checks: Check[] = [];
      await prep(page, width, height, theme);
      await page.goto("/?folder=folder-amber");
      await page.getByRole("button", { name: "이 폴더에서 채팅 시작", exact: true }).first().click({ timeout: 30_000 });
      await expect(popup(page).getByRole("heading", { name: "이 폴더에서 채팅 시작" })).toBeVisible();
      await expect(popup(page).locator("summary").first()).toContainText("라온빈");
      await shot(page, `new-session-${suffix}`);
      await expandDisclosures(page);
      await shot(page, `new-session-expanded-${suffix}`);
      await scrollDialogToEnd(page);
      await shot(page, `new-session-bottom-${suffix}`);
      const materials = popup(page).locator(".v3-session-materials");
      await materials.getByRole("button", { name: "추가" }).click();
      await expect(popup(page).getByRole("heading", { name: "참고 자료 추가" })).toBeVisible();
      await page.waitForTimeout(300);
      const pickerFocus = await activeElement(page);
      checks.push({ name: "3 adding a reference in a new session focuses the first row of the open node list", ok: pickerFocus.text === LONG_NODE, detail: pickerFocus });
      await shot(page, `new-session-picker-${suffix}`);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(popup(page).getByRole("heading", { name: "이 폴더에서 채팅 시작" })).toBeVisible();
      const summaryText = await popup(page).locator("summary").first().textContent();
      checks.push({ name: "environment line uses display names", ok: summaryText!.includes("라온빈 · node-m · QA 표준 모델"), detail: summaryText });
      checks.push({ name: "no nested assignment grid", ok: await popup(page).locator(".v3-succession-assignment .v3-succession-assignment").count() === 0 });
      const fit = await horizontalFit(page, popup(page));
      checks.push({ name: "16 new session fits the width", ok: fit.scrollWidth <= fit.innerWidth && fit.box!.overflowing.length === 0, detail: fit });
      record(`session-${suffix}`, checks);
      expect(checks.filter((check) => !check.ok)).toEqual([]);
    });
  }
}

for (const theme of ["dark", "light"] as const) {
  for (const [width, height] of [[1440, 1000], [360, 780]] as const) {
    const suffix = `${width}-${theme}`;

    test(`new session material switches ${suffix}`, async ({ page }) => {
      const checks: Check[] = [];
      await prep(page, width, height, theme);
      await page.goto("/dialogues?sample=new-session");
      await page.getByTestId("dialogue-sample").waitFor({ timeout: 30_000 });
      await expect(popup(page).getByRole("heading", { name: "새 세션" })).toBeVisible();
      await expandDisclosures(page);
      const materials = popup(page).locator(".v3-session-materials");
      await materials.scrollIntoViewIfNeeded();
      const before = await switchGeometry(page);
      await materials.screenshot({ path: path.join(out, `new-session-switches-${suffix}.png`) });
      const switches = materials.locator("[data-slot=switch]:not([data-disabled])");
      for (let index = 0; index < await switches.count(); index++) await switches.nth(index).click();
      await materials.screenshot({ path: path.join(out, `new-session-switches-toggled-${suffix}.png`), animations: "disabled" });
      await page.waitForTimeout(500);
      const after = await switchGeometry(page);
      checks.push({ name: "1 every material switch keeps its thumb at the track end and inside the divider, off and on",
        ok: switchPlaced(before) && switchPlaced(after) && after.some((item) => item.checked) && before.some((item) => !item.checked), detail: { before, after } });
      checks.push({ name: "2 the folder context switch is named by its visible title", ok: before[0]?.name === "폴더 맥락", detail: before.map((item) => item.name) });
      const documents = await materials.locator(".v3-material-documents").evaluate((element) => ({ overflowY: getComputedStyle(element).overflowY, maxHeight: getComputedStyle(element).maxHeight }));
      checks.push({ name: "13 board documents scroll inside a bounded list", ok: documents.overflowY === "auto" && documents.maxHeight !== "none", detail: documents });
      record(`switches-${suffix}`, checks);
      expect(checks.filter((check) => !check.ok)).toEqual([]);
    });

    test(`context and settings load errors ${suffix}`, async ({ page }) => {
      const checks: Check[] = [];
      await prep(page, width, height, theme);
      const summaryLoad = (url: URL) => url.pathname === "/api/pages/project-amber" && url.searchParams.has("include_blocks");
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => { release = resolve; });
      await page.route(summaryLoad, async (route) => { await gate; await route.fallback(); });
      await page.goto("/?folder=folder-amber");
      const summary = page.getByTestId("v3-project-context");
      await expect(summary).toContainText("맥락을 불러오는 중…", { timeout: 30_000 });
      await summary.scrollIntoViewIfNeeded();
      await summary.screenshot({ path: path.join(out, `summary-loading-${suffix}.png`) });
      checks.push({ name: "8 loading stays inside the context frame under its head and settings button",
        ok: await summary.locator("h3").textContent() === "맥락" && await summary.getByRole("button", { name: "설정" }).isVisible() && await summary.getByText("프로젝트 컨텍스트").count() === 0 });
      release();
      await page.unroute(summaryLoad);

      await page.route(summaryLoad, (route) => route.fulfill({ status: 503, json: { detail: "unavailable" } }));
      await page.goto("/?folder=folder-amber");
      await expect(summary.locator(".v3-error-notice")).toContainText("맥락을 불러오지 못했습니다.", { timeout: 30_000 });
      await summary.scrollIntoViewIfNeeded();
      await summary.screenshot({ path: path.join(out, `summary-error-${suffix}.png`) });
      checks.push({ name: "8 a failed load shows the notice with reload in the same frame",
        ok: await summary.locator("h3").textContent() === "맥락" && await summary.getByRole("button", { name: "설정" }).isVisible() && await summary.getByRole("button", { name: "다시 불러오기" }).isVisible() });
      await page.unroute(summaryLoad);
      await summary.getByRole("button", { name: "다시 불러오기" }).click();
      await expect(summary.locator("dt")).toHaveCount(3, { timeout: 30_000 });
      checks.push({ name: "8 reload brings the summary back", ok: true });

      await page.goto("/?folder=rb-alpha");
      const settings = page.getByTestId("v3-project-context").getByRole("button", { name: "설정" });
      await settings.waitFor({ timeout: 30_000 });
      const settingsLoad = (url: URL) => url.pathname === "/api/pages/task-alpha" && url.searchParams.has("include_blocks");
      await page.route(settingsLoad, (route) => route.fulfill({ status: 503, json: { detail: "unavailable" } }));
      await settings.click();
      const notice = popup(page).locator(".v3-error-notice");
      await expect(notice).toContainText("폴더 설정을 불러오지 못했습니다");
      await notice.locator("summary").click();
      await shot(page, `settings-load-error-${suffix}`);
      checks.push({ name: "7 a failed settings load shows the notice with only the status as detail and keeps save off",
        ok: await notice.locator("strong").textContent() === "폴더 설정을 불러오지 못했습니다" && await notice.locator("pre").textContent() === "HTTP 503"
          && await footer(page).getByRole("button", { name: "저장" }).isDisabled(), detail: await notice.textContent() });
      await page.unroute(settingsLoad);
      await notice.getByRole("button", { name: "다시 불러오기" }).click();
      await expect(popup(page).locator('[data-testid="v3-project-dialog-form"]')).toBeVisible({ timeout: 30_000 });
      checks.push({ name: "7 reload brings the form back", ok: await footer(page).getByRole("button", { name: "저장" }).isEnabled() });
      record(`load-errors-${suffix}`, checks);
      expect(checks.filter((check) => !check.ok)).toEqual([]);
    });
  }
}

test("settings resize (1440 dark)", async ({ page }) => {
  const checks: Check[] = [];
  await prep(page, 1440, 1000, "dark");
  await page.goto("/?folder=rb-alpha");
  const settings = page.getByTestId("v3-project-context").getByRole("button", { name: "설정" });
  await settings.waitFor({ timeout: 30_000 });
  await settings.click();
  const description = popup(page).getByRole("textbox", { name: "설명" });
  await description.fill("창 크기를 바꿔도 남아야 하는 설명");
  await page.setViewportSize({ width: 360, height: 780 });
  await page.waitForTimeout(300);
  await shot(page, "settings-resized-360-dark");
  const fit = await horizontalFit(page, popup(page));
  checks.push({ name: "18 resized dialog fits the narrow width and keeps typed text", ok: fit.box!.right <= 360 && fit.box!.left >= 0 && await description.inputValue() === "창 크기를 바꿔도 남아야 하는 설명", detail: fit });
  record("resize", checks);
  expect(checks.filter((check) => !check.ok)).toEqual([]);
});
