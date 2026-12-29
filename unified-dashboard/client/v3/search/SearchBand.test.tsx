/**
 * @vitest-environment happy-dom
 */

import { act, createElement, useState } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import {
  DEFAULT_SEARCH_FILTERS,
  createSearchResultContext,
  type SearchFilters,
  type SessionSearchResult,
  type SessionSearchRow,
} from "@soulstream/search-contract";

const tracker = vi.hoisted(() => vi.fn());
const marker = vi.hoisted(() => vi.fn());
const searchHarness = vi.hoisted(() => ({
  error: null as string | null,
  pending: false,
  query: "",
  search: vi.fn(),
  clear: vi.fn(),
  invalidate: vi.fn(),
  supplementSessions: vi.fn(async () => []),
}));

vi.mock("@seosoyoung/soul-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@seosoyoung/soul-ui")>();
  return {
    ...actual,
    useUiEventTracker: () => tracker,
    useUiEventEntryMarker: () => marker,
  };
});

vi.mock("../../hooks/useSessionSearch", () => ({
  useSessionSearch: () => ({
    searchedFor: searchHarness.query ? { ...useSearchSessionStore.getState(), query: searchHarness.query } : useSearchSessionStore.getState(),
    results: [],
    navigationResults: [],
    sessionResults: [],
    rows: [],
    searchStatus: null,
    loading: false,
    expansionPending: searchHarness.pending,
    expansionFailed: false,
    error: searchHarness.error,
    search: searchHarness.search,
    clear: searchHarness.clear,
    invalidate: searchHarness.invalidate,
    supplementSessions: searchHarness.supplementSessions,
    currentSearchFlowId: () => "search-flow-band",
  }),
}));

import { V3SearchModal } from "../V3SearchModal";
import { useSearchSessionStore } from "../../lib/search-session-store";
import { SearchBand, SearchBandProvider, type SearchBandActions } from "./SearchBand";
import { useSearchExplorationLifecycle } from "./use-search-exploration-lifecycle";
import {
  click,
  createDomView,
  enableReactAct,
  jsonResponse,
  settle,
} from "../../tests/dom_test_helpers";

enableReactAct();

function sessionResult(overrides: Partial<SessionSearchResult> & Pick<SessionSearchResult, "session_id">): SessionSearchResult {
  return {
    card_id: null,
    card_number: null,
    card_title: null,
    card_status: null,
    folder_id: null,
    node_id: null,
    status: null,
    created_at: null,
    backend: null,
    agent_name: null,
    review_required: false,
    title: "",
    excerpt: "",
    updated_at: null,
    folder_name: null,
    parent_session_id: null,
    best_match: { event_id: null, match_source: "session_title", excerpt: "", event_type: null },
    evidence: [],
    session_url: "",
    ...overrides,
  };
}

function row(
  sessionId: string,
  options: {
    title?: string;
    matches?: Array<{ event_id: number | null; event_type: string | null; excerpt: string }>;
  } = {},
): SessionSearchRow {
  return {
    session_id: sessionId,
    session: sessionResult({ session_id: sessionId, title: options.title ?? "" }),
    matches: (options.matches ?? []).map((match) => ({ source: "message", ...match })),
  };
}

function loadStore(state: {
  query?: string;
  rows?: SessionSearchRow[];
  recentSessionIds?: string[];
}) {
  useSearchSessionStore.setState({
    scope: "all",
    filters: { ...DEFAULT_SEARCH_FILTERS, eventCategories: [...DEFAULT_SEARCH_FILTERS.eventCategories] } as SearchFilters,
    query: state.query ?? "",
    recentQueries: [],
    recentSessionIds: state.recentSessionIds ?? [],
    context: createSearchResultContext(state.rows ?? []),
    exploration: null,
  });
}

function defaultRequest() {
  return vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes("search-index-retention")) {
      return jsonResponse({ value: { toolIndexRetentionDays: 7 } });
    }
    return jsonResponse({});
  });
}

