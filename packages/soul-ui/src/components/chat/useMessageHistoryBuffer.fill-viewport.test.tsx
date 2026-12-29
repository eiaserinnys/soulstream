/** @vitest-environment happy-dom */
import {
  act,
  createElement,
  StrictMode,
  useCallback,
  useEffect,
  useLayoutEffect,
  type RefObject,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { flattenTree } from "../../lib/flatten-tree";
import { groupMessages } from "../../lib/grouping";
import { useDashboardStore } from "../../stores/dashboard-store";
import {
  useMessageHistoryBuffer,
  type UseMessageHistoryBufferResult,
} from "./useMessageHistoryBuffer";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function timelineMessage(
  id: number,
  eventType: "tool_start" | "user_message" | "intervention_sent" | "result" = "user_message",
) {
  return {
    id,
    parent_event_id: null,
    event_type: eventType,
    payload: eventType === "tool_start"
      ? {
          type: eventType,
          tool_use_id: `tool-${id}`,
          tool_name: "Read",
          tool_input: { file_path: `/tmp/${id}` },
          timestamp: id,
        }
      : eventType === "intervention_sent"
        ? { type: eventType, user: "dashboard", text: `message-${id}`, timestamp: id }
        : eventType === "result"
        ? { type: eventType, output: `state-${id}`, timestamp: id }
        : { type: eventType, text: `message-${id}`, timestamp: id },
    created_at: new Date(id * 1_000).toISOString(),
  };
}

function page(
  ids: number[],
  nextCursor: string | null,
  eventType: "tool_start" | "user_message" | "intervention_sent" | "result" = "user_message",
): Response {
  return new Response(JSON.stringify({
    messages: ids.map((id) => timelineMessage(id, eventType)),
    next_cursor: nextCursor,
  }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function timelinePage(
  messages: Array<{
    id: number;
    event_type: string;
    payload: Record<string, unknown>;
  }>,
  nextCursor: string | null,
): Response {
  return new Response(JSON.stringify({
    messages: messages.map((message) => ({
      ...message,
      parent_event_id: null,
      created_at: new Date(message.id * 1_000).toISOString(),
    })),
    next_cursor: nextCursor,
  }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function setGeometry(
  scroller: HTMLElement,
  geometry: { clientHeight: number; scrollHeight: number },
): void {
  Object.defineProperties(scroller, {
    clientHeight: { configurable: true, value: geometry.clientHeight },
    scrollHeight: { configurable: true, value: geometry.scrollHeight },
  });
}

let latest: UseMessageHistoryBufferResult | null = null;
const reactTestEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

function Harness({
  sessionId,
  scrollerRef,
  enabled = true,
  notifyInLayout = false,
}: {
  sessionId: string;
  scrollerRef: RefObject<HTMLElement | null>;
  enabled?: boolean;
  notifyInLayout?: boolean;
}) {
  const result = useMessageHistoryBuffer(sessionId, scrollerRef, enabled);
  useLayoutEffect(() => {
    if (notifyInLayout) result.notifyViewportGeometry();
  }, [enabled, notifyInLayout, result.notifyViewportGeometry]);
  useEffect(() => {
    latest = result;
  }, [result]);
  return null;
}

function CommitOrderGeometryChild({
  notifyViewportGeometry,
  scrollerRef,
}: {
  notifyViewportGeometry: () => void;
  scrollerRef: RefObject<HTMLElement | null>;
}) {
  const bindScroller = useCallback((node: HTMLDivElement | null) => {
    scrollerRef.current = node;
    if (node !== null) {
      setGeometry(node, { clientHeight: 600, scrollHeight: 100 });
      // React attaches descendant callback refs before ancestor layout effects.
      notifyViewportGeometry();
    }
  }, [notifyViewportGeometry, scrollerRef]);

  useLayoutEffect(() => {
    // Descendant layout effects also run before the ancestor hook layout effect.
    notifyViewportGeometry();
  }, [notifyViewportGeometry]);

  return createElement("div", { ref: bindScroller });
}

function CommitOrderHarness({
  sessionId,
  scrollerRef,
  enabled,
}: {
  sessionId: string;
  scrollerRef: RefObject<HTMLElement | null>;
  enabled: boolean;
}) {
  const result = useMessageHistoryBuffer(sessionId, scrollerRef, enabled);
  useEffect(() => {
    latest = result;
  }, [result]);
  return enabled
    ? createElement(CommitOrderGeometryChild, {
        notifyViewportGeometry: result.notifyViewportGeometry,
        scrollerRef,
      })
    : null;
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function notifyGeometry(): Promise<void> {
  await act(async () => {
    latest?.notifyViewportGeometry();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function requestOlder(source: "automatic" | "manual"): Promise<void> {
  await act(async () => {
    latest?.requestOlder(source);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useMessageHistoryBuffer viewport fill", () => {
  let root: Root;
  let container: HTMLDivElement;
  let scroller: HTMLDivElement;
  let scrollerRef: RefObject<HTMLElement | null>;

  async function renderSession(
    sessionId: string,
    enabled = true,
    notifyInLayout = false,
  ): Promise<void> {
    useDashboardStore.getState().setActiveSession(sessionId);
    await act(async () => {
      root.render(createElement(Harness, {
        sessionId,
        scrollerRef,
        enabled,
        notifyInLayout,
      }));
    });
    await flush();
  }

  beforeEach(() => {
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    useDashboardStore.getState().reset();
    latest = null;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    scroller = document.createElement("div");
    setGeometry(scroller, { clientHeight: 600, scrollHeight: 100 });
    scrollerRef = { current: scroller };
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    useDashboardStore.getState().reset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  });

  it("초기 visible page 뒤 startReached의 자동 요청으로 화면 채움을 연다", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(page(
        Array.from({ length: 100 }, (_, index) => 200 - index),
        "cursor-1",
        "tool_start",
      ))
      .mockResolvedValueOnce(page([99], "cursor-2"));
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-tools");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const messages = flattenTree(useDashboardStore.getState().tree);
    expect(messages).toHaveLength(100);
    expect(groupMessages(messages)).toHaveLength(1);

    await notifyGeometry();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await requestOlder("automatic");

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("초기 state-only page 뒤에는 0행 화면의 자동 요청으로 진행한다", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(page([2], "cursor-1", "result"))
      .mockResolvedValueOnce(page([1], null));
    vi.stubGlobal("fetch", fetchMock);
    scrollerRef = { current: null };

    await renderSession("sess-state-only");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(flattenTree(useDashboardStore.getState().tree)).toHaveLength(0);
    expect(latest?.canLoadOlder).toBe(true);

    await notifyGeometry();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await requestOlder("automatic");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(flattenTree(useDashboardStore.getState().tree)).toHaveLength(1);
    expect(latest?.reachedTop).toBe(true);
  });

  it("재진입 이력에서 interrupt 동반·queued 개입을 모두 사용자 개입 말풍선으로 복원한다", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      page([443, 442], null, "intervention_sent"),
    );
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-interventions");

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]), "https://example.test");
    expect(requestUrl.pathname).toBe("/api/sessions/sess-interventions/timeline");
    expect(requestUrl.searchParams.get("limit")).toBe("100");
    expect(requestUrl.searchParams.get("event_types")).not.toContain("thinking");
    expect(flattenTree(useDashboardStore.getState().tree)).toEqual([
      expect.objectContaining({
        role: "intervention",
        content: "message-442",
      }),
      expect.objectContaining({
        role: "intervention",
        content: "message-443",
      }),
    ]);
  });

  it("최신 resolution page를 원본 request page보다 먼저 받아도 세 상태를 소급 완료한다", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(timelinePage([
        {
          id: 6,
          event_type: "tool_approval_resolved",
          payload: {
            approval_id: "approval-1",
            decision: "approved",
            approved: true,
            rejected: false,
            message: "approved",
            timestamp: 6,
          },
        },
        {
          id: 5,
          event_type: "input_request_expired",
          payload: { request_id: "request-expired", timestamp: 5 },
        },
        {
          id: 4,
          event_type: "input_request_responded",
          payload: { request_id: "request-responded", timestamp: 4 },
        },
      ], "cursor-requests"))
      .mockResolvedValueOnce(timelinePage([
        {
          id: 3,
          event_type: "tool_approval_requested",
          payload: {
            approval_id: "approval-1",
            tool_name: "Bash",
            tool_input: { command: "true" },
            timestamp: 3,
          },
        },
        {
          id: 2,
          event_type: "input_request",
          payload: {
            request_id: "request-expired",
            questions: [{ question: "Expired?", options: [] }],
            started_at: 2,
            timeout_sec: 300,
            timestamp: 2,
          },
        },
        {
          id: 1,
          event_type: "input_request",
          payload: {
            request_id: "request-responded",
            questions: [{ question: "Responded?", options: [] }],
            started_at: 1,
            timeout_sec: 300,
            timestamp: 1,
          },
        },
      ], null));
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-resolution-boundary");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(flattenTree(useDashboardStore.getState().tree)).toHaveLength(0);
    expect(latest?.canLoadOlder).toBe(true);

    await requestOlder("manual");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const tree = useDashboardStore.getState().tree;
    const responded = tree?.children.find((node) => node.id === "input-request-1");
    const expired = tree?.children.find((node) => node.id === "input-request-2");
    const approval = tree?.children.find((node) => node.id === "tool-approval-3");
    expect(responded).toEqual(expect.objectContaining({ responded: true, completed: true }));
    expect(expired).toEqual(expect.objectContaining({ expired: true, completed: true }));
    expect(approval).toEqual(expect.objectContaining({
      resolved: true,
      completed: true,
      approved: true,
      rejected: false,
      message: "approved",
    }));
  });

  it("scrollHeight가 clientHeight + margin을 넘으면 추가 요청을 멈춘다", async () => {
    const fetchMock = vi.fn().mockResolvedValue(page([2], "cursor-1"));
    vi.stubGlobal("fetch", fetchMock);
    setGeometry(scroller, { clientHeight: 600, scrollHeight: 801 });

    await renderSession("sess-filled");
    await notifyGeometry();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(latest?.blockedReason).toBeNull();
  });

  it("높이가 늘어 닫힌 run은 geometry만으로 재시작하지 않고 다음 자동 요청을 기다린다", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(page([2], "cursor-1"))
      .mockResolvedValueOnce(page([1], "cursor-2"))
      .mockResolvedValueOnce(page([0], "cursor-3"));
    vi.stubGlobal("fetch", fetchMock);
    setGeometry(scroller, { clientHeight: 600, scrollHeight: 801 });

    await renderSession("sess-resized");
    await requestOlder("automatic");
    setGeometry(scroller, { clientHeight: 600, scrollHeight: 1000 });
    await notifyGeometry();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    setGeometry(scroller, { clientHeight: 800, scrollHeight: 900 });
    await notifyGeometry();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await requestOlder("automatic");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("화면 미충족 run은 5페이지를 넘겨도 이력 끝까지 이어 받는다", async () => {
    const fetchMock = vi.fn();
    for (let index = 0; index < 8; index += 1) {
      fetchMock.mockResolvedValueOnce(page([100 - index], index === 7 ? null : `cursor-${index + 1}`));
    }
    vi.stubGlobal("fetch", fetchMock);
    await renderSession("sess-fill");
    await requestOlder("automatic");
    for (let index = 0; index < 6; index += 1) await notifyGeometry();
    expect(fetchMock).toHaveBeenCalledTimes(8);
    expect(latest?.blockedReason).toBeNull();
    expect(latest?.reachedTop).toBe(true);
  });

  it("채워진 화면에서도 높이가 늘지 않은 페이지는 이어 받는다", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(page([100], "cursor-1", "tool_start"))
      .mockResolvedValueOnce(page([99], "cursor-2", "tool_start"))
      .mockResolvedValueOnce(page([98], null));
    vi.stubGlobal("fetch", fetchMock);
    setGeometry(scroller, { clientHeight: 600, scrollHeight: 900 });
    await renderSession("sess-no-growth");
    await requestOlder("automatic");
    await notifyGeometry();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(latest?.reachedTop).toBe(true);
  });

  it("scroller 없는 반영 뒤 run을 닫아 다음 자동 요청을 허용한다", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(page([3], "cursor-1", "result"))
      .mockResolvedValueOnce(page([2], "cursor-2", "result"))
      .mockResolvedValueOnce(page([1], null));
    vi.stubGlobal("fetch", fetchMock);
    scrollerRef = { current: null };
    await renderSession("sess-no-scroller");
    await requestOlder("automatic");
    await notifyGeometry();
    await requestOlder("automatic");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(latest?.reachedTop).toBe(true);
  });

  it.each([
    ["non-2xx", () => Promise.resolve(new Response("no", { status: 503 }))],
    ["throw", () => Promise.reject(new Error("network"))],
  ])("%s 실패는 자동 재시도 없이 error latch로 수렴하고 수동 성공만 해제한다", async (_name, fail) => {
    const fetchMock = vi.fn()
      .mockImplementationOnce(fail)
      .mockResolvedValueOnce(page([1], "cursor-1"));
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-error");
    expect(latest?.blockedReason).toBe("error");

    await notifyGeometry();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await requestOlder("manual");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(latest?.blockedReason).toBeNull();
  });

  it("빈 page + non-null cursor는 진행 불능 error로 격리하고 budget을 더 쓰지 않는다", async () => {
    const fetchMock = vi.fn().mockResolvedValue(page([], "cursor-never-advances"));
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-empty-page");
    await notifyGeometry();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(latest?.blockedReason).toBe("error");
  });

  it("반복 cursor는 다음 page 반영 전에 error로 격리한다", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(page([3], "cursor-repeat"))
      .mockResolvedValueOnce(page([2], "cursor-repeat"));
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-repeat");
    await requestOlder("automatic");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(latest?.blockedReason).toBe("error");
    expect(flattenTree(useDashboardStore.getState().tree)).toHaveLength(1);
  });

  it("loadingRef busy 중 자동·수동·geometry 진입은 중복 fetch를 만들지 않는다", async () => {
    const pending = deferred<Response>();
    const fetchMock = vi.fn().mockReturnValue(pending.promise);
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-busy");
    expect(latest?.loading).toBe(true);

    await act(async () => {
      latest?.requestOlder("automatic");
      latest?.requestOlder("manual");
      latest?.notifyViewportGeometry();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(page([1], "cursor-1"));
      await pending.promise;
    });
    await flush();
    await notifyGeometry();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("clientHeight 0에서는 기다리고 같은 geometry 경로가 준비되면 자동 채움을 재개한다", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(page([2], "cursor-1"))
      .mockResolvedValueOnce(page([1], "cursor-2"))
      .mockResolvedValueOnce(page([0], "cursor-3"));
    vi.stubGlobal("fetch", fetchMock);
    setGeometry(scroller, { clientHeight: 0, scrollHeight: 0 });

    await renderSession("sess-not-ready");
    await requestOlder("automatic");
    await notifyGeometry();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    setGeometry(scroller, { clientHeight: 600, scrollHeight: 100 });
    await notifyGeometry();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("세션 전환 뒤 늦게 끝난 old promise는 store·cursor·latch와 자동 루프를 건드리지 않는다", async () => {
    const oldPage = deferred<Response>();
    const fetchMock = vi.fn()
      .mockReturnValueOnce(oldPage.promise)
      .mockResolvedValueOnce(page([20], null));
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-old");
    await renderSession("sess-new");
    expect(latest?.reachedTop).toBe(true);

    await act(async () => {
      oldPage.resolve(page([10], "old-cursor"));
      await oldPage.promise;
    });
    await flush();

    expect(flattenTree(useDashboardStore.getState().tree).map((message) => message.eventId)).toEqual([20]);
    expect(latest?.reachedTop).toBe(true);
    expect(latest?.blockedReason).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("old request finally는 진행 중인 새 generation의 loading owner를 내리지 않는다", async () => {
    const oldPage = deferred<Response>();
    const newPage = deferred<Response>();
    const signals: AbortSignal[] = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return signals.length === 1 ? oldPage.promise : newPage.promise;
    });
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-owner-old");
    await renderSession("sess-owner-new");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(latest?.loading).toBe(true);

    await act(async () => {
      oldPage.resolve(page([10], null));
      await oldPage.promise;
    });
    await flush();

    expect(flattenTree(useDashboardStore.getState().tree)).toHaveLength(0);
    expect(latest?.loading).toBe(true);

    await act(async () => {
      newPage.resolve(page([20], null));
      await newPage.promise;
    });
    await flush();

    expect(flattenTree(useDashboardStore.getState().tree).map((message) => message.eventId))
      .toEqual([20]);
    expect(latest?.loading).toBe(false);
  });

  it("A→B→A 재진입은 새 generation만 소유하고 이전 A callback과 두 late page를 무시한다", async () => {
    const firstA = deferred<Response>();
    const pageB = deferred<Response>();
    const reopenedA = deferred<Response>();
    const fetchMock = vi.fn()
      .mockReturnValueOnce(firstA.promise)
      .mockReturnValueOnce(pageB.promise)
      .mockReturnValueOnce(reopenedA.promise)
      .mockResolvedValueOnce(page([29], null));
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-reopen-a");
    const staleACallbacks = latest;
    await renderSession("sess-reopen-b");
    await renderSession("sess-reopen-a");
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await act(async () => {
      firstA.resolve(page([10], null));
      pageB.resolve(page([20], null));
      await Promise.all([firstA.promise, pageB.promise]);
    });
    await flush();

    expect(flattenTree(useDashboardStore.getState().tree)).toHaveLength(0);
    expect(latest?.loading).toBe(true);

    await act(async () => {
      reopenedA.resolve(page([30], "cursor-reopened-a"));
      await reopenedA.promise;
    });
    await flush();
    expect(latest?.loading).toBe(false);

    await act(async () => {
      staleACallbacks?.requestOlder("manual");
      staleACallbacks?.notifyViewportGeometry();
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await requestOlder("automatic");
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(flattenTree(useDashboardStore.getState().tree).map((message) => message.eventId))
      .toEqual([29, 30]);
  });

  it("unmount cleanup 뒤 늦게 끝난 promise는 store를 변경하지 않는다", async () => {
    const pending = deferred<Response>();
    const fetchMock = vi.fn().mockReturnValue(pending.promise);
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-unmount");
    await act(async () => root.unmount());

    await act(async () => {
      pending.resolve(page([1], "cursor-old"));
      await pending.promise;
    });
    await flush();

    expect(flattenTree(useDashboardStore.getState().tree)).toHaveLength(0);
    root = createRoot(container);
  });

  it("같은 세션의 채팅 뷰가 다시 마운트되면 history cursor를 이어 쓴다", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(page([20], "cursor-after-first"))
      .mockResolvedValueOnce(page([19], "cursor-after-older"));
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-remount-cursor");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => root.unmount());
    root = createRoot(container);
    await renderSession("sess-remount-cursor");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    await requestOlder("manual");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const nextUrl = new URL(String(fetchMock.mock.calls[1]?.[0]), "https://example.test");
    expect(nextUrl.searchParams.get("before")).toBe("cursor-after-first");
  });

  it("does not fetch while disabled and starts when the same session becomes visible", async () => {
    const fetchMock = vi.fn().mockResolvedValue(page([1], null));
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-hidden", false);
    expect(fetchMock).not.toHaveBeenCalled();

    await renderSession("sess-hidden", true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("activates the fetch token before the visible ChatView layout geometry callback", async () => {
    const pending = deferred<Response>();
    const fetchMock = vi.fn().mockReturnValue(pending.promise);
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-layout-activation", false, true);
    expect(fetchMock).not.toHaveBeenCalled();

    await renderSession("sess-layout-activation", true, true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(page([1], null));
      await pending.promise;
    });
    await flush();

    expect(flattenTree(useDashboardStore.getState().tree).map((message) => message.eventId))
      .toEqual([1]);
    expect(latest?.loading).toBe(false);
    expect(latest?.reachedTop).toBe(true);
  });

  it("commits a visible child callback ref before activation without orphaning the first page", async () => {
    const pending = deferred<Response>();
    const fetchMock = vi.fn().mockReturnValue(pending.promise);
    vi.stubGlobal("fetch", fetchMock);
    useDashboardStore.getState().setActiveSession("sess-child-commit");

    await act(async () => {
      root.render(createElement(CommitOrderHarness, {
        sessionId: "sess-child-commit",
        scrollerRef,
        enabled: false,
      }));
    });
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      root.render(createElement(CommitOrderHarness, {
        sessionId: "sess-child-commit",
        scrollerRef,
        enabled: true,
      }));
    });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(page([1], null));
      await pending.promise;
    });
    await flush();

    expect(flattenTree(useDashboardStore.getState().tree).map((message) => message.eventId))
      .toEqual([1]);
    expect(latest?.loading).toBe(false);
    expect(latest?.reachedTop).toBe(true);
  });

  it("StrictMode effect replay aborts the first owner and keeps the surviving mount loading", async () => {
    const replayedPage = deferred<Response>();
    const survivingPage = deferred<Response>();
    const signals: AbortSignal[] = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return signals.length === 1 ? replayedPage.promise : survivingPage.promise;
    });
    vi.stubGlobal("fetch", fetchMock);
    useDashboardStore.getState().setActiveSession("sess-strict");

    await act(async () => {
      root.render(createElement(
        StrictMode,
        null,
        createElement(Harness, { sessionId: "sess-strict", scrollerRef }),
      ));
    });
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(latest?.loading).toBe(true);

    await act(async () => {
      replayedPage.resolve(page([1], null));
      await replayedPage.promise;
    });
    await flush();
    expect(flattenTree(useDashboardStore.getState().tree)).toHaveLength(0);
    expect(latest?.loading).toBe(true);

    await act(async () => {
      survivingPage.resolve(page([2], null));
      await survivingPage.promise;
    });
    await flush();

    expect(flattenTree(useDashboardStore.getState().tree).map((message) => message.eventId))
      .toEqual([2]);
    expect(latest?.loading).toBe(false);
  });

  it("refetches the durable first page when reset_required changes the reset version while enabled", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(page([9], null))
      .mockResolvedValueOnce(page([10], null));
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-reset");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(flattenTree(useDashboardStore.getState().tree).map((message) => message.eventId)).toEqual([9]);

    await act(async () => {
      useDashboardStore.getState().clearTree();
      useDashboardStore.setState((state) => ({
        historyResetVersion: state.historyResetVersion + 1,
      }));
    });
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(flattenTree(useDashboardStore.getState().tree).map((message) => message.eventId)).toEqual([10]);
  });

  it("aborts an in-flight page when the same session becomes hidden", async () => {
    let signal: AbortSignal | undefined;
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-abort", true);
    expect(latest?.loading).toBe(true);
    await renderSession("sess-abort", false);

    expect(signal?.aborted).toBe(true);
    expect(latest?.loading).toBe(false);
    expect(latest?.blockedReason).toBeNull();
  });
});
