/**
 * @vitest-environment happy-dom
 */

import { act, createElement, useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionProvider } from "./useSessionProvider";
import { useDashboardStore } from "../stores/dashboard-store";
import type {
  SoulSSEEvent,
} from "../shared/types";
import type {
  FetchSessionsOptions,
  SessionListResult,
  SessionStorageProvider,
} from "../providers/types";
import { DetailCursorStore } from "../providers/detail-cursor-store";
import { useMessageHistoryBuffer } from "../components/chat/useMessageHistoryBuffer";
import {
  cachedSessions,
  createTestQueryClient,
  mountTestRoot,
  reactTestEnvironment,
  seedFeedCache,
  withQueryClient,
  type TestMount,
} from "./tests/render-session.test-fixture";

const CURSOR_SCOPE = "https://dashboard.test|alice";

class FakeSessionProvider implements SessionStorageProvider {
  readonly detailCursorStore = new DetailCursorStore();
  subscribeCalls: Array<{
    sessionKey: string;
    options?: { lastEventId?: number; getLastEventId?: () => number };
  }> = [];
  unsubscribeCount = 0;
  onEvent: ((event: SoulSSEEvent, eventId: number) => void) | null = null;

  async fetchSessions(_options?: FetchSessionsOptions): Promise<SessionListResult> {
    return { sessions: [], total: 0, hasMore: false };
  }

  async fetchFolderCounts(): Promise<Record<string, number>> {
    return {};
  }

  subscribe(
    sessionKey: string,
    onEvent: (event: SoulSSEEvent, eventId: number) => void,
    onStatusChange?: (status: "connecting" | "connected" | "error") => void,
    options?: { lastEventId?: number; getLastEventId?: () => number },
  ): () => void {
    this.subscribeCalls.push({ sessionKey, options });
    this.onEvent = onEvent;
    onStatusChange?.("connected");
    return () => {
      this.unsubscribeCount += 1;
    };
  }

  emit(event: SoulSSEEvent, eventId: number): void {
    this.onEvent?.(event, eventId);
  }

  emitUser(text: string, eventId: number): void {
    this.emit({ type: "user_message", text } as SoulSSEEvent, eventId);
  }

  emitHistorySync(lastEventId: number, extra: Record<string, unknown> = {}): void {
    this.emit({ type: "history_sync", last_event_id: lastEventId, is_live: true, ...extra } as SoulSSEEvent, 0);
  }

  emitHistoryReset(lastEventId: number): void {
    this.emitHistorySync(lastEventId, { reset_required: true, reset_reason: "history_gap" });
  }

  emitTextSnapshot(basedOnEventId: number, streamIdentity: string): void {
    this.emit({
      type: "text_snapshot",
      basedOnEventId,
      throughLiveSeq: 41,
      streams: [{
        streamIdentity,
        text: "partial ",
        updatedAt: "2026-09-07T00:00:00.000Z",
        truncated: false,
        resetRequired: false,
        recovery: "none",
      }],
    }, 0);
  }

  emitTextDelta(text: string, streamIdentity: string, liveSeq: number): void {
    this.emit({ type: "text_delta", text, streamIdentity, liveSeq, liveTextMode: "append" } as SoulSSEEvent, 0);
  }

  cursor(sessionKey = "sess-1"): number {
    return this.detailCursorStore.get(CURSOR_SCOPE, sessionKey);
  }

  commitCursor(sessionKey: string, eventId: number): void {
    this.detailCursorStore.commit(CURSOR_SCOPE, sessionKey, eventId);
  }
}

function SessionProviderProbe({
  provider,
  active = true,
  sessionKey = "sess-1",
  onValue,
}: {
  provider: SessionStorageProvider;
  active?: boolean;
  sessionKey?: string;
  onValue?: (value: ReturnType<typeof useSessionProvider>) => void;
}) {
  const value = useSessionProvider({
    sessionKey,
    getSessionProvider: () => provider,
    active,
    cursorScope: CURSOR_SCOPE,
  });
  onValue?.(value);
  return null;
}

function SessionProviderWithHistoryProbe({
  provider,
  sessionKey,
}: {
  provider: SessionStorageProvider;
  sessionKey: string;
}) {
  const scrollerRef = useRef<HTMLElement | null>(null);
  const detail = useSessionProvider({
    sessionKey,
    getSessionProvider: () => provider,
    cursorScope: CURSOR_SCOPE,
  });
  useMessageHistoryBuffer(
    sessionKey,
    scrollerRef,
    detail.synchronizedSessionKey === sessionKey,
  );
  return null;
}

