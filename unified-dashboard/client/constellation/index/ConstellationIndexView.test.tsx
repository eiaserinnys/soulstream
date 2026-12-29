/** @vitest-environment happy-dom */
import * as engineHooks from "./use-constellation-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CardDetail, CardLinkedSession, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionSummary } from "@seosoyoung/soul-ui/shared/session-types";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { openBrowserNoticeTarget, useDashboardStore } from "@seosoyoung/soul-ui";
import { orchestratorSessionProvider } from "../../providers";
import { Camera } from "../engine/camera";
import { ConstellationEngine } from "../engine";
import { planTransitions } from "../engine/transitions";
import { createDomView, type DomView } from "../../tests/dom_test_helpers";

const desk = vi.hoisted(() => ({
  real: false,
  commit: vi.fn(),
  cards: [] as CardRow[],
  unread: [] as string[],
  markAllSeen: (() => undefined) as () => void,
}));

const renders = vi.hoisted(() => ({ left: vi.fn(), right: vi.fn() }));
vi.mock("./ConstellationSessionPane", async importOriginal => {
  const { ConstellationSessionPane: Pane } = await importOriginal<typeof import("./ConstellationSessionPane")>();
  return { ConstellationSessionPane: (props: Parameters<typeof Pane>[0]) => {
    renders.left();
    return <Pane {...props} />;
  }};
});

vi.mock("../../v3/CardDetailPane", async () => {
  const { memo, Profiler } = await import("react");
  const { CardDetailPane } = await vi.importActual<typeof import("../../v3/CardDetailPane")>("../../v3/CardDetailPane");
  return {
    CardDetailPane: memo((props: React.ComponentProps<typeof CardDetailPane>) =>
      <Profiler id="detail" onRender={desk.commit}><CardDetailPane {...props} /></Profiler>),
  };
});

vi.mock("../../v3/CardWorkspace", async () => {
  const { CardWorkspace } = await vi.importActual<typeof import("../../v3/CardWorkspace")>("../../v3/CardWorkspace");
  return { get CardWorkspace() { return desk.real ? CardWorkspace : MockWorkspace; } };
});

const MockWorkspace = ({ cardId, initialSessionId, onClose, hideCardList }: { cardId: string; initialSessionId?: string | null; onClose(): void; hideCardList?: boolean }) => {
    renders.right();
    return <div data-testid="ci-card-workspace-mock" data-card={cardId} data-initial={initialSessionId ?? ""} data-hide-card-list={hideCardList ? "true" : "false"}>
      {!hideCardList ? <div data-testid="workspace-card-list" /> : null}
      <button type="button" data-testid="ci-card-close" onClick={onClose}>close</button>
    </div>;
};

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
  const actual = await vi.importActual<typeof import("../../v3/use-card-desk-list")>("../../v3/use-card-desk-list");
  return {
    useCardDeskList: (_email: string | null | undefined, _selected: string | null, onSelect: (id: string) => void) => {
      if (desk.real) return actual.useCardDeskList(_email, _selected, onSelect);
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
    useAuth: () => ({ user: null }),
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
      refresh: vi.fn(async () => {}),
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

function motionMedia(reduced = false, narrow = false) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: (reduced && query.includes("reduced-motion")) || (narrow && query === "(max-width: 1099px)"),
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
  desk.real = false;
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

async function afterFrame() {
  await act(() => new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0))));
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

