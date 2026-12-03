import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "./test";
import { installPasRail, railCard, railCards } from "./card-desk-pas-fixture";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";

const shots = process.env.CARD_DESK_SHOTS ?? ".local/card-desk-shots";
const prefix = process.env.CARD_DESK_SHOT_PREFIX ?? "after";

async function capture(page: Page, name: string, width: number, theme: string) {
  mkdirSync(shots, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(shots, `${prefix}-${name}-${width}-${theme}.png`), animations: "disabled", caret: "hide" });
}

const taskList = (page: Page) => page.getByTestId("persistent-session-task-list");
const workspace = (page: Page) => page.getByTestId("v3-card-workspace");
const rail = (page: Page) => page.getByTestId("v3-card-rail");
const railRow = (page: Page, id: string) => rail(page).locator(`[data-card-id="${id}"]`);
const detailTitle = (page: Page) => page.getByTestId("card-detail").getByRole("heading", { level: 1 });
const drawerToggle = (page: Page) => page.locator("[data-card-list-toggle]");
const drawer = (page: Page) => page.getByRole("dialog", { name: "카드 목록" });
const title = (id: string) => railCards.find(card => card.id === id)!.title;

async function openFromTaskList(page: Page, id: string) {
  await taskList(page).locator(`[data-card-id="${id}"]`).click();
  await expect(page.getByTestId("card-detail")).toBeVisible();
  await expect(workspace(page)).not.toHaveAttribute("data-card-width-px", "0");
  await workspace(page).evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
}

