// @vitest-environment happy-dom

import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SEARCH_FILTERS,
  type SearchFilters,
} from "@soulstream/search-contract";
import {
  buildSessionSearchRequestUrl,
  hasExactNormalizedSessionTitle,
  useSessionSearch,
} from "./useSessionSearch";
import { createDomView, type DomView } from "../tests/dom_test_helpers";

vi.mock("@seosoyoung/soul-ui", () => ({
  useUiEventTracker: () => vi.fn(),
}));

let view: DomView | undefined;
let current: ReturnType<typeof useSessionSearch>;

function HookProbe() {
  current = useSessionSearch();
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  await view?.dispose();
  view = undefined;
  vi.unstubAllGlobals();
});

describe("buildSessionSearchRequestUrl", () => {
  it("requests product session results without changing the existing search filters", () => {
    const url = new URL(
      buildSessionSearchRequestUrl("needle", DEFAULT_SEARCH_FILTERS, 20),
      "https://dashboard.test",
    );

    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: "needle",
      top_k: "20",
      search_session_id: "true",
      include_session_results: "true",
      session_search_mode: "expanded",
      event_categories: "messages,responses",
    });
  });

  it("selects the lexical or expanded stage explicitly", () => {
    const lexical = new URL(
      buildSessionSearchRequestUrl("needle", DEFAULT_SEARCH_FILTERS, 20, "lexical"),
      "https://dashboard.test",
    );
    const expanded = new URL(
      buildSessionSearchRequestUrl("needle", DEFAULT_SEARCH_FILTERS, 20, "expanded"),
      "https://dashboard.test",
    );

    expect(lexical.searchParams.get("session_search_mode")).toBe("lexical");
    expect(expanded.searchParams.get("session_search_mode")).toBe("expanded");
  });

  it("skips the semantic follow-up only for an exact normalized title", () => {
    expect(hasExactNormalizedSessionTitle("피드·검색", [
      { title: "피드 검색" },
    ])).toBe(true);
    expect(hasExactNormalizedSessionTitle("피드검색", [
      { title: "피드 검색 폴더 자동선택" },
    ])).toBe(false);
    expect(hasExactNormalizedSessionTitle("의역 질의", [
      { title: "다른 제목" },
    ])).toBe(false);
  });

  it("adds only the explicitly enabled derived-text scopes", () => {
    const filters: SearchFilters = {
      ...DEFAULT_SEARCH_FILTERS,
      includeTurnSummaries: true,
      includeHighlight: false,
      includeStory: true,
    };
    const url = new URL(
      buildSessionSearchRequestUrl("story needle", filters, 7),
      "https://dashboard.test",
    );

    expect(url.searchParams.get("include_turn_summaries")).toBe("true");
    expect(url.searchParams.has("include_highlight")).toBe(false);
    expect(url.searchParams.get("include_story")).toBe("true");
    expect(url.searchParams.get("include_session_results")).toBe("true");
  });
});

