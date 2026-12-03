import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "./test";
import type { CardCheckItem, CardDetail, CardLinkedSession, CardQuestion, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { reviewCard } from "../client/v3/components-review-fixtures";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";

const shots = process.env.CARD_DESK_SHOTS ?? ".local/card-desk-shots";
const prefix = process.env.CARD_DESK_SHOT_PREFIX ?? "after";
const themes = ["light", "dark"] as const;
const widths = [1440, 390] as const;
type Theme = typeof themes[number];
const at = "2026-10-14T10:00:00.000Z";
const assigneeId = "desk-decide-session";

const item: CardCheckItem = { id: 1, title: "상세 하단에 결재 막대가 보입니다", state: "done", result: "결과를 보고했습니다.",
  evidence: [{ type: "image", url: "/icon-192.png", label: "결재 화면" }], caveat: null, rev: 1, confirmed: null, fixOpen: 0,
  reopened: null, from: null, createdAt: at, reportedAt: at, display: "reported" };

function card(id: string, patch: Partial<CardRow> = {}): CardRow {
  return { ...reviewCard, id, folderId: "folder-amber", title: "작업대 결재 막대", status: "review", request: "결재를 정리합니다.",
    blockedKind: null, items: [item], assigneeKind: "session", assigneeAgentId: "roselin_codex", assigneeSessionId: assigneeId,
    now: { text: "결재를 기다립니다", turn: "user", ask: "확인해 주세요", updatedAt: at, sessionId: assigneeId }, ...patch };
}

function session(cardId: string, status: CardLinkedSession["status"]): CardLinkedSession {
  return { sessionId: assigneeId, cardId, displayName: assigneeId, nodeId: "eiaserinnys", agentId: "roselin_codex", agentName: "로젤린",
    agentPortraitUrl: "/system-portrait.png", modelPreset: "qa-standard", modelLabel: null,
    status, createdAt: at, updatedAt: at, callerSessionId: null };
}

type Options = { theme?: Theme; width?: number; sessionStatus?: CardLinkedSession["status"]; questions?: CardQuestion[] };

async function prepare(page: Page, value: CardRow, options: Options = {}) {
  const { theme = "light", width = 1440, sessionStatus = "running", questions = [] } = options;
  mkdirSync(shots, { recursive: true });
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(new Date("2026-10-14T12:00:00.000Z"));
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.addInitScript(mode => {
    localStorage.setItem("ls.webglGlass", "0");
    localStorage.setItem("soul-dashboard-theme", mode);
    Object.defineProperty(navigator.serviceWorker, "register", { configurable: true,
      value: async () => ({ update: async () => undefined, active: null, addEventListener: () => undefined }) });
    Object.defineProperty(navigator.serviceWorker, "controller", { configurable: true, get: () => null });
  }, theme);
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, postitCards: [value] });
  await page.route("**/api/user/preferences", route => route.fulfill({ json: { preferences: { appearance: theme }, hasBackground: false } }));
  let current = value;
  const detail = (): CardDetail => ({ card: current, reports: [], questions, comments: [], notes: [],
    sessions: [session(value.id, sessionStatus)],
    nowHistory: [{ id: "desk-now", text: "결재를 기다립니다", turn: "agent", ask: null, at }] });
  await page.route(`**/api/cards/${value.id}`, route => route.fulfill({ json: detail() }));
  const statuses: string[] = [];
  await page.route(`**/api/cards/${value.id}/status`, route => {
    const body = route.request().postDataJSON() as { status: CardRow["status"] };
    statuses.push(body.status);
    current = { ...current, status: body.status, version: current.version + 1 };
    return route.fulfill({ json: detail() });
  });
  await page.goto("/");
  await page.locator(`[data-card-id="${value.id}"]`).getByRole("button", { name: /카드 .* 열기/ }).first().click();
  const pane = page.getByTestId("card-detail");
  await expect(pane).toBeVisible();
  await expect(pane.locator(".v3-card-timeline .pas-rt-milestone").first()).toBeVisible();
  return { pane, statuses };
}

const bar = (pane: Locator) => pane.getByTestId("card-decide-bar");
const barButton = (pane: Locator, name: string) => bar(pane).getByRole("button", { name, exact: true });
const composer = (pane: Locator) => pane.locator(".v3-card-composer-slot textarea");

async function capture(page: Page, name: string, width: number, theme: Theme) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(shots, `${prefix}-${name}-${width}-${theme}.png`), animations: "disabled", caret: "hide" });
}

