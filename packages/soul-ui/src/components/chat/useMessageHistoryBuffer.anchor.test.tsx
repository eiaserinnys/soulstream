/** @vitest-environment happy-dom */
import { act, createElement, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { flattenTree } from "../../lib/flatten-tree";
import { useDashboardStore } from "../../stores/dashboard-store";
import {
  useMessageHistoryBuffer,
  type UseMessageHistoryBufferResult,
} from "./useMessageHistoryBuffer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "ko", resolvedLanguage: "ko" } }),
}));

const reactTestEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

let latest: UseMessageHistoryBufferResult | null = null;

function Harness({ sessionId }: { sessionId: string }) {
  const scrollerRef = useRef<HTMLElement | null>(null);
  const result = useMessageHistoryBuffer(sessionId, scrollerRef, true);
  useEffect(() => {
    latest = result;
  }, [result]);
  return createElement("div");
}

interface PageSpec {
  ids: number[];
  next: string | null;
  newer?: string | null;
}

function jsonPage(spec: PageSpec): Response {
  return new Response(JSON.stringify({
    messages: spec.ids.map((id) => ({
      id,
      parent_event_id: null,
      event_type: "user_message",
      payload: { type: "user_message", text: `message-${id}` },
      created_at: new Date(id * 1_000).toISOString(),
    })),
    next_cursor: spec.next,
    ...(spec.newer === undefined ? {} : { newer_cursor: spec.newer }),
  }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const LATEST_PAGE: PageSpec = { ids: [5000, 4999], next: "older-latest" };
const WINDOW_PAGE: PageSpec = {
  ids: Array.from({ length: 100 }, (_, index) => 2600 - index),
  next: "older-window",
  newer: "newer-window",
};

let fetchMock: ReturnType<typeof vi.fn>;
let afterPages: PageSpec[];
let aroundResponse: () => Response;

function installServer(): void {
  afterPages = [];
  aroundResponse = () => jsonPage(WINDOW_PAGE);
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "https://example.test");
    if (url.searchParams.has("around")) return aroundResponse();
    if (url.searchParams.has("after")) {
      const next = afterPages.shift();
      if (!next) throw new Error("예상하지 않은 after 요청");
      return jsonPage(next);
    }
    return jsonPage(LATEST_PAGE);
  });
  vi.stubGlobal("fetch", fetchMock);
}

function calledUrls(): URL[] {
  return fetchMock.mock.calls.map(([input]) => new URL(String(input), "https://example.test"));
}

function timelineContents(): string[] {
  return flattenTree(useDashboardStore.getState().tree).map((node) => node.content);
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let tick = 0; tick < 8; tick += 1) await Promise.resolve();
  });
}

async function renderSession(sessionId: string, root: Root): Promise<void> {
  useDashboardStore.getState().setActiveSession(sessionId);
  await act(async () => {
    root.render(createElement(Harness, { sessionId }));
  });
  await flush();
}

async function runAnchor(eventId: number, requestId: number): Promise<void> {
  await act(async () => {
    latest?.requestAnchor(eventId, requestId);
  });
  await flush();
}

async function runNewer(source: "automatic" | "manual" = "manual"): Promise<void> {
  await act(async () => {
    latest?.requestNewer(source);
  });
  await flush();
}