describe("useSessionSearch staged requests", () => {
  it("publishes lexical rows before expansion and retains them when expansion fails", async () => {
    const { calls: [lexical, expanded], fetchMock } = deferredFetch(2);
    await mountProbe();

    let request!: Promise<void>;
    await act(async () => {
      request = current.search("의역 질의");
      await Promise.resolve();
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("session_search_mode=lexical");

    await act(async () => {
      lexical.resolve(jsonResponse({
        results: [],
        navigation_results: [],
        session_results: [sessionResult("lexical-target", "다른 제목")],
      }));
      await lexical.promise;
      await Promise.resolve();
    });

    expect(resultIds()).toEqual(["lexical-target"]);
    expect(current.loading).toBe(false);
    expect(current.expansionPending).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("session_search_mode=expanded");

    await act(async () => {
      expanded.resolve(jsonResponse({}, false));
      await request;
    });
    expect(resultIds()).toEqual(["lexical-target"]);
    expect(current.expansionFailed).toBe(true);
    expect(current.expansionPending).toBe(false);
    expect(current.loading).toBe(false);
  });

  it("retains lexical rows when expanded HTTP 200 reports partial search", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        results: [],
        navigation_results: [],
        session_results: [sessionResult("lexical-target", "다른 제목")],
      }))
      .mockResolvedValueOnce(jsonResponse({
        results: [],
        navigation_results: [],
        session_results: [sessionResult("partial-replacement", "부분 응답")],
        search_status: {
          query_expansion: { status: "partial", reason: "timeout", latency_ms: 4_500 },
        },
      })));
    await mountProbe();

    await act(async () => {
      await current.search("의역 질의");
    });

    expect(resultIds()).toEqual(["lexical-target"]);
    expect(current.expansionFailed).toBe(true);
    expect(current.expansionPending).toBe(false);
    expect(current.loading).toBe(false);
  });

  it("updates the session projection but preserves its initial event link", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        session_results: [{
          ...sessionResult("same-session", "다른 제목"),
          excerpt: "lexical excerpt",
          best_match: { event_id: 11, match_source: "message", excerpt: "lexical excerpt" },
          session_url: "/?session=same-session&event=11",
        }],
      }))
      .mockResolvedValueOnce(jsonResponse({
        session_results: [{
          ...sessionResult("same-session", "의미 결과 제목"),
          excerpt: "expanded excerpt",
          best_match: { event_id: 22, match_source: "assistant_message", excerpt: "expanded excerpt" },
          session_url: "/?session=same-session&event=22",
        }],
      }));
    vi.stubGlobal("fetch", fetchMock);
    await mountProbe();

    await act(async () => {
      await current.search("의역 질의");
    });

    expect(current.sessionResults).toMatchObject([{
      session_id: "same-session",
      title: "의미 결과 제목",
      best_match: { event_id: 11, match_source: "message" },
      session_url: "/?session=same-session&event=11",
    }]);
  });

  it("invalidates an in-flight expanded response as soon as filters change", async () => {
    const { calls: [lexical, expanded], fetchMock } = deferredFetch(2);
    await mountProbe();

    let request!: Promise<void>;
    await act(async () => {
      request = current.search("의역 질의");
      lexical.resolve(respond(sessionResult("lexical", "다른 제목")));
      await lexical.promise;
      await Promise.resolve();
      await Promise.resolve();
    });
    const expandedSignal = fetchMock.mock.calls[1]?.[1]?.signal as AbortSignal;

    await act(async () => current.invalidate());
    expect(expandedSignal.aborted).toBe(true);
    expect(resultIds()).toEqual(["lexical"]);

    await act(async () => {
      expanded.resolve(respond(sessionResult("late", "늦은 의미 결과")));
      await request;
    });
    expect(resultIds()).toEqual(["lexical"]);
    expect(current.expansionPending).toBe(false);
  });

  it("aborts a previous expansion and ignores its late results after a new query", async () => {
    const { calls: [oldLexical, oldExpanded, newLexical, newExpanded], fetchMock } = deferredFetch(4);
    await mountProbe();

    let oldRequest!: Promise<void>;
    await act(async () => {
      oldRequest = current.search("옛 질의");
      await Promise.resolve();
      oldLexical.resolve(respond(sessionResult("old", "옛 제목")));
      await oldLexical.promise;
      await Promise.resolve();
    });
    const oldSignal = fetchMock.mock.calls[1]?.[1]?.signal as AbortSignal;

    let newRequest!: Promise<void>;
    await act(async () => {
      newRequest = current.search("새 질의");
      await Promise.resolve();
      newLexical.resolve(respond(sessionResult("new", "새 제목 결과")));
      await newLexical.promise;
      await Promise.resolve();
    });
    expect(oldSignal.aborted).toBe(true);

    await act(async () => {
      oldExpanded.resolve(respond(sessionResult("late-old", "늦은 결과")));
      await oldRequest;
    });
    expect(resultIds()).toEqual(["new"]);
    await act(async () => {
      newExpanded.resolve(respond(sessionResult("new-expanded", "새 질의 확장 결과")));
      await newRequest;
    });
    expect(resultIds()).toEqual(["new-expanded"]);
  });
});