test("review card completes from the bar and undoes back to review", async ({ page }) => {
  const { pane, statuses } = await prepare(page, card("desk-decide-review"));
  await expect(pane.locator("textarea")).toHaveCount(0);
  for (const name of ["완료", "보류", "지시 적기"]) await expect(barButton(pane, name)).toBeVisible();
  await barButton(pane, "완료").click();
  await expect(bar(pane)).toContainText("완료됨");
  await expect(bar(pane).locator(".pas-undo-ring")).toBeVisible();
  await expect(pane).toBeVisible();
  expect(statuses).toEqual(["done"]);
  await barButton(pane, "되돌리기").click();
  await expect(barButton(pane, "완료")).toBeVisible();
  expect(statuses).toEqual(["done", "review"]);
});

test("running card holds from the bar and undoes back to running", async ({ page }) => {
  const { pane, statuses } = await prepare(page, card("desk-decide-running", { status: "running" }));
  await expect(bar(pane)).toContainText("에이전트 작업 중");
  await expect(barButton(pane, "완료")).toHaveCount(0);
  await barButton(pane, "보류").click();
  await expect(bar(pane)).toContainText("보류됨");
  expect(statuses).toEqual(["on_hold"]);
  await barButton(pane, "되돌리기").click();
  await expect(bar(pane)).toContainText("에이전트 작업 중");
  expect(statuses).toEqual(["on_hold", "running"]);
});

test("running card without a running session asks to resume", async ({ page }) => {
  const { pane } = await prepare(page, card("desk-decide-stopped", { status: "running" }), { sessionStatus: "interrupted" });
  await expect(bar(pane)).toContainText("세션 재개가 필요합니다");
});

test("composer opens with focus, Escape folds it first and the draft survives", async ({ page }) => {
  const { pane } = await prepare(page, card("desk-decide-escape"));
  await barButton(pane, "지시 적기").click();
  await expect(composer(pane)).toBeFocused();
  await composer(pane).fill("남겨 둘 초안");
  await page.keyboard.press("Escape");
  await expect(composer(pane)).toHaveCount(0);
  await expect(pane).toBeVisible();
  await barButton(pane, "지시 적기").click();
  await expect(composer(pane)).toHaveValue("남겨 둘 초안");
  await page.keyboard.press("Escape");
  await expect(composer(pane)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
});

test("c opens the composer instead of the folder dialog while a card is open", async ({ page }) => {
  const { pane } = await prepare(page, card("desk-decide-key"));
  await page.keyboard.press("c");
  await expect(composer(pane)).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("c");
  await expect(composer(pane)).toHaveValue("c");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("fix requests and question actions open the composer with focus", async ({ page }) => {
  const question: CardQuestion = { id: "desk-decide-question", text: "이대로 마칠까요?", options: ["마침", "보완"], answer: null, askedAt: at, answeredAt: null };
  const { pane } = await prepare(page, card("desk-decide-target", { status: "blocked", blockedKind: "question" }), { questions: [question] });
  await expect(composer(pane)).toHaveCount(0);
  await pane.getByTestId("card-evidence-strip").getByRole("button", { name: "고칠 점 남기기", exact: true }).click();
  await expect(pane.locator(".v3-card-target-notice")).toContainText("대상: 1번");
  await expect(composer(pane)).toBeFocused();
  for (const name of ["되묻기", "다르게 답하기"]) {
    await page.keyboard.press("Escape");
    await expect(composer(pane)).toHaveCount(0);
    await pane.locator(".v3-card-question-actions").getByRole("button", { name, exact: true }).click();
    await expect(composer(pane)).toBeFocused();
  }
});

for (const theme of themes) for (const width of widths) {
  test(`decide bar stays inside the detail at ${width} in ${theme}`, async ({ page }) => {
    const { pane } = await prepare(page, card("desk-decide-width"), { theme, width });
    const inside = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      const frame = (await pane.boundingBox())!;
      const buttons = await bar(pane).getByRole("button").all();
      expect(buttons.length).toBeGreaterThan(0);
      for (const button of buttons) {
        const box = (await button.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(frame.x);
        expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
        expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height);
        expect(await button.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      }
    };
    await inside();
    await capture(page, "card-decide-review", width, theme);
    await barButton(pane, "지시 적기").click();
    await expect(composer(pane)).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await capture(page, "card-decide-composer", width, theme);
    await page.keyboard.press("Escape");
    await barButton(pane, "완료").click();
    await expect(barButton(pane, "되돌리기")).toBeVisible();
    await inside();
    await capture(page, "card-decide-undo", width, theme);
  });
}

test("header complete shows the same undo row and keeps the detail open", async ({ page }) => {
  const confirmed = { ...item, display: "confirmed" as const, confirmed: { at, rev: 1 } };
  const { pane, statuses } = await prepare(page, card("desk-decide-header", { items: [confirmed] }));
  await pane.locator(".v3-folder-header-actions").getByRole("button", { name: "완료", exact: true }).click();
  await expect(bar(pane)).toContainText("완료됨");
  await expect(barButton(pane, "되돌리기")).toBeVisible();
  await expect(pane).toBeVisible();
  expect(statuses).toEqual(["done"]);
});
