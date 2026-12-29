/**
 * @vitest-environment happy-dom
 */

import { createElement, type ComponentType } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SoulSSEEvent } from "@shared/types";

import { mountTestRoot, type TestMount } from "../../hooks/tests/render-session.test-fixture";
import { useDashboardStore } from "../../stores/dashboard-store";
import { ChatView } from "./ChatView";
import type { AnchorAttempt } from "./useMessageHistoryBuffer";

const virtuosoMock = vi.hoisted(() => ({
  scrollToIndex: vi.fn(),
  requestOlder: vi.fn(),
  requestAnchor: vi.fn(),
  requestNewer: vi.fn(),
  returnToLatest: vi.fn(),
  notifyViewportGeometry: vi.fn(),
  blockedReason: null as "error" | null,
  canLoadOlder: false,
  historyLoading: false,
  reachedTop: false,
  anchorAttempt: null as AnchorAttempt | null,
  canLoadNewer: false,
  newerLoading: false,
  newerBlockedReason: null as "error" | null,
  props: null as Record<string, unknown> | null,
}));

vi.mock("react-virtuoso", async () => {
  const React = await vi.importActual<typeof import("react")>("react");

  const Virtuoso = React.forwardRef<unknown, Record<string, unknown>>((props, ref) => {
    const scrollerRef = React.useRef<HTMLDivElement>(null);
    virtuosoMock.props = props;
    React.useImperativeHandle(ref, () => ({
      scrollToIndex: virtuosoMock.scrollToIndex,
      scrollBy: vi.fn(),
      scrollTo: vi.fn(),
      getState: vi.fn(),
      autoscrollToBottom: vi.fn(),
      scrollIntoView: vi.fn(),
    }));
    React.useEffect(() => {
      const setScrollerRef = props.scrollerRef as
        | ((ref: HTMLDivElement | null) => void)
        | undefined;
      setScrollerRef?.(scrollerRef.current);
      return () => {
        setScrollerRef?.(null);
      };
    }, [props.scrollerRef]);

    const data = (props.data as any[] | undefined) ?? [];
    const firstItemIndex = props.firstItemIndex as number;
    const computeItemKey = props.computeItemKey as (index: number, item: any) => React.Key;
    const itemContent = props.itemContent as (index: number, item: any) => React.ReactNode;
    return React.createElement(
      "div",
      { ref: scrollerRef, "data-testid": "virtuoso" },
      data.map((item, index) => React.createElement(
        "div",
        { key: computeItemKey(firstItemIndex + index, item) },
        itemContent(firstItemIndex + index, item),
      )),
    );
  });

  return { Virtuoso };
});

vi.mock("./useMessageHistoryBuffer", () => ({
  VIEWPORT_FILL_MARGIN_PX: 200,
  useMessageHistoryBuffer: () => ({
    loading: virtuosoMock.historyLoading,
    reachedTop: virtuosoMock.reachedTop,
    canLoadOlder: virtuosoMock.canLoadOlder,
    blockedReason: virtuosoMock.blockedReason,
    requestOlder: virtuosoMock.requestOlder,
    notifyViewportGeometry: virtuosoMock.notifyViewportGeometry,
    anchorAttempt: virtuosoMock.anchorAttempt,
    canLoadNewer: virtuosoMock.canLoadNewer,
    newerLoading: virtuosoMock.newerLoading,
    newerBlockedReason: virtuosoMock.newerBlockedReason,
    requestAnchor: virtuosoMock.requestAnchor,
    requestNewer: virtuosoMock.requestNewer,
    returnToLatest: virtuosoMock.returnToLatest,
  }),
}));

vi.mock("../ChatInput", () => ({
  ChatInput: () => createElement("div", { "data-testid": "chat-input" }),
}));

vi.mock("./VirtualizedItem", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  const { ToolCallGroup } = await vi.importActual<typeof import("./ToolCallGroup")>(
    "./ToolCallGroup",
  );
  return {
    VirtualizedItem: (props: any) => {
      if (props.item.type === "tool-group" || props.item.type === "activity-group") {
        return React.createElement(ToolCallGroup, {
          messages: props.item.messages,
          sessionId: props.sessionId,
          expanded: props.toolGroupExpanded,
          onExpandedChange: props.toolGroupKey && props.onToolGroupExpandedChange
            ? (expanded: boolean) => props.onToolGroupExpandedChange(props.toolGroupKey, expanded)
            : undefined,
          toolFocusEventId: props.toolFocusEventId,
          toolFocusRequestId: props.toolFocusRequestId,
        });
      }
      const msg = props.item.type === "single" ? props.item.msg : null;
      return React.createElement("div", {
        "data-testid": "chat-item",
        "data-tree-node-id": msg?.treeNodeId,
      }, msg?.content ?? null);
    },
  };
});

