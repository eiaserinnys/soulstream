/** @vitest-environment jsdom */
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CardDetail, CardLinkedSession, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionSummary } from "@seosoyoung/soul-ui/shared/session-types";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { openBrowserNoticeTarget, useDashboardStore } from "@seosoyoung/soul-ui";
import { Camera } from "../engine/camera";
import { ConstellationEngine } from "../engine";
import { planTransitions } from "../engine/transitions";
import { createDomView, type DomView } from "../../tests/dom_test_helpers";

const desk = vi.hoisted(() => ({
  cards: [] as CardRow[],
  unread: [] as string[],
  markAllSeen: (() => undefined) as () => void,
}));

vi.mock("../../v3/CardWorkspace", () => ({
  CardWorkspace: ({ cardId, initialSessionId, onClose }: { cardId: string; initialSessionId?: string | null; onClose(): void }) => (
    <div data-testid="ci-card-detail" data-card={cardId} data-initial={initialSessionId ?? ""}>
      <button type="button" data-testid="ci-card-close" onClick={onClose}>close</button>
    </div>
  ),
}));

vi.mock("../../v3/V3SessionPanel", () => ({
  V3SessionPanel: ({ sessions, activeSessionId, onOpenSession }: {
    sessions: readonly SessionSummary[];
    activeSessionId: string | null;
    onOpenSession(session: SessionSummary): void;
  }) => (
    <div data-testid="ci-session-panel" data-active={activeSessionId ?? ""}>
      {sessions.map((session) => (
        <button
          key={session.agentSessionId}
          type="button"
          data-testid={`ci-session-row-${session.agentSessionId}`}
          onClick={() => onOpenSession(session)}
        >
          {session.displayName ?? session.agentSessionId}
        </button>
      ))}
    </div>
  ),
}));

vi.mock("../../v3/SessionMenuProvider", () => ({
  SessionMenuProvider: ({ children, sessions }: { children: ReactNode; sessions: readonly SessionSummary[] }) => (
    <div data-testid="ci-session-menu" data-sessions={sessions.length}>{children}</div>
  ),
}));

vi.mock("../../v3/PersistentSessionTaskList", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../v3/PersistentSessionTaskList")>(),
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

vi.mock("../../v3/PersistentSessionChatView", () => ({
  PersistentSessionChatView: ({ sessionId, storeScope, chatInputDisabled }: { sessionId: string; storeScope?: unknown; chatInputDisabled?: boolean }) => (
    <div data-testid={`ci-chat-view-${sessionId}`} data-session={sessionId} data-scope={storeScope ? "scoped" : "global"} data-disabled={chatInputDisabled ? "true" : "false"}>
      <textarea data-testid={`ci-chat-input-${sessionId}`} />
    </div>
  ),
}));

vi.mock("../../v3/PersistentSessionEmptyState", () => ({
  PersistentSessionEmptyState: () => <div data-testid="ci-pas-empty" />,
}));

vi.mock("../../v3/SessionFilesPanel", () => ({
  SessionFilesPane: ({ sessionId }: { sessionId: string }) => <div data-testid="ci-files" data-session={sessionId} />,
}));

vi.mock("../../v3/InternalLinkViewers", () => ({ InternalLinkViewers: () => null }));

vi.mock("../../v3/DashboardInternalLinks", () => ({ useRegisterDashboardLinkOpeners: () => undefined }));

vi.mock("../../v3/AtomDashboardButton", () => ({ AtomDashboardButton: () => <a data-testid="ci-atom" href="/atom">atom</a> }));

vi.mock("../../v3/PersistentSessionEntry", () => ({
  PersistentSessionChoiceRow: ({ session, onSelect }: { session: { session_id: string; display_name: string | null }; onSelect(): void }) => (
    <button type="button" data-testid={`ci-pas-${session.session_id}`} onClick={onSelect}>
      {session.display_name ?? session.session_id}
    </button>
  ),
}));

vi.mock("../../v3/use-card-desk-list", async () => {
  const React = await import("react");
  return {
    useCardDeskList: (_email: string | null | undefined, _selected: string | null, onSelect: (id: string) => void) => {
      const [unread, setUnread] = React.useState<ReadonlySet<string>>(() => new Set(desk.unread));
      const drop = (id: string) => setUnread((current) => {
        if (!current.has(id)) return current;
        const next = new Set(current);
        next.delete(id);
        return next;
      });
      return {
        membership: { cards: desk.cards, loading: false, error: null, retry: vi.fn() },
        unreadIds: unread,
        markSeen: drop,
        markAllSeen: () => { desk.markAllSeen(); setUnread(new Set()); },
        openCard: (id: string) => { drop(id); onSelect(id); },
        openNotice: (id: string) => onSelect(id),
      };
    },
  };
});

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

import { ConstellationIndexView, type ConstellationIndexViewProps } from "./ConstellationIndexView";
import { buildSystems } from "./adapter";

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
    pas: {
      sessions: [pasSession("pas-1")],
      loading: false,
      error: null,
      retry: vi.fn(),
      api: {} as ConstellationIndexViewProps["pas"]["api"],
      defaults: null,
      applySaved: vi.fn(),
    },
    selectedPasId: "pas-1",
    onSelectPas: vi.fn(),
    email: "user@example.com",
    onConnectionError: vi.fn(),
    nodeConnectivity: { ready: true, connectedNodeIds: new Set(["node-1"]) },
    ...over,
  };
}