test("the PAS card sheet lists cards on its left and keeps the one-line task list", async ({ page }) => {
  await installPasRail(page, "light", { width: 1440, height: 900 });
  await openFromTaskList(page, "rail-review");
  for (const group of ["실행 중", "막힘", "검수 대기", "대기", "드래프트", "보관 및 처리됨"]) await expect(rail(page).getByRole("region", { name: group, exact: true })).toBeVisible();
  const current = railRow(page, "rail-review");
  await expect(current).toHaveAttribute("aria-current", "true");
  for (const text of ["#401", "검수 대기", title("rail-review"), "이 순서로 진행해도 될까요?", "eiaserinnys", "검수 표준 모델"]) await expect(current).toContainText(text);
  await expect(current.locator("img")).toBeVisible();
  const lines = await Promise.all([".v3-card-rail-heading", ".v3-card-rail-now", ".v3-card-rail-chips"].map(async name => (await current.locator(name).boundingBox())!));
  expect(lines[1]!.y).toBeGreaterThanOrEqual(lines[0]!.y + lines[0]!.height);
  expect(lines[2]!.y).toBeGreaterThanOrEqual(lines[1]!.y + lines[1]!.height);
  const other = railRow(page, "rail-running");
  await expect(other.locator(".v3-card-unread-dot")).toBeVisible();
  await capture(page, "card-desk-rail", 1440, "light");
  await other.click();
  await expect(detailTitle(page)).toContainText(title("rail-running"));
  await expect(other).toHaveAttribute("aria-current", "true");
  await expect(other).toBeFocused();
  await expect(other.locator(".v3-card-unread-dot")).toHaveCount(0);
  await rail(page).getByRole("button", { name: /보관 및 처리됨/ }).click();
  await expect(railRow(page, "rail-snoozed")).toContainText("미뤄 둠:");
  await expect(railRow(page, "rail-cancelled-old")).toHaveCount(0);
  await capture(page, "card-desk-rail-archived", 1440, "light");
  await rail(page).getByRole("button", { name: "모두 읽음", exact: true }).click();
  await expect(rail(page).locator(".v3-card-unread-dot")).toHaveCount(0);
  await expect(rail(page).getByRole("button", { name: "모두 읽음", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "카드 닫기", exact: true }).click();
  const summary = taskList(page).locator('[data-card-id="rail-review"]');
  await expect(summary).toHaveClass(/v3-card-summary-row/);
  await expect(summary.locator(".v3-card-rail-chips")).toHaveCount(0);
  expect((await summary.boundingBox())!.height).toBeLessThanOrEqual(44);
});

for (const [width, theme] of [[1024, "dark"], [1920, "light"]] as const) {
  test(`the card sheet with its list stays inside ${width}px ${theme}`, async ({ page }) => {
    await installPasRail(page, theme, { width, height: 900 });
    await openFromTaskList(page, "rail-review");
    await expect(rail(page)).toBeVisible();
    await expect(drawerToggle(page)).toHaveCount(0);
    const boxes = [rail(page), page.getByTestId("card-detail"), ...await page.getByTestId("card-decide-bar").getByRole("button").all()];
    for (const element of boxes) {
      const box = (await element.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await capture(page, "card-desk-rail", width, theme);
  });
}

for (const width of [390, 800] as const) {
  test(`the card list becomes a drawer at ${width}px`, async ({ page }) => {
    await installPasRail(page, "light", { width, height: 900 });
    await openFromTaskList(page, "rail-review");
    await expect(rail(page)).toHaveCount(0);
    await expect(drawerToggle(page).locator(".v3-card-unread-dot")).toBeVisible();
    await drawerToggle(page).click();
    await expect(drawer(page)).toBeVisible();
    await expect(railRow(page, "rail-review")).toBeFocused();
    if (width === 390) await capture(page, "card-desk-rail-drawer", width, "light");
    await railRow(page, "rail-running").click();
    await expect(drawer(page)).toHaveCount(0);
    await expect(detailTitle(page)).toContainText(title("rail-running"));
    await expect(drawerToggle(page)).toBeFocused();
    await drawerToggle(page).click();
    await expect(drawer(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toHaveCount(0);
    await expect(page.getByTestId("card-detail")).toBeVisible();
    await expect(drawerToggle(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(workspace(page)).toHaveCount(0);
  });
}

test("a card opened from a folder shows its selected row in the list", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  const card = { ...railCards[0]!, id: "rail-folder", folderId: "folder-amber" };
  await page.addInitScript(() => localStorage.setItem("ls.webglGlass", "0"));
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, postitCards: [card] });
  await page.route(`**/api/cards/${card.id}`, route => route.fulfill({ json: { card, reports: [], questions: [], sessions: [], comments: [], notes: [], nowHistory: [] } }));
  await page.goto("/");
  await page.getByTestId("v3-project-row-folder-amber").getByRole("button", { name: "소울스트림", exact: true }).click();
  await page.locator(`[data-card-id="${card.id}"]`).getByRole("button", { name: /카드 .* 열기/ }).first().click();
  await expect(page.getByTestId("card-detail")).toBeVisible();
  await expect(rail(page)).toBeVisible();
  await expect(railRow(page, card.id)).toHaveAttribute("aria-current", "true");
  await expectRowInRail(page, card.id);
  await capture(page, "dashboard-card", 1440, "light");
});

async function expectRowInRail(page: Page, id: string) {
  await expect.poll(() => railRow(page, id).evaluate(element => {
    const viewport = element.closest('[data-slot="scroll-area-viewport"]');
    if (!viewport) return false;
    const row = element.getBoundingClientRect();
    const area = viewport.getBoundingClientRect();
    return row.top >= area.top - 1 && row.bottom <= area.bottom + 1;
  })).toBe(true);
}

async function expectRowClearOfListEnd(page: Page, id: string) {
  await expect.poll(() => railRow(page, id).evaluate(element => {
    const area = element.closest('[data-slot="scroll-area-viewport"]')!.getBoundingClientRect();
    return Math.round(area.bottom - element.getBoundingClientRect().bottom);
  })).toBeGreaterThanOrEqual(16);
}

const longCards = Array.from({ length: 36 }, (_, index) => railCard(`long-${index}`, 500 + index, "running", index + 1));

test("opens a lower PAS task and reveals its selected row", async ({ page }) => {
  await installPasRail(page, "light", { width: 1440, height: 900 }, { cards: longCards });
  await openFromTaskList(page, "long-35");
  await expect(railRow(page, "long-35")).toHaveAttribute("aria-current", "true");
  await expectRowInRail(page, "long-35");
  await expectRowClearOfListEnd(page, "long-35");
  await capture(page, "long-selected", 1440, "light");
  const viewport = rail(page).locator('[data-slot="scroll-area-viewport"]');
  await viewport.evaluate(element => { element.scrollTop = 0; });
  await rail(page).getByRole("button", { name: "모두 읽음", exact: true }).click();
  await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBe(0);
});

test("opens a collapsed draft and follows a dependency in the PAS desk", async ({ page }) => {
  const draft = railCard("draft", 600, "todo", 1);
  const source = railCard("source", 601, "running", 1, { dependsOn: [{ id: draft.id, number: draft.number, title: draft.title, status: draft.status, archived: false, met: false }] });
  await installPasRail(page, "light", { width: 1440, height: 900 }, { cards: [source, draft] });
  await openFromTaskList(page, "source");
  await page.locator(".v3-card-dependency-row").click();
  await expect(detailTitle(page)).toContainText(draft.title);
  await expect(railRow(page, draft.id)).toHaveAttribute("aria-current", "true");
  await expectRowInRail(page, draft.id);
});

test("opens a lower card from the dashboard and reveals it in the rail", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const cards = longCards.map(card => ({ ...card, folderId: "folder-amber" }));
  await page.addInitScript(() => localStorage.setItem("ls.webglGlass", "0"));
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, postitCards: cards });
  await page.route(/\/api\/cards\/long-\d+$/, route => {
    const id = route.request().url().split("/").at(-1);
    const card = cards.find(item => item.id === id);
    return route.fulfill({ json: { card, reports: [], questions: [], sessions: [], comments: [], notes: [], nowHistory: [] } });
  });
  await page.goto("/");
  await page.locator('[data-card-id="long-35"]').getByRole("button", { name: /카드 .* 열기/ }).first().click();
  await expect(detailTitle(page)).toContainText(cards[35]!.title);
  await expect(railRow(page, "long-35")).toHaveAttribute("aria-current", "true");
  await expectRowInRail(page, "long-35");
});

test("follows a dependency in the dashboard desk", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const target = { ...railCard("dashboard-target", 701, "running", 2), folderId: "folder-amber" };
  const source = { ...railCard("dashboard-source", 702, "running", 1, { dependsOn: [{ id: target.id, number: target.number, title: target.title, status: target.status, archived: false, met: false }] }), folderId: "folder-amber" };
  const cards = [source, target];
  await page.addInitScript(() => localStorage.setItem("ls.webglGlass", "0"));
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, postitCards: cards });
  await page.route(/\/api\/cards\/dashboard-(source|target)$/, route => {
    const card = cards.find(item => route.request().url().endsWith(item.id));
    return route.fulfill({ json: { card, reports: [], questions: [], sessions: [], comments: [], notes: [], nowHistory: [] } });
  });
  await page.goto("/");
  await page.locator('[data-card-id="dashboard-source"]').getByRole("button", { name: /카드 .* 열기/ }).first().click();
  await page.locator(".v3-card-dependency-row").click();
  await expect(detailTitle(page)).toContainText(target.title);
  await expect(railRow(page, target.id)).toHaveAttribute("aria-current", "true");
  await expectRowInRail(page, target.id);
});

