/**
 * @vitest-environment happy-dom
 */

import { act, createElement, useState } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDashboardStore, type SessionSummary } from "@seosoyoung/soul-ui";
import {
  DEFAULT_SEARCH_FILTERS,
  createSearchResultContext,
  selectSearchResult,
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
  supplementSessions: vi.fn<(
    ids: readonly string[],
    known: ReadonlySet<string>,
  ) => Promise<Array<Record<string, unknown>>>>(async () => []),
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
    currentSearchFlowId: () => "search-flow-1",
  }),
}));

import { V3SearchModal } from "../V3SearchModal";
import { useSearchSessionStore } from "../../lib/search-session-store";
import {
  click,
  createDomView,
  enableReactAct,
  jsonResponse,
  settle,
} from "../../tests/dom_test_helpers";

enableReactAct();

function sessionResult(
  overrides: Partial<SessionSearchResult> & Pick<SessionSearchResult, "session_id">,
): SessionSearchResult {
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
    best_match: {
      event_id: null,
      match_source: "session_title",
      excerpt: "",
      event_type: null,
    },
    evidence: [],
    session_url: "",
    ...overrides,
  };
}

function row(
  sessionId: string,
  options: {
    title?: string;
    folderName?: string | null;
    matches?: Array<{
      event_id: number | null;
      event_type: string | null;
      excerpt: string;
      source?: string;
    }>;
    session?: SessionSearchResult | null;
  } = {},
): SessionSearchRow {
  const session = options.session === undefined
    ? sessionResult({
        session_id: sessionId,
        title: options.title ?? "",
        folder_name: options.folderName ?? null,
      })
    : options.session;
  return {
    session_id: sessionId,
    session,
    matches: (options.matches ?? []).map((match) => ({
      source: "message",
      ...match,
    })),
  };
}

function summary(sessionId: string, displayName: string): SessionSummary {
  return { agentSessionId: sessionId, status: "running", eventCount: 1, displayName };
}

function loadStore(state: {
  query?: string;
  scope?: "all" | "sessions" | "messages";
  filters?: SearchFilters;
  rows?: SessionSearchRow[];
  selected?: [number, number];
  recentQueries?: string[];
  recentSessionIds?: string[];
}) {
  const context = createSearchResultContext(state.rows ?? []);
  useSearchSessionStore.setState({
    scope: state.scope ?? "all",
    filters: state.filters ?? {
      ...DEFAULT_SEARCH_FILTERS,
      eventCategories: [...DEFAULT_SEARCH_FILTERS.eventCategories],
    },
    query: state.query ?? "",
    recentQueries: state.recentQueries ?? [],
    recentSessionIds: state.recentSessionIds ?? [],
    context: state.selected
      ? selectSearchResult(context, state.selected[0], state.selected[1])
      : context,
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

interface RenderOptions {
  sessions?: SessionSummary[];
  onOpenSession?: ReturnType<typeof vi.fn>;
  onOpenChange?: (open: boolean) => void;
  request?: typeof fetch;
}

function renderDesk(options: RenderOptions = {}) {
  const view = createDomView();
  const onOpenSession = options.onOpenSession ?? vi.fn(() => true);
  const onOpenChange = options.onOpenChange ?? vi.fn();
  let setOpenFromTest: ((open: boolean) => void) | null = null;

  function Harness() {
    const [open, setOpen] = useState(true);
    setOpenFromTest = setOpen;
    return createElement(V3SearchModal, {
      open,
      onOpenChange: (next: boolean) => {
        onOpenChange(next);
        setOpen(next);
      },
      sessions: options.sessions ?? [],
      onOpenSession,
      request: options.request ?? defaultRequest(),
    });
  }

  flushSync(() => view.root.render(createElement(Harness)));
  return {
    ...view,
    onOpenSession,
    onOpenChange,
    reopen: () => {
      act(() => setOpenFromTest?.(true));
    },
  };
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]');
}

function searchInput(): HTMLInputElement {
  const input = dialog()?.querySelector<HTMLInputElement>(
    'input[aria-label="세션과 대화 검색"]',
  );
  if (!input) throw new Error("검색 입력창이 없습니다.");
  return input;
}

function rowElement(index: number): HTMLElement {
  const element = dialog()?.querySelector<HTMLElement>(`[data-search-row-index="${index}"]`);
  if (!element) throw new Error(`행 ${index}이 없습니다.`);
  return element;
}

function rowOpenElement(index: number): HTMLElement {
  const element = rowElement(index).querySelector<HTMLElement>(".v3-run-open");
  if (!element) throw new Error(`행 ${index}의 열기 요소가 없습니다.`);
  return element;
}

function preview(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    '[aria-label="검색 결과 미리보기"]',
  );
}

function previewTitle(): string {
  return preview()?.querySelector("[data-search-preview-title]")?.textContent ?? "";
}

function buttonByText(label: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
    .find((button) => button.textContent?.trim() === label);
  if (!found) throw new Error(`단추가 없습니다: ${label}`);
  return found;
}

function filterTrigger(): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>('button[aria-label^="검색 필터"]');
  if (!found) throw new Error("필터 단추가 없습니다.");
  return found;
}