let view: DomView;

function motionMedia(reduced = false) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduced && query.includes("reduced-motion"),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: () => false,
  }));
}

beforeEach(() => {
  motionMedia();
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
  Object.defineProperty(Element.prototype, "setPointerCapture", { configurable: true, writable: true, value: () => undefined });
  Object.defineProperty(Element.prototype, "releasePointerCapture", { configurable: true, writable: true, value: () => undefined });
  Object.defineProperty(Element.prototype, "hasPointerCapture", { configurable: true, writable: true, value: () => false });
  Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, writable: true, value: () => undefined });
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ cards: [] }),
  })));
  desk.cards = cards;
  desk.unread = [];
  desk.markAllSeen = () => undefined;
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

async function press(key: string, target: EventTarget = window) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

async function emptyCanvasClick() {
  const canvas = view.container.querySelector<HTMLCanvasElement>(".constellation-canvas");
  expect(canvas).not.toBeNull();
  await act(async () => {
    canvas!.dispatchEvent(new MouseEvent("pointerdown", { clientX: 40, clientY: 640, bubbles: true }));
    canvas!.dispatchEvent(new MouseEvent("pointerup", { clientX: 40, clientY: 640, bubbles: true }));
  });
}

async function dragResizer(side: "left" | "right", fromX: number, toX: number) {
  const resizer = view.container.querySelector<HTMLElement>(`[data-testid="ci-resizer-${side}"]`);
  expect(resizer).not.toBeNull();
  await act(async () => {
    resizer!.dispatchEvent(new MouseEvent("pointerdown", { clientX: fromX, clientY: 400, bubbles: true }));
    resizer!.dispatchEvent(new MouseEvent("pointermove", { clientX: toX, clientY: 400, bubbles: true }));
    resizer!.dispatchEvent(new MouseEvent("pointerup", { clientX: toX, clientY: 400, bubbles: true }));
  });
}

