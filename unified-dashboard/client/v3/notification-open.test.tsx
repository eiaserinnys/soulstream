/** @vitest-environment happy-dom */
import { act, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDashboardStore, useBrowserNoticeOpener, openBrowserNoticeTarget, type SessionSummary } from "@seosoyoung/soul-ui";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { useCardNavigation } from "./card-navigation";
import { useCardBoardNoticeOpen, usePersistentNoticeOpen } from "./notification-open";
import { resetV3InvalidationForTest } from "./v3-live-invalidation-plane";
import { createDomView, enableReactAct, settleTicks, type DomView } from "../tests/dom_test_helpers";

const cardRequest = vi.hoisted(() => vi.fn());
vi.mock("@seosoyoung/soul-ui/cards/card-api", () => ({ cardRequest }));

const linked: SessionSummary = { agentSessionId: "linked", displayName: "카드 세션", status: "running", eventCount: 1, cardId: "card-1" };
const owner: SessionSummary = { agentSessionId: "owner", displayName: "일반 세션", status: "completed", eventCount: 1 };
const grouped = { ...owner, agentSessionId: "grouped", folderId: "group" };
const persistent: SessionSummary = { agentSessionId: "persistent-1", displayName: "영구 세션", status: "running", eventCount: 1 };

let view: DomView;

function text(testId: string): string {
  return view.container.querySelector(`[data-testid="${testId}"]`)?.textContent ?? "";
}

async function press(testId: string) {
  await act(async () => { (view.container.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement).click(); });
  await settleTicks(3);
}

