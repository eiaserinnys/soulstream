import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "./test";
import type { CardDetail, CardQuestion, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { reviewCard } from "../client/v3/components-review-fixtures";
import { reportReviewEntries } from "../client/v3/persistent-report-review-data";
import { installChatUiRoutes, chatUiSession } from "./chat-ui-fixtures";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";

const shots = process.env.CARD_DESK_SHOTS ?? ".local/card-desk-shots";
const prefix = process.env.CARD_DESK_SHOT_PREFIX ?? "after";
const themes = ["light", "dark"] as const;
type Theme = typeof themes[number];
const at = "2026-10-14T10:00:00.000Z";

async function prepare(page: Page, theme: Theme) {
  mkdirSync(shots, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-10-14T12:00:00.000Z"));
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.addInitScript(value => {
    localStorage.setItem("ls.webglGlass", "0");
    localStorage.setItem("soul-dashboard-theme", value);
    Object.defineProperty(navigator.serviceWorker, "register", { configurable: true,
      value: async () => ({ update: async () => undefined, active: null, addEventListener: () => undefined }) });
    Object.defineProperty(navigator.serviceWorker, "controller", { configurable: true, get: () => null });
  }, theme);
}

async function usePreferences(page: Page, theme: Theme) {
  await page.route("**/api/user/preferences", route => route.fulfill({ json: { preferences: { appearance: theme }, hasBackground: false } }));
}

async function capture(page: Page, screen: string, theme: Theme) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(shots, `${prefix}-${screen}-${theme}.png`), animations: "disabled", caret: "hide" });
}

const historyCard: CardRow = { ...reviewCard, id: "desk-history", folderId: "folder-amber", title: "작업대 모양 고정", status: "running",
  items: [], assigneeKind: null, assigneeAgentId: null, assigneeSessionId: null, now: null };
const milestone = { id: "desk-now", text: "설계를 확인하고 있습니다", turn: "agent" as const, ask: null, at };
const historyDetail: CardDetail = { card: historyCard, reports: [], questions: [], sessions: [], comments: [], notes: [],
  nowHistory: [milestone] };
const progress = { cardId: historyCard.id, sessionIds: ["run-alpha-1"], bundles: [{ milestone,
  entries: [{ sessionId: "run-alpha-1", eventId: 1, startedAt: at, at, text: "옮길 규칙을 파일별로 확인하고 있습니다", truncated: false }] }] };

for (const theme of themes) {
  test(`card history keeps milestone and progress styles in ${theme}`, async ({ page }) => {
    await prepare(page, theme);
    await installV3VisualQaRoutes(page, { unifiedFolderView: true, postitCards: [historyCard] });
    await usePreferences(page, theme);
    let progressFails = false;
    await page.route(`**/api/cards/${historyCard.id}`, route => route.fulfill({ json: historyDetail }));
    await page.route(`**/api/cards/${historyCard.id}/progress`, route => progressFails
      ? route.fulfill({ status: 500, json: { detail: { error: { code: "E2E_PROGRESS_FAILED" } } } })
      : route.fulfill({ json: progress }));
    const open = async () => {
      await page.goto("/");
      await page.getByTestId("card-home").locator(`[data-card-id="${historyCard.id}"]`).getByRole("button", { name: /카드 .* 열기/ }).click();
      await expect(page.getByTestId("card-detail")).toBeVisible();
    };
    await open();
    const timeline = page.getByTestId("card-detail").locator(".v3-card-timeline");
    const line = timeline.locator(".pas-rt-milestone").first();
    await expect(line).toHaveCSS("display", "flex");
    await expect(line).toHaveCSS("align-items", "flex-start");
    await expect(line.locator(".pas-rt-milestone-dot")).toHaveCSS("width", "8px");
    await expect(line.locator(".pas-rt-milestone-text")).toHaveCSS("flex-grow", "1");
    await expect(line.locator(".pas-rt-milestone-text")).toHaveCSS("word-break", "keep-all");
    await expect(line.locator(".pas-rt-milestone-text")).toHaveCSS("overflow-wrap", "anywhere");
    await expect(timeline.locator(".pas-rt-notes").locator("xpath=..")).toHaveCSS("margin-top", "-8px");
    const toggle = timeline.locator(".pas-rt-notes-toggle");
    await expect(toggle).toHaveCSS("display", "inline-flex");
    await expect(toggle).toHaveCSS("border-top-width", "0px");
    const list = timeline.locator(".pas-rt-notes-list");
    await expect(list).toHaveCSS("list-style-type", "none");
    await expect(list).toHaveCSS("word-break", "keep-all");
    await expect(list).toHaveCSS("overflow-wrap", "anywhere");
    const entry = list.locator(".pas-rt-progress-entry");
    await expect(entry).toHaveCSS("flex-direction", "column");
    await expect(entry.locator("> div")).toHaveCSS("white-space", "pre-wrap");
    await capture(page, "card-detail", theme);

    progressFails = true;
    await open();
    const failure = page.getByTestId("card-detail").locator(".pas-rt-progress-error");
    await expect(failure).toHaveCSS("display", "flex");
    await expect(failure).toHaveCSS("justify-content", "space-between");
    await capture(page, "card-detail-progress-error", theme);
  });

  test(`answered question keeps the received label style in ${theme}`, async ({ page }) => {
    await prepare(page, theme);
    await installV3VisualQaRoutes(page, { unifiedFolderView: true });
    await usePreferences(page, theme);
    await page.goto("/components");
    const answered = page.locator(".v3-components-samples .v3-card-question-body > .v3-card-question-answered").first();
    const label = answered.locator(".pas-report-received-label");
    await expect(label).toHaveText("받은 답");
    await expect(label).toHaveCSS("margin-right", "8px");
    await expect(label).toHaveCSS("font-size", "12px");
    await answered.evaluate(element => element.scrollIntoView({ block: "center" }));
    await capture(page, "question-answered", theme);
  });

  test(`task list question tooltip keeps the answer button row style in ${theme}`, async ({ page }) => {
    await prepare(page, theme);
    await installPasQuestionList(page, theme);
    await page.locator(`[data-card-id="desk-question"]`).hover();
    const popup = page.locator(".v3-persistent-task-tooltip > .v3-surface");
    const actions = popup.locator(".pas-report-actions");
    await expect(actions).toBeVisible();
    await expect(actions).toHaveCSS("justify-content", "flex-end");
    await expect(actions).toHaveCSS("row-gap", "4px");
    await expect(actions).toHaveCSS("column-gap", "8px");
    await expect(actions.getByRole("button").first()).toHaveCSS("white-space", "nowrap");
    await expect(popup).toHaveCSS("padding-bottom", "12px");
    await expect(popup).toHaveCSS("opacity", "1");
    await capture(page, "pas-task-tooltip", theme);
  });
}

