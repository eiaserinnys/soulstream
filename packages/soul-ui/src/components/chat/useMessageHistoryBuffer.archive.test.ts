/** @vitest-environment happy-dom */
import {
  act,
  createElement,
  useEffect,
  type RefObject,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { flattenTree } from "../../lib/flatten-tree";
import { useDashboardStore } from "../../stores/dashboard-store";
import {
  useMessageHistoryBuffer,
  type UseMessageHistoryBufferResult,
} from "./useMessageHistoryBuffer";

function timelineMessage(id: number) {
  return {
    id,
    parent_event_id: null,
    event_type: "user_message",
    payload: { type: "user_message", text: `message-${id}`, timestamp: id },
    created_at: new Date(id * 1_000).toISOString(),
  };
}

function page(ids: number[], nextCursor: string | null, archive?: { state: string }): Response {
  return new Response(JSON.stringify({
    messages: ids.map(timelineMessage),
    next_cursor: nextCursor,
    ...(archive ? { archive } : {}),
  }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function thawing(retryAfterMs: number): Response {
  return new Response(JSON.stringify({
    code: "SESSION_ARCHIVE_THAWING",
    retryAfterMs,
  }), {
    status: 202,
    headers: { "content-type": "application/json" },
  });
}

let latest: UseMessageHistoryBufferResult | null = null;
const scrollerRef: RefObject<HTMLElement | null> = { current: null };
const reactTestEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

function Harness({ sessionId }: { sessionId: string }) {
  const result = useMessageHistoryBuffer(sessionId, scrollerRef, true);
  useEffect(() => {
    latest = result;
  }, [result]);
  return null;
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useMessageHistoryBuffer archive thawing", () => {
  let root: Root;
  let container: HTMLDivElement;

  async function renderSession(sessionId: string): Promise<void> {
    useDashboardStore.getState().setActiveSession(sessionId);
    await act(async () => {
      root.render(createElement(Harness, { sessionId }));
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
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    useDashboardStore.getState().reset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  });

  it("202 SESSION_ARCHIVE_THAWING이면 메시지로 읽지 않고 기다렸다가 같은 요청을 다시 보낸다", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(thawing(2000))
      .mockResolvedValueOnce(page([1], null));
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-archive-thaw");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(latest?.thawing).toBe(true);
    expect(flattenTree(useDashboardStore.getState().tree)).toHaveLength(0);

    await advance(2000);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      String(fetchMock.mock.calls[0]?.[0]),
    );
    expect(flattenTree(useDashboardStore.getState().tree)).toHaveLength(1);
    expect(latest?.thawing).toBe(false);
    expect(latest?.blockedReason).toBeNull();
  });

  it("기다리는 중 세션을 바꾸면 앞 세션 재요청이 나가지 않는다", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => Promise.resolve(
      String(input).includes("sess-archive-a")
        ? thawing(2000)
        : page([2], null),
    ));
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-archive-a");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(latest?.thawing).toBe(true);

    await renderSession("sess-archive-b");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await advance(2000);

    const aCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).includes("sess-archive-a"),
    );
    expect(aCalls).toHaveLength(1);
    expect(latest?.thawing).toBe(false);
  });

  it("200 archive.state unavailable이면 메시지를 그대로 내고 보관 불가 상태를 켠다", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      page([3, 2], null, { state: "unavailable" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await renderSession("sess-archive-unavailable");

    expect(flattenTree(useDashboardStore.getState().tree)).toHaveLength(2);
    expect(latest?.archiveUnavailable).toBe(true);
    expect(latest?.blockedReason).toBeNull();
  });
});