function CardBoardHarness({ target, folderOpen: initialFolderOpen }: { target: SessionSummary; folderOpen: boolean }) {
  const [folderOpen, setFolderOpen] = useState(initialFolderOpen);
  const [chatOpen, setChatOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<"today" | "projects" | "task" | "chat">("today");
  const cardId = useCardNavigation((state) => state.cardId);
  const initialSessionId = useCardNavigation((state) => state.initialSessionId);
  const activeSessionKey = useDashboardStore((state) => state.activeSessionKey);
  const noticeOpen = useCardBoardNoticeOpen({
    mobileMode: false,
    mobileTab,
    setMobileTab,
    setChatOpen,
    clearFolder: () => setFolderOpen(false),
    openSession: async (session) => { setFolderOpen(Boolean(session.folderId)); useDashboardStore.getState().setActiveSession(session.agentSessionId); setChatOpen(true); return true; },
    focusMain: vi.fn(),
  });
  useBrowserNoticeOpener(noticeOpen.openNotice);
  const screen = folderOpen ? "folder" : cardId ? "card-overlay" : chatOpen && activeSessionKey ? "session-chat" : "card-board";
  return (
    <div>
      {noticeOpen.feedback}
      <span data-testid="screen">{screen}</span>
      <span data-testid="card">{cardId ?? ""}</span>
      <span data-testid="initial-session">{initialSessionId ?? ""}</span>
      <span data-testid="session">{activeSessionKey ?? ""}</span>
      <button data-testid="notice" onClick={() => openBrowserNoticeTarget({ sessionId: target.agentSessionId })}>알림</button>
      <button data-testid="close-overlay" onClick={() => { useCardNavigation.getState().close(); setChatOpen(false); setMobileTab(noticeOpen.consumeReturnTab("today")); }}>닫기</button>
      <button data-testid="close-chat" onClick={() => {
        if (noticeOpen.closeSession()) return;
        setChatOpen(false);
        useDashboardStore.getState().setActiveSessionSummary(null);
        useDashboardStore.getState().setActiveSession(null);
        setMobileTab(noticeOpen.consumeReturnTab("today"));
      }}>대화 닫기</button>
    </div>
  );
}

function PersistentHarness({ target }: { target: SessionSummary }) {
  const [shown, setShown] = useState("");
  const noticeOpen = usePersistentNoticeOpen({
    persistentSessionIds: new Set(["persistent-1"]),
    sessionId: "persistent-current",
    mobileMode: false,
    setMobileTab: () => undefined,
    showCard: (cardId, sessionId) => setShown(`${cardId}:${sessionId}`),
    focusMain: () => undefined,
  });
  useBrowserNoticeOpener(noticeOpen.openNotice);
  return (
    <div>
      {noticeOpen.feedback}
      <span data-testid="shown">{shown}</span>
      <button data-testid="notice" onClick={() => openBrowserNoticeTarget({ sessionId: target.agentSessionId })}>알림</button>
    </div>
  );
}

beforeEach(() => {
  enableReactAct();
  cardRequest.mockReset();
  cardRequest.mockResolvedValue({ cards: [] });
  useDashboardStore.getState().reset();
  useDashboardStore.setState({
    pendingNotifications: [],
    activeSessionKey: null,
    activeSessionSummary: null,
    catalog: { sessionList: [linked, owner, grouped, persistent] } as never,
  });
  useCardStore.getState().reset();
  useCardNavigation.getState().close();
  resetV3InvalidationForTest();
  window.history.replaceState(null, "", "/");
  view = createDomView();
});

afterEach(async () => {
  await view.dispose();
  await new Promise((resolve) => setTimeout(resolve, 250));
  vi.restoreAllMocks();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

it("closes the folder screen and opens the target card overlay with its session", async () => {
  await view.render(<CardBoardHarness target={linked} folderOpen />);
  expect(text("screen")).toBe("folder");
  await press("notice");
  expect(text("screen")).toBe("card-overlay");
  expect(text("card")).toBe("card-1");
  expect(text("initial-session")).toBe("linked");
  expect(text("session")).toBe("linked");
  await press("close-overlay");
  expect(text("screen")).toBe("card-board");
});

it("opens a card-less session as the session chat and closes on the card board first screen", async () => {
  await view.render(<CardBoardHarness target={owner} folderOpen />);
  await press("notice");
  expect(text("screen")).toBe("session-chat");
  expect(text("card")).toBe("");
  expect(text("session")).toBe("owner");
  await press("close-chat");
  expect(text("screen")).toBe("card-board");
});

it("keeps the PAS path and opens the card overlay with the target session", async () => {
  window.history.replaceState(null, "", "/persistent");
  await view.render(<PersistentHarness target={linked} />);
  await press("notice");
  expect(text("shown")).toBe("card-1:linked");
  expect(window.location.pathname).toBe("/persistent");
});

it("moves PAS to the persistent session path for a persistent target", async () => {
  window.history.replaceState(null, "", "/persistent");
  await view.render(<PersistentHarness target={persistent} />);
  await press("notice");
  expect(text("shown")).toBe("");
  expect(window.location.pathname).toBe("/persistent/persistent-1");
});

it.each(["button", "Escape"])("opens the session folder and returns to the board via %s", async (method) => {
  await view.render(<CardBoardHarness target={grouped} folderOpen={false} />);
  await press("notice");
  expect(text("screen")).toBe("folder");
  expect(text("session")).toBe("grouped");
  if (method === "button") await press("close-chat");
  else await act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(text("screen")).toBe("card-board");
});

it("shows a lookup error in PAS without navigating away", async () => {
  window.history.replaceState(null, "", "/persistent");
  cardRequest.mockRejectedValue(new Error("조회 실패"));
  await view.render(<PersistentHarness target={owner} />);
  await press("notice");
  expect(window.location.pathname).toBe("/persistent");
  expect(view.container.querySelector('[role="alert"]')?.textContent).toBeTruthy();
});

it("retries the same lookup after a failure and opens the target when it succeeds", async () => {
  cardRequest.mockRejectedValueOnce(new Error("조회 실패"));
  cardRequest.mockResolvedValueOnce({ cards: [{ id: "card-2", assigneeSessionId: "owner" }] });
  await view.render(<CardBoardHarness target={owner} folderOpen={false} />);
  await press("notice");
  expect(view.container.querySelector('[role="alert"]')?.textContent).toBe("조회 실패");
  expect(text("screen")).toBe("card-board");
  const retry = [...view.container.querySelectorAll("button")].find((button) => button.textContent === "다시 시도");
  await act(async () => { retry?.click(); });
  await settleTicks(3);
  expect(cardRequest).toHaveBeenCalledTimes(2);
  expect(view.container.querySelector('[role="alert"]')).toBeNull();
  expect(text("screen")).toBe("card-overlay");
  expect(text("card")).toBe("card-2");
  expect(text("initial-session")).toBe("owner");
});

it("clears the 200ms lookup delay timer when unmounted before the target lookup resolves", async () => {
  cardRequest.mockImplementationOnce(() => new Promise(() => undefined));
  await view.render(<CardBoardHarness target={owner} folderOpen={false} />);
  vi.useFakeTimers();
  try {
    await act(async () => {
      (view.container.querySelector('[data-testid="notice"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    });
    expect(cardRequest).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await view.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
  } finally {
    vi.useRealTimers();
  }
});

it("opens a question directly from a folder without requiring a session", async () => {
  await view.render(<CardBoardHarness target={linked} folderOpen />);
  await act(async () => { openBrowserNoticeTarget({ cardId: "direct", questionId: "question-2" }); });
  await settleTicks(3);
  expect(text("screen")).toBe("card-overlay");
  expect(useCardNavigation.getState()).toMatchObject({ cardId: "direct", focus: "question-2", initialSessionId: null });
});