describe("useSessionSearch scope", () => {
  it("searches session names and folders through one /api/sessions request without /cogito/search", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      sessions: [{
        agent_session_id: "name-hit",
        display_name: "이름 결과",
        folder_name: "검색 폴더",
        updated_at: "2026-09-23T00:00:00Z",
      }],
      total: 1,
    }));
    vi.stubGlobal("fetch", fetchMock);
    await mountProbe();

    await act(async () => {
      await current.search("검색", DEFAULT_SEARCH_FILTERS, 20, "typing", "sessions");
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]), "https://dashboard.test");
    expect(url.pathname).toBe("/api/sessions");
    expect(url.searchParams.get("search")).toBe("검색");
    expect(fetchMock.mock.calls.map((call) => String(call[0])).join(" "))
      .not.toContain("/cogito/search");
    expect(current.rows).toHaveLength(1);
    expect(current.rows[0]).toMatchObject({
      session_id: "name-hit",
      session: { folder_name: "검색 폴더" },
      matches: [],
    });
  });

  it("sends folder and period filters only as query keys and keeps every server session row", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      results: [],
      navigation_results: [],
      session_results: [
        {
          ...sessionResult("server-row", "서버 결과"),
          folder_id: "other-folder",
        },
      ],
    }));
    vi.stubGlobal("fetch", fetchMock);
    await mountProbe();

    await act(async () => {
      await current.search("needle", {
        ...DEFAULT_SEARCH_FILTERS,
        folderId: "folder-a",
        period: "7d",
      });
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) {
      const url = new URL(String(call[0]), "https://dashboard.test");
      expect(url.pathname).toBe("/cogito/search");
      expect(url.searchParams.get("session_folder_id")).toBe("folder-a");
      expect(url.searchParams.get("session_updated_after")).not.toBeNull();
      expect(url.searchParams.has("folder_id")).toBe(false);
    }
    expect(current.rows.map((row) => row.session_id)).toEqual(["server-row"]);
  });
});

async function mountProbe() {
  view = createDomView();
  await view.render(createElement(HookProbe));
}

const resultIds = () => current.sessionResults.map((result) => result.session_id);

function deferredFetch(count: number) {
  const calls = Array.from({ length: count }, () => deferred<Response>());
  const fetchMock = vi.fn();
  for (const call of calls) fetchMock.mockReturnValueOnce(call.promise);
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

function respond(...rows: object[]) {
  return jsonResponse({ session_results: rows });
}

function sessionResult(session_id: string, title: string) {
  return {
    session_id,
    title,
    excerpt: "",
    updated_at: null,
    task_id: null,
    task_title: null,
    parent_session_id: null,
    best_match: { event_id: null, match_source: "session_title", excerpt: "" },
    evidence: [],
    session_url: `/?session=${session_id}`,
  };
}

function jsonResponse(payload: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 503,
    json: async () => payload,
  } as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((onResolve) => { resolve = onResolve; });
  return { promise, resolve };
}

it("keeps the same name supplement request across renders", async () => {
  let release!: (response: Response) => void;
  vi.stubGlobal("fetch", () => new Promise<Response>(resolve => { release = resolve; }));
  view = createDomView();
  const render = () => act(() => { view!.root.render(createElement(HookProbe)); });
  await render();
  const supplement = current.supplementSessions;
  const pending = supplement(["sample"], new Set());
  await render();
  await render();
  release(Response.json({sessions: [{display_name: "새 이름"}]}));
  expect(await pending).toEqual([{display_name: "새 이름"}]);
  expect(current.supplementSessions).toBe(supplement);
});
