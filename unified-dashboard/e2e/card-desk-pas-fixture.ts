import { expect, type Page } from "./test";
import type { CardDetail, CardQuestion, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { reviewCard } from "../client/v3/components-review-fixtures";
import { reportReviewEntries } from "../client/v3/persistent-report-review-data";
import { chatUiSession, installChatUiRoutes } from "./chat-ui-fixtures";

const settings = {
  default_model: { model_preset: null, reasoning_effort: null }, fallback_models: [],
  show_generation_separator: true, show_character: true, animate_character: false,
  show_jev_candidates: true, show_turn_usage: true,
};
export const railNow = new Date("2026-10-14T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(railNow.getTime() - hours * 3_600_000).toISOString();
const LONG_TITLE = "카드 상세 왼쪽에 놓는 목록 행이 긴 제목을 한 줄 말줄임으로 끊는지 확인하는 카드";

function agent(nodeId: string): CardRow["assigneeAgent"] {
  return { agentId: "roselin", nodeId, agentName: "로젤린", portraitUrl: "/icon-192.png", modelPreset: "qa-standard", modelLabel: "검수 표준 모델" };
}

export function railCard(id: string, number: number, status: CardRow["status"], hours: number, patch: Partial<CardRow> = {}): CardRow {
  return { ...reviewCard, id, number, folderId: "rb-alpha", title: `목록 확인 카드 ${number}`, status, blockedKind: null, blockedDetail: null,
    statusChangedAt: hoursAgo(hours), updatedAt: hoursAgo(hours), assigneeKind: "agent", assigneeAgentId: "roselin", assigneeSessionId: null,
    assigneeAgent: agent("eiaserinnys"), nodeId: "eiaserinnys", modelPreset: "qa-standard", positionKey: String(number), queuePositionKey: null, snoozedUntil: null,
    items: [], now: { text: `${number}번 카드의 지금 상황입니다`, turn: "agent", ask: null, updatedAt: hoursAgo(hours), sessionId: null }, ...patch };
}

export const railCards: CardRow[] = [
  railCard("rail-review", 401, "review", 1, { title: LONG_TITLE,
    now: { text: "결과를 보고했습니다", turn: "user", ask: "이 순서로 진행해도 될까요?", updatedAt: hoursAgo(1), sessionId: null } }),
  railCard("rail-question", 402, "blocked", 2, { blockedKind: "question", assigneeAgent: agent("eias-linegames-wsl-long-node-name") }),
  railCard("rail-running", 403, "running", 1),
  railCard("rail-limit", 404, "blocked", 3, { blockedKind: "limit" }),
  railCard("rail-queued", 405, "queued", 4),
  railCard("rail-todo", 406, "todo", 5, { assigneeKind: null, assigneeAgentId: null, assigneeAgent: null, nodeId: null, modelPreset: null, now: null }),
  railCard("rail-hold", 407, "on_hold", 30),
  railCard("rail-snoozed", 408, "review", 2, { snoozedUntil: hoursAgo(-20) }),
  railCard("rail-cancelled", 409, "cancelled", 3),
  railCard("rail-cancelled-old", 410, "cancelled", 30),
];

export type PasDesk = { cards: readonly CardRow[]; questions?: Record<string, CardQuestion[]>; unread?: { baseline?: string; seen?: Record<string, string> } };

/** Opens the PAS screen with its right-hand task list, with every listed card unread unless the desk says otherwise. */
export async function installPasRail(page: Page, theme: "light" | "dark", viewport: { width: number; height: number }, desk: PasDesk = { cards: railCards }) {
  const cards = new Map(desk.cards.map(item => [item.id, item]));
  const questions = new Map(Object.entries(desk.questions ?? {}));
  const detailOf = (id: string): CardDetail => ({ card: cards.get(id)!, reports: [], questions: questions.get(id) ?? [], sessions: [], comments: [], notes: [], nowHistory: [] });
  let changes = 0;
  // The browser clock moves past each server timestamp, as it does when a response arrives.
  const change = async (id: string, patch: Partial<CardRow>) => {
    const at = new Date(railNow.getTime() + ++changes * 60_000);
    const found = cards.get(id)!;
    cards.set(id, { ...found, ...patch, version: found.version + 1, updatedAt: at.toISOString(), ...(patch.status ? { statusChangedAt: at.toISOString() } : {}) });
    await page.clock.setFixedTime(new Date(at.getTime() + 30_000));
  };
  await page.setViewportSize(viewport);
  await page.clock.setFixedTime(railNow);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.route(/\/api\//, route => route.fulfill({ status: 404, json: { detail: { error: { code: "UNMOCKED_E2E_REQUEST" } } } }));
  await installChatUiRoutes(page, { example: "pas", ui: false, count: 3, theme });
  await page.route("**/api/sessions/*/timeline?*", route => route.fulfill({ json: { messages: [], next_cursor: null } }));
  await page.route("**/api/user/preferences", route => route.fulfill({ json: { preferences: { appearance: theme }, hasBackground: false } }));
  const session = {
    session_id: chatUiSession, display_name: "서소영 영구 세션", node_id: "eiaserinnys", folder_id: "rb-alpha",
    agent_id: "seosoyoung-pas", agent_name: "서소영 (PAS)", persistent: true, persistent_report: reportReviewEntries, settings,
    runtime: { current_model: { model_preset: null, reasoning_effort: null, model: "codex" }, pending: null },
  };
  await page.route("**/api/persistent-sessions**", route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/persistent-sessions") return route.fulfill({ json: { sessions: [session], total: 1,
      create_defaults: { node_id: session.node_id, preferred_agent_id: session.agent_id, settings, initial_instruction: "", unavailable_reason: null } } });
    if (pathname.endsWith("/instructions")) return route.fulfill({ json: { instructions: [] } });
    return route.fulfill({ json: { session } });
  });
  await page.route(url => url.pathname === "/api/cards", route => {
    const query = new URL(route.request().url()).searchParams;
    const completedFrom = Date.parse(query.get("completedFrom") ?? "");
    return route.fulfill({ json: { cards: [...cards.values()].filter(item => query.get("status") === "done"
      ? item.status === "done" && Date.parse(item.statusChangedAt ?? item.updatedAt) >= completedFrom
      : item.status !== "done") } });
  });
  await page.route(url => /^\/api\/cards\/[^/]+(\/status|\/questions\/[^/]+\/answer)?$/.test(url.pathname), async route => {
    const [id, action, questionId] = new URL(route.request().url()).pathname.slice("/api/cards/".length).split("/").map(decodeURIComponent);
    if (!cards.has(id!)) return route.fulfill({ status: 404, json: { detail: { error: { code: "CARD_NOT_FOUND" } } } });
    const method = route.request().method();
    if (action === "status") await change(id!, { status: (route.request().postDataJSON() as { status: CardRow["status"] }).status });
    else if (action === "questions") {
      questions.set(id!, (questions.get(id!) ?? []).map(item => item.id === questionId ? { ...item, answer: "answered", answeredAt: railNow.toISOString() } : item));
      await change(id!, { status: "running", blockedKind: null });
    } else if (method === "PATCH") await change(id!, { snoozedUntil: (route.request().postDataJSON() as { snoozedUntil: string | null }).snoozedUntil });
    return route.fulfill({ json: detailOf(id!) });
  });
  await page.addInitScript(state => {
    localStorage.setItem("soulstream:card-status-seen:v1:qa@example.test", JSON.stringify(state));
  }, { baseline: desk.unread?.baseline ?? "2020-01-01T00:00:00.000Z", seen: desk.unread?.seen ?? {} });
  await page.goto(`/persistent/${chatUiSession}`);
  await expect(page.getByTestId("persistent-session-screen")).toBeVisible();
  await page.getByRole("button", { name: "작업 목록", exact: true }).click();
  await expect(page.locator("[data-testid='persistent-session-task-list'] [data-card-id]").first()).toBeVisible();
}