function ActiveSessionLifecycle() {
  const activeSessionKey = useDashboardStore((state) => state.activeSessionKey);
  useSearchExplorationLifecycle(activeSessionKey);
  return null;
}

function renderBand(options: { onOpenSession: ReturnType<typeof vi.fn> }) {
  const view = createDomView();
  function Harness() {
    const [open, setOpen] = useState(true);
    const actions: SearchBandActions = {
      openSessionById: options.onOpenSession as unknown as SearchBandActions["openSessionById"],
      openSearchList: () => setOpen(true),
      trackUiEvent: tracker,
      markEntry: marker,
    };
    return createElement(
      SearchBandProvider,
      { value: actions },
      createElement(ActiveSessionLifecycle),
      createElement(SearchBand),
      createElement(V3SearchModal, {
        open,
        onOpenChange: setOpen,
        sessions: [],
        onOpenSession: options.onOpenSession as never,
        request: defaultRequest(),
      }),
    );
  }
  flushSync(() => view.root.render(createElement(Harness)));
  return view;
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]');
}

function rowOpenElement(index: number): HTMLElement {
  const element = dialog()?.querySelector<HTMLElement>(`[data-search-row-index="${index}"] .v3-run-open`);
  if (!element) throw new Error(`행 ${index}의 열기 요소가 없습니다.`);
  return element;
}

async function confirmRow(index: number): Promise<void> {
  await act(async () => {
    rowOpenElement(index).dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  });
  await settle();
}

function band(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-slot="search-band"]');
}

function requireBand(): HTMLElement {
  const element = band();
  if (!element) throw new Error("검색 결과 띠가 없습니다.");
  return element;
}

function bandPosition(): string {
  return requireBand().querySelector("[data-search-band-position]")?.textContent ?? "";
}

function pressWindow(key: string, options: KeyboardEventInit = {}): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
  });
}