async function pickSearch(query: string, key: string) {
  const input = view.container.querySelector<HTMLInputElement>('[data-testid="ci-search-input"]');
  expect(input).not.toBeNull();
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    input!.focus();
    setValue.call(input, query);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const result = view.container.querySelector<HTMLButtonElement>(`[data-testid="ci-search-result-${key}"]`);
  expect(result).not.toBeNull();
  await act(async () => result!.click());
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

  it.each(["←", "Escape"])("좁은 화면에서 %s로 닫으면 목록과 카드 초점이 복원된다", async method => {
    motionMedia(false, true);
    await render(<ConstellationIndexView {...props()} />);
    const row = () => view.container.querySelector<HTMLButtonElement>('.v3-card-rail-row[data-card-id="card-a"]');
    await act(async () => row()!.click());
    expect(view.container.querySelector(".ci-left.is-collapsed")).not.toBeNull();
    if (method === "Escape") await press("Escape");
    else await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-card-close"]')!.click());
    await afterFrame();
    expect(view.container.querySelector(".ci-left.is-collapsed")).toBeNull();
    expect(document.activeElement).toBe(row());
    await act(async () => view.container.querySelector<HTMLButtonElement>(".ci-left-toggle")!.click());
    await act(async () => view.container.querySelector<HTMLButtonElement>('.labels button[data-i="0"]')!.click());
    await press("Escape");
    await afterFrame();
    expect(view.container.querySelector(".ci-left.is-collapsed")).not.toBeNull();
  });

  it("좁은 화면에서 알림 안내만 보일 때 카드 목록을 접고 다시 펼 수 있다", async () => {
    motionMedia(false, true);
    await render(<ConstellationIndexView {...props()} />);
    vi.mocked(orchestratorSessionProvider.fetchSessions).mockRejectedValueOnce(new Error("조회 실패"));
    await act(async () => { openBrowserNoticeTarget({ sessionId: "missing-session" }); });
    expect(view.container.querySelector('[data-notice-status="error"]')).not.toBeNull();
    expect(view.container.querySelector(".ci-right")).toBeNull();
    const toggle = view.container.querySelector<HTMLButtonElement>(".ci-left-toggle")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(view.container.querySelector(".v3-card-rail-row")).not.toBeNull();
  });

  it("라벨에서 행으로 바로 이동하면 마지막 mouseleave 뒤에도 행과 별이 점등된다", async () => {
    await render(<ConstellationIndexView {...props()} />);
    const label = view.container.querySelector<HTMLElement>('.labels button[data-i="0"]')!;
    const row = view.container.querySelector<HTMLElement>('.v3-card-rail-row[data-card-id="card-a"]')!;
    await act(async () => {
      label.dispatchEvent(new MouseEvent("mouseenter"));
      for (const type of ["pointerleave", "mouseout", "mouseleave"]) {
        label.dispatchEvent(new MouseEvent(type, { bubbles: type === "mouseout", relatedTarget: row }));
      }
    });
    expect(row.hasAttribute("data-hot")).toBe(true);
    expect(label.classList.contains("is-hot")).toBe(true);
  });

  it.each(["label", "row"])("%s 호버는 해당 행과 라벨만 점등한다", async source => {
    await render(<ConstellationIndexView {...props()} />);
    const label = view.container.querySelector<HTMLElement>('.labels button[data-i="0"]')!;
    const row = view.container.querySelector<HTMLElement>('.v3-card-rail-row[data-card-id="card-a"]')!;
    const target = source === "label" ? label : row;
    for (const hot of [true, false]) {
      await act(async () => {
        target.dispatchEvent(new MouseEvent(source === "label" ? hot ? "mouseenter" : "pointerleave" : hot ? "mouseover" : "mouseout", { bubbles: true }));
      });
      expect(row.hasAttribute("data-hot")).toBe(hot);
      expect(label.classList.contains("is-hot")).toBe(hot);
      expect(view.container.querySelectorAll(".v3-card-rail-row[data-hot]")).toHaveLength(Number(hot));
    }
  });

  it("호버 전환은 양쪽 칸을 다시 그리지 않는다", async () => {
    await render(<ConstellationIndexView {...props()} />);
    await act(async () => view.container.querySelector<HTMLElement>('.labels button[data-i="0"]')!.click());
    const counts = () => [renders.left.mock.calls.length, renders.right.mock.calls.length];
    const before = counts();
    for (const index of [1, 0, 1]) {
      const label = view.container.querySelector<HTMLElement>(`.labels button[data-i="${index}"]`)!;
      await act(async () => { label.dispatchEvent(new MouseEvent("mouseenter")); });
      expect(label.classList.contains("is-hot")).toBe(true);
    }
    expect(counts()).toEqual(before);
  });

  it("아무것도 고르지 않으면 오른쪽 칸과 할 일 목록이 없고 단추가 막히며, 별이나 카드 행을 고르면 카드 작업대가 열리고 왼쪽 목록은 남는다", async () => {
    await render(<ConstellationIndexView {...props()} />);
    const toggle = view.container.querySelector<HTMLButtonElement>('[data-testid="ci-inspector-toggle"]')!;
    expect(toggle.disabled).toBe(true);
    expect(view.container.querySelector('[data-testid="ci-inspector"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-task-list"]')).toBeNull();

    const star = view.container.querySelector<HTMLButtonElement>('.constellation-hud .labels button[data-i="0"]');
    expect(star).not.toBeNull();
    await act(async () => star!.click());
    const detail = view.container.querySelector('[data-testid="ci-card-workspace-mock"]');
    expect(detail?.getAttribute("data-card")).toBe("card-a");
    expect(detail?.getAttribute("data-hide-card-list")).toBe("true");
    expect(view.container.querySelector('[data-testid="workspace-card-list"]')).toBeNull();
    expect(toggle.disabled).toBe(false);
    expect(view.container.querySelector('.v3-card-rail-row[data-card-id="card-a"]')?.getAttribute("aria-current")).toBe("true");
    expect(view.container.querySelector('[data-testid="ci-ledger"] .v3-card-rail-row[data-card-id="card-b"]')).not.toBeNull();

    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-card-close"]')!.click());
    await afterFrame();
    expect(view.container.querySelector('[data-testid="ci-inspector"]')).toBeNull();
    expect(toggle.disabled).toBe(true);
    const rowB = view.container.querySelector<HTMLButtonElement>('[data-testid="ci-ledger"] .v3-card-rail-row[data-card-id="card-b"]')!;
    await act(async () => rowB.click());
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-card")).toBe("card-b");
    expect(rowB.getAttribute("aria-current")).toBe("true");
    expect(view.container.querySelector('.v3-card-rail-row[data-card-id="card-a"]')?.getAttribute("aria-current")).toBeNull();
    await vi.waitFor(() => {
      expect(view.container.querySelector('.constellation-hud .labels button.is-sel')?.getAttribute("data-i")).toBe("1");
    });

    await pickSearch("s-card-a", "s-card-a");
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-initial")).toBe("s-card-a");
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-card")).toBe("card-a");
    expect(view.container.querySelector('[data-testid="ci-ledger"] .v3-card-rail')).not.toBeNull();

    await pickSearch("s-none", "s-none");
    expect(view.container.querySelector('[data-testid="ci-chat-view-s-none"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')).toBeNull();
    expect(view.container.querySelector('.constellation-hud .labels button.is-sel')).toBeNull();

    await press("Escape");
    await afterFrame();
    expect(view.container.querySelector('[data-testid="ci-chat-view-s-none"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-inspector"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-task-list"]')).toBeNull();
    expect(toggle.disabled).toBe(true);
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
    expect(view.container.querySelector(".constellation-index")!.hasAttribute("data-search-open")).toBe(true);
    expect(view.container.querySelector('[data-testid="ci-search-result-s-card-b"]')).not.toBeNull();

    await act(async () => {
      input!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(view.container.querySelector('[data-testid="ci-search-results"]')).toBeNull();
    expect(view.container.querySelector(".constellation-index")!.hasAttribute("data-search-open")).toBe(false);
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-card")).toBe("card-b");
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')?.getAttribute("data-initial")).toBe("s-card-b");
    await vi.waitFor(() => {
      expect(view.container.querySelector('.constellation-hud .labels button.is-sel')?.getAttribute("data-i")).toBe("1");
    });

    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="ci-card-close"]')!.click();
    });
    await afterFrame();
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

    const cardRow = view.container.querySelector<HTMLButtonElement>('.v3-card-rail-row[data-card-id="card-a"]')!;
    await act(async () => cardRow.focus());
    await press("ArrowLeft", cardRow);
    expect(turn).not.toHaveBeenCalled();
    expect(nudge).not.toHaveBeenCalled();

    const magnify = vi.spyOn(Camera.prototype, "magnify");
    await press("+", cardRow);
    await press("-", cardRow);
    expect(magnify).not.toHaveBeenCalled();

    const dockName = view.container.querySelector<HTMLButtonElement>(".ci-dock-name")!;
    await act(async () => dockName.focus());
    await press("ArrowRight", dockName);
    await press("+", dockName);
    expect(turn).not.toHaveBeenCalled();
    expect(nudge).not.toHaveBeenCalled();
    expect(magnify).not.toHaveBeenCalled();

    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-ledger"] .v3-card-rail-row[data-card-id="card-a"]')!.click());
    const workspaceClose = view.container.querySelector<HTMLButtonElement>('[data-testid="ci-card-close"]')!;
    await act(async () => workspaceClose.focus());
    await press("ArrowDown", workspaceClose);
    await press("+", workspaceClose);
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
    expect(view.container.querySelector('[data-testid="ci-tasks-mark-all"]')).toBeNull();
    expect(view.container.querySelector<HTMLButtonElement>('[data-testid="ci-inspector-toggle"]')!.disabled).toBe(true);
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
    await afterFrame();
    await zoomMany();
    expect(camera.zoom).toBe(5);
  });

  it("PAS 기능 동일: 안 읽음 점과 모두 읽음, 노드가 끊긴 영구 세션 입력 막힘, 세션 메뉴 제공자", async () => {
    desk.unread = ["card-a"];
    const markAllSeen = vi.fn();
    desk.markAllSeen = markAllSeen;
    await render(<ConstellationIndexView {...props()} />);

    expect(view.container.querySelector('[data-testid="ci-session-menu"]')?.getAttribute("data-sessions")).toBe("3");
    expect(view.container.querySelector('[data-testid="ci-unread-dot"]')).toBeNull();
    const leftToggle = view.container.querySelector<HTMLButtonElement>(".ci-left-toggle")!;
    await act(async () => leftToggle.click());
    expect(view.container.querySelector('[data-testid="ci-unread-dot"]')).not.toBeNull();
    await act(async () => leftToggle.click());
    expect(view.container.querySelector('[data-testid="ci-unread-dot"]')).toBeNull();
    const markAll = view.container.querySelector<HTMLButtonElement>('[data-testid="ci-ledger"] .ci-left-head button[aria-label="모두 읽음"]')!;
    expect(markAll).not.toBeNull();
    await act(async () => markAll.click());
    expect(markAllSeen).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(view.container.querySelector('[data-testid="ci-unread-dot"]')).toBeNull());
    expect(view.container.querySelector('[data-testid="ci-ledger"] .ci-left-head button[aria-label="모두 읽음"]')).toBeNull();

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
    await afterFrame();
    expect(view.container.querySelector('[data-testid="ci-pas-detail"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-inspector"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-task-list"]')).toBeNull();
    expect(view.container.querySelector<HTMLButtonElement>('[data-testid="ci-inspector-toggle"]')!.disabled).toBe(true);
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
    expect(view.container.querySelector(".constellation-index")!.hasAttribute("data-dock-expanded")).toBe(true);

    await emptyCanvasClick();
    expect(dock.getAttribute("data-expanded")).toBe("false");
    expect(view.container.querySelector(".constellation-index")!.hasAttribute("data-dock-expanded")).toBe(false);
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')).not.toBeNull();

    await emptyCanvasClick();
    expect(view.container.querySelector('[data-testid="ci-card-detail"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-inspector"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-task-list"]')).toBeNull();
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
    await vi.waitFor(() => {
      expect(view.container.querySelector('.constellation-hud .labels button.is-sel')).toBeNull();
    });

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
      expect(columnPx("--ci-left-px")).toBe("720px");

      await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-ledger"] .v3-card-rail-row[data-card-id="card-a"]')!.click());
      expect(columnPx("--ci-right-px")).toBe("420px");
      expect(columnPx("--ci-left-px")).toBe("528px");
      await dragResizer("left", 528, 500);
      expect(columnPx("--ci-left-px")).toBe("500px");
      await dragResizer("right", 1000, 940);
      expect(columnPx("--ci-right-px")).toBe("448px");
      await dragResizer("right", 940, 200);
      expect(columnPx("--ci-right-px")).toBe("448px");

      await view.dispose();
      view = createDomView();
      await render(<ConstellationIndexView {...props()} />);
      expect(columnPx("--ci-left-px")).toBe("500px");
      await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-ledger"] .v3-card-rail-row[data-card-id="card-a"]')!.click());
      expect(columnPx("--ci-right-px")).toBe("448px");

      await dblclickResizer("right");
      expect(columnPx("--ci-right-px")).toBe("420px");
      await dblclickResizer("left");
      expect(columnPx("--ci-left-px")).toBe("300px");
    } finally {
      delete (document.documentElement as unknown as { clientWidth?: number }).clientWidth;
    }
  });

  it("왼쪽 칸에 카드 목록이 상태 묶음으로 나오고 세션 행은 없으며, 아무것도 고르지 않으면 오른쪽 칸이 없고 단추가 막히며, 카드 행을 누르면 카드 상세가 열리고 왼쪽 목록이 남는다", async () => {
    const now = new Date().toISOString();
    const archivedCard = card({ id: "card-hold", number: 3, title: "보관 카드", status: "done", statusChangedAt: now, updatedAt: now });
    desk.cards = [...cards, archivedCard];
    await render(<ConstellationIndexView {...props({ cards: desk.cards, membership: { ...membership(), cards: desk.cards } })} />);

    const ledger = view.container.querySelector<HTMLElement>('[data-testid="ci-ledger"]')!;
    expect(ledger.querySelector(".v3-card-rail")).not.toBeNull();
    expect(ledger.querySelector('[data-rail-group="running"]')).not.toBeNull();
    expect(ledger.querySelector('[data-rail-group="review"]')).not.toBeNull();
    expect(ledger.querySelector('[data-rail-group="archived"]')).not.toBeNull();
    expect(ledger.querySelector('[data-testid="ci-session-panel"]')).toBeNull();
    expect(ledger.querySelector('[data-testid^="v3-session-row-"]')).toBeNull();
    expect(ledger.querySelector(".v3-run-row")).toBeNull();
    const toggle = view.container.querySelector<HTMLButtonElement>('[data-testid="ci-inspector-toggle"]')!;
    expect(toggle.disabled).toBe(true);
    expect(view.container.querySelector('[data-testid="ci-inspector"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-task-list"]')).toBeNull();

    const archived = ledger.querySelector<HTMLElement>('[data-rail-group="archived"]')!;
    await act(async () => archived.querySelector<HTMLButtonElement>(".v3-card-rail-group-head")!.click());
    const archivedRow = ledger.querySelector<HTMLButtonElement>('.v3-card-rail-row[data-card-id="card-hold"]');
    expect(archivedRow).not.toBeNull();
    await act(async () => archivedRow!.click());
    expect(archivedRow!.getAttribute("aria-current")).toBe("true");
    expect(ledger.querySelector(".v3-card-rail")).not.toBeNull();
    const heldDetail = view.container.querySelector('[data-testid="ci-card-workspace-mock"]');
    expect(heldDetail?.getAttribute("data-card")).toBe("card-hold");
    expect(heldDetail?.getAttribute("data-hide-card-list")).toBe("true");
    expect(view.container.querySelector('[data-testid="workspace-card-list"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-task-list"]')).toBeNull();
    expect(toggle.disabled).toBe(false);
    expect(view.container.querySelectorAll(".constellation-hud .labels button.is-sel")).toHaveLength(0);
    expect(view.container.querySelectorAll(".constellation-hud .labels button[data-i]")).toHaveLength(2);
    expect(view.container.querySelector('[role="alert"]')).toBeNull();

    const row = ledger.querySelector<HTMLButtonElement>('.v3-card-rail-row[data-card-id="card-a"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toContain("#1");
    expect(row!.textContent).toContain("첫 별");
    await act(async () => row!.click());
    expect(row!.getAttribute("aria-current")).toBe("true");
    expect(archivedRow!.getAttribute("aria-current")).toBeNull();
    expect(view.container.querySelector('[data-testid="ci-card-workspace-mock"]')?.getAttribute("data-card")).toBe("card-a");
    expect(view.container.querySelector('[data-testid="ci-card-workspace-mock"]')?.getAttribute("data-hide-card-list")).toBe("true");
    expect(view.container.querySelector('[data-testid="workspace-card-list"]')).toBeNull();
    expect(ledger.querySelector(".v3-card-rail-row[data-card-id='card-a']")).not.toBeNull();
    await vi.waitFor(() => {
      expect(view.container.querySelector('.constellation-hud .labels button.is-sel')?.getAttribute("data-i")).toBe("0");
    });
  });

  it("창 폭에 따라 좌우 칸 최대가 720과 960까지 늘고, 가운데 G_MIN 436을 남기는 값에서 멈추며, 좁힐 때 왼쪽부터 줄이고 넓히면 저장 폭으로 돌아온다", async () => {
    const defineWidth = (width: number) => Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: width });
    const resizeTo = async (width: number) => {
      defineWidth(width);
      await act(async () => {
        window.dispatchEvent(new Event("resize"));
      });
    };
    try {
      defineWidth(2560);
      await render(<ConstellationIndexView {...props()} />);
      await dragResizer("left", 300, 1400);
      expect(columnPx("--ci-left-px")).toBe("720px");
      const leftHandle = view.container.querySelector<HTMLElement>('[data-testid="ci-resizer-left"]')!;
      expect(leftHandle.getAttribute("aria-valuenow")).toBe("720");
      expect(leftHandle.getAttribute("aria-valuemax")).toBe("720");
      await dragResizer("left", 1400, 2000);
      expect(columnPx("--ci-left-px")).toBe("720px");

      await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-ledger"] .v3-card-rail-row[data-card-id="card-a"]')!.click());
      await dragResizer("right", 1000, 100);
      expect(columnPx("--ci-right-px")).toBe("960px");
      const rightHandle = view.container.querySelector<HTMLElement>('[data-testid="ci-resizer-right"]')!;
      expect(rightHandle.getAttribute("aria-valuenow")).toBe("960");
      expect(rightHandle.getAttribute("aria-valuemax")).toBe("960");
      await dragResizer("right", 1000, 100);
      expect(columnPx("--ci-right-px")).toBe("960px");

      await view.dispose();
      view = createDomView();
      window.localStorage.clear();
      defineWidth(1440);
      await render(<ConstellationIndexView {...props()} />);
      await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-ledger"] .v3-card-rail-row[data-card-id="card-a"]')!.click());
      await dragResizer("right", 1000, 100);
      expect(columnPx("--ci-right-px")).toBe("648px");
      const limitedRight = view.container.querySelector<HTMLElement>('[data-testid="ci-resizer-right"]')!;
      expect(limitedRight.getAttribute("aria-valuenow")).toBe("648");
      expect(limitedRight.getAttribute("aria-valuemax")).toBe("648");
      const limitedLeft = view.container.querySelector<HTMLElement>('[data-testid="ci-resizer-left"]')!;
      expect(limitedLeft.getAttribute("aria-valuemax")).toBe("300");

      await view.dispose();
      view = createDomView();
      window.localStorage.clear();
      window.localStorage.setItem("soulstream-constellation-left-width", "500");
      window.localStorage.setItem("soulstream-constellation-right-width", "500");
      defineWidth(1440);
      await render(<ConstellationIndexView {...props()} />);
      await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-ledger"] .v3-card-rail-row[data-card-id="card-a"]')!.click());
      expect(columnPx("--ci-left-px")).toBe("448px");
      expect(columnPx("--ci-right-px")).toBe("500px");

      await resizeTo(1280);
      expect(columnPx("--ci-left-px")).toBe("312px");
      expect(columnPx("--ci-right-px")).toBe("500px");

      await resizeTo(1440);
      expect(columnPx("--ci-left-px")).toBe("448px");
      expect(columnPx("--ci-right-px")).toBe("500px");
      expect(window.localStorage.getItem("soulstream-constellation-left-width")).toBe("500");
      expect(window.localStorage.getItem("soulstream-constellation-right-width")).toBe("500");
    } finally {
      delete (document.documentElement as unknown as { clientWidth?: number }).clientWidth;
    }
  });

  it("화면이 숨은 동안 들어온 자료 갱신과 선택은 engine.update와 select를 부르지 않고, 다시 보이면 마지막 자료로 한 번 반영하고 다시 그린다", async () => {
    const update = vi.spyOn(ConstellationEngine.prototype, "update");
    const select = vi.spyOn(ConstellationEngine.prototype, "select");
    const invalidate = vi.spyOn(ConstellationEngine.prototype, "invalidate");
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    const emitVisibility = async (next: DocumentVisibilityState) => {
      visibility = next;
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
    };
    try {
      await render(<ConstellationIndexView {...props()} />);
      await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(view.container.querySelectorAll(".constellation-hud .labels button[data-i]")).toHaveLength(2));
      select.mockClear();
      invalidate.mockClear();

      await emitVisibility("hidden");
      const changed = [
        card({ ...cards[0]!, status: "blocked", blockedKind: "question" }),
        cards[1]!,
      ];
      await rerender(
        <ConstellationIndexView
          {...props({ cards: changed, membership: { ...membership(), cards: changed } })}
        />,
      );
      expect(update).toHaveBeenCalledTimes(1);

      const star = view.container.querySelector<HTMLButtonElement>('.constellation-hud .labels button[data-i="1"]');
      expect(star).not.toBeNull();
      await act(async () => star!.click());
      expect(select).not.toHaveBeenCalled();

      await emitVisibility("visible");
      expect(update).toHaveBeenCalledTimes(2);
      const last = update.mock.calls[1]![0];
      expect(last.systems.find((system) => system.cardId === "card-a")?.state).toBe("ask");
      expect(select).toHaveBeenCalledTimes(1);
      expect(select.mock.calls[0]).toEqual(["card-b", null, false]);
      expect(invalidate).toHaveBeenCalled();
    } finally {
      delete (document as unknown as { visibilityState?: DocumentVisibilityState }).visibilityState;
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

describe("상세 갱신", () => {
  const selected = { ...cards[0]!, assigneeSessionId: "s-card-a" };
  const input = props();
  const client = new QueryClient();
  const screen = (rows: SessionSummary[]) => (
    <QueryClientProvider client={client}><ConstellationIndexView {...input} sessions={rows} /></QueryClientProvider>
  );
  beforeEach(async () => {
    desk.real = true;
    const value = { ...detail(selected.id, [linked("s-card-a")]), card: selected };
    useCardStore.setState({
      byId: { [selected.id]: selected }, details: { [selected.id]: value },
      loadCard: vi.fn(async () => value),
    });
    await render(screen(sessions));
    await act(async () => view.container.querySelector<HTMLButtonElement>('.constellation-hud .labels button[data-i="0"]')!.click());
    expect(view.container.querySelector('[data-testid="chronicle-now"]')).not.toBeNull();
    await act(async () => { await vi.waitFor(() => expect(client.isFetching()).toBe(0)); });
    expect(desk.commit).toHaveBeenCalled();
    desk.commit.mockClear();
  });

  async function updateSession(id: string) {
    const sessionList = sessions.map(row => row.agentSessionId === id ? { ...row, status: "running" as const } : row);
    await act(async () => {
      useDashboardStore.getState().setCatalog({ folders: [], sessions: {}, sessionList });
      if (id === "s-card-a") {
        const value = useCardStore.getState().details[selected.id]!;
        useCardStore.setState({ details: { [selected.id]: { ...value, sessions: [linked(id, { status: "running" })] } } });
      }
      await rerender(screen(sessionList));
    });
  }

  it("카드 없는 세션과 다른 카드의 갱신으로 상세를 다시 그리지 않는다", async () => {
    await updateSession("s-none");
    await updateSession("s-card-b");
    expect(desk.commit).toHaveBeenCalledTimes(0);
  });

  it("담당 세션이 실행되면 상세에 표시한다", async () => {
    const live = () => view.container.querySelector(".v3-chronicle-now .v3-chronicle-live");
    expect(live()).toBeNull();
    await updateSession("s-card-a");
    expect(live()).not.toBeNull();
  });
});

describe("독립 선택", () => {
  const workspace = () => view.container.querySelector('[data-testid="ci-card-workspace-mock"]');
  const row = (id: string) => view.container.querySelector<HTMLButtonElement>(`.v3-card-rail-row[data-card-id="${id}"]`)!;
  const open = async () => {
    await render(<ConstellationIndexView {...props()} />);
    await act(async () => row("card-a").click());
  };

  const close = () => view.container.querySelector<HTMLButtonElement>('[data-testid="ci-card-close"]')!.click();

  it.each(["닫기", "Escape", "PAS Escape"])("%s에서 상세가 남아 있을 때 한 번만 비행을 요청한다", async method => {
    const pas = method === "PAS Escape";
    const detail = pas ? () => view.container.querySelector('[data-testid="ci-pas-detail"]') : workspace;
    if (pas) {
      await render(<ConstellationIndexView {...props()} />);
      await act(async () => view.container.querySelector<HTMLButtonElement>('.labels button[data-pas]')!.click());
    } else await open();
    const visible: boolean[] = [];
    const select = vi.spyOn(ConstellationEngine.prototype, "select").mockImplementation(() => {
      visible.push(Boolean(detail()));
    });
    if (method === "닫기") await act(close);
    else await press("Escape");
    expect(visible).toEqual([true]);
    expect(detail()).not.toBeNull();
    await afterFrame();
    expect(detail()).toBeNull();
    expect(select.mock.calls).toEqual([[null, null, false]]);
    expect(document.activeElement).toBe(pas ? view.container.querySelector(".constellation-canvas") : row("card-a"));
  });

  it("닫기 직후 고른 다른 카드의 작업대를 유지한다", async () => {
    await open();
    await act(close);
    await act(() => row("card-b").click());
    await afterFrame();
    expect(workspace()?.getAttribute("data-card")).toBe("card-b");
  });

  it.each(["닫기", "Escape"])("엔진 없이 %s로 상세를 닫는다", async method => {
    vi.spyOn(engineHooks, "useConstellationEngine").mockReturnValue(null);
    await open();
    expect(workspace()).not.toBeNull();
    if (method === "닫기") await act(close);
    else await press("Escape");
    await afterFrame();
    expect(view.container.querySelector('[data-testid="ci-inspector"]')).toBeNull();
  });

  it("목록과 알림 모두 작업대를 그리기 전에 비행을 요청한다", async () => {
    const select = vi.spyOn(ConstellationEngine.prototype, "select");
    await render(<ConstellationIndexView {...props()} />);
    for (const id of ["card-a", "card-b"]) {
      select.mockClear();
      renders.right.mockClear();
      await act(async () => {
        if (id === "card-a") row(id).click();
        else openBrowserNoticeTarget({ sessionId: "s-card-b" });
      });
      await vi.waitFor(() => expect(workspace()?.getAttribute("data-card")).toBe(id));
      expect(select).toHaveBeenCalledWith(id, id === "card-a" ? null : "s-card-b", false);
      expect(select).toHaveBeenCalledBefore(renders.right);
    }
  });

  it("엔진이 반응하지 않아도 작업대가 열린다", async () => {
    vi.spyOn(ConstellationEngine.prototype, "select").mockImplementation(() => undefined);
    await open();
    expect(workspace()?.getAttribute("data-card")).toBe("card-a");
  });

  it("카드 이동 중에는 이전 작업대 대신 로딩 틀만 보인다", async () => {
    await open();
    expect(workspace()?.getAttribute("data-card")).toBe("card-a");
    await act(async () => {
      flushSync(() => row("card-b").click());
      expect(workspace()).toBeNull();
      expect(view.container.querySelector('.ci-right [data-slot="frame-loading"]')).not.toBeNull();
    });
    expect(workspace()?.getAttribute("data-card")).toBe("card-b");
  });

  it("같은 카드 세션을 고르면 작업대 노드가 남는다", async () => {
    await open();
    const root = workspace();
    expect(root).not.toBeNull();
    await pickSearch("s-card-a", "s-card-a");
    expect(workspace()).toBe(root);
    expect(root?.getAttribute("data-initial")).toBe("s-card-a");
  });

  it("다시 고르기와 세션 선택에서 대상마다 즉시 한 번만 요청한다", async () => {
    const select = vi.spyOn(ConstellationEngine.prototype, "select");
    await render(<ConstellationIndexView {...props()} />);
    select.mockClear();
    await act(async () => {
      row("card-a").click();
      expect(select).toHaveBeenCalledTimes(1);
    });
    await act(async () => row("card-a").click());
    await pickSearch("s-card-a", "s-card-a");
    expect(select.mock.calls).toEqual([["card-a", null, false], ["card-a", "s-card-a", false]]);
  });
});