test("card desk edges resize, persist, reset and show only a boundary highlight", async ({ page }) => {
  await installPasRail(page, "dark", { width: 1440, height: 900 });
  await openFromTaskList(page, "rail-review");
  const left = page.getByTestId("v3-card-workspace-left-divider");
  const middle = page.getByTestId("v3-card-rail-resizer");
  const frame = page.locator(".v3-card-workspace-pair");
  const initialRail = (await rail(page).boundingBox())!;
  const initialFrame = (await frame.boundingBox())!;
  await left.hover();
  await capture(page, "before-edge-hover", 1440, "dark");
  await expect(middle).toBeVisible();
  const before = await middle.evaluate(element => ({ background: getComputedStyle(element).backgroundColor, opacity: getComputedStyle(element, "::after").opacity }));
  expect(before.opacity).toBe("0");
  expect(before.background).toBe("rgba(0, 0, 0, 0)");
  await middle.hover();
  await expect(middle).toHaveCSS("cursor", "col-resize");
  await expect.poll(() => middle.evaluate(element => getComputedStyle(element, "::after").opacity)).toBe("1");
  expect(await middle.evaluate(element => getComputedStyle(element, "::after").width)).toBe("2px");
  const drag = async (target: typeof middle, dx: number) => {
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
  };
  await drag(middle, 64);
  await expect.poll(async () => (await rail(page).boundingBox())!.width).toBeCloseTo(initialRail.width + 64, 0);
  const fixedFrame = (await frame.boundingBox())!;
  expect(fixedFrame.x).toBeCloseTo(initialFrame.x, 0);
  expect(fixedFrame.x + fixedFrame.width).toBeCloseTo(initialFrame.x + initialFrame.width, 0);
  await page.reload();
  await page.getByRole("button", { name: "작업 목록", exact: true }).click();
  await openFromTaskList(page, "rail-review");
  await expect.poll(async () => (await rail(page).boundingBox())!.width).toBeCloseTo(initialRail.width + 64, 0);
  await middle.dblclick();
  await expect.poll(async () => (await rail(page).boundingBox())!.width).toBeCloseTo(initialRail.width, 0);
  await middle.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await rail(page).boundingBox())!.width).toBeCloseTo(initialRail.width + 24, 0);
  await page.keyboard.press("Home");
  await expect.poll(async () => (await rail(page).boundingBox())!.width).toBeCloseTo(initialRail.width, 0);
  const beforeLeft = (await frame.boundingBox())!;
  await drag(left, 40);
  await expect.poll(async () => (await frame.boundingBox())!.width).toBeCloseTo(beforeLeft.width - 40, 0);
  await expect.poll(async () => (await rail(page).boundingBox())!.width).toBeCloseTo(initialRail.width, 0);
  await page.reload();
  await page.getByRole("button", { name: "작업 목록", exact: true }).click();
  await openFromTaskList(page, "rail-review");
  await expect.poll(async () => (await frame.boundingBox())!.width).toBeCloseTo(beforeLeft.width - 40, 0);
  await left.dblclick();
  await expect.poll(async () => (await frame.boundingBox())!.width).toBeCloseTo(beforeLeft.width, 0);
});