describe("search result band", () => {
  let view: ReturnType<typeof renderBand> | null = null;

  beforeEach(() => {
    vi.stubGlobal("CSS", { supports: () => false });
    useDashboardStore.getState().reset();
    loadStore({});
    tracker.mockReset();
    marker.mockReset();
    searchHarness.error = null;
    searchHarness.pending = false;
    searchHarness.query = "";
    searchHarness.search.mockReset();
    searchHarness.clear.mockReset();
    searchHarness.supplementSessions.mockReset();
    searchHarness.supplementSessions.mockResolvedValue([]);
  });

  afterEach(() => {
    if (view) flushSync(() => view?.root.unmount());
    view?.container.remove();
    document.body.innerHTML = "";
    view = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows the band at the third result and moves to the fourth session with the next button", async () => {
    const rows = [
      row("session-a", { title: "첫 세션", matches: [{ event_id: 10, event_type: "user_message", excerpt: "재시도 첫" }] }),
      row("session-b", { title: "둘째 세션", matches: [{ event_id: 20, event_type: "user_message", excerpt: "재시도 둘째" }] }),
      row("session-c", { title: "셋째 세션", matches: [{ event_id: 30, event_type: "user_message", excerpt: "재시도 셋째" }] }),
      row("session-d", { title: "넷째 세션", matches: [{ event_id: 40, event_type: "assistant_message", excerpt: "재시도 넷째" }] }),
    ];
    loadStore({ query: "재시도", rows });
    const onOpenSession = vi.fn(async () => true);
    view = renderBand({ onOpenSession });

    await confirmRow(2);
    expect(onOpenSession).toHaveBeenLastCalledWith("session-c", 30, undefined, "event");
    expect(requireBand().textContent).toContain("재시도");
    expect(bandPosition()).toBe("세션 3/4");

    await click(requireBand().querySelector<HTMLElement>("[data-search-band-next]")!);
    await settle();
    expect(onOpenSession).toHaveBeenLastCalledWith("session-d", 40, undefined, "event");
    expect(bandPosition()).toBe("세션 4/4");

    onOpenSession.mockImplementationOnce(async () => false);
    await click(requireBand().querySelector<HTMLElement>("[data-search-band-prev]")!);
    await settle();
    expect(onOpenSession).toHaveBeenLastCalledWith("session-c", 30, undefined, "event");
    expect(bandPosition()).toBe("세션 4/4");
  });

  it("moves between the matches of one session from the evidence popover and F3", async () => {
    const rows = [row("session-a", {
      title: "일치 둘",
      matches: [
        { event_id: 1, event_type: "user_message", excerpt: "첫 번째 일치" },
        { event_id: 2, event_type: "assistant_message", excerpt: "두 번째 일치" },
      ],
    })];
    loadStore({ query: "일치", rows });
    const onOpenSession = vi.fn(async () => true);
    view = renderBand({ onOpenSession });

    await confirmRow(0);
    expect(onOpenSession).toHaveBeenLastCalledWith("session-a", 1, undefined, "event");
    const evidence = requireBand().querySelector<HTMLElement>("[data-search-band-evidence]")!;
    expect(evidence.textContent).toContain("근거 1/2");

    await click(evidence);
    const items = document.querySelectorAll<HTMLElement>("[data-search-band-evidence-item]");
    expect(items).toHaveLength(2);
    expect(items[1].textContent).toContain("두 번째 일치");

    await click(items[1]);
    await settle();
    expect(onOpenSession).toHaveBeenLastCalledWith("session-a", 2, undefined, "event");
    expect(requireBand().querySelector("[data-search-band-evidence]")?.textContent).toContain("근거 2/2");

    pressWindow("F3");
    await settle();
    expect(onOpenSession).toHaveBeenLastCalledWith("session-a", 1, undefined, "event");
    expect(requireBand().querySelector("[data-search-band-evidence]")?.textContent).toContain("근거 1/2");
  });

  it("returns to the explored session query from List after a different team search", async () => {
    loadStore({ query: "일치", rows: [row("session-a", {
      title: "첫 세션",
      matches: [{ event_id: 1, event_type: "user_message", excerpt: "일치" }],
    })] });
    view = renderBand({ onOpenSession: vi.fn(async () => true) });
    await confirmRow(0);
    act(() => useSearchSessionStore.setState({ team: true, query: "다른 검색" }));
    await click(requireBand().querySelector<HTMLElement>("[data-search-band-list]")!);
    await settle();
    expect(document.querySelector<HTMLInputElement>(".search-desk-input input")?.value).toBe("일치");
    expect(document.querySelector(".search-desk-row")?.textContent).toContain("첫 세션");
  });

  it("hides the evidence button when the session has one match", async () => {
    loadStore({
      query: "하나",
      rows: [row("session-a", {
        title: "일치 하나",
        matches: [{ event_id: 5, event_type: "user_message", excerpt: "유일한 일치" }],
      })],
    });
    view = renderBand({ onOpenSession: vi.fn(async () => true) });

    await confirmRow(0);
    expect(requireBand().querySelector("[data-search-band-evidence]")).toBeNull();
  });

  it("closes the band and the highlight with X and ends when another session opens", async () => {
    const rows = [
      row("session-a", { title: "첫 세션", matches: [{ event_id: 1, event_type: "user_message", excerpt: "일치" }] }),
      row("session-b", { title: "둘째 세션", matches: [{ event_id: 2, event_type: "user_message", excerpt: "일치" }] }),
    ];
    loadStore({ query: "일치", rows });
    view = renderBand({ onOpenSession: vi.fn(async () => true) });

    await confirmRow(0);
    expect(band()).not.toBeNull();
    const before = useDashboardStore.getState().focusClearRequestId;
    await click(requireBand().querySelector<HTMLElement>("[data-search-band-close]")!);
    expect(band()).toBeNull();
    expect(useSearchSessionStore.getState().exploration).toBeNull();
    expect(useDashboardStore.getState().focusClearRequestId).toBe(before + 1);

    useSearchSessionStore.getState().setExploration("일치", "all", createSearchResultContext(rows));
    function Probe({ activeKey }: { activeKey: string | null }) {
      useSearchExplorationLifecycle(activeKey);
      return createElement("div", { "data-testid": "lifecycle-probe" });
    }
    view.renderSync(createElement(Probe, { activeKey: "session-a" }));
    await settle();
    expect(useSearchSessionStore.getState().exploration).not.toBeNull();

    view.renderSync(createElement(Probe, { activeKey: null }));
    await settle();
    expect(useSearchSessionStore.getState().exploration).not.toBeNull();

    view.renderSync(createElement(Probe, { activeKey: "session-b" }));
    await settle();
    expect(useSearchSessionStore.getState().exploration).toBeNull();
  });

  it("keeps the band while the next session opens and follows the visible session when it fails late", async () => {
    const rows = [
      row("session-a", { title: "첫 세션", matches: [{ event_id: 10, event_type: "user_message", excerpt: "다시 찾기" }] }),
      row("session-b", { title: "둘째 세션", matches: [{ event_id: 20, event_type: "user_message", excerpt: "다시 찾기" }] }),
    ];
    loadStore({ query: "다시", rows });
    let resolveOpen: (value: boolean) => void = () => { throw new Error("열기가 시작되지 않았습니다"); };
    const onOpenSession = vi.fn(async () => true);
    view = renderBand({ onOpenSession });

    await confirmRow(0);
    expect(bandPosition()).toBe("세션 1/2");

    onOpenSession.mockImplementationOnce(() => new Promise<boolean>((resolve) => { resolveOpen = resolve; }));
    await click(requireBand().querySelector<HTMLElement>("[data-search-band-next]")!);
    expect(onOpenSession).toHaveBeenLastCalledWith("session-b", 20, undefined, "event");

    act(() => useDashboardStore.getState().setActiveSession("session-b"));
    await settle();
    expect(useSearchSessionStore.getState().exploration).not.toBeNull();
    expect(band()).not.toBeNull();
    expect(bandPosition()).toBe("세션 1/2");

    await act(async () => { resolveOpen(true); });
    await settle();
    expect(band()).not.toBeNull();
    expect(bandPosition()).toBe("세션 2/2");

    onOpenSession.mockImplementationOnce(() => new Promise<boolean>((resolve) => { resolveOpen = resolve; }));
    await click(requireBand().querySelector<HTMLElement>("[data-search-band-prev]")!);
    act(() => useDashboardStore.getState().setActiveSession("session-a"));
    await settle();
    expect(band()).not.toBeNull();
    expect(bandPosition()).toBe("세션 2/2");

    await act(async () => { resolveOpen(false); });
    await settle();
    expect(band()).not.toBeNull();
    expect(bandPosition()).toBe("세션 1/2");
  });

  it("재검색으로 다른 세션을 열 때 새 탐색과 초점 요청을 함께 유지한다", async () => {
    loadStore({ query: "새말", rows: [row("session-c"), row("session-d", {
      matches: [{ event_id: 40, event_type: "user_message", excerpt: "새말" }],
    })] });
    useDashboardStore.getState().setActiveSession("session-a");
    useSearchSessionStore.getState().setExploration("옛말", "all", createSearchResultContext([row("session-a")]));
    let finish!: () => void;
    const opening = new Promise<void>((resolve) => { finish = resolve; });
    view = renderBand({ onOpenSession: vi.fn(async (id: string, eventId: number) => {
      useDashboardStore.getState().setActiveSession(id);
      await opening;
      useDashboardStore.getState().setFocusEventId(eventId, id, "event");
      return true;
    }) });

    await confirmRow(1);
    const settledQueries: (string | undefined)[] = [];
    const unsubscribe = useSearchSessionStore.subscribe((state, previous) => {
      if (previous.openingSessionId && !state.openingSessionId) settledQueries.push(state.exploration?.query);
    });
    await act(async () => { finish(); });
    unsubscribe();
    expect(settledQueries).toEqual(["새말"]);
    expect(useDashboardStore.getState().focusEventId).toBe(40);
    expect(bandPosition()).toBe("세션 2/2");
  });
});