async function press(element: Element, key: string): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

describe("search desk window", () => {
  let view: ReturnType<typeof renderDesk> | null = null;

  beforeEach(() => {
    vi.stubGlobal("CSS", { supports: () => false });
    useDashboardStore.getState().reset();
    loadStore({});
    tracker.mockReset();
    searchHarness.error = null;
    searchHarness.pending = false;
    searchHarness.query = "";
    marker.mockReset();
    searchHarness.search.mockReset();
    searchHarness.clear.mockReset();
  });

  afterEach(() => {
    if (view) flushSync(() => view?.root.unmount());
    view?.container.remove();
    document.body.innerHTML = "";
    view = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("moves the preview with arrow keys and a single click without opening the session", async () => {
    const rows = [
      row("session-a", {
        title: "기준과 재시도 기록",
        matches: [{ event_id: 1, event_type: "user_message", excerpt: "기준을 세운다" }],
      }),
      row("session-b", {
        title: "재시도 정책",
        matches: [{ event_id: 2, event_type: "assistant_message", excerpt: "재시도는 세 번" }],
      }),
    ];
    loadStore({ query: "재시도", rows });
    const onOpenSession = vi.fn(() => true);
    view = renderDesk({ onOpenSession, sessions: [summary("session-a", "기준과 재시도 기록"), summary("session-b", "재시도 정책")] });

    expect(previewTitle()).toBe("기준과 재시도 기록");

    await press(searchInput(), "ArrowDown");
    expect(previewTitle()).toBe("재시도 정책");
    expect(rowElement(1).dataset.active).toBe("true");
    expect(rowElement(0).dataset.active).toBeUndefined();

    await press(searchInput(), "ArrowUp");
    expect(previewTitle()).toBe("기준과 재시도 기록");

    await click(rowOpenElement(1));
    expect(previewTitle()).toBe("재시도 정책");
    expect(onOpenSession).not.toHaveBeenCalled();
  });

  it("opens the chosen match once when Enter is pressed", async () => {
    const rows = [
      row("session-a", {
        title: "기준과 재시도 기록",
        matches: [{ event_id: 1, event_type: "user_message", excerpt: "기준을 세운다" }],
      }),
      row("session-b", {
        title: "재시도 정책",
        matches: [{ event_id: 2, event_type: "assistant_message", excerpt: "재시도는 세 번" }],
      }),
    ];
    loadStore({ query: "재시도", rows });
    const onOpenSession = vi.fn(() => true);
    const target = summary("session-b", "재시도 정책");
    view = renderDesk({ onOpenSession, sessions: [summary("session-a", "기준과 재시도 기록"), target] });

    await press(searchInput(), "ArrowDown");
    await press(searchInput(), "Enter");
    await settle();

    expect(onOpenSession).toHaveBeenCalledTimes(1);
    expect(onOpenSession).toHaveBeenCalledWith("session-b", 2, expect.objectContaining({ agentSessionId: "session-b" }), "event");
    expect(tracker).toHaveBeenCalledWith(
      "search_result_open",
      expect.objectContaining({
        target: { kind: "session", id: "session-b" },
      }),
    );
    expect(marker).toHaveBeenCalledWith("search");
    expect(useSearchSessionStore.getState().recentQueries[0]).toBe("재시도");
    expect(useSearchSessionStore.getState().recentSessionIds[0]).toBe("session-b");
  });

  it("opens a session without an event when the chosen match is thinking", async () => {
    loadStore({
      query: "재시도",
      rows: [row("session-a", {
        title: "기준과 재시도 기록",
        matches: [{ event_id: 7, event_type: "thinking", excerpt: "재시도를 고민한다" }],
      })],
    });
    const onOpenSession = vi.fn(() => true);
    view = renderDesk({ onOpenSession, sessions: [summary("session-a", "기준과 재시도 기록")] });

    await press(searchInput(), "Enter");
    await settle();

    expect(onOpenSession).toHaveBeenCalledTimes(1);
    expect(onOpenSession).toHaveBeenCalledWith("session-a", null, expect.objectContaining({ agentSessionId: "session-a" }), "session");
  });

  it("opens the row under a double click", async () => {
    loadStore({
      query: "재시도",
      rows: [
        row("session-a", {
          title: "기준과 재시도 기록",
          matches: [{ event_id: 1, event_type: "user_message", excerpt: "기준을 세운다" }],
        }),
        row("session-b", {
          title: "재시도 정책",
          matches: [{ event_id: 2, event_type: "assistant_message", excerpt: "재시도는 세 번" }],
        }),
      ],
    });
    const onOpenSession = vi.fn(() => true);
    view = renderDesk({ onOpenSession, sessions: [summary("session-b", "재시도 정책")] });

    await act(async () => {
      rowOpenElement(1).dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    });
    await settle();

    expect(onOpenSession).toHaveBeenCalledTimes(1);
    expect(onOpenSession).toHaveBeenCalledWith("session-b", 2, expect.objectContaining({ agentSessionId: "session-b" }), "event");
  });

  it("opens the selected match from the preview button", async () => {
    loadStore({
      query: "재시도",
      rows: [
        row("session-a", {
          title: "기준과 재시도 기록",
          matches: [{ event_id: 1, event_type: "user_message", excerpt: "기준을 세운다" }],
        }),
        row("session-b", {
          title: "재시도 정책",
          matches: [{ event_id: 2, event_type: "assistant_message", excerpt: "재시도는 세 번" }],
        }),
      ],
    });
    const onOpenSession = vi.fn(() => true);
    view = renderDesk({ onOpenSession, sessions: [summary("session-b", "재시도 정책")] });

    await click(rowOpenElement(1));
    await click(buttonByText("대화 열기"));
    await settle();

    expect(onOpenSession).toHaveBeenCalledTimes(1);
    expect(onOpenSession).toHaveBeenCalledWith("session-b", 2, expect.objectContaining({ agentSessionId: "session-b" }), "event");
  });

  it("keeps the query, scope, rows and selection across close and reopen and selects the query", async () => {
    const rows = [
      row("session-a", {
        title: "기준과 재시도 기록",
        matches: [{ event_id: 1, event_type: "user_message", excerpt: "기준을 세운다" }],
      }),
      row("session-b", {
        title: "재시도 정책",
        matches: [{ event_id: 2, event_type: "assistant_message", excerpt: "재시도는 세 번" }],
      }),
    ];
    loadStore({ query: "재시도", scope: "messages", rows, selected: [1, 0] });
    const onOpenSession = vi.fn(() => true);
    const onOpenChange = vi.fn();
    view = renderDesk({
      onOpenSession,
      onOpenChange,
      sessions: [summary("session-a", "기준과 재시도 기록"), summary("session-b", "재시도 정책")],
    });

    expect(searchInput().value).toBe("재시도");
    expect(rowElement(1).dataset.active).toBe("true");
    expect(buttonByText("대화 내용").getAttribute("aria-pressed")).toBe("true");

    const active = document.activeElement;
    await press(active ?? searchInput(), "Escape");
    await settle();

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(dialog()).toBeNull();

    view.reopen();
    await settle();

    expect(searchInput().value).toBe("재시도");
    expect(searchInput().selectionStart).toBe(0);
    expect(searchInput().selectionEnd).toBe("재시도".length);
    expect(document.querySelectorAll("[data-search-row-index]")).toHaveLength(2);
    expect(rowElement(1).dataset.active).toBe("true");
    expect(buttonByText("대화 내용").getAttribute("aria-pressed")).toBe("true");
    expect(onOpenSession).not.toHaveBeenCalled();
  });

  it("shows one column that opens a row immediately on narrow screens", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 768px)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    loadStore({
      query: "재시도",
      rows: [row("session-a", {
        title: "기준과 재시도 기록",
        matches: [{ event_id: 1, event_type: "user_message", excerpt: "기준을 세운다" }],
      })],
    });
    const onOpenSession = vi.fn(() => true);
    view = renderDesk({ onOpenSession, sessions: [summary("session-a", "기준과 재시도 기록")] });

    expect(preview()).toBeNull();
    expect(document.querySelector('[role="separator"]')).toBeNull();

    await click(rowOpenElement(0));
    await settle();

    expect(onOpenSession).toHaveBeenCalledTimes(1);
    expect(onOpenSession).toHaveBeenCalledWith("session-a", 1, expect.objectContaining({ agentSessionId: "session-a" }), "event");
  });

  it("hides excerpts in the names-and-folders scope, titles empty names, and never prints session ids", async () => {
    loadStore({
      query: "회의",
      rows: [
        row("session-secret-9f8a", {
          title: "주간 회의",
          matches: [{ event_id: 5, event_type: "user_message", excerpt: "숨을 발췌" }],
        }),
        row("session-secret-1b2c", {
          title: "",
          matches: [{ event_id: 6, event_type: "user_message", excerpt: "이름 없는 발췌" }],
        }),
      ],
    });
    view = renderDesk({ sessions: [summary("session-secret-9f8a", "주간 회의")] });

    await click(buttonByText("이름과 폴더"));
    await settle();

    const text = dialog()?.textContent ?? "";
    expect(text).toContain("주간 회의");
    expect(text).toContain("제목 없음");
    expect(text).not.toContain("숨을 발췌");
    expect(text).not.toContain("session-secret-9f8a");
    expect(text).not.toContain("session-secret-1b2c");
    expect(useSearchSessionStore.getState().scope).toBe("sessions");
  });

  it("expands the remaining matches and opens the chosen event", async () => {
    const rows = [row("session-a", {
      title: "기준과 재시도 기록",
      matches: [
        { event_id: 1, event_type: "user_message", excerpt: "첫 번째 근거" },
        { event_id: 2, event_type: "user_message", excerpt: "두 번째 근거" },
        { event_id: 3, event_type: "user_message", excerpt: "세 번째 근거" },
      ],
    })];
    loadStore({ query: "재시도", rows });
    const onOpenSession = vi.fn(() => true);
    view = renderDesk({ onOpenSession, sessions: [summary("session-a", "기준과 재시도 기록")] });

    const disclosure = rowElement(0).querySelector<HTMLButtonElement>('button[aria-label="+2"]');
    expect(disclosure).not.toBeNull();
    await click(disclosure!);

    const matches = rowElement(0).querySelectorAll<HTMLButtonElement>("[data-search-match]");
    expect(matches).toHaveLength(2);
    expect(matches[1]?.textContent).toContain("세 번째 근거");

    await click(matches[1]!);
    await settle();

    expect(onOpenSession).toHaveBeenCalledTimes(1);
    expect(onOpenSession).toHaveBeenCalledWith("session-a", 3, expect.objectContaining({ agentSessionId: "session-a" }), "event");
  });

  it("lists eight recent queries with per-query removal and five recent sessions", async () => {
    loadStore({
      query: "",
      recentQueries: Array.from({ length: 9 }, (_, index) => `검색 ${index + 1}`),
      recentSessionIds: ["s1", "s2", "s3", "s4", "s5", "s6"],
    });
    view = renderDesk({
      sessions: ["s1", "s2", "s3", "s4", "s5", "s6"].map((id) => summary(id, `최근 ${id}`)),
    });

    expect(document.querySelectorAll("[data-search-recent-query]")).toHaveLength(8);
    expect(document.querySelectorAll("[data-search-recent-sessions] [data-search-row-index]")).toHaveLength(5);

    const remove = document.querySelector<HTMLButtonElement>(
      '[aria-label="최근 검색어 삭제: 검색 1"]',
    );
    expect(remove).not.toBeNull();
    await click(remove!);

    const remaining = useSearchSessionStore.getState().recentQueries;
    expect(remaining).toHaveLength(8);
    expect(remaining).not.toContain("검색 1");
    expect(remaining).toContain("검색 9");
  });

  it("shows the active filter count and lowers it when an active chip is cleared", async () => {
    loadStore({
      query: "재시도",
      filters: {
        ...DEFAULT_SEARCH_FILTERS,
        eventCategories: [...DEFAULT_SEARCH_FILTERS.eventCategories],
        period: "7d",
        statuses: ["running"],
      },
    });
    view = renderDesk();

    expect(filterTrigger().getAttribute("aria-label")).toContain("2");

    const chips = document.querySelector("[data-search-active-filters]");
    const periodChip = Array.from(chips?.querySelectorAll<HTMLButtonElement>("button") ?? [])
      .find((button) => button.textContent?.trim().startsWith("7일"));
    expect(periodChip).toBeDefined();
    expect(chips?.textContent).toContain("진행 중");

    await click(periodChip!);

    expect(useSearchSessionStore.getState().filters.period).toBe("all");
    expect(filterTrigger().getAttribute("aria-label")).toContain("1");
  });

  it("shows the folder name on a session row", async () => {
    loadStore({
      query: "재시도",
      rows: [row("session-a", {
        title: "기준과 재시도 기록",
        folderName: "작업실",
        matches: [{ event_id: 1, event_type: "user_message", excerpt: "기준을 세운다" }],
      })],
    });
    view = renderDesk({ sessions: [summary("session-a", "기준과 재시도 기록")] });

    expect(rowElement(0).textContent).toContain("작업실");
  });

  it("names the source of an expanded match instead of showing its raw event type", async () => {
    loadStore({
      query: "재시도",
      rows: [row("session-a", {
        title: "기준과 재시도 기록",
        matches: [
          { event_id: 1, event_type: "user_message", excerpt: "첫 번째 근거" },
          { event_id: 2, event_type: "thinking", excerpt: "두 번째 근거" },
        ],
      })],
    });
    view = renderDesk({ sessions: [summary("session-a", "기준과 재시도 기록")] });

    await click(rowElement(0).querySelector<HTMLButtonElement>('button[aria-label="+1"]')!);

    const text = rowElement(0).textContent ?? "";
    expect(text).toContain("사고 기록");
    expect(text).not.toContain("thinking");
  });

  it("shows the agent and the catalog folder on a recent session row without its node id", async () => {
    useDashboardStore.getState().setCatalog({
      folders: [{
        id: "folder-a",
        name: "작업실",
        parentFolderId: null,
        sortOrder: 0,
        status: "open",
        version: 1,
        archived: false,
      }],
      sessions: {},
    });
    loadStore({ query: "", recentSessionIds: ["session-b"] });
    view = renderDesk({
      sessions: [{
        ...summary("session-b", "최근 세션"),
        agentName: "라온빈",
        nodeId: "node-secret-7f",
        folderId: "folder-a",
      }],
    });

    const recent = document.querySelector<HTMLElement>("[data-search-recent-session]");
    expect(recent?.textContent).toContain("라온빈");
    expect(recent?.textContent).toContain("작업실");
    expect(recent?.textContent).not.toContain("node-secret-7f");
  });

  it("offers the selected dashboard folder as a chip that sets the folder filter", async () => {
    useDashboardStore.getState().setCatalog({
      folders: [{
        id: "folder-a",
        name: "작업실",
        parentFolderId: null,
        sortOrder: 0,
        status: "open",
        version: 1,
        archived: false,
      }],
      sessions: {},
    });
    useDashboardStore.setState({ selectedFolderId: "folder-a" });
    loadStore({ query: "" });
    view = renderDesk();

    const chip = document.querySelector<HTMLButtonElement>("[data-search-current-folder]");
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain("작업실");

    await click(chip!);

    expect(useSearchSessionStore.getState().filters.folderId).toBe("folder-a");
  });

  it("does not open a conversation for an Enter keydown during IME composition", async () => {
    loadStore({
      query: "재시도",
      rows: [row("session-a", {
        title: "기준과 재시도 기록",
        matches: [{ event_id: 1, event_type: "user_message", excerpt: "기준을 세운다" }],
      })],
    });
    const onOpenSession = vi.fn(() => true);
    view = renderDesk({ onOpenSession, sessions: [summary("session-a", "기준과 재시도 기록")] });

    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "keyCode", { value: 229 });
    await act(async () => {
      searchInput().dispatchEvent(event);
    });
    await settle();

    expect(onOpenSession).not.toHaveBeenCalled();
  });

  it("only opens a result for the current input", async () => {
    searchHarness.query = "세션";
    loadStore({ query: "세션", rows: [row("old")] });
    view = renderDesk();
    act(() => useSearchSessionStore.getState().setQuery("배포"));
    await press(searchInput(), "Enter");
    expect(view.onOpenSession).not.toHaveBeenCalled();
    searchHarness.query = "배포";
    act(() => useSearchSessionStore.getState().setRows([row("new")]));
    await press(searchInput(), "Enter");
    expect(view.onOpenSession.mock.calls[0][0]).toBe("new");
  });

  it("keeps the selected row, disclosure and source on expansion", async () => {
    const chosen = row("b", { title: "선택", matches: [1,2].map(event_id => ({event_id, event_type: "user_message", excerpt: "내용"})) });
    loadStore({ query: "내용", rows: [row("a"), chosen], selected: [1,0] });
    view = renderDesk({request: async () => jsonResponse({event: {text: "원본"}})});
    await click(rowElement(1).querySelector("button[aria-label='+1']")!);
    await click(buttonByText("원문 보기"));
    await settle();
    expect(preview()?.textContent).toContain("원본");
    act(() => useSearchSessionStore.getState().setRows([row("c"), row("a"), chosen], true));
    expect(previewTitle()).toBe("선택");
    expect(rowElement(2).querySelector("[data-search-match]")).toBeTruthy();
    expect(preview()?.textContent).toContain("원본");
  });

  it("retries once and waits for expansion before reporting no results", async () => {
    loadStore({query: "배포"});
    searchHarness.error = "failed";
    view = renderDesk();
    await click(buttonByText("다시 시도"));
    expect(searchHarness.search).toHaveBeenCalledTimes(1);
    expect(searchHarness.search.mock.calls[0][0]).toBe("배포");
    searchHarness.error = null;
    searchHarness.pending = true;
    act(() => useSearchSessionStore.getState().setRows([]));
    expect(dialog()?.textContent).not.toContain("검색 결과가 없습니다");
  });

  it("fills the card name of a recent session that is already in the session list", async () => {
    searchHarness.supplementSessions.mockResolvedValueOnce([{
      agent_session_id: "session-a",
      display_name: "이미 아는 세션",
      card_title: "카드 이름",
      status: "running",
      event_count: 1,
    }]);
    loadStore({ recentSessionIds: ["session-a"] });
    view = renderDesk({ sessions: [summary("session-a", "이미 아는 세션")] });
    await settle(3);

    const call = searchHarness.supplementSessions.mock.calls
      .find(([ids]) => (ids as string[]).includes("session-a"));
    expect(call).toBeDefined();
    expect((call![1] as Set<string>).has("session-a")).toBe(false);
    const recent = document.querySelector<HTMLElement>("[data-search-recent-session]");
    expect(recent?.textContent).toContain("카드 이름");
    expect(recent?.textContent).toContain("이미 아는 세션");
  });
});