vi.mock("./hooks", async () => {
  const actual = await vi.importActual<typeof import("./hooks")>("./hooks");
  return { ...actual, useLlmContext: () => undefined };
});

vi.mock("./ChatRuntimeCompactStrips", () => ({
  ChatRuntimeCompactStrips: () => createElement("div", { "data-testid": "runtime-strips" }),
}));

type TimelineEntry = { event: SoulSSEEvent; eventId: number };

function entry(eventId: number, event: Record<string, unknown>): TimelineEntry {
  return { eventId, event: event as unknown as SoulSSEEvent };
}

const makeUserMessage = (eventId: number) =>
  entry(eventId, { type: "user_message", text: `message-${eventId}`, timestamp: 0 });
const makeAssistantMessage = (eventId: number) =>
  entry(eventId, { type: "assistant_message", text: `assistant-${eventId}`, timestamp: 0 });
const makeToolStart = (eventId: number, toolUseId: string) => entry(eventId, {
  type: "tool_start",
  tool_name: "Read",
  tool_input: { file_path: `/tmp/${eventId}` },
  tool_use_id: toolUseId,
  timestamp: 0,
});
const makeToolResult = (eventId: number, toolUseId: string, result: string) => entry(eventId, {
  type: "tool_result",
  tool_use_id: toolUseId,
  result,
  timestamp: 0,
});

function domRect(top: number, bottom: number): DOMRect {
  return {
    x: 0, y: top, top, bottom, left: 0, right: 320,
    width: 320, height: bottom - top, toJSON: () => ({}),
  };
}

function virtuosoScroller(scope: ParentNode): HTMLElement {
  const scroller = scope.querySelector<HTMLElement>('[data-testid="virtuoso"]');
  if (!scroller) throw new Error("Virtuoso scroller mock이 없습니다.");
  return scroller;
}

function flushPassiveEffects(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

async function commit(update: () => void): Promise<void> {
  flushSync(update);
  await flushPassiveEffects();
}

async function renderChatView(presentation: "default" | "manuscript"): Promise<TestMount> {
  const view = mountTestRoot();
  view.render(createElement(
    ChatView as unknown as ComponentType<Record<string, unknown>>,
    { presentation },
  ));
  await flushPassiveEffects();
  return view;
}

function fireItemsRendered(): void {
  const callback = virtuosoMock.props?.itemsRendered as (() => void) | undefined;
  if (!callback) throw new Error("Virtuoso itemsRendered callback이 없습니다.");
  flushSync(() => callback());
}

function queueAnimationFrames() {
  const pending: FrameRequestCallback[] = [];
  let frameId = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    pending.push(callback);
    return ++frameId;
  });
  const run = () => flushSync(() => pending.splice(0).forEach((callback) => callback(0)));
  return { pending, run };
}

const openRecord = (event: Record<string, unknown>) => ({
  ok: true,
  status: 200,
  json: async () => ({ id: 1, event }),
});

/** 다음 포커스 요청의 앵커 시도가 실패한 것으로 만든다. */
function failAnchorFor(eventId: number): void {
  virtuosoMock.anchorAttempt = {
    sessionId: "sess-long",
    requestId: useDashboardStore.getState().focusEventRequestId + 1,
    eventId,
    status: "failed",
  };
}

