import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "./test";
import { installPasRail, railCard, railCards, railNow } from "./card-desk-pas-fixture";

const shots = process.env.CARD_DESK_SHOTS ?? ".local/card-desk-shots";
const prefix = process.env.CARD_DESK_SHOT_PREFIX ?? "after";
const done = railCard("rail-done", 411, "done", 0.5);
const longText = "결재 막대와 알림 말풍선이 좁은 폭에서도 대화창을 가리지 않는지 실제 화면에서 확인하고 남은 어긋남을 정리한 뒤 다시 보고하겠습니다. ".repeat(2).trim();
const longDone = railCard("rail-done", 411, "done", 0.5, { title: railCards[0]!.title,
  now: { text: longText, turn: "agent", ask: null, updatedAt: done.updatedAt, sessionId: null } });

const notice = (page: Page) => page.getByTestId("persistent-card-notice");
const taskList = (page: Page) => page.getByTestId("persistent-session-task-list");
const workspace = (page: Page) => page.getByTestId("v3-card-workspace");
const rail = (page: Page) => page.getByTestId("v3-card-rail");
const railRow = (page: Page, id: string) => rail(page).locator(`[data-card-id="${id}"]`);
const archivedHead = (page: Page) => rail(page).getByRole("button", { name: /보관 및 처리됨/ });
const unreadMark = (page: Page) => archivedHead(page).getByRole("img", { name: "미확인" });
const detailTitle = (page: Page) => page.getByTestId("card-detail").getByRole("heading", { level: 1 });

async function capture(page: Page, name: string, width: number, theme: string) {
  mkdirSync(shots, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(shots, `${prefix}-${name}-${width}-${theme}.png`), animations: "disabled", caret: "hide" });
}

async function openedSheet(page: Page) {
  await expect(page.getByTestId("card-detail")).toBeVisible();
  await expect(workspace(page)).not.toHaveAttribute("data-card-width-px", "0");
  await workspace(page).evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
}

