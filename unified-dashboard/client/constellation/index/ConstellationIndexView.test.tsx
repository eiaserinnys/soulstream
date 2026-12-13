/** @vitest-environment jsdom */
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CardDetail, CardLinkedSession, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionSummary } from "@seosoyoung/soul-ui/shared/session-types";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { openBrowserNoticeTarget, useDashboardStore } from "@seosoyoung/soul-ui";
import { ConstellationEngine } from "../engine";
import { planTransitions } from "../engine/transitions";
import { createDomView, type DomView } from "../../tests/dom_test_helpers";
import { ConstellationIndexView, type ConstellationIndexViewProps } from "./ConstellationIndexView";

vi.mock("../../v3/CardDetailPane", () => ({
  CardDetailPane: ({ cardId }: { cardId: string }) => <div data-testid="ci-card-detail" data-card={cardId} />,
}));

vi.mock("../../v3/V3SearchModal", () => ({
  V3SearchModal: ({ open, sessions, onOpenSession, onOpenChange }: {
    open: boolean;
    sessions: SessionSummary[];
    onOpenSession(sessionId: string): void;
    onOpenChange(open: boolean): void;
  }) => open ? (
    <div role="dialog" data-testid="ci-search">
      <button type="button" data-testid="ci-search-close" onClick={() => onOpenChange(false)}>close</button>
      {sessions.map((session) => (
        <button
          key={session.agentSessionId}
          type="button"
          data-testid={`ci-search-${session.agentSessionId}`}
          onClick={() => { onOpenSession(session.agentSessionId); onOpenChange(false); }}
        >
          {session.displayName ?? session.agentSessionId}
        </button>
      ))}
    </div>
  ) : null,
}));

vi.mock("../../v3/PersistentSessionTaskList", () => ({
  PersistentSessionTaskList: ({ membership, onOpenCard }: {
    membership?: { cards: readonly CardRow[] };
    onOpenCard(cardId: string): void;
  }) => (
    <div data-testid="ci-task-list">
      {(membership?.cards ?? []).map((card) => (
        <button key={card.id} type="button" data-testid={`ci-task-${card.id}`} onClick={() => onOpenCard(card.id)}>
          {card.title}
        </button>
      ))}
    </div>
  ),
}));

vi.mock("../../v3/PersistentSessionWeeklyUsage", () => ({
  PersistentSessionWeeklyUsage: () => <div data-testid="ci-usage" />,
}));

vi.mock("../../v3/PersistentSessionEntry", () => ({
  PersistentSessionChoiceRow: ({ session, onSelect }: { session: { session_id: string; display_name: string | null }; onSelect(): void }) => (
    <button type="button" data-testid={`ci-pas-${session.session_id}`} onClick={onSelect}>
      {session.display_name ?? session.session_id}
    </button>
  ),
}));

vi.mock("../../v3/PersistentSessionChatView", () => ({
  PersistentSessionChatView: ({ sessionId, storeScope }: { sessionId: string; storeScope?: unknown }) => (
    <div data-testid="ci-chat-view" data-session={sessionId} data-scope={storeScope ? "scoped" : "global"} />
  ),
}));

vi.mock("../../components/ConfigModal", () => ({
  ConfigModal: ({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) => open ? (
    <div role="dialog" data-testid="ci-config">
      <button type="button" onClick={() => onOpenChange(false)}>close</button>
    </div>
  ) : null,
}));

vi.mock("../../hooks/useUsageSummary", () => ({
  useUsageSummary: () => ({
    summary: null,
    node: null,
    gauges: [],
    loading: false,
    loadState: "idle",
    evaluatedAtMs: 0,
    retry: vi.fn(),
  }),
}));

vi.mock("../../providers", () => ({
  orchestratorSessionProvider: {
    fetchSessions: vi.fn(async ({ sessionIds }: { sessionIds: readonly string[] }) => ({
      sessions: sessionIds.map((id) => ({
        agentSessionId: id,
        status: "completed",
        eventCount: 1,
      })),
    })),
  },
}));

vi.mock("@seosoyoung/soul-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@seosoyoung/soul-ui")>();
  return {
    ...actual,
    useSessionProvider: ({ sessionKey }: { sessionKey: string | null }) => ({
      status: "connected" as const,
      reconnect: vi.fn(),
      synchronizedSessionKey: sessionKey,
    }),
  };
});

const NOW = "2026-12-13T12:00:00Z";

