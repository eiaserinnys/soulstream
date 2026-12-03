import { expect, test, type Page } from "./test";
import type { CardQuestion } from "@seosoyoung/soul-ui/cards/card-types";
import { CARD_COMPLETION_UNDO_MS } from "../../packages/wire-schema/src/persistent_report";
import { installPasRail, railCard, railNow } from "./card-desk-pas-fixture";

const question: CardQuestion = { id: "advance-choice", title: "어느 순서로 진행할까요?", text: "하나를 골라 주세요.", kind: "choice",
  options: ["이 순서로", "다른 순서로"], answer: null, askedAt: railNow.toISOString(), answeredAt: null };
const first = railCard("advance-review", 421, "review", 1);
const second = railCard("advance-question", 422, "blocked", 2, { blockedKind: "question" });
const third = railCard("advance-review-2", 423, "review", 3);
const fourth = railCard("advance-review-3", 424, "review", 4);
const running = railCard("advance-running", 425, "running", 1);
const cancelled = railCard("advance-cancelled", 426, "cancelled", 3);
const cards = [first, second, third, fourth, running, cancelled];
const afterUndoWindow = { timeout: CARD_COMPLETION_UNDO_MS + 10_000 };
const beforeUndoWindowEnds = { timeout: CARD_COMPLETION_UNDO_MS - 1_000 };

const rail = (page: Page) => page.getByTestId("v3-card-rail");
const railRow = (page: Page, id: string) => rail(page).locator(`[data-card-id="${id}"]`);
const detailTitle = (page: Page) => page.getByTestId("card-detail").getByRole("heading", { level: 1 });
const bar = (page: Page) => page.getByTestId("card-decide-bar");
const barButton = (page: Page, name: string) => bar(page).getByRole("button", { name, exact: true });

async function openDesk(page: Page, id: string, listed = cards) {
  await installPasRail(page, "light", { width: 1440, height: 900 }, { cards: listed, questions: { [second.id]: [question] } });
  await page.getByTestId("persistent-session-task-list").locator(`[data-card-id="${id}"]`).click();
  await expect(page.getByTestId("card-detail")).toBeVisible();
  const workspace = page.getByTestId("v3-card-workspace");
  await expect(workspace).not.toHaveAttribute("data-card-width-px", "0");
  await workspace.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
}

test("completing the first attention card moves on when the undo time ends", async ({ page }) => {
  await openDesk(page, first.id);
  await barButton(page, "완료").click();
  await expect(barButton(page, "되돌리기")).toBeVisible();
  await expect(detailTitle(page)).toContainText(first.title);
  await expect(detailTitle(page)).toContainText(third.title, afterUndoWindow);
  await expect(railRow(page, third.id)).toHaveAttribute("aria-current", "true");
  await expect(railRow(page, third.id)).toBeFocused();
  const archived = rail(page).getByRole("button", { name: /보관 및 처리됨/ });
  if (await archived.getAttribute("aria-expanded") === "false") await archived.click();
  await expect(railRow(page, cancelled.id)).toBeVisible();
  await expect(railRow(page, first.id).locator(".v3-card-unread-dot")).toHaveCount(0);
});

test("undo keeps the completed card open", async ({ page }) => {
  await openDesk(page, first.id);
  await barButton(page, "완료").click();
  await barButton(page, "되돌리기").click();
  await expect(barButton(page, "완료")).toBeVisible();
  await page.waitForTimeout(CARD_COMPLETION_UNDO_MS + 1_000);
  await expect(detailTitle(page)).toContainText(first.title);
});

test("answering and snoozing move on at once", async ({ page }) => {
  await openDesk(page, second.id);
  await barButton(page, "이 순서로").click();
  await expect(detailTitle(page)).toContainText(first.title, beforeUndoWindowEnds);
  await expect(railRow(page, first.id)).toBeFocused();
  await expect(railRow(page, second.id)).toBeVisible();
  await expect(railRow(page, second.id).locator(".v3-card-unread-dot")).toHaveCount(0);
  await barButton(page, "미루기").click();
  await page.getByRole("menuitem", { name: "1시간 뒤", exact: true }).click();
  await expect(detailTitle(page)).toContainText(third.title, beforeUndoWindowEnds);
  await expect(railRow(page, third.id)).toBeFocused();
});

test("completing the only attention card stays on it", async ({ page }) => {
  await openDesk(page, first.id, [first, running]);
  await barButton(page, "완료").click();
  await expect(barButton(page, "되돌리기")).toBeVisible();
  await expect(barButton(page, "되돌리기")).toHaveCount(0, afterUndoWindow);
  await expect(detailTitle(page)).toContainText(first.title);
});