describe("ChatView 검색대 도착", () => {
  let view: TestMount | undefined;
  let fetchMock: ReturnType<typeof vi.fn>;

  async function mountChat(history: TimelineEntry[] = [], presentation: "default" | "manuscript" = "default"): Promise<HTMLDivElement> {
    if (history.length > 0) useDashboardStore.getState().processHistoryEvents(history);
    view = await renderChatView(presentation);
    return view.container;
  }

  beforeEach(() => {
    useDashboardStore.getState().reset();
    useDashboardStore.getState().setActiveSession("sess-long");
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(domRect(0, 400));
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    fetchMock = vi.fn(async () => openRecord({ type: "assistant_message", text: "원문 본문" }));
    vi.stubGlobal("fetch", fetchMock);
    virtuosoMock.scrollToIndex.mockClear();
    virtuosoMock.requestOlder.mockClear();
    virtuosoMock.requestAnchor.mockClear();
    virtuosoMock.requestNewer.mockClear();
    virtuosoMock.returnToLatest.mockClear();
    virtuosoMock.blockedReason = null;
    virtuosoMock.canLoadOlder = false;
    virtuosoMock.historyLoading = false;
    virtuosoMock.reachedTop = false;
    virtuosoMock.anchorAttempt = null;
    virtuosoMock.canLoadNewer = false;
    virtuosoMock.newerLoading = false;
    virtuosoMock.newerBlockedReason = null;
    virtuosoMock.props = null;
  });

  afterEach(async () => {
    if (view) {
      view.unmount();
      await flushPassiveEffects();
      view.container.remove();
    }
    view = undefined;
    useDashboardStore.getState().reset();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("도착 고리는 3초가 지나고 사용자가 스크롤해도 남고, 새 포커스와 clearFocusHighlight에서만 사라진다", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const container = await mountChat([makeUserMessage(1000), makeAssistantMessage(1001)]);

    await commit(() => useDashboardStore.getState().setFocusEventId(1001, "sess-long"));
    const first = container.querySelector<HTMLElement>(
      '[data-chat-item-key="asst-msg-1001"] [data-tree-node-id]',
    );
    expect(first).not.toBeNull();

    fireItemsRendered();
    expect(first?.classList.contains("chat-focus-ring")).toBe(true);
    const arrivalEventId = useDashboardStore.getState().highlightedEventId;
    expect(arrivalEventId).toBe(1001);

    vi.advanceTimersByTime(3500);
    const scroller = virtuosoScroller(container);
    flushSync(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 40 }));
    });
    fireItemsRendered();

    expect(useDashboardStore.getState().highlightedEventId).toBe(1001);
    expect(first?.classList.contains("chat-focus-ring")).toBe(true);

    await commit(() => useDashboardStore.getState().setFocusEventId(1002, "sess-long"));
    expect(first?.classList.contains("chat-focus-ring")).toBe(false);

    await commit(() => useDashboardStore.getState().clearFocusHighlight());
    expect(useDashboardStore.getState().highlightedEventId).toBeNull();
    expect(container.querySelector(".chat-focus-ring")).toBeNull();
  });

  it("찾지 못하면 과거를 훑지 않고 around를 한 번 요청하고, 창이 오면 그 자리로 가 강조한다", async () => {
    virtuosoMock.canLoadOlder = true;
    const container = await mountChat([makeUserMessage(1000)]);
    const requestId = useDashboardStore.getState().focusEventRequestId + 1;

    await commit(() => useDashboardStore.getState().setFocusEventId(42, "sess-long"));
    expect(virtuosoMock.requestAnchor).toHaveBeenCalledTimes(1);
    expect(virtuosoMock.requestAnchor).toHaveBeenCalledWith(42, requestId);
    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();

    await commit(() => useDashboardStore.getState().processHistoryEvents([
      makeAssistantMessage(41),
      makeUserMessage(42),
      makeAssistantMessage(43),
    ]));

    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledWith({ index: 1, align: "center" });
    fireItemsRendered();
    const target = container.querySelector<HTMLElement>(
      '[data-chat-item-key="user-msg-42"] [data-tree-node-id]',
    );
    expect(target?.classList.contains("chat-focus-ring")).toBe(true);
    expect(container.querySelector('[data-slot="chat-search-original"]')).toBeNull();
  });

  it("앵커 시도가 실패한 요청만 원문 카드로 알리고 새 포커스에서 지운다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    failAnchorFor(42);

    await commit(() => useDashboardStore.getState().setFocusEventId(42, "sess-long"));
    expect(container.querySelector('[data-slot="chat-search-original"]')).not.toBeNull();
    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();

    await commit(() => useDashboardStore.getState().setFocusEventId(1000, "sess-long"));
    expect(container.querySelector('[data-slot="chat-search-original"]')).toBeNull();
  });

  it("원문 카드는 화자 이름표와 단건 조회 본문을 보이고 새 포커스에서 사라진다", async () => {
    useDashboardStore.getState().setActiveSessionSummary({ status: "running", agentName: "검수원 agent-a" } as any);
    const container = await mountChat([makeUserMessage(1000)]);
    failAnchorFor(42);

    await commit(() => useDashboardStore.getState().setFocusEventId(42, "sess-long"));
    const card = container.querySelector<HTMLElement>('[data-slot="chat-search-original"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("대화에서 자리를 찾지 못했어요");
    expect(card?.textContent).not.toContain("원문 본문");

    const toggle = card?.querySelector<HTMLButtonElement>("button");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    flushSync(() => toggle?.click());
    await flushPassiveEffects();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/sessions/sess-long/events/42",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(card?.textContent).toContain("검수원 agent-a");
    expect(card?.textContent).not.toContain("assistant_message");
    expect(card?.textContent).toContain("원문 본문");

    await commit(() => useDashboardStore.getState().setFocusEventId(1000, "sess-long"));
    expect(container.querySelector('[data-slot="chat-search-original"]')).toBeNull();
  });

  it("원문 카드의 사용자 화자 줄은 사용자 이름표를 쓰고 이벤트 이름을 보이지 않는다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    fetchMock.mockResolvedValue(openRecord({
      type: "user_message",
      text: "사용자 원문",
      caller_info: { display_name: "서하" },
    }));
    failAnchorFor(44);

    await commit(() => useDashboardStore.getState().setFocusEventId(44, "sess-long"));
    const card = container.querySelector<HTMLElement>('[data-slot="chat-search-original"]');
    flushSync(() => card?.querySelector<HTMLButtonElement>("button")?.click());
    await flushPassiveEffects();

    expect(card?.textContent).toContain("서하");
    expect(card?.textContent).not.toContain("user_message");
    expect(card?.textContent).toContain("사용자 원문");
  });

  it("원문 카드와 펼침은 휠·PageDown·Tab·이전 대화 뒤에도 남고 새 포커스·세션 전환·clearFocusHighlight에서 사라진다", async () => {
    const container = await mountChat([makeUserMessage(1000), makeAssistantMessage(1001)]);
    const card = () => container.querySelector<HTMLElement>('[data-slot="chat-search-original"]');

    failAnchorFor(42);
    await commit(() => useDashboardStore.getState().setFocusEventId(42, "sess-long"));
    flushSync(() => card()?.querySelector<HTMLButtonElement>("button")?.click());
    await flushPassiveEffects();
    expect(card()?.textContent).toContain("원문 본문");

    const scroller = virtuosoScroller(container);
    flushSync(() => scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 40 })));
    await flushPassiveEffects();
    expect(card()).not.toBeNull();

    scroller.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true }));
    scroller.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    await flushPassiveEffects();
    expect(card()?.querySelector<HTMLButtonElement>("button")?.getAttribute("aria-expanded")).toBe("true");

    await commit(() => useDashboardStore.getState().processHistoryEvents([makeUserMessage(900)]));
    expect(card()).not.toBeNull();
    expect(card()?.querySelector<HTMLButtonElement>("button")?.getAttribute("aria-expanded")).toBe("true");

    await commit(() => useDashboardStore.getState().setFocusEventId(1001, "sess-long"));
    expect(card()).toBeNull();

    failAnchorFor(42);
    await commit(() => useDashboardStore.getState().setFocusEventId(42, "sess-long"));
    expect(card()).not.toBeNull();
    await commit(() => useDashboardStore.getState().clearFocusHighlight());
    expect(card()).toBeNull();

    failAnchorFor(42);
    await commit(() => useDashboardStore.getState().setFocusEventId(42, "sess-long"));
    expect(card()).not.toBeNull();
    await commit(() => useDashboardStore.getState().setActiveSession("sess-other"));
    expect(card()).toBeNull();
  });

  it("실패한 원문 카드의 다시 시도 단추가 단건 조회를 다시 불러온다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    fetchMock
      .mockResolvedValueOnce(openRecord({ type: "assistant_message", text: "도구 결과 탐색" }))
      .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) });
    failAnchorFor(43);

    await commit(() => useDashboardStore.getState().setFocusEventId(43, "sess-long"));
    const card = container.querySelector<HTMLElement>('[data-slot="chat-search-original"]');
    flushSync(() => card?.querySelector<HTMLButtonElement>("button")?.click());
    await flushPassiveEffects();
    expect(card?.textContent).toContain("원문을 불러오지 못했어요");
    const retry = Array.from(card?.querySelectorAll("button") ?? []).find(
      (button) => button.textContent?.trim() === "다시 시도",
    );
    expect(retry).toBeDefined();

    flushSync(() => retry?.click());
    await flushPassiveEffects();

    const eventCalls = fetchMock.mock.calls.filter(
      (call) => String(call[0]).endsWith("/events/43"),
    );
    expect(eventCalls).toHaveLength(3);
    expect(card?.textContent).toContain("원문 본문");
    expect(card?.textContent).not.toContain("원문을 불러오지 못했어요");
  });

  it("도구 결과 이벤트 도착이면 도구 묶음과 항목이 펼쳐지고 고리가 그 항목에 붙는다", async () => {
    virtuosoMock.reachedTop = true;
    const container = await mountChat([
      makeUserMessage(1000),
      makeToolStart(1001, "tool-use-1"),
      makeToolResult(1002, "tool-use-1", "first-result"),
      makeToolStart(1003, "tool-use-2"),
      makeToolResult(1004, "tool-use-2", "trace-result"),
    ]);
    fetchMock.mockResolvedValue(openRecord({
      type: "tool_result",
      tool_use_id: "tool-use-2",
      result: "trace-result",
    }));

    await commit(() => useDashboardStore.getState().setFocusEventId(1004, "sess-long"));
    fireItemsRendered();
    const frames = queueAnimationFrames();
    frames.run();
    fireItemsRendered();
    await flushPassiveEffects();

    const item = container.querySelector<HTMLElement>('[data-chat-tool-item="tool-1003"]');
    expect(item).not.toBeNull();
    expect(item?.closest('[data-slot="tool-call-group-items"]')).not.toBeNull();
    expect(item?.querySelector('[data-slot="tool-call-item-toggle"]')?.getAttribute("aria-expanded"))
      .toBe("true");
    expect(item?.textContent).toContain("trace-result");
    expect(item?.classList.contains("chat-focus-ring")).toBe(true);
    expect(container.querySelector('[data-slot="chat-search-original"]')).toBeNull();
  });

  const toolPage = [
    makeUserMessage(1000),
    makeToolStart(1001, "read"),
    makeToolResult(1002, "read", "내용"),
  ];
  const toolRecord = openRecord({ type: "tool_result", tool_use_id: "read", result: "내용" });

  function expectToolLanding(container: HTMLElement) {
    fireItemsRendered();
    expect(container.querySelector('.chat-focus-ring:is([data-tree-node-id="tool-1001"], [data-chat-tool-item="tool-1001"])')).not.toBeNull();
    expect(container.querySelector('[data-slot="chat-search-original"]')).toBeNull();
  }

  it("이전 쪽을 읽은 뒤 단건 조회가 끝나도 첫 쪽 도구 결과를 강조한다", async () => {
    virtuosoMock.canLoadOlder = true;
    const container = await mountChat(toolPage);
    let resolve!: (record: typeof toolRecord) => void;
    fetchMock.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    await commit(() => useDashboardStore.getState().setFocusEventId(1002, "sess-long"));
    virtuosoMock.reachedTop = true;
    await commit(() => useDashboardStore.getState().processHistoryEvents([makeUserMessage(900)]));
    expect(container.querySelector('[data-slot="chat-search-original"]')).toBeNull();
    await commit(() => resolve(toolRecord));
    expectToolLanding(container);
  });

  it("단건 조회 뒤 읽은 둘째 쪽에서 도구 결과를 강조한다", async () => {
    virtuosoMock.canLoadOlder = true;
    const container = await mountChat([makeUserMessage(1100)]);
    fetchMock.mockResolvedValue(toolRecord);
    await commit(() => useDashboardStore.getState().setFocusEventId(1002, "sess-long"));
    virtuosoMock.reachedTop = true;
    await commit(() => useDashboardStore.getState().processHistoryEvents(toolPage));
    expectToolLanding(container);
  });

  it("원고형 도구 결과 도착에 고리만 보인다", async () => {
    virtuosoMock.reachedTop = true;
    const container = await mountChat(toolPage, "manuscript");
    fetchMock.mockResolvedValue(toolRecord);
    await commit(() => useDashboardStore.getState().setFocusEventId(1002, "sess-long"));
    expectToolLanding(container);
  });
});
