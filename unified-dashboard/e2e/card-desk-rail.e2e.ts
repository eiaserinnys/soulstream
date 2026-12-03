import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "./test";
import { installPasRail, railCards } from "./card-desk-pas-fixture";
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
  for (const group of ["결재 필요", "진행 중", "대기 및 할 일", "보관 및 처리됨"]) await expect(rail(page).getByRole("region", { name: group })).toBeVisible();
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

test("a card opened from a folder has neither the list nor the drawer button", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  const card = { ...railCards[0]!, id: "rail-folder", folderId: "folder-amber" };
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, postitCards: [card] });
  await page.route(`**/api/cards/${card.id}`, route => route.fulfill({ json: { card, reports: [], questions: [], sessions: [], comments: [], notes: [], nowHistory: [] } }));
  await page.goto("/");
  await page.locator(`[data-card-id="${card.id}"]`).getByRole("button", { name: /카드 .* 열기/ }).first().click();
  await expect(page.getByTestId("card-detail")).toBeVisible();
  await expect(rail(page)).toHaveCount(0);
  await expect(drawerToggle(page)).toHaveCount(0);
});