function card(over: Partial<CardRow> & Pick<CardRow, "id">): CardRow {
  return {
    number: 1,
    folderId: "folder-1",
    title: over.id,
    request: "",
    brief: "",
    attachments: [],
    status: "todo",
    blockedKind: null,
    blockedDetail: null,
    positionKey: over.id,
    queuePositionKey: null,
    assigneeKind: null,
    assigneeAgentId: null,
    assigneeUserId: null,
    assigneeSessionId: null,
    nodeId: null,
    modelPreset: null,
    version: 1,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function summary(id: string, over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    agentSessionId: id,
    status: "completed",
    eventCount: 1,
    displayName: id,
    updatedAt: NOW,
    ...over,
  };
}

function linked(id: string, over: Partial<CardLinkedSession> = {}): CardLinkedSession {
  return {
    sessionId: id,
    cardId: "card-a",
    displayName: id,
    nodeId: "node-1",
    agentId: "agent-1",
    status: "completed",
    createdAt: NOW,
    callerSessionId: null,
    updatedAt: NOW,
    ...over,
  };
}

function detail(cardId: string, sessions: CardLinkedSession[]): CardDetail {
  return {
    card: card({ id: cardId }),
    reports: [],
    questions: [],
    sessions,
  };
}

function pasSession(id: string) {
  return {
    session_id: id,
    display_name: id,
    node_id: "node-1",
    folder_id: null,
    agent_id: "agent-1",
    agent_name: "에이전트",
    persistent: true,
    settings: {},
    runtime: { current_model: { model_preset: null, reasoning_effort: null, model: null }, pending: null },
  } as unknown as ConstellationIndexViewProps["pas"]["sessions"][number];
}

const cards = [
  card({ id: "card-a", number: 1, title: "첫 별", status: "running" }),
  card({ id: "card-b", number: 2, title: "둘째 별", status: "review" }),
];

const sessions = [
  summary("s-card-a", { cardId: "card-a", displayName: "첫 세션" }),
  summary("s-card-b", { cardId: "card-b", displayName: "둘째 세션" }),
  summary("s-none", { cardId: null, displayName: "카드 없는 세션" }),
];

function membership() {
  return {
    cards,
    loading: false,
    error: null,
    retry: vi.fn(),
  };
}

function props(over: Partial<ConstellationIndexViewProps> = {}): ConstellationIndexViewProps {
  return {
    ready: true,
    membership: membership(),
    cards,
    sessions,
    details: {},
    folders: [],
    pas: { sessions: [pasSession("pas-1")], loading: false, error: null, retry: vi.fn() },
    selectedPasId: "pas-1",
    onSelectPas: vi.fn(),
    email: "user@example.com",
    onConnectionError: vi.fn(),
    ...over,
  };
}

let view: DomView;

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: () => false,
  }));
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, writable: true, value: () => [] });
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    writable: true,
    value: () => ({ finished: Promise.resolve(), cancel() {} }),
  });
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ cards: [] }),
  })));
  window.localStorage.clear();
  window.history.replaceState(null, "", "/constellation");
  useDashboardStore.getState().reset();
  useDashboardStore.getState().setCatalog({ folders: [], sessions: {}, sessionList: sessions });
  useDashboardStore.getState().setActiveSession(null);
  useDashboardStore.getState().setActiveSessionSummary(null);
  useCardStore.getState().reset();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-design");
  document.documentElement.removeAttribute("data-look");
  view = createDomView();
});

