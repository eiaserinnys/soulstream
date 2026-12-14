/**
 * @vitest-environment jsdom
 */

import { createElement, type ComponentType } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SoulSSEEvent } from "@shared/types";

import { mountTestRoot, type TestMount } from "../../hooks/tests/render-session.test-fixture";
import { createChatSessionStore, useDashboardStore } from "../../stores/dashboard-store";
import { ChatView } from "./ChatView";
import { ReportTimelineRowProvider } from "./ReportTimelineRowSlot";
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
const chatInputMock = vi.hoisted(() => ({
  props: null as Record<string, unknown> | null,
  activeSessionKey: null as string | null,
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
      virtuosoMock.props = props;
      const setScrollerRef = props.scrollerRef as
        | ((ref: HTMLDivElement | null) => void)
        | undefined;
      setScrollerRef?.(scrollerRef.current);
      return () => {
        setScrollerRef?.(null);
      };
    }, [props.scrollerRef]);

    const data = (props.data as any[] | undefined) ?? [];
    const components = props.components as
      | { Header?: ComponentType; EmptyPlaceholder?: ComponentType }
      | undefined;
    const Header = components?.Header;
    const EmptyPlaceholder = components?.EmptyPlaceholder;
    const firstItemIndex = props.firstItemIndex as number;
    const computeItemKey = props.computeItemKey as (
      index: number,
      item: any,
    ) => React.Key;
    const itemContent = props.itemContent as (index: number, item: any) => React.ReactNode;
    return React.createElement(
      "div",
      { ref: scrollerRef, "data-testid": "virtuoso" },
      Header ? React.createElement(Header) : null,
      data.length === 0 && EmptyPlaceholder
        ? React.createElement(EmptyPlaceholder)
        : null,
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

vi.mock("../ChatInput", async () => {
  const { useChatStore } = await vi.importActual<typeof import("../../stores/chat-store-scope")>(
    "../../stores/chat-store-scope",
  );
  return {
    ChatInput: (props: Record<string, unknown>) => {
      chatInputMock.props = props;
      chatInputMock.activeSessionKey = useChatStore((state) => state.activeSessionKey);
      return createElement("div", { "data-testid": "chat-input" });
    },
  };
});

vi.mock("./VirtualizedItem", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  const { SystemMessage } = await vi.importActual<typeof import("./SystemMessage")>("./SystemMessage");
  return {
    VirtualizedItem: ({ item, presentation }: { item: any; presentation?: "default" | "manuscript" }) => {
      const firstMessage = item.type === "tool-group"
        ? item.messages[0]
        : item.type === "summary-group"
          ? item.anchor.type === "tool-group"
            ? item.anchor.messages[0]
            : item.anchor.msg
          : item.type === "single"
            ? item.msg
            : null;
      if (firstMessage?.treeNodeType === "report_timeline") {
        return React.createElement(
          "div",
          {
            "data-testid": "chat-item",
            "data-tree-node-id": firstMessage.treeNodeId,
          },
          React.createElement(SystemMessage, { msg: firstMessage, presentation }),
        );
      }
      const toolItems = item.type === "tool-group"
        ? item.messages
          .filter((message: any) => message.role === "tool")
          .map((message: any) => React.createElement("div", {
            key: message.treeNodeId,
            "data-chat-tool-item": message.treeNodeId,
            "data-tree-node-id": message.treeNodeId,
          }))
        : [];
      return React.createElement("div", {
        "data-testid": "chat-item",
        "data-tree-node-id": firstMessage?.treeNodeId,
      }, ...toolItems);
    },
  };
});

vi.mock("./hooks", async () => {
  const actual = await vi.importActual<typeof import("./hooks")>("./hooks");
  return { ...actual, useLlmContext: () => undefined };
});

vi.mock("./ChatRuntimeCompactStrips", () => ({
  ChatRuntimeCompactStrips: () =>
    createElement("div", { "data-testid": "runtime-strips" }),
}));

type TimelineEntry = { event: SoulSSEEvent; eventId: number };

const BOTTOM_SCROLL = { index: "LAST", align: "end", behavior: "auto" };

function entry(eventId: number, event: Record<string, unknown>): TimelineEntry {
  return { eventId, event: event as unknown as SoulSSEEvent };
}

const makeUserMessage = (eventId: number) =>
  entry(eventId, { type: "user_message", text: `message-${eventId}`, timestamp: 0 });
const makeAssistantMessage = (eventId: number) =>
  entry(eventId, { type: "assistant_message", text: `assistant-${eventId}`, timestamp: 0 });
const makeThinking = (eventId: number) =>
  entry(eventId, { type: "thinking", thinking: `thinking-${eventId}`, timestamp: 0 });
const makeComplete = (eventId: number) => entry(eventId, { type: "complete", timestamp: 0 });
const makeToolStart = (eventId: number) => entry(eventId, {
  type: "tool_start",
  tool_name: "Read",
  tool_input: { file_path: `/tmp/${eventId}` },
  tool_use_id: `tool-use-${eventId}`,
  timestamp: 0,
});
const makeTurnSummary = (eventId: number, anchorEventId: number) => entry(eventId, {
  type: "turn_summary",
  content: `summary-${eventId}`,
  final_response_event_id: anchorEventId,
  parent_event_id: anchorEventId,
  timestamp: 0,
});
const makeContextUsage = (eventId: number, usedTokens: number, percent: number) =>
  entry(eventId, { type: "context_usage", used_tokens: usedTokens, max_tokens: 1000, percent });
const makeReport = (eventId: number, title: string, fields: Record<string, unknown> = {}) =>
  entry(eventId, {
    type: "report_timeline",
    line_key: "card-812",
    status: "review",
    title,
    detail: "세부 상황",
    card_id: "card-812",
    card_number: 812,
    ...fields,
  });

const anchoredTurn = () => [makeAssistantMessage(1000), makeComplete(1001), makeUserMessage(1100)];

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

function defineMetrics(
  element: HTMLElement,
  metrics: Partial<Record<"scrollHeight" | "clientHeight" | "scrollTop", number>>,
): void {
  for (const [name, value] of Object.entries(metrics)) {
    Object.defineProperty(element, name, {
      configurable: true,
      writable: name === "scrollTop",
      value,
    });
  }
}

function virtuosoData(): any[] {
  return (virtuosoMock.props?.data as any[] | undefined) ?? [];
}

function itemKeyAt(dataIndex: number): React.Key {
  const data = virtuosoData();
  const firstItemIndex = virtuosoMock.props?.firstItemIndex as number;
  const computeItemKey = virtuosoMock.props?.computeItemKey as (
    index: number,
    item: any,
  ) => React.Key;
  return computeItemKey(firstItemIndex + dataIndex, data[dataIndex]);
}

function setFirstVisibleDataIndex(dataIndex: number): {
  absoluteIndex: number;
  key: React.Key;
} {
  const firstItemIndex = virtuosoMock.props?.firstItemIndex as number;
  const absoluteIndex = firstItemIndex + dataIndex;
  const key = itemKeyAt(dataIndex);
  const scroller = virtuosoScroller(document);
  scroller.getBoundingClientRect = () => domRect(100, 300);
  const markers = Array.from(
    scroller.querySelectorAll<HTMLElement>("[data-chat-item-key]"),
  );
  markers.forEach((marker, index) => {
    const row = marker.firstElementChild as HTMLElement | null;
    if (!row) throw new Error("chat item geometry target이 없습니다.");
    const top = 100 + (index - dataIndex) * 40;
    row.getBoundingClientRect = () => domRect(top, top + 40);
  });
  scroller.dispatchEvent(new Event("scroll"));
  expect(scroller.dataset.chatFirstVisibleKey).toBe(String(key));
  return { absoluteIndex, key };
}

function findDataIndexByKey(key: React.Key): number {
  return virtuosoData().findIndex((_, index) => itemKeyAt(index) === key);
}

function fireVirtuoso(name: "itemsRendered" | "totalListHeightChanged" | "startReached" | "endReached"): void {
  const callback = virtuosoMock.props?.[name] as (() => void) | undefined;
  if (!callback) throw new Error(`Virtuoso ${name} callback이 없습니다.`);
  callback();
}

function reportAtBottom(atBottom: boolean): void {
  const callback = virtuosoMock.props?.atBottomStateChange as
    | ((value: boolean) => void)
    | undefined;
  if (!callback) throw new Error("Virtuoso atBottom callback이 없습니다.");
  callback(atBottom);
}

function configureScroller(
  container: HTMLElement,
  initial: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  const scroller = virtuosoScroller(container);
  defineMetrics(scroller, initial);
  const scrollTo = vi.fn((optionsOrX?: ScrollToOptions | number, y?: number) => {
    const top = typeof optionsOrX === "number" ? y : optionsOrX?.top;
    if (top !== undefined) scroller.scrollTop = top;
  });
  scroller.scrollTo = scrollTo;
  return {
    scroller,
    scrollTo,
    setScrollHeight: (scrollHeight: number) => defineMetrics(scroller, { scrollHeight }),
  };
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

const settleAtBottom = () => commit(() => reportAtBottom(true));
const commitHistory = (entries: TimelineEntry[]) =>
  commit(() => useDashboardStore.getState().processHistoryEvents(entries));
const addLiveEvent = (event: SoulSSEEvent, eventId: number) =>
  commit(() => useDashboardStore.getState().processEvent(event, eventId));
const addLiveUserMessage = (eventId: number) => addLiveEvent(makeUserMessage(eventId).event, eventId);
const addLiveSummary = (eventId: number, anchorEventId: number) =>
  addLiveEvent(makeTurnSummary(eventId, anchorEventId).event, eventId);
const focusEvent = (eventId: number, sessionId?: string) =>
  commit(() => useDashboardStore.getState().setFocusEventId(eventId, sessionId));

async function renderChatView(props: Partial<NonNullable<Parameters<typeof ChatView>[0]>> = {}): Promise<TestMount> {
  const view = mountTestRoot();
  view.render(createElement(
    ReportTimelineRowProvider,
    {
      render: (line, alignmentInset) => createElement(
        "div",
        {
          "data-testid": "report-timeline-row-rendered",
          "data-alignment-inset": alignmentInset,
        },
        line.title,
      ),
      children: createElement(
        ChatView as unknown as ComponentType<Record<string, unknown>>,
        props as Record<string, unknown>,
      ),
    },
  ));
  await flushPassiveEffects();
  return view;
}

function exploreOlder(container: HTMLElement): Promise<void> {
  return commit(() => {
    const scroller = virtuosoScroller(container);
    defineMetrics(scroller, { scrollTop: 900 });
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
  });
}

function completeRowIndex(): number {
  return virtuosoData().findIndex(
    (item) => item.type === "single" && item.msg.treeNodeType === "complete",
  );
}

function chatRowTarget(container: HTMLElement, key: string): HTMLElement {
  const target = container.querySelector<HTMLElement>(`[data-chat-item-key="${key}"] [data-tree-node-id]`);
  if (!target) throw new Error("검색 대상 chat row가 없습니다.");
  return target;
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

function touchDrag(target: HTMLElement, init?: EventInit): void {
  for (const [type, clientY] of [["touchstart", 100], ["touchmove", 120]] as const) {
    const event = new Event(type, init);
    Object.defineProperty(event, "touches", { value: [{ clientY }] });
    target.dispatchEvent(event);
  }
}

function visibleContents(): unknown[] {
  return virtuosoData().flatMap((item) => (item.type === "single" ? [item.msg.content] : []));
}

function reportTimelineMessages(): any[] {
  return virtuosoData()
    .flatMap((item) => item.type === "single"
      ? [item.msg]
      : item.type === "activity-group" ? item.messages : [])
    .filter((message) => message.treeNodeType === "report_timeline");
}

function setTurnUsageMode(turnUsageMode: "hidden" | "collapsed"): void {
  useDashboardStore.getState().setPersistentSessionDisplaySettings("sess-long", {
    show_generation_separator: true,
    show_jev_candidates: true,
    show_character: true,
    animate_character: true,
    turn_usage_mode: turnUsageMode,
  });
}

describe("ChatView long-session initial bottom focus", () => {
  let view: TestMount | undefined;
  let now = 0;

  async function mountChat(
    history: TimelineEntry[] = [],
    props?: Parameters<typeof renderChatView>[0],
  ): Promise<HTMLDivElement> {
    if (history.length > 0) useDashboardStore.getState().processHistoryEvents(history);
    view = await renderChatView(props);
    return view.container;
  }

  beforeEach(() => {
    now = 0;
    useDashboardStore.getState().reset();
    useDashboardStore.getState().setActiveSession("sess-long");
    vi.spyOn(performance, "now").mockImplementation(() => now);
    // jsdom에는 레이아웃이 없으므로 기본 행과 스크롤 영역이 겹치도록 둔다.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(domRect(0, 400));
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    virtuosoMock.scrollToIndex.mockClear();
    virtuosoMock.requestOlder.mockClear();
    virtuosoMock.requestAnchor.mockClear();
    virtuosoMock.requestNewer.mockClear();
    virtuosoMock.returnToLatest.mockClear();
    virtuosoMock.notifyViewportGeometry.mockClear();
    virtuosoMock.blockedReason = null;
    virtuosoMock.canLoadOlder = false;
    virtuosoMock.historyLoading = false;
    virtuosoMock.reachedTop = false;
    virtuosoMock.anchorAttempt = null;
    virtuosoMock.canLoadNewer = false;
    virtuosoMock.newerLoading = false;
    virtuosoMock.newerBlockedReason = null;
    virtuosoMock.props = null;
    chatInputMock.props = null;
    chatInputMock.activeSessionKey = null;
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
    vi.restoreAllMocks();
  });

  it("hides only the Follow row in manuscript mode and forwards the composer anchor", async () => {
    const composerAnchorRef = { current: null };
    const container = await mountChat([], {
      presentation: "manuscript",
      composerAnchorRef,
    });

    expect(container.querySelector<HTMLElement>('[data-slot="chat-root"]')?.dataset.chatPresentation)
      .toBe("manuscript");
    expect(container.querySelector('button[aria-label="자동 스크롤"]')).toBeNull();
    expect(container.querySelector('[data-testid="runtime-strips"]')).not.toBeNull();
    expect(chatInputMock.props?.presentation).toBe("manuscript");
    expect(chatInputMock.props?.composerAnchorRef).toBe(composerAnchorRef);
  });

  it("keeps runtime strips by default and omits them when the caller hides session auxiliaries", async () => {
    const container = await mountChat([], { presentation: "manuscript" });
    expect(container.querySelector('[data-testid="runtime-strips"]')).not.toBeNull();

    view?.render(createElement(
      ChatView as unknown as ComponentType<Record<string, unknown>>,
      { presentation: "manuscript", showRuntimeStrips: false },
    ));
    await flushPassiveEffects();
    expect(container.querySelector('[data-testid="runtime-strips"]')).toBeNull();
    expect(container.querySelector('[data-testid="chat-input"]')).not.toBeNull();
  });

  it("(가) 원고형은 atBottom 안에서 위쪽 휠 뒤 새 메시지가 오면 하단을 유지한다", async () => {
    const container = await mountChat([makeUserMessage(1000)], { presentation: "manuscript" });
    const geometry = configureScroller(container, {
      scrollHeight: 800,
      clientHeight: 400,
      scrollTop: 400,
    });
    await settleAtBottom();

    flushSync(() => {
      geometry.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
    });
    expect(virtuosoMock.props?.followOutput).toBe(false);
    geometry.setScrollHeight(820);

    await addLiveUserMessage(1001);

    expect(container.textContent).not.toContain("새 메시지");
    expect(virtuosoMock.props?.followOutput).toBeTypeOf("function");
    expect(geometry.scrollTo).toHaveBeenCalledWith({ top: 820, behavior: "auto" });
    expect(geometry.scroller.scrollTop).toBe(820);
  });

  it("(나) 원고형은 아래로 돌아오면 따라가기를 다시 켠다", async () => {
    const container = await mountChat([makeUserMessage(1000)], { presentation: "manuscript" });
    const geometry = configureScroller(container, {
      scrollHeight: 800,
      clientHeight: 400,
      scrollTop: 400,
    });
    await settleAtBottom();

    flushSync(() => {
      geometry.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      reportAtBottom(false);
    });
    expect(virtuosoMock.props?.followOutput).toBe(false);
    geometry.scroller.scrollTop = 400;
    await settleAtBottom();
    geometry.setScrollHeight(820);

    await addLiveUserMessage(1001);

    expect(container.textContent).not.toContain("새 메시지");
    expect(virtuosoMock.props?.followOutput).toBeTypeOf("function");
    expect(geometry.scrollTo).toHaveBeenCalledWith({ top: 820, behavior: "auto" });
    expect(geometry.scroller.scrollTop).toBe(820);
  });

  it("(다) 원고형은 하단 판정 밖에서 새 메시지가 오면 버튼을 보인다", async () => {
    const container = await mountChat([makeUserMessage(1000)], { presentation: "manuscript" });
    const geometry = configureScroller(container, {
      scrollHeight: 800,
      clientHeight: 400,
      scrollTop: 400,
    });
    await settleAtBottom();

    flushSync(() => {
      geometry.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      geometry.scroller.scrollTop = 250;
      reportAtBottom(false);
    });
    geometry.setScrollHeight(820);

    await addLiveUserMessage(1001);

    expect(container.querySelector('button[aria-label="새 메시지로 이동"]')).not.toBeNull();
    expect(virtuosoMock.props?.followOutput).toBe(false);
    expect(geometry.scrollTo).not.toHaveBeenCalled();
  });

  it("does not show the new-message button for any event in a cache-keepalive turn", async () => {
    const container = await mountChat([makeUserMessage(1000)], { presentation: "manuscript" });
    const geometry = configureScroller(container, {
      scrollHeight: 800,
      clientHeight: 400,
      scrollTop: 400,
    });
    await commit(() => {
      geometry.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      geometry.scroller.scrollTop = 250;
      reportAtBottom(false);
    });

    const keepaliveEvents = [
      {
        type: "user_message",
        input_id: "keepalive-1001",
        text: "캐시 유지용 호출입니다. 도구를 쓰지 말고 '[SILENT]'만 답하십시오.",
        purpose: "cache_keepalive",
      },
      { type: "generation_started", context_reset: true },
      { type: "assistant_message", text: "[SILENT]" },
      { type: "complete", result: "done", attachments: [], turn_cost_usd: 0.01, session_cost_usd: 0.04 },
      {
        type: "debug",
        kind: "persistent_instruction_recorded",
        input_id: "keepalive-1001",
        timestamp: 1,
        instructions: [{ id: "record-1001", text: "Keep notes concise", source_turns: ["T12"], action: "added" }],
        cap_reached: false,
      },
    ] as unknown as SoulSSEEvent[];
    for (const [index, event] of keepaliveEvents.entries()) {
      await addLiveEvent(event, 1001 + index);
      expect(container.querySelector('[aria-label="새 메시지로 이동"]')).toBeNull();
    }

    await addLiveUserMessage(1006);

    expect(container.querySelector('[aria-label="새 메시지로 이동"]')).not.toBeNull();
    expect(virtuosoMock.props?.followOutput).toBe(false);
    expect(geometry.scrollTo).not.toHaveBeenCalled();
  });

  it.each(["default", "manuscript"] as const)("hides a live card notice, tool and thinking indicator in %s", async (presentation) => {
    useDashboardStore.getState().setActiveSessionSummary({ status: "running" } as any);
    await mountChat([makeUserMessage(1), makeComplete(2)], { presentation });
    expect(virtuosoData().some(item => item.type === "thinking-indicator")).toBe(true);

    await addLiveEvent({ type: "user_message", input_id: "notice", text: "[카드 막힘] 맡긴 카드 #953 확인", caller_info: { source: "system" } } as unknown as SoulSSEEvent, 3);
    expect(virtuosoData().some(item => item.type === "thinking-indicator")).toBe(false);
    await addLiveEvent(makeToolStart(4).event, 4);
    const items = virtuosoData();
    expect(JSON.stringify(useDashboardStore.getState().tree)).toContain("tool-use-4");
    expect(items.some(item => item.type === "thinking-indicator")).toBe(false);
    expect(JSON.stringify(items)).not.toContain("맡긴 카드 #953");
    expect(JSON.stringify(items)).not.toContain("tool-use-4");
    await addLiveEvent({ type: "intervention_sent", text: "사람 개입" } as SoulSSEEvent, 5);
    expect(virtuosoData().some(item => item.type === "thinking-indicator")).toBe(true);
  });

  it("suppresses the thinking indicator during a live keepalive turn", async () => {
    useDashboardStore.getState().setActiveSessionSummary({ status: "running" } as any);
    await mountChat([makeUserMessage(1)], { presentation: "manuscript" });
    expect(virtuosoData().some(item => item.type === "thinking-indicator")).toBe(true);
    await addLiveEvent({ type: "user_message", text: "keepalive", purpose: "cache_keepalive" } as SoulSSEEvent, 2);
    expect(virtuosoData().some(item => item.type === "thinking-indicator")).toBe(false);
  });

  it.each(["threshold", "returned-to-bottom"] as const)(
    "(라) 기본 모양은 %s 경로에서 기존처럼 새 메시지 버튼을 보인다",
    async (scenario) => {
      const container = await mountChat([makeUserMessage(1000)], { presentation: "default" });
      const geometry = configureScroller(container, {
        scrollHeight: 800,
        clientHeight: 400,
        scrollTop: 400,
      });
      await settleAtBottom();

      flushSync(() => {
        geometry.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
        if (scenario === "returned-to-bottom") {
          geometry.scroller.scrollTop = 400;
          reportAtBottom(false);
          reportAtBottom(true);
        }
      });
      geometry.setScrollHeight(820);

      await addLiveUserMessage(1001);

      expect(container.textContent).toContain("새 메시지");
      expect(virtuosoMock.props?.followOutput).toBe(false);
      expect(geometry.scrollTo).not.toHaveBeenCalled();
    },
  );

  it("shows manuscript new messages as a textless accessible bare cap", async () => {
    const container = await mountChat([makeUserMessage(1000)], { presentation: "manuscript" });
    await settleAtBottom();

    const geometry = configureScroller(container, {
      scrollHeight: 800,
      clientHeight: 400,
      scrollTop: 400,
    });
    await settleAtBottom();
    flushSync(() => {
      geometry.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      geometry.scroller.scrollTop = 250;
      reportAtBottom(false);
    });
    geometry.setScrollHeight(820);
    await addLiveUserMessage(1001);

    const button = container.querySelector<HTMLButtonElement>('button[aria-label="새 메시지로 이동"]');
    expect(button?.getAttribute("data-slot")).toBe("dashboard-icon-cap");
    expect(button?.className).toContain("dashboard-icon-cap--bare");
    expect(button?.className).toContain("v3-pas-floating-cap");
    expect(button?.textContent).toBe("");
    expect(button?.querySelector("svg")?.getAttribute("stroke-width")).toBeDefined();

    button?.click();
    await flushPassiveEffects();
    expect(container.querySelector('button[aria-label="새 메시지로 이동"]')).toBeNull();
  });

  it("uses the assigned transcript scope while keeping the PAS session selected globally", async () => {
    const scope = createChatSessionStore("assigned-session");

    await mountChat([], { storeScope: scope });

    expect(chatInputMock.activeSessionKey).toBe("assigned-session");
    expect(useDashboardStore.getState().activeSessionKey).toBe("sess-long");
  });

  it.each([
    ["manuscript", "hidden", true, 1],
    ["manuscript", "collapsed", false, 1],
    ["default", "hidden", true, 2],
  ] as const)("preserves the existing row coordinate after %s history prepend (usage %s, context %s)", async (presentation, turnUsageMode, withContext, addedRows) => {
    setTurnUsageMode(turnUsageMode);
    await mountChat([makeUserMessage(1000), makeAssistantMessage(1001)], { presentation });
    const before = setFirstVisibleDataIndex(1);
    const beforeFirstIndex = virtuosoMock.props?.firstItemIndex as number;
    const beforeLength = virtuosoData().length;
    const beforePrepended = useDashboardStore.getState().chatPrependedCount;

    await commitHistory([
      makeUserMessage(900),
      ...(withContext ? [makeContextUsage(901, 500, 50)] : []),
      makeComplete(902),
    ]);

    expect(useDashboardStore.getState().chatPrependedCount - beforePrepended).toBe(2);
    expect(virtuosoData().length - beforeLength).toBe(addedRows);
    const afterFirstIndex = virtuosoMock.props?.firstItemIndex as number;
    expect(beforeFirstIndex - afterFirstIndex).toBe(addedRows);
    expect(afterFirstIndex + findDataIndexByKey(before.key)).toBe(before.absoluteIndex);
  });

  it.each([
    ["unloaded", null, true],
    ["other session", { sessionId: "other", turnUsageMode: "hidden" }, true],
    ["missing key", { sessionId: "sess-long" }, true],
    ["hidden", { sessionId: "sess-long", turnUsageMode: "hidden" }, false],
  ] as const)("defaults manuscript usage to on for %s", async (_label, settings, expected) => {
    useDashboardStore.setState({ persistentSessionDisplaySettings: settings as any });
    await mountChat([
      makeUserMessage(1),
      makeContextUsage(2, 500, 50),
      makeComplete(3),
      makeUserMessage(4),
      makeContextUsage(5, 600, 60),
      entry(6, { type: "error", message: "실패" }),
    ], { presentation: "manuscript" });
    const complete = virtuosoData().find(item => item.type === "single" && item.msg.treeNodeType === "complete");
    const error = virtuosoData().find(item => item.type === "single" && item.msg.treeNodeType === "error");
    expect(Boolean(complete?.msg.turnUsageCaption)).toBe(expected);
    expect(Boolean(error?.msg.turnUsageCaption)).toBe(expected);
  });

  it("keeps unanchored rows visible after a keepalive complete when manuscript usage is off", async () => {
    setTurnUsageMode("hidden");
    await mountChat([
      entry(1, { type: "user_message", input_id: "keepalive", text: "keepalive input", purpose: "cache_keepalive", timestamp: 0 }),
      entry(2, { type: "assistant_message", content: "ok", timestamp: 0 }),
      entry(3, { type: "complete", result: "done", attachments: [], timestamp: 0 }),
      entry(4, { type: "system_message", text: "after keepalive", timestamp: 0 }),
      entry(5, { type: "user_message", input_id: "human", text: "human input", timestamp: 0 }),
      entry(6, { type: "assistant_message", content: "human answer", timestamp: 0 }),
    ], { presentation: "manuscript" });

    const visibleContent = visibleContents();
    expect(visibleContent).toContain("after keepalive");
    expect(visibleContent).toContain("human input");
    expect(visibleContent).toContain("human answer");
    expect(visibleContent).not.toContain("keepalive input");
    expect(visibleContent).not.toContain("ok");
  });

  it("shows a human turn after a keepalive without a complete when manuscript usage is off", async () => {
    setTurnUsageMode("hidden");
    await mountChat([
      entry(1, { type: "user_message", input_id: "keepalive", text: "keepalive input", purpose: "cache_keepalive", timestamp: 0 }),
      entry(2, { type: "assistant_message", content: "ok", timestamp: 0 }),
      entry(3, { type: "user_message", input_id: "human", text: "human input", timestamp: 0 }),
      entry(4, { type: "assistant_message", content: "human answer", timestamp: 0 }),
    ], { presentation: "manuscript" });

    const visibleContent = visibleContents();
    expect(visibleContent).toContain("human input");
    expect(visibleContent).toContain("human answer");
    expect(visibleContent).not.toContain("keepalive input");
    expect(visibleContent).not.toContain("ok");
  });

  it.each(["manuscript", "default"] as const)("settles a single-pixel bottom gap in %s without changing the default tolerance", async presentation => {
    const container = await mountChat([makeUserMessage(1)], { presentation });
    const scroller = virtuosoScroller(container);
    defineMetrics(scroller, { scrollHeight: 800, clientHeight: 400, scrollTop: 399 });
    const nativeScrollTo = vi.fn(() => { scroller.scrollTop = 400; });
    scroller.scrollTo = nativeScrollTo;
    const heightChanged = virtuosoMock.props?.totalListHeightChanged as () => void;
    heightChanged();
    expect(nativeScrollTo).toHaveBeenCalledTimes(presentation === "manuscript" ? 1 : 0);
    expect(scroller.scrollTop).toBe(presentation === "manuscript" ? 400 : 399);
    heightChanged();
    expect(nativeScrollTo).toHaveBeenCalledTimes(presentation === "manuscript" ? 1 : 0);
  });

  it("keeps retrying bottom focus after a late false atBottom report until the session reaches bottom", async () => {
    const container = await mountChat([
      makeUserMessage(1000),
      makeUserMessage(1001),
    ]);
    expect(container.querySelector('[data-testid="virtuoso"]')).not.toBeNull();
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledWith(BOTTOM_SCROLL);

    await settleAtBottom();

    const scroller = virtuosoScroller(container);
    defineMetrics(scroller, { scrollHeight: 800, clientHeight: 400 });
    virtuosoMock.scrollToIndex.mockClear();
    now = 1000;
    await commit(() => reportAtBottom(false));
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledWith(BOTTOM_SCROLL);

    virtuosoMock.scrollToIndex.mockClear();
    now = 1001;
    await commitHistory([makeUserMessage(900), makeUserMessage(901)]);

    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledWith(BOTTOM_SCROLL);
  });

  it("빈 viewport를 먼저 mount하지 않고 첫 visible page의 최종 좌표로 시작한다", async () => {
    const container = await mountChat();
    expect(container.querySelector('[data-testid="virtuoso"]')).toBeNull();

    await commitHistory([makeUserMessage(1000), makeUserMessage(1001)]);

    expect(container.querySelector('[data-testid="virtuoso"]')).not.toBeNull();
    expect(virtuosoData()).toHaveLength(2);
    expect(virtuosoMock.props?.firstItemIndex).toBe(9_998);
    expect(virtuosoMock.props?.initialTopMostItemIndex).toEqual({
      index: 1,
      align: "end",
    });
  });

  it("초기 정착 중 명시적 위스크롤은 뒤 history commit의 bottom 이동을 취소한다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    virtuosoMock.scrollToIndex.mockClear();

    const scroller = virtuosoScroller(container);
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    reportAtBottom(false);
    await commitHistory([makeUserMessage(900)]);

    expect(virtuosoMock.scrollToIndex).not.toHaveBeenCalled();
  });

  it("맨 위에서 휠 입력 뒤 연속 prepend가 오면 보이는 행의 위치를 유지한다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    const { scroller } = configureScroller(container, { scrollHeight: 1000, clientHeight: 400, scrollTop: 0 });
    const original = setFirstVisibleDataIndex(0);
    const marker = scroller.querySelector<HTMLElement>(`[data-chat-item-key="${original.key}"]`)!;
    const visibleRow = marker.firstElementChild as HTMLElement;
    let insertedHeight = 0;
    visibleRow.getBoundingClientRect = () => {
      const top = 100 + insertedHeight - scroller.scrollTop;
      return domRect(top, top + 40);
    };

    const frames = new Map<number, FrameRequestCallback>();
    let frameId = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    flushSync(() => scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 })));
    flushSync(() => useDashboardStore.getState().processHistoryEvents([makeUserMessage(900)]));
    flushSync(() => scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 })));
    flushSync(() => useDashboardStore.getState().processHistoryEvents([makeUserMessage(800)]));
    insertedHeight = 80;
    while (frames.size > 0) {
      const [id, callback] = frames.entries().next().value!;
      frames.delete(id);
      callback(0);
    }

    expect(scroller.scrollTop).toBe(80);
  });

  it("follow-off에서 first visible 앞의 live 과거 summary를 anchor stable row 안에 결합한다", async () => {
    const container = await mountChat(anchoredTurn());
    await settleAtBottom();
    virtuosoMock.scrollToIndex.mockClear();

    await exploreOlder(container);
    const completeIndex = completeRowIndex();
    const before = setFirstVisibleDataIndex(completeIndex);
    const beforeFirstItemIndex = virtuosoMock.props?.firstItemIndex as number;

    await addLiveSummary(1200, 1000);

    const afterIndex = findDataIndexByKey(before.key);
    const afterFirstItemIndex = virtuosoMock.props?.firstItemIndex as number;
    expect(afterIndex).toBe(completeIndex);
    expect(afterFirstItemIndex).toBe(beforeFirstItemIndex);
    expect(afterFirstItemIndex + afterIndex).toBe(before.absoluteIndex);
    expect(virtuosoMock.scrollToIndex).not.toHaveBeenCalled();
  });

  it("first visible 뒤의 live summary는 firstItemIndex를 바꾸지 않는다", async () => {
    const container = await mountChat(anchoredTurn());
    await settleAtBottom();
    virtuosoMock.scrollToIndex.mockClear();
    await exploreOlder(container);
    const before = setFirstVisibleDataIndex(0);
    const beforeFirstItemIndex = virtuosoMock.props?.firstItemIndex as number;

    await addLiveSummary(1200, 1000);

    expect(findDataIndexByKey(before.key)).toBe(0);
    expect(virtuosoMock.props?.firstItemIndex).toBe(beforeFirstItemIndex);
    expect(virtuosoMock.scrollToIndex).not.toHaveBeenCalled();
  });

  it("미로딩 anchor summary는 data와 firstItemIndex를 바꾸지 않는다", async () => {
    const container = await mountChat([makeUserMessage(1100)]);
    await settleAtBottom();
    virtuosoMock.scrollToIndex.mockClear();
    await exploreOlder(container);
    const before = setFirstVisibleDataIndex(0);
    const beforeFirstItemIndex = virtuosoMock.props?.firstItemIndex as number;
    const beforeLength = virtuosoData().length;

    await addLiveSummary(1200, 1000);

    expect(virtuosoData()).toHaveLength(beforeLength);
    expect(itemKeyAt(0)).toBe(before.key);
    expect(virtuosoMock.props?.firstItemIndex).toBe(beforeFirstItemIndex);
    expect(virtuosoMock.scrollToIndex).not.toHaveBeenCalled();
  });

  it("미로딩 summary의 anchor prepend는 history count만으로 visible 절대 좌표를 보존한다", async () => {
    const container = await mountChat([
      makeUserMessage(1100),
      makeTurnSummary(1200, 1000),
    ]);
    await settleAtBottom();
    virtuosoMock.scrollToIndex.mockClear();
    await exploreOlder(container);
    const before = setFirstVisibleDataIndex(0);
    const beforePrependedCount = useDashboardStore.getState().chatPrependedCount;

    now = 1100;
    await commitHistory([makeAssistantMessage(1000), makeComplete(1001)]);

    const afterIndex = findDataIndexByKey(before.key);
    const added = useDashboardStore.getState().chatPrependedCount - beforePrependedCount;
    expect(added).toBe(2);
    expect(afterIndex).toBe(2);
    expect((virtuosoMock.props?.firstItemIndex as number) + afterIndex).toBe(
      before.absoluteIndex,
    );
    expect(virtuosoMock.scrollToIndex).not.toHaveBeenCalled();
  });

  it("bottom의 live summary는 bottom을 유지하고 미로딩 summary는 scroll을 일으키지 않는다", async () => {
    await mountChat(anchoredTurn());
    await settleAtBottom();
    virtuosoMock.scrollToIndex.mockClear();

    await addLiveSummary(1200, 999);
    expect(virtuosoData()).toHaveLength(3);
    expect(virtuosoMock.scrollToIndex).not.toHaveBeenCalled();

    await addLiveSummary(1201, 1000);
    expect(virtuosoData()).toHaveLength(3);
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledWith(BOTTOM_SCROLL);
  });

  it("stable key와 행 수가 같은 streaming delta도 bottom follow를 유지한다", async () => {
    useDashboardStore.getState().processEvent(
      {
        type: "text_start",
        timestamp: 0,
      } as unknown as SoulSSEEvent,
      1000,
    );
    useDashboardStore.getState().processEvent(
      {
        type: "text_delta",
        text: "first visible content",
        timestamp: 1,
      } as unknown as SoulSSEEvent,
      1001,
    );
    await mountChat();
    await settleAtBottom();
    expect(virtuosoData()).toHaveLength(1);
    const beforeLength = virtuosoData().length;
    const beforeKey = itemKeyAt(0);
    virtuosoMock.scrollToIndex.mockClear();

    await commit(() => {
      useDashboardStore.getState().processEvent(
        {
          type: "text_delta",
          text: " streaming content grew",
          timestamp: 2,
        } as unknown as SoulSSEEvent,
        1002,
      );
    });

    expect(virtuosoData()).toHaveLength(beforeLength);
    expect(itemKeyAt(0)).toBe(beforeKey);
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledWith(BOTTOM_SCROLL);
  });

  it("duplicate reconnect와 reload는 stable key·순서·follow-off 좌표를 바꾸지 않는다", async () => {
    const history = [
      makeAssistantMessage(1000),
      makeComplete(1001),
      makeUserMessage(1100),
      makeTurnSummary(1200, 1000),
    ];
    const container = await mountChat(history);
    await settleAtBottom();
    await exploreOlder(container);
    const visible = setFirstVisibleDataIndex(2);
    const beforeKeys = virtuosoData().map((_, index) => itemKeyAt(index));
    const beforeFirstItemIndex = virtuosoMock.props?.firstItemIndex;
    virtuosoMock.scrollToIndex.mockClear();

    await commit(() => {
      useDashboardStore.getState().processEvent(history[3].event, history[3].eventId);
      useDashboardStore.getState().processHistoryEvents(history);
    });

    expect(virtuosoData().map((_, index) => itemKeyAt(index))).toEqual(beforeKeys);
    expect(findDataIndexByKey(visible.key)).toBe(2);
    expect(virtuosoMock.props?.firstItemIndex).toBe(beforeFirstItemIndex);
    expect(virtuosoMock.scrollToIndex).not.toHaveBeenCalled();
  });

  it("자동 reconnect는 같은 세션의 live 논리 삽입 보정을 유지한다", async () => {
    const history = anchoredTurn();
    const container = await mountChat(history);
    await settleAtBottom();
    await exploreOlder(container);
    const completeIndex = completeRowIndex();
    const visible = setFirstVisibleDataIndex(completeIndex);
    await addLiveSummary(1200, 1000);
    const correctedFirstItemIndex = virtuosoMock.props?.firstItemIndex;
    virtuosoMock.scrollToIndex.mockClear();

    await commitHistory([
        ...history,
        makeTurnSummary(1200, 1000),
      ]);

    expect(virtuosoMock.props?.firstItemIndex).toBe(correctedFirstItemIndex);
    expect(findDataIndexByKey(visible.key)).toBe(completeIndex);
    expect(virtuosoMock.scrollToIndex).not.toHaveBeenCalled();
  });

  it("수동 clearTree 뒤 같은 세션 reconnect는 이전 논리 삽입 보정을 버린다", async () => {
    const container = await mountChat(anchoredTurn());
    await settleAtBottom();
    await exploreOlder(container);
    const completeIndex = completeRowIndex();
    setFirstVisibleDataIndex(completeIndex);
    await addLiveSummary(1200, 1000);

    flushSync(() => useDashboardStore.getState().clearTree());
    expect(useDashboardStore.getState().tree).toBeNull();
    // clearTree의 empty-data 렌더를 지난 뒤 같은 ChatView instance에 reconnect한다.
    // 빈 상태에서는 Virtuoso가 unmount되므로 remount 좌표가 훅 reset의 증거다.
    view?.render(createElement(ChatView));
    await flushPassiveEffects();

    await commitHistory([makeAssistantMessage(2000), makeComplete(2001), makeUserMessage(2100)]);

    const prependedCount = useDashboardStore.getState().chatPrependedCount;
    expect(virtuosoMock.props?.firstItemIndex).toBe(10_000 - prependedCount);
    expect(virtuosoData().map((_, index) => itemKeyAt(index))).toEqual([
      "asst-msg-2000",
      "complete-2001",
      "user-msg-2100",
    ]);
  });

  it("session switch는 이전 세션의 논리 삽입 보정과 key를 재사용하지 않는다", async () => {
    const container = await mountChat(anchoredTurn());
    await settleAtBottom();
    await exploreOlder(container);
    setFirstVisibleDataIndex(1);
    await addLiveSummary(1200, 1000);
    expect(virtuosoMock.props?.firstItemIndex).toBe(9_997);

    await commit(() => {
      useDashboardStore.getState().setActiveSession("sess-other");
      useDashboardStore.getState().processHistoryEvents([makeUserMessage(2000)]);
    });

    expect(virtuosoMock.props?.firstItemIndex).toBe(9_999);
    expect(virtuosoData().map((_, index) => itemKeyAt(index))).toEqual([
      "user-msg-2000",
    ]);
  });

  it.each([
    ["error", "0행", false],
    ["error", "1행", true],
  ] as const)("%s %s 상태에 이전 대화 수동 재시도 어포던스를 노출한다", async (reason, _label, withRow) => {
    virtuosoMock.blockedReason = reason;
    const container = await mountChat(withRow ? [makeUserMessage(1000)] : []);
    const virtuoso = container.querySelector('[data-testid="virtuoso"]');
    if (withRow) expect(virtuoso).not.toBeNull();
    else expect(virtuoso).toBeNull();
    expect(container.textContent).toContain("이전 대화를 불러오지 못했습니다.");
    const button = Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent?.trim() === "다시 시도",
    );
    expect(button).toBeDefined();

    button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(virtuosoMock.requestOlder).toHaveBeenCalledWith("manual");
  });

  it("0행·추가 cursor는 버튼 없이 자동으로 이어 받는다", async () => {
    virtuosoMock.canLoadOlder = true;
    const container = await mountChat();
    expect(container.querySelector('[data-testid="virtuoso"]')).toBeNull();
    expect(container.textContent).not.toContain("이전 대화 더 불러오기");
    expect(virtuosoMock.requestOlder).toHaveBeenCalledWith("automatic");
  });

  it("화면 미충족 첫 행의 startReached는 입력 없이 자동 채움을 연다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    const scroller = virtuosoScroller(container);
    defineMetrics(scroller, { clientHeight: 600, scrollHeight: 600 });
    fireVirtuoso("startReached");
    expect(virtuosoMock.requestOlder).toHaveBeenCalledWith("automatic");
    expect(container.textContent).not.toContain("이전 대화 더 불러오기");
  });

  it("위 입력 뒤 실제 scroll 도착을 계속 판단하여 추가 입력 없이 이어 받는다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    const scroller = virtuosoScroller(container);
    defineMetrics(scroller, { scrollTop: 900 });
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -200 }));
    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();
    scroller.scrollTop = 700;
    scroller.dispatchEvent(new Event("scroll"));
    expect(virtuosoMock.requestOlder).toHaveBeenCalledWith("automatic");
    virtuosoMock.requestOlder.mockClear();
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll"));
    expect(virtuosoMock.requestOlder).toHaveBeenCalledWith("automatic");
  });

  it("follow-on short list의 오류 재시도는 prepend 높이 변경과 bottom 보정이 경쟁하지 않는다", async () => {
    virtuosoMock.blockedReason = "error";
    const container = await mountChat([makeUserMessage(1000)]);
    const scroller = virtuosoScroller(container);
    defineMetrics(scroller, { scrollHeight: 800, clientHeight: 400, scrollTop: 0 });
    const nativeScrollTo = vi.fn();
    scroller.scrollTo = nativeScrollTo;
    virtuosoMock.scrollToIndex.mockClear();
    virtuosoMock.requestOlder.mockClear();
    const button = Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent?.trim() === "다시 시도",
    );

    flushSync(() => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await commitHistory([makeUserMessage(900)]);
    fireVirtuoso("itemsRendered");
    fireVirtuoso("totalListHeightChanged");

    expect(virtuosoMock.requestOlder).toHaveBeenCalledWith("manual");
    expect(virtuosoMock.props?.followOutput).toBe(false);
    expect(nativeScrollTo).not.toHaveBeenCalled();
    expect(virtuosoMock.scrollToIndex).not.toHaveBeenCalled();
  });

  it("0행에는 Virtuoso를 mount하지 않고 Waiting 상태를 표시한다", async () => {
    const container = await mountChat();

    expect(container.querySelector('[data-testid="virtuoso"]')).toBeNull();
    expect(container.textContent).toContain("대화를 기다리는 중");
    expect(virtuosoMock.notifyViewportGeometry).toHaveBeenCalled();
  });

  it("error 세션의 0행에는 오류로 끝났다는 문구를 표시한다", async () => {
    useDashboardStore.getState().setActiveSessionSummary({ status: "error" } as any);
    const container = await mountChat();

    expect(container.querySelector('[data-testid="virtuoso"]')).toBeNull();
    expect(container.textContent).toContain("세션이 오류로 끝나 남은 대화가 없습니다.");
    expect(container.textContent).not.toContain("대화를 기다리는 중");
  });

  it("completed 세션의 0행에는 기다리는 중 문구를 그대로 표시한다", async () => {
    useDashboardStore.getState().setActiveSessionSummary({ status: "completed" } as any);
    const container = await mountChat();

    expect(container.textContent).toContain("대화를 기다리는 중");
    expect(container.textContent).not.toContain("오류로 끝나");
  });

  it("채워진 화면의 mount-time startReached는 요청 없이 실제 위스크롤을 기다린다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    expect(virtuosoMock.notifyViewportGeometry).toHaveBeenCalled();
    const scroller = virtuosoScroller(container);
    defineMetrics(scroller, { scrollHeight: 800 });
    const nativeScrollTo = vi.fn();
    scroller.scrollTo = nativeScrollTo;

    virtuosoMock.notifyViewportGeometry.mockClear();
    virtuosoMock.scrollToIndex.mockClear();
    fireVirtuoso("itemsRendered");
    fireVirtuoso("totalListHeightChanged");
    expect(virtuosoMock.notifyViewportGeometry).toHaveBeenCalledTimes(2);
    expect(nativeScrollTo).toHaveBeenCalledWith({ top: 800, behavior: "auto" });
    expect(virtuosoMock.scrollToIndex).not.toHaveBeenCalled();

    reportAtBottom(true);
    fireVirtuoso("startReached");
    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();

    scroller.dispatchEvent(new Event("scroll"));
    fireVirtuoso("startReached");
    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();

    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    expect(virtuosoMock.requestOlder).toHaveBeenCalledWith("automatic");
    nativeScrollTo.mockClear();
    fireVirtuoso("totalListHeightChanged");
    expect(nativeScrollTo).not.toHaveBeenCalled();
  });

  it("스크롤바의 실제 위쪽 이동만 탐색 의도로 인정한다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    await settleAtBottom();
    virtuosoMock.requestOlder.mockClear();
    const scroller = virtuosoScroller(container);
    defineMetrics(scroller, { scrollTop: 900 });

    scroller.dispatchEvent(new Event("scroll"));
    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();

    scroller.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll"));
    expect(virtuosoMock.requestOlder).toHaveBeenCalledWith("automatic");
  });

  it("같은 세션에서 scroller가 unmount되면 남아 있던 위쪽 탐색 의도를 버린다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    virtuosoMock.requestOlder.mockClear();
    const scroller = virtuosoScroller(container);
    defineMetrics(scroller, { scrollTop: 900 });

    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();

    const setScrollerRef = virtuosoMock.props?.scrollerRef as
      | ((ref: HTMLDivElement | null) => void)
      | undefined;
    setScrollerRef?.(null);
    fireVirtuoso("startReached");

    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();
  });

  it("Follow를 다시 켜면 남아 있던 위쪽 탐색 의도를 버린다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    virtuosoMock.requestOlder.mockClear();
    const scroller = virtuosoScroller(container);
    defineMetrics(scroller, { scrollTop: 900 });

    flushSync(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    });
    expect(virtuosoMock.props?.followOutput).toBe(false);
    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();
    const followButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="자동 스크롤"]',
    );
    await commit(() => {
      followButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    scroller.scrollTop = 0;
    fireVirtuoso("startReached");
    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();
    expect(virtuosoMock.props?.followOutput).toBeTypeOf("function");
    expect(
      (virtuosoMock.props?.followOutput as (() => "auto" | false) | undefined)?.(),
    ).toBe("auto");
  });

  it("자식 control의 키와 pointer 입력을 history 탐색으로 오인하지 않는다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    virtuosoMock.requestOlder.mockClear();
    const scroller = virtuosoScroller(container);
    defineMetrics(scroller, { scrollTop: 900 });
    const button = document.createElement("button");
    scroller.appendChild(button);

    button.dispatchEvent(new KeyboardEvent("keydown", {
      bubbles: true,
      key: "Home",
    }));
    button.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll"));

    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();
    expect(
      (virtuosoMock.props?.followOutput as (() => "auto" | false) | undefined)?.(),
    ).toBe("auto");
  });

  it("위쪽 입력을 소비할 수 있는 중첩 scroller를 outer history 탐색으로 오인하지 않는다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    virtuosoMock.requestOlder.mockClear();
    const scroller = virtuosoScroller(container);
    const nestedScroller = document.createElement("div");
    nestedScroller.style.overflowY = "auto";
    defineMetrics(nestedScroller, { scrollHeight: 200, clientHeight: 100, scrollTop: 50 });
    const nestedContent = document.createElement("div");
    nestedScroller.appendChild(nestedContent);
    scroller.appendChild(nestedScroller);

    nestedContent.dispatchEvent(new WheelEvent("wheel", {
      bubbles: true,
      deltaY: -40,
    }));
    touchDrag(nestedContent, { bubbles: true });

    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();
    expect(
      (virtuosoMock.props?.followOutput as (() => "auto" | false) | undefined)?.(),
    ).toBe("auto");

    nestedScroller.scrollTop = 0;
    nestedContent.dispatchEvent(new WheelEvent("wheel", {
      bubbles: true,
      deltaY: -40,
    }));
    expect(virtuosoMock.requestOlder).toHaveBeenCalledWith("automatic");
  });

  it.each(["ArrowUp", "PageUp", "Home"])(
    "%s 키의 위쪽 탐색 의도로 이전 대화를 요청한다",
    async (key) => {
      const container = await mountChat([makeUserMessage(1000)]);
      virtuosoMock.requestOlder.mockClear();
      const scroller = virtuosoScroller(container);

      scroller.dispatchEvent(new KeyboardEvent("keydown", { key }));

      expect(virtuosoMock.requestOlder).toHaveBeenCalledWith("automatic");
    },
  );

  it("아래로 끄는 touch 탐색 의도로 이전 대화를 요청한다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    virtuosoMock.requestOlder.mockClear();
    const scroller = virtuosoScroller(container);
    touchDrag(scroller);

    expect(virtuosoMock.requestOlder).toHaveBeenCalledWith("automatic");
  });

  it("검색 focus 이동은 follow와 bottom 보정을 끄고 과거 행에 머문다", async () => {
    const container = await mountChat([
      makeUserMessage(1000),
      makeAssistantMessage(1001),
      makeUserMessage(1002),
    ]);
    await settleAtBottom();
    virtuosoMock.scrollToIndex.mockClear();
    const scroller = virtuosoScroller(container);
    defineMetrics(scroller, { scrollHeight: 800, clientHeight: 400, scrollTop: 400 });
    const nativeScrollTo = vi.fn();
    scroller.scrollTo = nativeScrollTo;
    const targetDataIndex = findDataIndexByKey("user-msg-1000");
    await focusEvent(1000);

    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledTimes(1);
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledWith({
      index: targetDataIndex,
      align: "center",
    });
    expect(virtuosoMock.props?.followOutput).toBe(false);

    reportAtBottom(false);
    fireVirtuoso("itemsRendered");
    fireVirtuoso("totalListHeightChanged");

    // The explicit request scrolls once; itemsRendered resolves its stable row key.
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledTimes(1);
    expect(nativeScrollTo).not.toHaveBeenCalled();
  });

  it("이전 검색 이벤트의 highlight timeout은 새 검색 focus를 지우지 않는다", async () => {
    useDashboardStore.getState().processHistoryEvents([makeUserMessage(42)]);
    // 고리 timer는 이제 render 직후 effect에서 걸리므로 fake timer를 render 전에 켠다.
    // shouldAdvanceTime은 flushPassiveEffects의 setTimeout(0)이 실제 시간으로 풀리게 한다.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      useDashboardStore.getState().setFocusEventId(42, "sess-long");
      const container = await mountChat();
      const previousTarget = chatRowTarget(container, "user-msg-42");
      flushSync(() => fireVirtuoso("itemsRendered"));
      expect(previousTarget.classList.contains("chat-focus-ring")).toBe(true);

      flushSync(() => useDashboardStore.getState().setFocusEventId(7, "sess-long"));
      await vi.advanceTimersByTimeAsync(2_000);

      expect(useDashboardStore.getState().focusEventId).toBe(7);
      expect(useDashboardStore.getState().focusEventSessionId).toBe("sess-long");
      expect(previousTarget.classList.contains("chat-focus-ring")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("검색 대상 행이 DOM에 있어도 보이는 영역 밖이면 다시 스크롤하고 보일 때 고리를 붙인다", async () => {
    const container = await mountChat([makeUserMessage(42)]);
    const target = chatRowTarget(container, "user-msg-42");
    target.getBoundingClientRect = () => domRect(450, 490);
    const frames = queueAnimationFrames();
    virtuosoMock.scrollToIndex.mockClear();

    await focusEvent(42, "sess-long");

    expect(target.classList.contains("chat-focus-ring")).toBe(false);
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledTimes(1);
    frames.run();
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledTimes(2);
    expect(virtuosoMock.scrollToIndex).toHaveBeenLastCalledWith({
      index: findDataIndexByKey("user-msg-42"), align: "center",
    });

    target.getBoundingClientRect = () => domRect(100, 140);
    flushSync(() => fireVirtuoso("itemsRendered"));
    expect(target.classList.contains("chat-focus-ring")).toBe(true);

    // 나중에 행 높이가 보정되어 대상이 다시 밀린 경우에도 위치를 되찾는다.
    target.getBoundingClientRect = () => domRect(450, 490);
    flushSync(() => fireVirtuoso("totalListHeightChanged"));
    frames.run();
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledTimes(3);
    expect(target.classList.contains("chat-focus-ring")).toBe(true);
  });

  it("고리를 붙인 뒤 목록 높이가 바뀌면 대상 행을 다시 맞춘다", async () => {
    const container = await mountChat([makeUserMessage(42)]);
    const scroller = virtuosoScroller(container);
    const target = chatRowTarget(container, "user-msg-42");
    scroller.getBoundingClientRect = () => domRect(100, 300);
    target.getBoundingClientRect = () => domRect(450, 490);
    const frames = queueAnimationFrames();
    // 렌더마다 바뀌는 최신 콜백을 부른다.
    virtuosoMock.scrollToIndex.mockClear();

    // 행이 DOM에 있는데 추정 높이로 빗나간 스크롤은 행 찾기 3회 상한에 들지 않고 초점을 지우지 않는다.
    await focusEvent(42, "sess-long");
    for (let round = 0; round < 4; round += 1) {
      frames.run();
      flushSync(() => fireVirtuoso("itemsRendered"));
    }
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledTimes(5);
    expect(useDashboardStore.getState().focusEventId).toBe(42);
    target.getBoundingClientRect = () => domRect(150, 190);
    flushSync(() => fireVirtuoso("itemsRendered"));
    expect(target.classList.contains("chat-focus-ring")).toBe(true);
    frames.run();
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledTimes(5);

    // 고리를 붙인 뒤 추정 높이 보정으로 목록이 자라 행이 밀리면 다음 프레임에 다시 맞춘다.
    target.getBoundingClientRect = () => domRect(450, 490);
    flushSync(() => fireVirtuoso("totalListHeightChanged"));
    frames.run();
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledTimes(6);
    expect(virtuosoMock.scrollToIndex).toHaveBeenLastCalledWith({
      index: findDataIndexByKey("user-msg-42"), align: "center",
    });
    expect(useDashboardStore.getState().focusEventId).toBeNull();
    expect(useDashboardStore.getState().highlightedEventId).toBe(42);

    // 사용자가 직접 스크롤하면 맞추기를 멈추고 고리는 남는다.
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 40 }));
    await flushPassiveEffects();
    expect(useDashboardStore.getState().focusEventId).toBeNull();
    flushSync(() => fireVirtuoso("totalListHeightChanged"));
    frames.run();
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledTimes(6);
    expect(target.classList.contains("chat-focus-ring")).toBe(true);
  });

  it("렌더 뒤 늦게 온 포커스 요청에도 고리가 붙는다", async () => {
    const container = await mountChat([makeUserMessage(42)]);
    const target = chatRowTarget(container, "user-msg-42");
    expect(target.classList.contains("chat-focus-ring")).toBe(false);

    // 행이 이미 렌더된 뒤에는 itemsRendered 콜백이 다시 오지 않는다.
    await focusEvent(42, "sess-long");

    expect(target.classList.contains("chat-focus-ring")).toBe(true);
  });

  it("Virtuoso가 행 DOM을 다시 만들어도 살아 있는 행에 고리가 다시 붙는다", async () => {
    const container = await mountChat([makeUserMessage(42)]);
    const rowSelector = '[data-chat-item-key="user-msg-42"]';
    const target = chatRowTarget(container, "user-msg-42");

    await focusEvent(42, "sess-long");
    expect(target.classList.contains("chat-focus-ring")).toBe(true);

    // Virtuoso가 같은 항목의 행 DOM을 새로 만든 상황.
    const row = container.querySelector<HTMLElement>(rowSelector);
    if (!row) throw new Error("검색 대상 chat row가 없습니다.");
    const replacement = row.cloneNode(true) as HTMLElement;
    replacement.querySelector<HTMLElement>("[data-tree-node-id]")?.classList.remove("chat-focus-ring");
    row.replaceWith(replacement);

    flushSync(() => fireVirtuoso("itemsRendered"));

    const live = container.querySelector<HTMLElement>(`${rowSelector} [data-tree-node-id]`);
    expect(live?.classList.contains("chat-focus-ring")).toBe(true);
  });

  it("같은 이벤트 재선택은 이전 highlight timer가 focus와 ring을 지우지 않는다", async () => {
    useDashboardStore.getState().processHistoryEvents([
      makeUserMessage(7),
      makeUserMessage(42),
    ]);
    useDashboardStore.getState().setFocusEventId(7, "sess-long");
    const container = await mountChat();
    const eventSeven = chatRowTarget(container, "user-msg-7");
    const eventFortyTwo = chatRowTarget(container, "user-msg-42");

    vi.useFakeTimers();
    try {
      const renderItems = () => flushSync(() => fireVirtuoso("itemsRendered"));
      renderItems();
      expect(eventSeven.classList.contains("chat-focus-ring")).toBe(true);
      expect(useDashboardStore.getState().highlightedEventId).toBe(7);

      await vi.advanceTimersByTimeAsync(500);
      flushSync(() => useDashboardStore.getState().setFocusEventId(42, "sess-long"));
      renderItems();
      expect(eventFortyTwo.classList.contains("chat-focus-ring")).toBe(true);
      expect(eventSeven.classList.contains("chat-focus-ring")).toBe(false);

      await vi.advanceTimersByTimeAsync(500);
      flushSync(() => useDashboardStore.getState().setFocusEventId(7, "sess-long"));
      renderItems();
      expect(eventSeven.classList.contains("chat-focus-ring")).toBe(true);
      expect(eventFortyTwo.classList.contains("chat-focus-ring")).toBe(false);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(useDashboardStore.getState().focusEventId).toBeNull();
      expect(useDashboardStore.getState().highlightedEventId).toBe(7);
      expect(eventSeven.classList.contains("chat-focus-ring")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("검색 focus는 현재 기록에 없으면 과거 페이지 대신 around를 한 번 요청한다", async () => {
    virtuosoMock.canLoadOlder = true;
    await mountChat([
      makeUserMessage(1000),
      makeAssistantMessage(1001),
    ]);
    virtuosoMock.scrollToIndex.mockClear();
    const requestId = useDashboardStore.getState().focusEventRequestId + 1;

    await focusEvent(42);
    expect(virtuosoMock.requestAnchor).toHaveBeenCalledTimes(1);
    expect(virtuosoMock.requestAnchor).toHaveBeenCalledWith(42, requestId);
    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();
    expect(virtuosoMock.scrollToIndex).not.toHaveBeenCalled();

    await commitHistory([makeAssistantMessage(41), makeUserMessage(42), makeAssistantMessage(43)]);

    const targetIndex = findDataIndexByKey("user-msg-42");
    expect(targetIndex).toBeGreaterThanOrEqual(0);
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledWith({
      index: targetIndex,
      align: "center",
    });
    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();
  });

  it("앵커 시도가 실패하면 원문 카드로 자리를 알린다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    virtuosoMock.anchorAttempt = {
      sessionId: "sess-long",
      requestId: useDashboardStore.getState().focusEventRequestId + 1,
      eventId: 42,
      status: "failed",
    };

    await focusEvent(42);

    expect(container.querySelector('[data-slot="chat-search-original"]')?.textContent)
      .toContain("대화에서 자리를 찾지 못했어요");
    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();
  });

  it("앵커 모드의 아래 끝은 after로 받고 자동 따라가기와 새 메시지 배너를 켜지 않는다", async () => {
    const container = await mountChat([
      makeUserMessage(1000),
      makeAssistantMessage(1001),
    ]);
    await commit(() => {
      useDashboardStore.getState().setChatAnchorMode({ sessionId: "sess-long", eventId: 1000 });
    });
    virtuosoMock.canLoadNewer = true;
    virtuosoMock.returnToLatest.mockImplementation(() => {
      useDashboardStore.getState().setChatAnchorMode(null);
    });

    const firstItemIndex = virtuosoMock.props?.firstItemIndex;
    fireVirtuoso("endReached");
    expect(virtuosoMock.requestNewer).toHaveBeenCalledWith("automatic");
    expect(virtuosoMock.props?.firstItemIndex).toBe(firstItemIndex);

    await settleAtBottom();
    expect(virtuosoMock.props?.followOutput).toBe(false);

    await addLiveUserMessage(2000);
    const latestButton = container.querySelector<HTMLElement>('[data-slot="chat-jump-latest"]');
    expect(latestButton?.textContent).toContain("최신으로");
    expect(container.textContent).not.toContain("새 메시지");
    expect(virtuosoMock.requestNewer).toHaveBeenCalledWith("automatic");

    await commit(() => latestButton?.click());
    expect(virtuosoMock.returnToLatest).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-slot="chat-jump-latest"]')).toBeNull();
  });

  it("앵커 모드에서 보내기를 시작하면 먼저 최신으로 돌아간다", async () => {
    const container = await mountChat([makeUserMessage(1000)]);
    await commit(() => {
      useDashboardStore.getState().setChatAnchorMode({ sessionId: "sess-long", eventId: 1000 });
    });
    virtuosoMock.returnToLatest.mockImplementation(() => {
      useDashboardStore.getState().setChatAnchorMode(null);
    });

    await commit(() => {
      useDashboardStore.getState().setPendingChatSend("sess-long", {
        id: "pending-anchor-send",
        status: "sending",
        text: "앵커에서 보낸 메시지",
        messageText: "앵커에서 보낸 메시지",
        attachmentPaths: [],
        attachments: [],
        mode: "intervention",
      });
    });

    expect(virtuosoMock.returnToLatest).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-slot="chat-jump-latest"]')).toBeNull();
  });

  it("검색 focus 이동은 아직 소비되지 않은 history 탐색 의도를 취소한다", async () => {
    const container = await mountChat([
      makeUserMessage(1000),
      makeAssistantMessage(1001),
      makeUserMessage(1002),
    ]);
    virtuosoMock.requestOlder.mockClear();
    const scroller = virtuosoScroller(container);
    defineMetrics(scroller, { scrollTop: 900 });

    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();
    await focusEvent(1000);

    scroller.scrollTop = 0;
    fireVirtuoso("startReached");
    expect(virtuosoMock.requestOlder).not.toHaveBeenCalled();
  });

  it("같은 검색 focus 요청은 새 트리 이벤트가 와도 한 번만 스크롤한다", async () => {
    await mountChat([
      makeUserMessage(1000),
      makeAssistantMessage(1001),
    ]);
    virtuosoMock.scrollToIndex.mockClear();

    await focusEvent(1000, "sess-long");
    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledTimes(1);

    await addLiveEvent(makeAssistantMessage(1002).event, 1002);

    expect(virtuosoMock.scrollToIndex).toHaveBeenCalledTimes(1);
  });

  it("DOM 행을 찾지 못한 포커스 요청은 재시도가 끝나면 해제한다", async () => {
    // 목록이 다른 행은 그렸는데 대상 행만 없는 경우다. 행을 하나도 그리지 않은 목록은 렌더를 기다린다.
    const container = await mountChat([makeUserMessage(7), makeUserMessage(42)]);

    const targetRow = container.querySelector<HTMLElement>(
      '[data-chat-item-key="user-msg-42"]',
    );
    expect(targetRow).not.toBeNull();
    targetRow?.remove();

    const frames = queueAnimationFrames();
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const flushFrames = () => {
      while (frames.pending.length > 0) frames.run();
    };

    // 행이 없는 상태에서 포커스 요청이 도착한다(렌더 콜백과 effect 모두 찾지 못한다).
    await focusEvent(42, "sess-long");

    for (let attempt = 0; attempt < 4; attempt += 1) {
      flushSync(() => fireVirtuoso("itemsRendered"));
      flushFrames();
    }

    expect(useDashboardStore.getState().focusEventId).toBeNull();
  });

  it("도구 그룹의 두 번째 메시지도 Virtuoso 행 key로 찾아 하이라이트한다", async () => {
    useDashboardStore.getState().processHistoryEvents([
      makeToolStart(10),
      makeToolStart(11),
    ]);
    useDashboardStore.getState().setFocusEventId(11, "sess-long");
    const container = await mountChat();

    const targetRow = container.querySelector<HTMLElement>(
      '[data-chat-item-key="tg-tool-11"]',
    );
    const targetMessage = targetRow?.querySelector<HTMLElement>('[data-chat-tool-item="tool-11"]');
    if (!targetMessage) throw new Error("도구 그룹 chat row가 없습니다.");

    flushSync(() => fireVirtuoso("itemsRendered"));

    expect(targetMessage.classList.contains("chat-focus-ring")).toBe(true);
  });

  it("report 타임라인은 도구 사이에서 갱신되고 대화 뒤에는 새 행으로 시작한다", async () => {
    const container = await mountChat([
      makeReport(1, "첫 상태"),
      makeToolStart(2),
      makeReport(3, "도구 뒤 상태"),
      makeUserMessage(4),
      makeReport(5, "대화 뒤 상태"),
    ]);

    const reportMessages = reportTimelineMessages();
    expect(reportMessages).toHaveLength(2);
    // 앞선 대화 구간의 같은 카드 줄도 최신 카드 상태를 함께 비춘다.
    expect(reportMessages.map((message: any) => message.reportTimeline.title)).toEqual([
      "대화 뒤 상태",
      "대화 뒤 상태",
    ]);
    const renderedRows = container.querySelectorAll('[data-testid="report-timeline-row-rendered"]');
    expect(Array.from(renderedRows, (row) => row.textContent)).toEqual([
      "대화 뒤 상태",
      "대화 뒤 상태",
    ]);
  });

  it("숨은 턴은 PAS 타임라인 줄 사이에 항목이나 간격을 만들지 않는다", async () => {
    const report = (lineKey: string, status: string, title: string, eventId: number) => makeReport(eventId, title, {
      line_key: lineKey,
      status,
      detail: "",
      card_id: `card-${lineKey}`,
      card_number: Number(lineKey),
    });
    const hidden = (type: string, eventId: number, data: Record<string, unknown> = {}) =>
      entry(eventId, { type, ...data });
    const assistant = (eventId: number, content: string) =>
      entry(eventId, { type: "assistant_message", content });
    const container = await mountChat([
      assistant(1, "앞 문단"),
      report("930", "review", "#930 검수", 2),
      hidden("user_message", 3, {
        text: "위임 보고",
        caller_info: { source: "agent", agent_node: "node-m", agent_id: "agent-1" },
      }),
      report("926", "done", "#926 완료", 4),
      hidden("session_notification", 5, {
        delivery_intent: "completion_notification", disposition: "queued", text: "완료 알림",
      }),
      report("932", "review", "#932 검수", 6),
      report("930", "done", "#930 완료", 7),
      assistant(8, "[SILENT]"),
      report("932", "done", "#932 완료", 9),
      report("918", "review", "#918 검수", 10),
      makeComplete(11),
      hidden("session_ended", 12, { status: "completed", termination_reason: "completed_ok" }),
      report("932", "review", "#932 최신 검수", 13),
      report("932", "done", "#932 최신 완료", 14),
      hidden("turn_summary", 15, {
        content: "완료한 작업 요약", final_response_event_id: 8, parent_event_id: 8,
      }),
      assistant(16, "뒤 문단"),
    ], { presentation: "manuscript" });

    const timelineItems = virtuosoData();
    const reportIndexes = timelineItems.flatMap((item, index) => (
      item.type === "single" && item.msg.treeNodeType === "report_timeline" ? [index] : []
    ));
    expect(reportIndexes).toHaveLength(4);
    expect(reportIndexes.slice(1).map((right, index) => timelineItems
      .slice(reportIndexes[index] + 1, right))).toEqual(
      Array.from({ length: reportIndexes.length - 1 }, () => []),
    );
    expect(reportIndexes.map((index) => timelineItems[index].msg.reportTimeline.title)).toEqual([
      "#930 완료",
      "#926 완료",
      "#932 최신 완료",
      "#918 검수",
    ]);

    const rowClasses = Array.from(
      container.querySelectorAll<HTMLElement>("[data-testid='report-timeline-row-rendered']"),
      (row) => row.closest<HTMLElement>("[data-chat-item-key]")?.className,
    );
    expect(rowClasses).toEqual(["pt-2", "contents", "contents", "pb-2"]);
  });

  it("thinking은 같은 line_key 보고를 끊지 않고 assistant 글은 끊는다", async () => {
    await mountChat([
      makeReport(1, "첫 상태"),
      makeThinking(2),
      makeReport(3, "thinking 뒤 최신"),
      makeAssistantMessage(4),
      makeReport(5, "assistant 글 뒤 새 행"),
    ]);

    const reportMessages = reportTimelineMessages();
    expect(reportMessages).toHaveLength(2);
    expect(reportMessages.map((message: any) => message.reportTimeline.title)).toEqual([
      "assistant 글 뒤 새 행",
      "assistant 글 뒤 새 행",
    ]);
  });
});