test("the bubble counts every unread desk card and opens the first one without reading it", async ({ page }) => {
  await installPasRail(page, "light", { width: 1440, height: 900 }, { cards: [...railCards, done], unread: { seen: { "rail-review": railNow.toISOString() } } });
  for (const text of ["새 변경 9건", "30분 전", "#411 목록 확인 카드 411", `「완료」 상태가 되었습니다. ${done.now!.text}`, "누르면 작업대로 이동해 변경 카드에 빨간 점을 표시합니다"]) {
    await expect(notice(page)).toContainText(text);
  }
  await expect(taskList(page).locator('[data-card-id="rail-done"]')).toHaveCount(0);
  await capture(page, "notice", 1440, "light");
  await notice(page).click();
  await openedSheet(page);
  await expect(detailTitle(page)).toContainText("목록 확인 카드 402");
  await expect(railRow(page, "rail-question")).toHaveAttribute("aria-current", "true");
  await expect(unreadMark(page)).toBeVisible();
  await archivedHead(page).click();
  await expect(unreadMark(page)).toHaveCount(0);
  await expect(rail(page).getByRole("region", { name: "보관 및 처리됨" }).locator('[data-card-id="rail-done"]')).toBeVisible();
  await expect(railRow(page, "rail-question").locator(".v3-card-unread-dot")).toBeVisible();
  await expect(rail(page).locator(".v3-card-unread-dot")).toHaveCount(9);
  await expect(notice(page)).toContainText("새 변경 9건");
  await capture(page, "notice-open", 1440, "light");
  await railRow(page, "rail-question").click();
  await expect(railRow(page, "rail-question").locator(".v3-card-unread-dot")).toHaveCount(0);
  await expect(rail(page).locator(".v3-card-unread-dot")).toHaveCount(8);
  await expect(notice(page)).toContainText("새 변경 8건");
  await page.keyboard.press("Escape");
  await expect(workspace(page)).toHaveCount(0);
  await expect(notice(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await openedSheet(page);
  await expect(detailTitle(page)).toContainText("목록 확인 카드 403");
});

test("a card the bubble opens inside a folded group unfolds it and stays folded when folded again", async ({ page }) => {
  const baseline = new Date(railNow.getTime() - 45 * 60_000).toISOString();
  await installPasRail(page, "light", { width: 1440, height: 900 }, { cards: [...railCards, done], unread: { baseline } });
  await expect(notice(page)).toContainText("새 변경 1건");
  await notice(page).click();
  await openedSheet(page);
  await expect(archivedHead(page)).toHaveAttribute("aria-expanded", "true");
  await expect(railRow(page, "rail-done")).toBeVisible();
  await expect(railRow(page, "rail-done")).toHaveAttribute("aria-current", "true");
  await expect(railRow(page, "rail-done").locator(".v3-card-unread-dot")).toBeVisible();
  await expect(unreadMark(page)).toHaveCount(0);
  await archivedHead(page).click();
  await expect(archivedHead(page)).toHaveAttribute("aria-expanded", "false");
  await expect(railRow(page, "rail-done")).toHaveCount(0);
  await expect(unreadMark(page)).toBeVisible();
  await capture(page, "notice-folded", 1440, "light");
});

test("the bubble says nothing changed and still opens the first desk card", async ({ page }) => {
  await installPasRail(page, "light", { width: 1920, height: 900 }, { cards: [...railCards, done], unread: { baseline: railNow.toISOString() } });
  for (const text of ["새 변경 없음", "모두 확인됨", "새로운 카드 상태 변경이 없습니다. 눌러서 카드 작업대를 열 수 있습니다."]) await expect(notice(page)).toContainText(text);
  await capture(page, "notice-empty", 1920, "light");
  await notice(page).click();
  await openedSheet(page);
  await expect(detailTitle(page)).toContainText(railCards[0]!.title);
});

test("the bubble clamps long text beside the transcript at 1180", async ({ page }) => {
  await installPasRail(page, "dark", { width: 1180, height: 900 }, { cards: [...railCards, longDone] });
  await expect(notice(page)).toContainText("새 변경 10건");
  const box = (await notice(page).boundingBox())!;
  const main = (await page.locator(".persistent-session-main").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(main.x);
  const lines = await notice(page).evaluate(element => [".persistent-card-notice-title", ".persistent-card-notice-change"].map(name => {
    const text = element.querySelector<HTMLElement>(name)!;
    return { rows: Math.round(text.clientHeight / parseFloat(getComputedStyle(text).lineHeight)),
      clipped: text.scrollWidth > text.clientWidth || text.scrollHeight > text.clientHeight, inside: text.getBoundingClientRect().bottom <= element.getBoundingClientRect().bottom };
  }));
  expect(lines).toEqual([{ rows: 1, clipped: true, inside: true }, { rows: 2, clipped: true, inside: true }]);
  await capture(page, "notice", 1180, "dark");
});

test("below 1180 there is no bubble and the transcript stays whole", async ({ page }) => {
  await installPasRail(page, "light", { width: 1024, height: 900 }, { cards: [...railCards, done] });
  await page.getByRole("button", { name: "작업 목록 닫기", exact: true }).click();
  await expect(page.locator(".persistent-session-main [data-slot='chat-input-composer']")).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await capture(page, "notice", 1024, "light");
});

test("a message from the PAS screen carries no report context", async ({ page }) => {
  await installPasRail(page, "light", { width: 1440, height: 900 }, { cards: [...railCards, done] });
  const sends: unknown[] = [];
  await page.route("**/api/sessions/*/intervene", route => {
    sends.push(route.request().postDataJSON());
    return route.fulfill({ json: { delivered: true } });
  });
  const main = page.locator(".persistent-session-main");
  await main.locator("[data-slot='chat-input-composer'] textarea").fill("지금 상황을 알려 줘");
  await main.getByTestId("send-button").click();
  await expect.poll(() => sends.length).toBe(1);
  expect(JSON.stringify(sends[0])).toContain("지금 상황을 알려 줘");
  expect(JSON.stringify(sends[0])).not.toMatch(/persistent_report_(visible|reply)/);
});
