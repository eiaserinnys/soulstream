/** @vitest-environment happy-dom */

import { act, createElement, Fragment } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PersistentReportEntry } from "@soulstream/wire-schema/persistent-report";
import type { SessionNotice } from "@soulstream/wire-schema/session-feed-contract";
import type { SessionSummary } from "../shared/types";
import type {
  FetchSessionsOptions,
  SessionListResult,
  SessionStorageProvider,
} from "../providers/types";
import { useDashboardStore } from "../stores/dashboard-store";
import { useSessionListProvider } from "./useSessionListProvider";
import { useSessionStreamSSE } from "./useSessionStreamSSE";
import {
  activateSession,
  cachedSessions,
  createTestQueryClient,
  FEED_QUERY_KEY,
  mountTestRoot,
  reactTestEnvironment,
  withQueryClient,
  type TestMount,
} from "./tests/render-session.test-fixture";

vi.mock("./useSessionStreamSSE", () => ({
  useSessionStreamSSE: vi.fn(),
}));

function Probe({ provider, onStreamReset }: {
  provider: SessionStorageProvider;
  onStreamReset: () => void;
}) {
  useSessionListProvider({
    getSessionProvider: () => provider,
    viewModeOverride: "feed",
    folderIdOverride: null,
    initialCatalogLoadEnabled: false,
    folderCountsEnabled: false,
    onStreamReset,
  });
  return null;
}

function ProbeWithSecondaryQuery({ provider, onStreamReset }: {
  provider: SessionStorageProvider;
  onStreamReset: () => void;
}) {
  return createElement(Fragment, null,
    createElement(Probe, { provider, onStreamReset }),
    createElement(SecondaryProbe, { provider }),
  );
}

function ProbeWithDisabledQuery({ provider, onStreamReset }: {
  provider: SessionStorageProvider;
  onStreamReset: () => void;
}) {
  return createElement(Fragment, null,
    createElement(Probe, { provider, onStreamReset }),
    createElement(DisabledProbe, { provider }),
  );
}

function DisabledProbe({ provider }: { provider: SessionStorageProvider }) {
  useSessionListProvider({
    enabled: false,
    getSessionProvider: () => provider,
    sessionIds: [],
    streamEnabled: false,
    initialCatalogLoadEnabled: false,
    folderCountsEnabled: false,
  });
  return null;
}

function SwitchingProbe({
  provider,
  viewMode,
}: {
  provider: SessionStorageProvider;
  viewMode: "feed" | "folder";
}) {
  useSessionListProvider({
    getSessionProvider: () => provider,
    viewModeOverride: viewMode,
    folderIdOverride: viewMode === "folder" ? "folder-a" : null,
    initialCatalogLoadEnabled: false,
    folderCountsEnabled: false,
  });
  return null;
}

function SecondaryProbe({ provider }: { provider: SessionStorageProvider }) {
  useSessionListProvider({
    getSessionProvider: () => provider,
    viewModeOverride: "folder",
    folderIdOverride: "folder-a",
    streamEnabled: false,
    initialCatalogLoadEnabled: false,
    folderCountsEnabled: false,
  });
  return null;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function questionEntry(key: string): PersistentReportEntry {
  return {
    key,
    kind: "ask",
    title: "질문",
    card_numbers: [1268],
    context: "카드 #1268 질문",
    action: "답해 주세요",
    options: [],
    state: "open",
    answer: "",
    updated_at: "2026-11-12T00:00:00.000Z",
  };
}

const FOLDER_QUERY_KEY = ["sessions", "folder", "folder-a"] as const;

function sessionSummary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    agentSessionId: "session-a",
    status: "running",
    sessionType: "claude",
    eventCount: 10,
    createdAt: "2026-09-07T00:00:00.000Z",
    updatedAt: "2026-09-07T00:00:00.000Z",
    ...overrides,
  };
}

function inputAttention(eventId: number, title: string, body: string, requestedAt = "2026-09-07T00:00:00.000Z") {
  return {
    id: `input_request:req-${eventId}`,
    sourceEventId: eventId,
    sessionId: "session-a",
    kind: "input_request" as const,
    requestedAt,
    title,
    body,
    requestId: `req-${eventId}`,
    requiresDetail: false,
  };
}

function sessionNotice(
  sourceEventId: number,
  kind: SessionNotice["kind"],
  title: string,
  body: string,
  createdAt: string,
): SessionNotice {
  return { id: `session-a:${sourceEventId}`, sourceEventId, sessionId: "session-a", kind, title, body, createdAt };
}