function timelinePage(eventId: number, text: string): Response {
  return new Response(JSON.stringify({
    messages: [{
      id: eventId,
      parent_event_id: null,
      event_type: "user_message",
      payload: { type: "user_message", text },
      created_at: new Date(eventId * 1_000).toISOString(),
    }],
    next_cursor: null,
  }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const defaultProcessEvents = useDashboardStore.getState().processEvents;

function treeContents() {
  return useDashboardStore.getState().tree?.children.map((node) => node.content);
}

function setSummaryStatus(status: "completed" | "running"): void {
  flushSync(() => {
    useDashboardStore.getState().setActiveSessionSummary({
      agentSessionId: "sess-1",
      status,
      sessionType: "claude",
      eventCount: 0,
      createdAt: "2026-05-23T00:00:00.000Z",
    });
  });
}

async function advanceInAct(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("useSessionProvider", () => {
  let view: TestMount;
  let queryClient: QueryClient;

  function renderProbe(
    provider: SessionStorageProvider,
    props: Omit<Parameters<typeof SessionProviderProbe>[0], "provider"> = {},
  ): void {
    view.render(withQueryClient(queryClient, createElement(SessionProviderProbe, { provider, ...props })));
  }

  async function mountProbe(provider: SessionStorageProvider) {
    let latest: ReturnType<typeof useSessionProvider> | undefined;
    renderProbe(provider, { onValue: (value) => { latest = value; } });
    await Promise.resolve();
    return () => latest;
  }

  async function renderHistoryProbe(provider: SessionStorageProvider, sessionKey: string): Promise<void> {
    await act(async () => {
      useDashboardStore.getState().setActiveSession(sessionKey);
      view.root.render(createElement(SessionProviderWithHistoryProbe, { provider, sessionKey }));
      await Promise.resolve();
    });
  }

  async function synchronize(provider: FakeSessionProvider, lastEventId: number): Promise<void> {
    await act(async () => {
      provider.emitHistorySync(lastEventId);
      await vi.advanceTimersByTimeAsync(50);
      await Promise.resolve();
    });
  }

  beforeEach(() => {
    useDashboardStore.getState().reset();
    useDashboardStore.getState().setActiveSession("sess-1");
    view = mountTestRoot();
    queryClient = createTestQueryClient();
  });

  afterEach(() => {
    vi.useRealTimers();
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
    view.unmount();
    queryClient.clear();
    view.container.remove();
    useDashboardStore.setState({ processEvents: defaultProcessEvents });
    vi.restoreAllMocks();
  });

  it("does not resubscribe when the active session status changes from completed to running", async () => {
    const provider = new FakeSessionProvider();

    renderProbe(provider);
    await Promise.resolve();

    expect(provider.subscribeCalls).toHaveLength(1);
    expect(provider.unsubscribeCount).toBe(0);

    setSummaryStatus("completed");
    await Promise.resolve();

    setSummaryStatus("running");
    await Promise.resolve();

    expect(provider.subscribeCalls).toHaveLength(1);
    expect(provider.unsubscribeCount).toBe(0);
  });

  it("keeps completed lifecycle state when chat catch-up replays an earlier running turn", async () => {
    const provider = new FakeSessionProvider();
    const completed = {
      agentSessionId: "sess-1",
      status: "completed" as const,
      sessionType: "claude" as const,
      eventCount: 4,
      createdAt: "2026-05-23T00:00:00.000Z",
      reviewState: "needs_review" as const,
    };
    seedFeedCache(queryClient, [completed]);
    useDashboardStore.getState().setActiveSessionSummary(completed);

    renderProbe(provider);
    await Promise.resolve();

    provider.emitHistorySync(41, { status: "completed" });
    provider.emit({
      type: "user_message",
      user: "director",
      text: "earlier turn",
    } as SoulSSEEvent, 41);

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(cachedSessions<typeof completed>(queryClient)?.[0]).toMatchObject({
      status: "completed",
      reviewState: "needs_review",
    });
    expect(useDashboardStore.getState().activeSessionSummary).toMatchObject({
      status: "completed",
      reviewState: "needs_review",
    });
  });

  it("commits a durable cursor only after its queued chunk is processed", async () => {
    vi.useFakeTimers();
    const provider = new FakeSessionProvider();
    renderProbe(provider);
    await Promise.resolve();

    provider.emitUser("hello", 12);
    expect(provider.cursor()).toBe(0);

    await vi.advanceTimersByTimeAsync(50);
    expect(provider.cursor()).toBe(12);
    expect(provider.subscribeCalls[0].options?.getLastEventId?.()).toBe(12);
  });

  it("abandons a failed connection generation and replays from the committed cursor", async () => {
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    const provider = new FakeSessionProvider();
    let shouldThrow = true;
    useDashboardStore.setState({
      processEvents: (events) => {
        if (shouldThrow) {
          shouldThrow = false;
          throw new Error("injected processor failure");
        }
        defaultProcessEvents(events);
      },
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    renderProbe(provider);
    await Promise.resolve();
    const failedConnection = provider.onEvent;

    provider.emitUser("must replay", 12);
    await vi.advanceTimersByTimeAsync(50);

    // A live event racing behind the failed batch belongs to the abandoned
    // generation and must not advance the durable cursor.
    failedConnection?.({ type: "user_message", text: "raced live" } as SoulSSEEvent, 13);
    await vi.advanceTimersByTimeAsync(50);

    // Fence application and close the physical EventSource immediately. The
    // processing backoff, not the connector, owns the next connection.
    expect(provider.unsubscribeCount).toBe(1);
    expect(provider.subscribeCalls).toHaveLength(1);
    await advanceInAct(1_100);

    expect(provider.unsubscribeCount).toBe(1);
    expect(provider.subscribeCalls).toHaveLength(2);
    expect(provider.subscribeCalls[1].options?.lastEventId).toBe(0);
    expect(provider.cursor()).toBe(0);

    provider.emitUser("must replay", 12);
    provider.emitUser("raced live", 13);
    await vi.advanceTimersByTimeAsync(50);

    expect(provider.cursor()).toBe(13);
    expect(treeContents()).toEqual([
      "must replay",
      "raced live",
    ]);
  });

  it("keeps exponential backoff across successful control chunks before a persistent poison replay", async () => {
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    const provider = new FakeSessionProvider();
    useDashboardStore.setState({
      processEvents: (events) => {
        if (events.some(({ event }) => (
          event.type === "user_message" && event.text === "persistent poison"
        ))) {
          throw new Error("persistent processor failure");
        }
        defaultProcessEvents(events);
      },
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    renderProbe(provider);
    await Promise.resolve();

    provider.emitUser("committed prefix", 11);
    await vi.advanceTimersByTimeAsync(50);
    provider.emitUser("persistent poison", 12);
    await vi.advanceTimersByTimeAsync(50);

    expect(provider.unsubscribeCount).toBe(1);
    expect(provider.subscribeCalls).toHaveLength(1);
    await advanceInAct(1_100);
    expect(provider.subscribeCalls).toHaveLength(2);
    expect(provider.subscribeCalls[1].options?.lastEventId).toBe(11);

    // A successful reconnect control chunk is not proof that the poison
    // boundary was crossed and must not reset the processing failure attempt.
    provider.emit({
      type: "text_snapshot",
      basedOnEventId: 11,
      throughLiveSeq: 0,
      streams: [],
    }, 0);
    await vi.advanceTimersByTimeAsync(50);
    provider.emitUser("persistent poison", 12);
    await vi.advanceTimersByTimeAsync(50);

    expect(provider.unsubscribeCount).toBe(2);
    await advanceInAct(1_100);
    expect(provider.subscribeCalls).toHaveLength(2);
    await advanceInAct(1_000);
    expect(provider.subscribeCalls).toHaveLength(3);
    expect(provider.subscribeCalls[2].options?.lastEventId).toBe(11);
  });

  it("suspends and resumes the same session without discarding its committed cursor", async () => {
    const provider = new FakeSessionProvider();
    provider.commitCursor("sess-1", 21);

    renderProbe(provider, { active: true });
    await Promise.resolve();
    expect(provider.subscribeCalls[0].options?.lastEventId).toBe(21);

    renderProbe(provider, { active: false });
    expect(provider.unsubscribeCount).toBe(1);

    renderProbe(provider, { active: true });
    expect(provider.subscribeCalls).toHaveLength(2);
    expect(provider.subscribeCalls[1].options?.lastEventId).toBe(21);
  });

  it("restores A after B from the tree cache and resumes its detail stream without another REST read", async () => {
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    const provider = new FakeSessionProvider();
    provider.commitCursor("sess-a", 10);
    provider.commitCursor("sess-b", 20);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(timelinePage(101, "A first hydration"))
      .mockResolvedValueOnce(timelinePage(201, "B hydration"));
    vi.stubGlobal("fetch", fetchMock);

    await renderHistoryProbe(provider, "sess-a");
    await synchronize(provider, 10);
    expect(treeContents()).toEqual([
      "A first hydration",
    ]);

    await renderHistoryProbe(provider, "sess-b");
    await synchronize(provider, 20);
    expect(treeContents()).toEqual([
      "B hydration",
    ]);

    await renderHistoryProbe(provider, "sess-a");
    await synchronize(provider, 10);
    expect(provider.subscribeCalls.map((call) => call.options?.lastEventId)).toEqual([10, 20, 10]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(treeContents()).toEqual([
      "A first hydration",
    ]);
  });

  it("앵커 모드 동안 실시간 이벤트와 커서를 진행시키지 않고 마커만 통과시킨다", async () => {
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    const provider = new FakeSessionProvider();
    const latest = await mountProbe(provider);

    provider.emitUser("before anchor", 11);
    await vi.advanceTimersByTimeAsync(50);
    expect(treeContents()).toEqual(["before anchor"]);
    expect(provider.cursor()).toBe(11);
    const lastEventId = useDashboardStore.getState().lastEventId;

    flushSync(() => {
      useDashboardStore.getState().setChatAnchorMode({ sessionId: "sess-1", eventId: 5 });
    });
    provider.emitUser("during anchor", 12);
    await vi.advanceTimersByTimeAsync(50);
    expect(treeContents()).toEqual(["before anchor"]);
    expect(provider.cursor()).toBe(11);
    expect(useDashboardStore.getState().lastEventId).toBe(lastEventId);

    await act(async () => {
      provider.emitHistorySync(13);
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(latest()?.synchronizedSessionKey).toBe("sess-1");
    expect(provider.cursor()).toBe(11);
    expect(useDashboardStore.getState().lastEventId).toBe(lastEventId);
    expect(useDashboardStore.getState().historyResetVersion).toBe(0);

    provider.emitHistoryReset(14);
    await vi.advanceTimersByTimeAsync(50);
    expect(useDashboardStore.getState().historyResetVersion).toBe(0);

    flushSync(() => {
      useDashboardStore.getState().setChatAnchorMode(null);
    });
    provider.emitUser("after anchor", 15);
    await vi.advanceTimersByTimeAsync(50);
    expect(treeContents()).toEqual(["before anchor", "after anchor"]);
    expect(provider.cursor()).toBe(15);
  });

  it("앵커 모드의 트리는 세션을 떠날 때 캐시하지 않고 돌아오면 최신을 다시 읽는다", async () => {
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    const provider = new FakeSessionProvider();
    // treeCache는 모듈 수명이므로 앞 시험이 남긴 sess-a/sess-b 항목과 섞이지 않게 새 키를 쓴다.
    provider.commitCursor("anchor-a", 10);
    provider.commitCursor("anchor-b", 20);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(timelinePage(101, "A first"))
      .mockResolvedValueOnce(timelinePage(201, "B first"))
      .mockResolvedValueOnce(timelinePage(102, "A back"));
    vi.stubGlobal("fetch", fetchMock);

    await renderHistoryProbe(provider, "anchor-a");
    await synchronize(provider, 10);
    expect(treeContents()).toEqual(["A first"]);

    flushSync(() => {
      useDashboardStore.getState().setChatAnchorMode({ sessionId: "anchor-a", eventId: 50 });
    });

    await renderHistoryProbe(provider, "anchor-b");
    await synchronize(provider, 20);
    expect(treeContents()).toEqual(["B first"]);

    await renderHistoryProbe(provider, "anchor-a");
    await synchronize(provider, 10);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(treeContents()).toEqual(["A back"]);
  });

  it("rehydrates the REST timeline after the detail owner unmounts and reopens with a cached cursor", async () => {
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    const provider = new FakeSessionProvider();
    provider.commitCursor("sess-a", 30);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(timelinePage(301, "first mount"))
      .mockResolvedValueOnce(timelinePage(302, "reopened mount"));
    vi.stubGlobal("fetch", fetchMock);

    const renderAndSynchronize = async () => {
      await renderHistoryProbe(provider, "sess-a");
      await synchronize(provider, 30);
    };

    await renderAndSynchronize();
    expect(treeContents()).toEqual([
      "first mount",
    ]);

    await act(async () => view.root.unmount());
    view.root = createRoot(view.container);
    await renderAndSynchronize();

    expect(provider.subscribeCalls.map((call) => call.options?.lastEventId)).toEqual([30, 30]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(treeContents()).toEqual([
      "reopened mount",
    ]);
  });

  it("reconnects from the committed cursor without clearing the rendered tree", async () => {
    vi.useFakeTimers();
    const provider = new FakeSessionProvider();
    const latest = await mountProbe(provider);
    provider.emitUser("keep me", 24);
    await vi.advanceTimersByTimeAsync(50);
    const treeBeforeReconnect = useDashboardStore.getState().tree;
    expect(treeBeforeReconnect).not.toBeNull();

    flushSync(() => latest()?.reconnect());

    expect(provider.unsubscribeCount).toBe(1);
    expect(provider.subscribeCalls).toHaveLength(2);
    expect(provider.subscribeCalls[1].options?.lastEventId).toBe(24);
    expect(useDashboardStore.getState().tree).toBe(treeBeforeReconnect);
  });

  it("unblocks history after the committed history_sync marker is processed", async () => {
    vi.useFakeTimers();
    const provider = new FakeSessionProvider();
    const latest = await mountProbe(provider);
    expect(latest()?.synchronizedSessionKey).toBeNull();

    provider.emitHistorySync(31);
    await vi.advanceTimersByTimeAsync(50);

    expect(latest()?.synchronizedSessionKey).toBe("sess-1");
    expect(provider.cursor()).toBe(31);
  });

  it("discards partial replay and requests a durable refetch on history reset", async () => {
    vi.useFakeTimers();
    const provider = new FakeSessionProvider();
    const latest = await mountProbe(provider);

    provider.emitUser("stale replay", 32);
    provider.emitHistoryReset(40);
    provider.emitUser("fresh live", 41);
    await vi.advanceTimersByTimeAsync(50);

    expect(useDashboardStore.getState().tree?.children).toHaveLength(1);
    expect(useDashboardStore.getState().tree?.children[0]?.content).toBe("fresh live");
    expect(useDashboardStore.getState().historyResetVersion).toBe(1);
    expect(latest()?.synchronizedSessionKey).toBe("sess-1");
    expect(provider.cursor()).toBe(41);
  });

  it("preserves the reconnect text snapshot immediately before a reset marker", async () => {
    vi.useFakeTimers();
    const provider = new FakeSessionProvider();
    renderProbe(provider);
    await Promise.resolve();

    provider.emitUser("discard this replay", 32);
    provider.emitTextSnapshot(40, "stream-reset");
    provider.emitHistoryReset(40);
    provider.emitTextDelta("duplicate", "stream-reset", 41);
    provider.emitTextDelta("continued", "stream-reset", 42);
    await vi.advanceTimersByTimeAsync(50);

    expect(useDashboardStore.getState().tree?.children).toEqual([
      expect.objectContaining({ type: "text", content: "partial continued" }),
    ]);
    expect(provider.cursor()).toBe(40);
  });

  it("preserves a pre-sync text snapshot when the reset marker crosses the batch boundary", async () => {
    vi.useFakeTimers();
    const provider = new FakeSessionProvider();
    renderProbe(provider);
    await Promise.resolve();

    for (let eventId = 1; eventId <= 63; eventId += 1) {
      provider.emitUser(`discard replay ${eventId}`, eventId);
    }
    // Event 64 drains immediately, leaving the marker in the next chunk.
    provider.emitTextSnapshot(63, "stream-boundary");
    provider.emitHistoryReset(63);
    provider.emitTextDelta("duplicate", "stream-boundary", 41);
    provider.emitTextDelta("continued", "stream-boundary", 42);
    await vi.advanceTimersByTimeAsync(50);

    expect(useDashboardStore.getState().tree?.children).toEqual([
      expect.objectContaining({ type: "text", content: "partial continued" }),
    ]);
    expect(provider.cursor()).toBe(63);
  });
});