test("the narrow PAS desk and its card list drawer reach the bottom of the screen", async ({ page }) => {
  await installPasRail(page, "light", { width: 390, height: 844 });
  await openFromTaskList(page, "rail-review");
  const bottom = (selector: string) => page.locator(selector).first().evaluate(element => element.getBoundingClientRect().bottom - innerHeight);
  await expect.poll(() => bottom(".v3-workspace-scrim")).toBeCloseTo(0, 0);
  await expect.poll(() => bottom('[data-testid="card-decide-bar"]')).toBeCloseTo(-16, 0);
  await drawerToggle(page).click();
  await expect(drawer(page)).toBeVisible();
  await expect.poll(() => drawer(page).evaluate(element => element.getBoundingClientRect().bottom - innerHeight)).toBeCloseTo(0, 0);
});

test("the narrow dashboard desk ends above the tab bar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const card = { ...railCards[0]!, id: "rail-mobile", folderId: "folder-amber" };
  await page.addInitScript(() => localStorage.setItem("ls.webglGlass", "0"));
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, postitCards: [card] });
  await page.route(`**/api/cards/${card.id}`, route => route.fulfill({ json: { card, reports: [], questions: [], sessions: [], comments: [], notes: [], nowHistory: [] } }));
  await page.goto("/");
  await page.locator(`[data-card-id="${card.id}"]`).getByRole("button", { name: /카드 .* 열기/ }).first().click();
  await expect(page.getByTestId("card-detail")).toBeVisible();
  const edges = await page.evaluate(() => ({ scrim: document.querySelector(".v3-workspace-scrim")!.getBoundingClientRect().bottom,
    tabs: document.querySelector(".v3-mobile-tabs")!.getBoundingClientRect().top }));
  expect(edges.scrim).toBeLessThanOrEqual(edges.tabs + 1);
});

async function openDashboardCard(page: Page, id: string, cards: typeof railCards) {
  await page.locator(`[data-card-id="${id}"]`).getByRole("button", { name: /카드 .* 열기/ }).first().click();
  await expect(detailTitle(page)).toContainText(cards.find(card => card.id === id)!.title);
  await expect(workspace(page)).not.toHaveAttribute("data-card-width-px", "0");
  await workspace(page).evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
}

for (const where of ["pas", "dashboard"] as const) test(`the outer edge widens the ${where} desk by the dragged distance and keeps the list width`, async ({ page }) => {
  const cards = railCards.map(card => ({ ...card, folderId: "folder-amber" }));
  const open = async () => {
    if (where === "pas") return openFromTaskList(page, "rail-review");
    return openDashboardCard(page, "rail-review", cards);
  };
  if (where === "pas") await installPasRail(page, "light", { width: 1440, height: 900 });
  else {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => localStorage.setItem("ls.webglGlass", "0"));
    await installV3VisualQaRoutes(page, { unifiedFolderView: true, postitCards: cards });
    await page.route(/\/api\/cards\/rail-[a-z-]+$/, route => {
      const card = cards.find(item => route.request().url().endsWith(`/${item.id}`));
      return route.fulfill({ json: { card, reports: [], questions: [], sessions: [], comments: [], notes: [], nowHistory: [] } });
    });
    await page.goto("/");
  }
  await open();
  const left = page.getByTestId("v3-card-workspace-left-divider");
  const frame = page.locator(".v3-card-workspace-pair");
  const width = async () => (await frame.boundingBox())!.width;
  const railWidth = async () => (await rail(page).boundingBox())!.width;
  const start = await frame.boundingBox();
  const startRail = await railWidth();
  const box = (await left.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 200, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => Math.abs(await width() - (start!.width + 200))).toBeLessThanOrEqual(2);
  const widened = (await frame.boundingBox())!;
  expect(Math.abs(widened.x + widened.width - (start!.x + start!.width))).toBeLessThanOrEqual(1);
  expect(Math.abs(await railWidth() - startRail)).toBeLessThanOrEqual(1);
  await page.reload();
  if (where === "pas") await page.getByRole("button", { name: "작업 목록", exact: true }).click();
  await open();
  await expect.poll(async () => Math.abs(await width() - (start!.width + 200))).toBeLessThanOrEqual(2);
  await left.dblclick();
  await expect.poll(async () => Math.abs(await width() - start!.width)).toBeLessThanOrEqual(1);
  await left.focus();
  await page.keyboard.press("ArrowLeft");
  await expect.poll(width).toBeGreaterThan(start!.width + 1);
  expect(Math.abs(await railWidth() - startRail)).toBeLessThanOrEqual(1);
});