function restPage(session: SessionSummary): SessionListResult {
  return { sessions: [session], total: 1, hasMore: false };
}

function sessionProvider(fetchSessions: SessionStorageProvider["fetchSessions"]): SessionStorageProvider {
  return { fetchSessions, subscribe: vi.fn(() => () => undefined) };
}

function pagedProvider(...responses: Array<SessionSummary | Error>): SessionStorageProvider {
  const fetchSessions = vi.fn<(_options?: FetchSessionsOptions) => Promise<SessionListResult>>();
  for (const response of responses) {
    if (response instanceof Error) fetchSessions.mockRejectedValueOnce(response);
    else fetchSessions.mockResolvedValueOnce(restPage(response));
  }
  return sessionProvider(fetchSessions);
}

function gatedProvider(initial: SessionSummary) {
  const recovery = deferred<SessionListResult>();
  let recovering = false;
  const provider = sessionProvider(vi.fn(async () => (
    recovering ? recovery.promise : restPage(initial)
  )));
  return { provider, recovery, startRecovering: () => { recovering = true; } };
}

function latestStream() {
  return vi.mocked(useSessionStreamSSE).mock.calls.at(-1)?.[0];
}

function enabledStream() {
  return vi.mocked(useSessionStreamSSE).mock.calls
    .map(([options]) => options)
    .find((options) => options.enabled);
}

function emitReplayGap(stream: ReturnType<typeof latestStream>): void {
  stream?.onReplayGap?.({ type: "replay_gap", latest_id: 99, instance_id: "orch-a" });
}

async function actInReactEnvironment(callback: () => Promise<void>): Promise<void> {
  reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  await act(callback);
  reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
}

async function waitFor(assertion: () => void): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  throw lastError;
}