async function dblclickResizer(side: "left" | "right") {
  const resizer = view.container.querySelector<HTMLElement>(`[data-testid="ci-resizer-${side}"]`);
  expect(resizer).not.toBeNull();
  await act(async () => {
    resizer!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
}

function columnPx(name: "--ci-left-px" | "--ci-right-px"): string {
  const root = view.container.querySelector<HTMLElement>('[data-testid="constellation-index"]')!;
  return root.style.getPropertyValue(name);
}

describe("ConstellationIndexView", () => {
  it("카드와 세션 첫 적재가 끝나기 전에는 엔진을 갱신하지 않고, 첫 갱신은 조용히 넘긴다", async () => {
    const update = vi.spyOn(ConstellationEngine.prototype, "update");
    await render(<ConstellationIndexView {...props({ ready: false })} />);

    expect(update).not.toHaveBeenCalled();
    expect(view.container.querySelectorAll(".constellation-hud .labels button[data-i]")).toHaveLength(0);
    expect(view.container.querySelector(".ci-loading")).not.toBeNull();

    await rerender(<ConstellationIndexView {...props()} />);
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));

    const first = update.mock.calls[0]![0];
    expect(first.reconnect).toBe(true);
    expect(planTransitions(null, first.systems, { silent: !!first.reconnect }).transitions).toHaveLength(0);
    expect(view.container.querySelectorAll(".constellation-hud .labels button[data-i]")).toHaveLength(2);
    expect(view.container.querySelector(".ci-loading")).toBeNull();
  });

  it("카드 없는 세션의 글만 바뀐 갱신은 엔진을 다시 갱신하지 않는다", async () => {
    const update = vi.spyOn(ConstellationEngine.prototype, "update");
    await render(<ConstellationIndexView {...props()} />);
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));

    const changed = sessions.map((session) => (
      session.agentSessionId === "s-none"
        ? { ...session, lastMessage: { type: "assistant_message" as const, preview: "카드 없는 새 글", timestamp: NOW } }
        : session
    ));
    await rerender(<ConstellationIndexView {...props({ sessions: changed })} />);
    expect(update).toHaveBeenCalledTimes(1);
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

  it("별을 고르면 오른쪽에 카드 작업대, 카드 세션을 고르면 작업대에 그 세션 열, 카드 없는 세션은 세션 대화, 고름을 풀면 할 일", async () => {
    await render(<ConstellationIndexView {...props()} />);
    expect(view.container.querySelector('[data-testid="ci-task-list"]')).toBeNull();
    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-inspector-toggle"]')!.click());
    expect(view.container.querySelector('[data-testid="ci-task-list"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')).toBeNull();

    const star = view.container.querySelector<HTMLButtonElement>('.constellation-hud .labels button[data-i="0"]');
    expect(star).not.toBeNull();
    await act(async () => star!.click());
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-card")).toBe("card-a");

    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-card-close"]')!.click());
    const task = view.container.querySelector<HTMLButtonElement>('[data-testid="ci-task-card-b"]');
    await act(async () => task!.click());
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-card")).toBe("card-b");
    await vi.waitFor(() => {
      expect(view.container.querySelector('.constellation-hud .labels button.is-sel')?.getAttribute("data-i")).toBe("1");
    });

    const row = view.container.querySelector<HTMLButtonElement>('[data-testid="ci-session-row-s-card-a"]');
    expect(row).not.toBeNull();
    await act(async () => row!.click());
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-initial")).toBe("s-card-a");
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-card")).toBe("card-a");

    const plain = view.container.querySelector<HTMLButtonElement>('[data-testid="ci-session-row-s-none"]');
    await act(async () => plain!.click());
    expect(view.container.querySelector('[data-testid="ci-chat-view-s-none"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')).toBeNull();
    expect(view.container.querySelector('.constellation-hud .labels button.is-sel')).toBeNull();

    await press("Escape");
    expect(view.container.querySelector('[data-testid="ci-chat-view-s-none"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-task-list"]')).not.toBeNull();
    expect(document.activeElement).toBe(view.container.querySelector(".constellation-canvas"));
  });

  it("검색 칸에서 카드 세션을 ↓와 Enter로 고르면 그 별과 세션이 열리고, /로 초점이 간다", async () => {
    await render(<ConstellationIndexView {...props()} />);

    const input = view.container.querySelector<HTMLInputElement>('[data-testid="ci-search-input"]');
    expect(input).not.toBeNull();
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      input!.focus();
      setValue.call(input, "둘째");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(view.container.querySelector('[data-testid="ci-search-results"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="ci-search-result-s-card-b"]')).not.toBeNull();

    await act(async () => {
      input!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(view.container.querySelector('[data-testid="ci-search-results"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-card")).toBe("card-b");
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-initial")).toBe("s-card-b");
    await vi.waitFor(() => {
      expect(view.container.querySelector('.constellation-hud .labels button.is-sel')?.getAttribute("data-i")).toBe("1");
    });

    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="ci-card-close"]')!.click();
    });
    document.body.focus();
    await press("/");
    expect(document.activeElement).toBe(input);
  });

  it("키 가드: 채팅 입력, 왼쪽 칸, 오른쪽 칸에 초점이 있으면 카메라가 움직이지 않고 캔버스에서는 움직인다", async () => {
    const turn = vi.spyOn(Camera.prototype, "turn");
    const nudge = vi.spyOn(Camera.prototype, "nudgeTurn");
    await render(<ConstellationIndexView {...props()} />);
    turn.mockClear();
    nudge.mockClear();

    await act(async () => view.container.querySelector<HTMLTextAreaElement>('[data-testid="ci-chat-input-pas-1"]')!.focus());
    await press("ArrowUp", view.container.querySelector<HTMLTextAreaElement>('[data-testid="ci-chat-input-pas-1"]')!);
    await press("+", view.container.querySelector<HTMLTextAreaElement>('[data-testid="ci-chat-input-pas-1"]')!);
    expect(turn).not.toHaveBeenCalled();
    expect(nudge).not.toHaveBeenCalled();

    const sessionRow = view.container.querySelector<HTMLButtonElement>('[data-testid="ci-session-row-s-card-a"]')!;
    await act(async () => sessionRow.focus());
    await press("ArrowLeft", sessionRow);
    expect(turn).not.toHaveBeenCalled();
    expect(nudge).not.toHaveBeenCalled();

    const magnify = vi.spyOn(Camera.prototype, "magnify");
    await press("+", sessionRow);
    await press("-", sessionRow);
    expect(magnify).not.toHaveBeenCalled();

    const dockName = view.container.querySelector<HTMLButtonElement>(".ci-dock-name")!;
    await act(async () => dockName.focus());
    await press("ArrowRight", dockName);
    await press("+", dockName);
    expect(turn).not.toHaveBeenCalled();
    expect(nudge).not.toHaveBeenCalled();
    expect(magnify).not.toHaveBeenCalled();

    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-inspector-toggle"]')!.click());
    const taskRow = view.container.querySelector<HTMLButtonElement>('[data-testid="ci-task-card-a"]')!;
    await act(async () => taskRow.focus());
    await press("ArrowDown", taskRow);
    await press("+", taskRow);
    expect(nudge).not.toHaveBeenCalled();
    expect(magnify).not.toHaveBeenCalled();

    const canvas = view.container.querySelector<HTMLCanvasElement>(".constellation-canvas")!;
    for (const role of ["menu", "listbox", "dialog"]) {
      const overlay = document.createElement("div");
      overlay.setAttribute("role", role);
      document.body.append(overlay);
      await act(async () => canvas.focus());
      await press("ArrowUp", canvas);
      await press("+", canvas);
      expect(nudge, role).not.toHaveBeenCalled();
      expect(magnify, role).not.toHaveBeenCalled();
      overlay.remove();
    }

    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-settings"]')!.click());
    await vi.waitFor(() => expect(view.container.querySelector('[data-testid="ci-config"]')).not.toBeNull());
    await press("ArrowUp", canvas);
    await press("+", canvas);
    expect(nudge).not.toHaveBeenCalled();
    expect(magnify).not.toHaveBeenCalled();
    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-config"] button')!.click());

    await act(async () => canvas.focus());
    await press("ArrowUp", canvas);
    expect(nudge.mock.calls.length + turn.mock.calls.length).toBeGreaterThan(0);
  });

  it("PAS 기능 동일: 목록에 없는 카드만 안 읽음이면 점이 없다", async () => {
    desk.unread = ["card-not-listed"];
    await render(<ConstellationIndexView {...props()} />);
    expect(view.container.querySelector('[data-testid="ci-unread-dot"]')).toBeNull();
    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-inspector-toggle"]')!.click());
    expect(view.container.querySelector('[data-testid="ci-tasks-mark-all"]')).toBeNull();
  });

  it("화면에서 P를 고르면 확대 상한이 2이고, 고름을 풀면 5로 돌아온다", async () => {
    motionMedia(true);
    const magnify = vi.spyOn(Camera.prototype, "magnify");
    await render(<ConstellationIndexView {...props()} />);
    const zoomIn = view.container.querySelector<HTMLButtonElement>('[data-testid="ci-zoom-in"]')!;
    const zoomMany = async () => {
      for (let n = 0; n < 12; n += 1) await act(async () => zoomIn.click());
    };
    await act(async () => view.container.querySelector<HTMLButtonElement>('.constellation-hud .labels button[data-pas]')!.click());
    await zoomMany();
    const camera = magnify.mock.contexts.at(-1) as unknown as Camera;
    expect(camera.zoom).toBe(2);

    await press("Escape");
    await zoomMany();
    expect(camera.zoom).toBe(5);
  });

  it("PAS 기능 동일: 안 읽음 점과 모두 읽음, 노드가 끊긴 영구 세션 입력 막힘, 세션 메뉴 제공자", async () => {
    desk.unread = ["card-a"];
    const markAllSeen = vi.fn();
    desk.markAllSeen = markAllSeen;
    await render(<ConstellationIndexView {...props()} />);

    expect(view.container.querySelector('[data-testid="ci-session-menu"]')?.getAttribute("data-sessions")).toBe("3");
    expect(view.container.querySelector('[data-testid="ci-unread-dot"]')).not.toBeNull();
    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-inspector-toggle"]')!.click());
    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-tasks-mark-all"]')!.click());
    expect(markAllSeen).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(view.container.querySelector('[data-testid="ci-unread-dot"]')).toBeNull());

    await rerender(<ConstellationIndexView {...props({ nodeConnectivity: { ready: true, connectedNodeIds: new Set() } })} />);
    expect(view.container.querySelector('[data-testid="ci-chat-view-pas-1"]')?.getAttribute("data-disabled")).toBe("true");
  });

  it("P를 고르면 오른쪽에 P 상세가 보이고, 고름을 풀면 상세가 닫힌다", async () => {
    await render(<ConstellationIndexView {...props()} />);
    const pas = view.container.querySelector<HTMLButtonElement>('.constellation-hud .labels button[data-pas]');
    expect(pas).not.toBeNull();
    await act(async () => pas!.click());
    expect(view.container.querySelector('[data-testid="ci-pas-detail"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="ci-task-list"]')).toBeNull();

    await press("Escape");
    expect(view.container.querySelector('[data-testid="ci-pas-detail"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-task-list"]')).not.toBeNull();
  });

  it("은하 조작 단추: 원점은 고름을 풀고 카메라를 처음으로 돌리며, 동작 줄이기면 정지 단추가 멈춤으로 시작한다", async () => {
    const fly = vi.spyOn(Camera.prototype, "fly");
    await render(<ConstellationIndexView {...props()} />);
    await act(async () => view.container.querySelector<HTMLButtonElement>('.constellation-hud .labels button[data-i="0"]')!.click());
    fly.mockClear();
    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-reset"]')!.click());
    expect(fly).toHaveBeenCalledWith(true);
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')).toBeNull();

    motionMedia(true);
    await view.dispose();
    view = createDomView();
    await render(<ConstellationIndexView {...props()} />);
    expect(view.container.querySelector('[data-testid="ci-pause"]')?.getAttribute("aria-pressed")).toBe("true");
  });

  it("빈 곳 클릭: 채팅이 펼쳐져 있으면 접히고 고름은 남으며, 접혀 있으면 고름이 풀린다", async () => {
    await render(<ConstellationIndexView {...props()} />);
    await act(async () => view.container.querySelector<HTMLButtonElement>('.constellation-hud .labels button[data-i="0"]')!.click());
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')).not.toBeNull();
    const dock = view.container.querySelector('[data-testid="ci-pas-dock"]')!;
    const input = view.container.querySelector<HTMLTextAreaElement>('[data-testid="ci-chat-input-pas-1"]')!;
    await act(async () => input.focus());
    expect(dock.getAttribute("data-expanded")).toBe("true");

    await emptyCanvasClick();
    expect(dock.getAttribute("data-expanded")).toBe("false");
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')).not.toBeNull();

    await emptyCanvasClick();
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-task-list"]')).not.toBeNull();
  });

  it("마운트 동안 알림 열기를 등록해 이 화면에서 카드 별과 세션을 고르고, 떠나면 등록을 푼다", async () => {
    await render(<ConstellationIndexView {...props()} />);

    expect(openBrowserNoticeTarget({ sessionId: "s-card-b" })).toBe(true);
    await vi.waitFor(() => {
      expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-initial")).toBe("s-card-b");
    });
    expect(window.location.pathname).toBe("/constellation");
    await vi.waitFor(() => {
      expect(view.container.querySelector('.constellation-hud .labels button.is-sel')?.getAttribute("data-i")).toBe("1");
    });

    expect(openBrowserNoticeTarget({ sessionId: "s-none" })).toBe(true);
    await vi.waitFor(() => {
      expect(view.container.querySelector('[data-testid="ci-chat-view-s-none"]')).not.toBeNull();
    });
    expect(window.location.pathname).toBe("/constellation");
    expect(view.container.querySelector('.constellation-hud .labels button.is-sel')).toBeNull();

    await view.dispose();
    expect(openBrowserNoticeTarget({ sessionId: "s-card-b" })).toBe(false);
  });

  it("별 아닌 카드 제외: 완료와 취소 카드는 범례 합계, P 상세 카드 수, 검색 결과에 들지 않는다", async () => {
    const mixed = [
      ...cards,
      card({ id: "card-done", number: 3, title: "끝난 일", status: "done" }),
      card({ id: "card-cancelled", number: 4, title: "접은 일", status: "cancelled" }),
    ];
    const stars = buildSystems(mixed, sessions, {}).length;
    await render(<ConstellationIndexView {...props({ cards: mixed })} />);

    const legendTotal = [...view.container.querySelectorAll('[data-testid="ci-legend"] li b')]
      .reduce((sum, element) => sum + Number(element.textContent), 0);
    expect(legendTotal).toBe(stars);

    const input = view.container.querySelector<HTMLInputElement>('[data-testid="ci-search-input"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      input.focus();
      setValue.call(input, "일");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(view.container.querySelector('[data-testid="ci-search-results"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="ci-search-result-card-card-done"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-search-result-card-card-cancelled"]')).toBeNull();
    await press("Escape", input);

    const pas = view.container.querySelector<HTMLButtonElement>('.constellation-hud .labels button[data-pas]');
    await act(async () => pas!.click());
    expect(view.container.querySelector('[data-testid="ci-pas-cards"]')?.getAttribute("data-count")).toBe(String(stars));
  });

  it("좌우 칸 경계를 끌면 폭이 바뀌고 범위를 지키며, 다시 붙여도 폭을 기억하고 두 번 누르면 기본 폭으로 돌아온다", async () => {
    const defineWidth = () => Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: 1440 });
    defineWidth();
    try {
      await render(<ConstellationIndexView {...props()} />);
      expect(columnPx("--ci-left-px")).toBe("300px");

      await dragResizer("left", 300, 360);
      expect(columnPx("--ci-left-px")).toBe("360px");
      await dragResizer("left", 360, 900);
      expect(columnPx("--ci-left-px")).toBe("380px");

      await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-inspector-toggle"]')!.click());
      expect(columnPx("--ci-right-px")).toBe("420px");
      await dragResizer("right", 1000, 940);
      expect(columnPx("--ci-right-px")).toBe("480px");
      await dragResizer("right", 940, 200);
      expect(columnPx("--ci-right-px")).toBe("520px");

      await view.dispose();
      view = createDomView();
      await render(<ConstellationIndexView {...props()} />);
      expect(columnPx("--ci-left-px")).toBe("380px");
      await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-inspector-toggle"]')!.click());
      expect(columnPx("--ci-right-px")).toBe("520px");

      await dblclickResizer("right");
      expect(columnPx("--ci-right-px")).toBe("420px");
      await dblclickResizer("left");
      expect(columnPx("--ci-left-px")).toBe("300px");
    } finally {
      delete (document.documentElement as unknown as { clientWidth?: number }).clientWidth;
    }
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

  it("PAS 고르기 창을 열면 장애물에 그 창 사각형이 더해지고 닫으면 빠지며, 정지 중 PAS 도크를 펼치면 다시 그리기가 불린다", async () => {
    const update = vi.spyOn(ConstellationEngine.prototype, "update");
    const invalidate = vi.spyOn(ConstellationEngine.prototype, "invalidate");
    await render(<ConstellationIndexView {...props()} />);
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const engine = update.mock.instances[0] as unknown as {
      options: { getObstacles(): Array<{ left: number; top: number; right: number; bottom: number }> };
    };
    expect(invalidate).toHaveBeenCalled();

    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-pas-picker"]')!.click());
    const popover = view.container.querySelector<HTMLElement>('[data-testid="ci-pas-popover"]');
    expect(popover).not.toBeNull();
    vi.spyOn(popover!, "getBoundingClientRect").mockReturnValue({
      left: 11, top: 22, right: 33, bottom: 44, width: 22, height: 22, x: 11, y: 22, toJSON: () => ({}),
    } as DOMRect);
    expect(engine.options.getObstacles()).toContainEqual({ left: 11, top: 22, right: 33, bottom: 44 });

    await press("Escape");
    expect(view.container.querySelector('[data-testid="ci-pas-popover"]')).toBeNull();
    expect(engine.options.getObstacles()).not.toContainEqual({ left: 11, top: 22, right: 33, bottom: 44 });

    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-pause"]')!.click());
    invalidate.mockClear();
    await act(async () => view.container.querySelector<HTMLElement>('[data-testid="ci-pas-dock"] .ci-dock-head')!.click());
    expect(view.container.querySelector('[data-testid="ci-pas-dock"]')?.getAttribute("data-expanded")).toBe("true");
    expect(invalidate).toHaveBeenCalled();
  });

  it("정지 중 등록된 장애물의 크기가 바뀌었다고 관찰되면 다시 그리기가 불린다", async () => {
    const observed = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal("ResizeObserver", class {
      private callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) { this.callback = callback; }
      observe(target: Element) { observed.set(target, this.callback); }
      unobserve(target: Element) { observed.delete(target); }
      disconnect() { observed.clear(); }
    });
    const update = vi.spyOn(ConstellationEngine.prototype, "update");
    const invalidate = vi.spyOn(ConstellationEngine.prototype, "invalidate");
    await render(<ConstellationIndexView {...props()} />);
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-pause"]')!.click());
    invalidate.mockClear();
    const ledger = view.container.querySelector<HTMLElement>('[data-testid="ci-ledger"]');
    expect(ledger).not.toBeNull();
    const notify = observed.get(ledger!);
    expect(notify).toBeDefined();
    await act(async () => notify!([], {} as ResizeObserver));
    expect(invalidate).toHaveBeenCalled();
  });
});