afterEach(async () => {
  if (view.container.isConnected) await view.dispose();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(node: ReactNode) {
  await view.render(node);
}

async function rerender(node: ReactNode) {
  await view.render(node);
}

describe("ConstellationIndexView", () => {
  it("카드와 세션 첫 적재가 끝나기 전에는 엔진을 갱신하지 않고, 첫 갱신은 조용히 넘긴다", async () => {
    const update = vi.spyOn(ConstellationEngine.prototype, "update");
    await render(<ConstellationIndexView {...props({ ready: false })} />);

    expect(update).not.toHaveBeenCalled();
    expect(view.container.querySelectorAll(".constellation-hud .labels button")).toHaveLength(0);
    expect(view.container.querySelector(".ci-loading")).not.toBeNull();

    await rerender(<ConstellationIndexView {...props()} />);
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));

    const first = update.mock.calls[0]![0];
    expect(first.reconnect).toBe(true);
    expect(planTransitions(null, first.systems, { silent: !!first.reconnect }).transitions).toHaveLength(0);
    expect(view.container.querySelectorAll(".constellation-hud .labels button")).toHaveLength(2);
    expect(view.container.querySelector(".ci-loading")).toBeNull();
  });

  it("상세로 늘어난 세션은 전환 없이 더하고, 뒤따르는 카드 변화는 등장 효과를 낸다", async () => {
    const update = vi.spyOn(ConstellationEngine.prototype, "update");
    await render(<ConstellationIndexView {...props()} />);
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));

    await rerender(
      <ConstellationIndexView
        {...props({ details: { "card-a": detail("card-a", [linked("s-detail", { cardId: "card-a", callerSessionId: "s-card-a" })]) } })}
      />,
    );
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2));

    const second = update.mock.calls[1]![0];
    expect(second.reconnect).toBe(true);
    expect(second.systems[0]!.sessions.map((session) => session.id)).toContain("s-detail");
    const first = update.mock.calls[0]![0];
    expect(planTransitions(first.systems, second.systems, { silent: !!second.reconnect }).transitions).toHaveLength(0);

    const runningCards = [card({ ...cards[0]!, status: "blocked", blockedKind: "question" }), cards[1]!];
    await rerender(<ConstellationIndexView {...props({ cards: runningCards, membership: { ...membership(), cards: runningCards } })} />);
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(3));

    const third = update.mock.calls[2]![0];
    expect(third.reconnect).toBe(false);
    const transitions = planTransitions(second.systems, third.systems, { silent: !!third.reconnect }).transitions;
    expect(transitions).toHaveLength(1);
    expect(transitions[0]).toMatchObject({ kind: "state", cardId: "card-a", to: "ask" });
  });

  it("별을 고르면 카드 상세, 세션을 고르면 그 세션 대화, 고름을 풀면 할 일을 보여 준다", async () => {
    await render(<ConstellationIndexView {...props()} />);
    expect(view.container.querySelector('[data-testid="ci-task-list"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')).toBeNull();

    const star = view.container.querySelector<HTMLButtonElement>('.constellation-hud .labels button[data-i="0"]');
    expect(star).not.toBeNull();
    await act(async () => star!.click());
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-card")).toBe("card-a");

    const task = view.container.querySelector<HTMLButtonElement>('[data-testid="ci-task-card-b"]');
    await act(async () => task!.click());
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-card")).toBe("card-b");
    await vi.waitFor(() => {
      expect(view.container.querySelector('.constellation-hud .labels button.is-sel')?.getAttribute("data-i")).toBe("1");
    });

    const row = view.container.querySelector<HTMLButtonElement>('[data-testid="ci-ledger-s-card-a"]');
    expect(row).not.toBeNull();
    await act(async () => row!.click());
    const chat = view.container.querySelector('[data-testid="ci-chat-view"]');
    expect(chat?.getAttribute("data-session")).toBe("s-card-a");
    expect(chat?.getAttribute("data-scope")).toBe("scoped");
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')).toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-card")).toBe("card-a");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(view.container.querySelector('[data-testid="ci-task-list"]')).not.toBeNull();
    expect(document.activeElement).toBe(view.container.querySelector(".constellation-canvas"));
  });

  it("검색대에서 고른 세션의 카드 별을 고르고 오른쪽에 그 세션 대화를 연다", async () => {
    await render(<ConstellationIndexView {...props()} />);

    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-search-open"]')!.click());
    expect(view.container.querySelector('[data-testid="ci-search"]')).not.toBeNull();
    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-search-s-card-b"]')!.click());

    expect(view.container.querySelector('[data-testid="ci-search"]')).toBeNull();
    const chat = view.container.querySelector('[data-testid="ci-chat-view"]');
    expect(chat?.getAttribute("data-session")).toBe("s-card-b");
    await vi.waitFor(() => {
      expect(view.container.querySelector('.constellation-hud .labels button.is-sel')?.getAttribute("data-i")).toBe("1");
    });

    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-search-open"]')!.click());
    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-search-s-none"]')!.click());
    expect(view.container.querySelector('[data-testid="ci-chat-view"]')?.getAttribute("data-session")).toBe("s-none");
    expect(view.container.querySelector('.constellation-hud .labels button.is-sel')).toBeNull();
  });

  it("마운트 동안 알림 열기를 등록해 이 화면에서 카드 별과 세션을 고르고, 떠나면 등록을 푼다", async () => {
    await render(<ConstellationIndexView {...props()} />);

    expect(openBrowserNoticeTarget({ sessionId: "s-card-b" })).toBe(true);
    await vi.waitFor(() => {
      expect(view.container.querySelector('[data-testid="ci-chat-view"]')?.getAttribute("data-session")).toBe("s-card-b");
    });
    expect(window.location.pathname).toBe("/constellation");
    await vi.waitFor(() => {
      expect(view.container.querySelector('.constellation-hud .labels button.is-sel')?.getAttribute("data-i")).toBe("1");
    });

    expect(openBrowserNoticeTarget({ sessionId: "s-none" })).toBe(true);
    await vi.waitFor(() => {
      expect(view.container.querySelector('[data-testid="ci-chat-view"]')?.getAttribute("data-session")).toBe("s-none");
    });
    expect(window.location.pathname).toBe("/constellation");
    expect(view.container.querySelector('.constellation-hud .labels button.is-sel')).toBeNull();

    await view.dispose();
    expect(openBrowserNoticeTarget({ sessionId: "s-card-b" })).toBe(false);
  });

  it("화면을 떠나면 html 표식과 테마 클래스가 들어오기 전과 같고 활성 PAS 세션이 비워진다", async () => {
    document.documentElement.setAttribute("data-design", "before-design");
    document.documentElement.setAttribute("data-look", "before-look");
    document.documentElement.classList.remove("dark");

    await render(<ConstellationIndexView {...props()} />);
    expect(document.documentElement.getAttribute("data-design")).toBe("index");
    expect(document.documentElement.getAttribute("data-look")).toBe("obsidian");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    await vi.waitFor(() => expect(useDashboardStore.getState().activeSessionKey).toBe("pas-1"));

    await view.dispose();

    expect(document.documentElement.getAttribute("data-design")).toBe("before-design");
    expect(document.documentElement.getAttribute("data-look")).toBe("before-look");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(useDashboardStore.getState().activeSessionKey).toBeNull();
    expect(useDashboardStore.getState().activeSessionSummary).toBeNull();
  });
});