describe("useSessionListProvider replay-gap hydration", () => {
  let view: TestMount;
  let queryClient: QueryClient;

  function render(node: Parameters<typeof withQueryClient>[1]): void {
    view.render(withQueryClient(queryClient, node));
  }

  beforeEach(() => {
    vi.mocked(useSessionStreamSSE).mockClear();
    useDashboardStore.getState().reset();
    view = mountTestRoot();
    queryClient = createTestQueryClient();
  });

  afterEach(() => {
    vi.useRealTimers();
    view.unmount();
    queryClient.clear();
    view.container.remove();
    vi.restoreAllMocks();
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  });

  it("replays the initial stream snapshot and deltas after a delayed first REST commit", async () => {
    const staleAttention = inputAttention(10, "Resolved while REST was pending", "Must not be resurrected by the delayed response");
    const liveNotice = sessionNotice(
      11,
      "terminal",
      "Completed while REST was pending",
      "Notify once after the baseline commits",
      "2026-09-07T00:00:01.000Z",
    );
    const stale = sessionSummary({
      lastEventId: 10,
      pendingAttentions: [staleAttention],
      attentionRevision: 10,
      recentNotices: [],
      notificationWatermark: 10,
      noticesTruncated: false,
    });
    const initialRest = deferred<SessionListResult>();
    const provider = sessionProvider(vi.fn(() => initialRest.promise));
    const onStreamReset = vi.fn();
    useDashboardStore.getState().setActiveSession("session-a");

    render(createElement(Probe, { provider, onStreamReset }));
    await waitFor(() => expect(provider.fetchSessions).toHaveBeenCalledTimes(1));

    const stream = latestStream();
    stream?.onSessionList?.({
      type: "session_list",
      sessions: [stale],
      total: 1,
    });
    stream?.onSessionUpdated?.({
      type: "session_updated",
      agent_session_id: "session-a",
      lastEventId: "11",
      attention_revision: 11,
      pending_attentions_delta: {
        [staleAttention.id]: { revision: 11, value: null },
      },
      notices: [liveNotice],
      notification_watermark: 11,
    });

    expect(queryClient.getQueryData(FEED_QUERY_KEY)).toBeUndefined();
    expect(useDashboardStore.getState().activeSessionSummary).toBeNull();
    expect(useDashboardStore.getState().pendingNotifications).toEqual([]);

    await actInReactEnvironment(async () => {
      initialRest.resolve(restPage(stale));
      await waitFor(() => {
        expect(useDashboardStore.getState().activeSessionSummary).toMatchObject({
          pendingAttentions: [],
          attentionRevision: 11,
          notificationWatermark: 11,
        });
      });
    });

    expect(cachedSessions(queryClient)?.[0]).toMatchObject({
      pendingAttentions: [],
      attentionRevision: 11,
      notificationWatermark: 11,
    });
    expect(useDashboardStore.getState().pendingNotifications).toEqual([
      expect.objectContaining({ id: liveNotice.id }),
    ]);
    expect(provider.fetchSessions).toHaveBeenCalledTimes(1);
    expect(onStreamReset).not.toHaveBeenCalled();
  });

  it("does not open an initial barrier for a disabled undefined sessions query", async () => {
    const initial = sessionSummary({
      eventCount: 1,
    });
    const provider = sessionProvider(vi.fn().mockResolvedValue(restPage(initial)));
    const onStreamReset = vi.fn();
    activateSession(initial);

    render(createElement(ProbeWithDisabledQuery, { provider, onStreamReset }));
    await waitFor(() => {
      expect(provider.fetchSessions).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryState(FEED_QUERY_KEY)?.status)
        .toBe("success");
    });
    expect(queryClient.getQueryState(["sessions", "ids", null, []])?.data)
      .toBeUndefined();

    const stream = enabledStream();
    stream?.onSessionUpdated?.({
      type: "session_updated",
      agent_session_id: "session-a",
      status: "completed",
      lastEventId: "2",
    });
    stream?.onSessionUpdated?.({
      type: "session_updated",
      agent_session_id: "session-a",
      review_state: "needs_review",
      lastEventId: "3",
    });

    expect(provider.fetchSessions).toHaveBeenCalledTimes(1);
    expect(useDashboardStore.getState().activeSessionSummary).toMatchObject({
      status: "completed",
      reviewState: "needs_review",
    });
    expect(onStreamReset).not.toHaveBeenCalled();
  });

  it("extends the initial barrier to a view query started while REST is pending", async () => {
    const staleAttention = inputAttention(10, "Resolved before both views hydrate", "Neither stale view may resurrect this request");
    const stale = sessionSummary({
      pendingAttentions: [staleAttention],
      attentionRevision: 10,
    });
    const feedRest = deferred<SessionListResult>();
    const folderRest = deferred<SessionListResult>();
    const provider = sessionProvider(vi.fn()
      .mockReturnValueOnce(feedRest.promise)
      .mockReturnValueOnce(folderRest.promise));
    useDashboardStore.getState().setActiveSession("session-a");

    const renderView = (viewMode: "feed" | "folder") =>
      render(createElement(SwitchingProbe, { provider, viewMode }));
    renderView("feed");
    await waitFor(() => expect(provider.fetchSessions).toHaveBeenCalledTimes(1));

    const stream = enabledStream();
    stream?.onSessionUpdated?.({
      type: "session_updated",
      agent_session_id: "session-a",
      lastEventId: "11",
      attention_revision: 11,
      pending_attentions_delta: {
        [staleAttention.id]: { revision: 11, value: null },
      },
    });

    renderView("folder");
    await waitFor(() => expect(provider.fetchSessions).toHaveBeenCalledTimes(2));

    await actInReactEnvironment(async () => {
      feedRest.resolve(restPage(stale));
      await feedRest.promise;
    });
    expect(useDashboardStore.getState().activeSessionSummary).toMatchObject({
      pendingAttentions: [expect.objectContaining({ id: staleAttention.id })],
      attentionRevision: 10,
    });
    expect(queryClient.getQueryData(FOLDER_QUERY_KEY))
      .toBeUndefined();

    await actInReactEnvironment(async () => {
      folderRest.resolve(restPage(stale));
      await waitFor(() => {
        expect(useDashboardStore.getState().activeSessionSummary).toMatchObject({
          pendingAttentions: [],
          attentionRevision: 11,
        });
      });
    });

    for (const key of [FEED_QUERY_KEY, FOLDER_QUERY_KEY]) {
      expect(cachedSessions(queryClient, key)?.[0]).toMatchObject({
        pendingAttentions: [],
        attentionRevision: 11,
      });
    }
    expect(provider.fetchSessions).toHaveBeenCalledTimes(2);
  });

  it("hydrates the active attention and notice baseline from REST after a global ring gap", async () => {
    const oldAttention = inputAttention(10, "Old question", "Already resolved during the gap");
    const recoveredNotice = sessionNotice(11, "terminal", "Completed during gap", "baseline only", "2026-09-07T00:00:01.000Z");
    const initial = sessionSummary({
      lastEventId: 10,
      pendingAttentions: [oldAttention],
      attentionRevision: 10,
      recentNotices: [],
      notificationWatermark: 10,
      noticesTruncated: false,
    });
    const recovered: SessionSummary = {
      ...initial,
      updatedAt: "2026-09-07T00:00:01.000Z",
      lastEventId: 11,
      pendingAttentions: [],
      attentionRevision: 11,
      recentNotices: [recoveredNotice],
      notificationWatermark: 11,
      noticesTruncated: true,
    };
    const provider = pagedProvider(initial, recovered);
    const onStreamReset = vi.fn();
    activateSession(initial);

    render(createElement(Probe, { provider, onStreamReset }));
    await waitFor(() => {
      expect(provider.fetchSessions).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryState(FEED_QUERY_KEY)?.status)
        .toBe("success");
    });

    const beforeGap = latestStream();
    emitReplayGap(beforeGap);

    await waitFor(() => {
      expect(provider.fetchSessions).toHaveBeenCalledTimes(2);
      expect(useDashboardStore.getState().activeSessionSummary).toMatchObject({
        pendingAttentions: [],
        attentionRevision: 11,
        notificationWatermark: 11,
        noticesTruncated: true,
      });
    });
    expect(onStreamReset).toHaveBeenCalledTimes(1);

    const afterGap = latestStream();
    afterGap?.onSessionUpdated?.({
      type: "session_updated",
      agent_session_id: "session-a",
      notices: [recoveredNotice],
      notification_watermark: 11,
    });
    expect(useDashboardStore.getState().pendingNotifications).toEqual([]);
  });

  it("refetches every session query and replays live deltas only after gap hydration", async () => {
    const oldAttention = inputAttention(10, "Question before gap", "Resolved during gap");
    const liveAttention = inputAttention(12, "Question after gap", "Apply after hydration", "2026-09-07T00:00:02.000Z");
    const recoveredNotice = sessionNotice(11, "terminal", "Gap notice", "Hydration baseline only", "2026-09-07T00:00:01.000Z");
    const liveNotice = sessionNotice(
      12,
      "response_wait",
      "Live notice",
      "Alert exactly once after hydration",
      "2026-09-07T00:00:02.000Z",
    );
    const initial = sessionSummary({
      lastEventId: 10,
      pendingAttentions: [oldAttention],
      attentionRevision: 10,
      recentNotices: [],
      notificationWatermark: 10,
      noticesTruncated: false,
    });
    const recovered: SessionSummary = {
      ...initial,
      updatedAt: "2026-09-07T00:00:01.000Z",
      lastEventId: 11,
      pendingAttentions: [],
      attentionRevision: 11,
      recentNotices: [recoveredNotice],
      notificationWatermark: 11,
      noticesTruncated: true,
    };
    const { provider, recovery, startRecovering } = gatedProvider(initial);
    const onStreamReset = vi.fn();
    activateSession(initial);

    render(createElement(ProbeWithSecondaryQuery, { provider, onStreamReset }));
    await waitFor(() => expect(provider.fetchSessions).toHaveBeenCalledTimes(2));

    const stream = enabledStream();
    expect(stream).toBeDefined();
    startRecovering();
    emitReplayGap(stream);
    await waitFor(() => expect(provider.fetchSessions).toHaveBeenCalledTimes(4));

    await actInReactEnvironment(async () => {
      stream?.onSessionUpdated?.({
        type: "session_updated",
        agent_session_id: "session-a",
        attention_revision: 12,
        pending_attentions_delta: {
          [liveAttention.id]: { revision: 12, value: liveAttention },
        },
        notices: [liveNotice],
        notification_watermark: 12,
      });
    });

    expect(useDashboardStore.getState().activeSessionSummary).toMatchObject({
      attentionRevision: 10,
      notificationWatermark: 10,
    });
    expect(useDashboardStore.getState().pendingNotifications).toEqual([]);

    await actInReactEnvironment(async () => {
      recovery.resolve(restPage(recovered));
      await waitFor(() => {
        expect(useDashboardStore.getState().activeSessionSummary).toMatchObject({
          pendingAttentions: [expect.objectContaining({ id: liveAttention.id })],
          attentionRevision: 12,
          recentNotices: [
            expect.objectContaining({ id: liveNotice.id }),
            expect.objectContaining({ id: recoveredNotice.id }),
          ],
          notificationWatermark: 12,
          noticesTruncated: true,
        });
      });
    });

    for (const key of [FEED_QUERY_KEY, FOLDER_QUERY_KEY]) {
      expect(cachedSessions(queryClient, key)?.[0]).toMatchObject({
        pendingAttentions: [expect.objectContaining({ id: liveAttention.id })],
        attentionRevision: 12,
        notificationWatermark: 12,
      });
    }
    expect(useDashboardStore.getState().pendingNotifications).toEqual([
      expect.objectContaining({ id: liveNotice.id }),
    ]);
    expect(onStreamReset).toHaveBeenCalledTimes(1);
  });

  it("keeps the gap barrier closed and retries when REST hydration fails", async () => {
    const initial = sessionSummary({
      lastEventId: 10,
      pendingAttentions: [],
      attentionRevision: 10,
      recentNotices: [],
      notificationWatermark: 10,
      noticesTruncated: false,
    });
    const recovered: SessionSummary = {
      ...initial,
      updatedAt: "2026-09-07T00:00:01.000Z",
      lastEventId: 11,
      attentionRevision: 11,
      notificationWatermark: 11,
    };
    const liveAttention = inputAttention(
      12,
      "Live after retry",
      "Must remain queued during the failed baseline",
      "2026-09-07T00:00:02.000Z",
    );
    const provider = pagedProvider(initial, new Error("temporary hydration failure"), recovered);
    const onStreamReset = vi.fn();
    activateSession(initial);

    render(createElement(Probe, { provider, onStreamReset }));
    await waitFor(() => {
      expect(provider.fetchSessions).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryState(FEED_QUERY_KEY)?.status)
        .toBe("success");
    });

    vi.useFakeTimers();
    const stream = latestStream();
    emitReplayGap(stream);
    await vi.advanceTimersByTimeAsync(0);
    expect(provider.fetchSessions).toHaveBeenCalledTimes(2);

    stream?.onSessionUpdated?.({
      type: "session_updated",
      agent_session_id: "session-a",
      attention_revision: 12,
      pending_attentions_delta: {
        [liveAttention.id]: { revision: 12, value: liveAttention },
      },
    });
    expect(useDashboardStore.getState().activeSessionSummary).toMatchObject({
      pendingAttentions: [],
      attentionRevision: 10,
    });

    await actInReactEnvironment(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(provider.fetchSessions).toHaveBeenCalledTimes(3);
    expect(useDashboardStore.getState().activeSessionSummary).toMatchObject({
      pendingAttentions: [expect.objectContaining({ id: liveAttention.id })],
      attentionRevision: 12,
    });
    expect(onStreamReset).toHaveBeenCalledTimes(1);
  });

  it("applies the replay-gap REST report against the value captured before the request", async () => {
    const initial = sessionSummary();
    const recovered: SessionSummary = {
      ...initial,
      updatedAt: "2026-09-07T00:00:01.000Z",
      persistentReport: [],
    };
    const provider = pagedProvider(initial, recovered);
    const onStreamReset = vi.fn();

    render(createElement(Probe, { provider, onStreamReset }));
    await waitFor(() => expect(provider.fetchSessions).toHaveBeenCalledTimes(1));

    useDashboardStore.getState().setPersistentReport("session-a", [questionEntry("cq_X")]);

    const stream = latestStream();
    emitReplayGap(stream);

    await waitFor(() => {
      expect(provider.fetchSessions).toHaveBeenCalledTimes(2);
      expect(useDashboardStore.getState().persistentReports["session-a"]).toEqual([]);
    });
    expect(onStreamReset).toHaveBeenCalledTimes(1);
  });

  it("keeps a newer SSE report when the delayed replay-gap REST response lands", async () => {
    const initial = sessionSummary();
    const recovered: SessionSummary = {
      ...initial,
      updatedAt: "2026-09-07T00:00:01.000Z",
      persistentReport: [],
    };
    const { provider, recovery, startRecovering } = gatedProvider(initial);
    const onStreamReset = vi.fn();

    render(createElement(Probe, { provider, onStreamReset }));
    await waitFor(() => expect(provider.fetchSessions).toHaveBeenCalledTimes(1));

    useDashboardStore.getState().setPersistentReport("session-a", [questionEntry("cq_X")]);
    const stream = latestStream();
    startRecovering();
    emitReplayGap(stream);
    await waitFor(() => expect(provider.fetchSessions).toHaveBeenCalledTimes(2));

    await actInReactEnvironment(async () => {
      stream?.onSessionUpdated?.({
        type: "session_updated",
        agent_session_id: "session-a",
        persistent_report: [questionEntry("cq_Y")],
      });
    });
    expect(useDashboardStore.getState().persistentReports["session-a"])
      .toMatchObject([{ key: "cq_Y" }]);

    await actInReactEnvironment(async () => {
      recovery.resolve(restPage(recovered));
      await waitFor(() => {
        expect(
          cachedSessions(queryClient)?.[0]?.updatedAt,
        ).toBe(recovered.updatedAt);
      });
    });

    expect(useDashboardStore.getState().persistentReports["session-a"])
      .toMatchObject([{ key: "cq_Y" }]);
  });
});