async function installPasQuestionList(page: Page, theme: Theme) {
  await page.route(/\/api\//, route => route.fulfill({ status: 404, json: { detail: { error: { code: "UNMOCKED_E2E_REQUEST" } } } }));
  await installChatUiRoutes(page, { example: "pas", ui: false, count: 3 });
  await page.route("**/api/sessions/*/timeline?*", route => route.fulfill({ json: { messages: [], next_cursor: null } }));
  await usePreferences(page, theme);
  const settings = { default_model: { model_preset: null, reasoning_effort: null }, fallback_models: [],
    show_generation_separator: true, show_character: true, animate_character: false, show_jev_candidates: true, show_turn_usage: true };
  const session = { session_id: chatUiSession, display_name: "서소영 영구 세션", node_id: "eiaserinnys", folder_id: "rb-alpha",
    agent_id: "seosoyoung-pas", agent_name: "서소영 (PAS)", persistent: true, persistent_report: reportReviewEntries, settings,
    runtime: { current_model: { model_preset: null, reasoning_effort: null, model: "codex" }, pending: null } };
  await page.route("**/api/persistent-sessions**", route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/persistent-sessions") return route.fulfill({ json: { sessions: [session], total: 1,
      create_defaults: { node_id: session.node_id, preferred_agent_id: session.agent_id, settings, initial_instruction: "", unavailable_reason: null } } });
    if (pathname.endsWith("/instructions")) return route.fulfill({ json: { instructions: [] } });
    return route.fulfill({ json: { session } });
  });
  const question: CardQuestion = { id: "desk-open-question", text: "이 장면들로 시안을 만들까요?", options: ["계속", "보류"], answer: null, askedAt: at, answeredAt: null };
  const card: CardRow = { ...reviewCard, id: "desk-question", number: 366, folderId: "rb-alpha", title: "PAS 카드 시안 구현 내용 확인",
    status: "blocked", blockedKind: "question", blockedDetail: question.text, statusChangedAt: at,
    assigneeKind: null, assigneeAgentId: null, assigneeSessionId: null, nodeId: null, positionKey: "a", queuePositionKey: null,
    now: { text: "시안 장면을 정리했습니다", turn: "user", ask: question.text, updatedAt: at, sessionId: chatUiSession } };
  await page.route(url => url.pathname === "/api/cards", route => route.fulfill({ json: { cards: [card] } }));
  await page.route(url => url.pathname === `/api/cards/${card.id}`, route => route.fulfill({
    json: { card, reports: [], questions: [question], sessions: [], comments: [], notes: [], nowHistory: [] } satisfies CardDetail }));
  await page.goto(`/persistent/${chatUiSession}`);
  await expect(page.getByTestId("persistent-session-screen")).toBeVisible();
  await page.getByRole("button", { name: "작업 목록", exact: true }).click();
  await expect(page.locator(`[data-testid='persistent-session-task-list'] [data-card-id="desk-question"]`)).toBeVisible();
}