describe("useMessageHistoryBuffer 앵커 모드", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    useDashboardStore.getState().reset();
    latest = null;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    installServer();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    useDashboardStore.getState().reset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    reactTestEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  });

  it("표적이 불러온 범위 밖이면 before 크롤 없이 around 한 번으로 창을 받는다", async () => {
    await renderSession("sess-anchor", root);
    expect(timelineContents()).toEqual(["message-4999", "message-5000"]);

    await runAnchor(2550, 3);

    const aroundCalls = calledUrls().filter((url) => url.searchParams.has("around"));
    expect(aroundCalls).toHaveLength(1);
    expect(aroundCalls[0].pathname).toBe("/api/sessions/sess-anchor/timeline");
    expect(aroundCalls[0].searchParams.get("around")).toBe("2550");
    expect(aroundCalls[0].searchParams.get("limit")).toBe("100");
    expect(aroundCalls[0].searchParams.has("before")).toBe(false);
    expect(calledUrls().every((url) => !url.searchParams.has("before"))).toBe(true);

    expect(latest?.anchorAttempt).toMatchObject({
      sessionId: "sess-anchor",
      requestId: 3,
      eventId: 2550,
      status: "loaded",
    });
    expect(useDashboardStore.getState().chatAnchorMode).toEqual({
      sessionId: "sess-anchor",
      eventId: 2550,
    });
    expect(timelineContents()).toHaveLength(100);
    expect(timelineContents()[0]).toBe("message-2501");
    expect(timelineContents().at(-1)).toBe("message-2600");
    expect(latest?.canLoadOlder).toBe(true);
    expect(latest?.canLoadNewer).toBe(true);
  });

  it("아래로 받은 페이지는 chatPrependedCount와 lastEventId를 건드리지 않는다", async () => {
    await renderSession("sess-anchor", root);
    await runAnchor(2550, 4);
    const prepended = useDashboardStore.getState().chatPrependedCount;
    const lastEventId = useDashboardStore.getState().lastEventId;
    expect(prepended).toBe(100);

    afterPages = [{ ids: [3000, 2999], next: null, newer: "newer-2" }];
    await runNewer();

    expect(timelineContents()).toContain("message-3000");
    expect(useDashboardStore.getState().chatPrependedCount).toBe(prepended);
    expect(useDashboardStore.getState().lastEventId).toBe(lastEventId);
    expect(useDashboardStore.getState().chatAnchorMode).not.toBeNull();
    expect(latest?.newerLoading).toBe(false);
    expect(latest?.canLoadNewer).toBe(true);
  });

  it("newer_cursor가 null이 되면 앵커 모드를 끝내고 마지막 커서로 한 번 더 받아 그 사이를 메운다", async () => {
    await renderSession("sess-anchor", root);
    await runAnchor(2550, 5);
    afterPages = [
      { ids: [3000, 2999], next: null, newer: null },
      { ids: [3010], next: null, newer: null },
    ];

    await runNewer();

    const afterCalls = calledUrls().filter((url) => url.searchParams.has("after"));
    expect(afterCalls).toHaveLength(2);
    expect(afterCalls[0].searchParams.get("after")).toBe("newer-window");
    expect(afterCalls[1].searchParams.get("after")).toBe(
      `${new Date(3_000_000).toISOString()},3000`,
    );
    expect(useDashboardStore.getState().chatAnchorMode).toBeNull();
    expect(timelineContents()).toContain("message-3010");
    expect(latest?.canLoadNewer).toBe(false);
    expect(latest?.anchorAttempt?.status).toBe("loaded");
  });

  it("「최신으로」 부르면 대화를 비우고 최신 첫 쪽을 다시 받는다", async () => {
    await renderSession("sess-anchor", root);
    await runAnchor(2550, 6);
    const callsBefore = fetchMock.mock.calls.length;

    await act(async () => {
      latest?.returnToLatest();
    });
    await flush();

    expect(fetchMock.mock.calls.length).toBe(callsBefore + 1);
    const reload = calledUrls().at(-1)!;
    expect(reload.searchParams.has("before")).toBe(false);
    expect(reload.searchParams.has("around")).toBe(false);
    expect(reload.searchParams.has("after")).toBe(false);
    expect(useDashboardStore.getState().chatAnchorMode).toBeNull();
    expect(latest?.anchorAttempt).toBeNull();
    expect(timelineContents()).toEqual(["message-4999", "message-5000"]);
  });

  it("around가 404면 앵커 시도를 실패로 남기고 앵커 모드를 끝낸 뒤 최신 첫 쪽으로 곧바로 다시 채운다", async () => {
    await renderSession("sess-anchor", root);
    aroundResponse = () => new Response(JSON.stringify({ code: "SESSION_EVENT_NOT_FOUND" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
    const callsBefore = fetchMock.mock.calls.length;

    await runAnchor(2550, 7);

    expect(latest?.anchorAttempt).toMatchObject({ requestId: 7, eventId: 2550, status: "failed" });
    expect(useDashboardStore.getState().chatAnchorMode).toBeNull();
    // around 한 번, 이어서 최신 첫 쪽 한 번. 비운 대화가 빈 채로 남지 않는다.
    expect(fetchMock.mock.calls.length).toBe(callsBefore + 2);
    const refill = calledUrls().at(-1)!;
    expect(refill.searchParams.has("before")).toBe(false);
    expect(refill.searchParams.has("around")).toBe(false);
    expect(refill.searchParams.has("after")).toBe(false);
    expect(timelineContents()).toEqual(["message-4999", "message-5000"]);
    expect(latest?.loading).toBe(false);
  });

  it("앵커 모드에서 다른 세션으로 갔다 돌아오면 최신부터 다시 시작한다", async () => {
    await renderSession("sess-anchor", root);
    await runAnchor(2550, 8);
    expect(latest?.canLoadNewer).toBe(true);

    useDashboardStore.getState().clearTree();
    await renderSession("sess-other", root);
    expect(useDashboardStore.getState().chatAnchorMode).toBeNull();

    useDashboardStore.getState().clearTree();
    await renderSession("sess-anchor", root);

    const reload = calledUrls().at(-1)!;
    expect(reload.pathname).toBe("/api/sessions/sess-anchor/timeline");
    expect(reload.searchParams.has("before")).toBe(false);
    expect(reload.searchParams.has("around")).toBe(false);
    expect(reload.searchParams.has("after")).toBe(false);
    expect(timelineContents()).toEqual(["message-4999", "message-5000"]);
  });
});
