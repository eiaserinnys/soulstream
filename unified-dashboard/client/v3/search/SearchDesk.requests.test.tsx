/** @vitest-environment jsdom */
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSearchResultContext, type SessionSearchResult } from "@soulstream/search-contract";
import { useSearchSessionStore } from "../../lib/search-session-store";
import { advance, click, createDomView, enableReactAct, jsonResponse } from "../../tests/dom_test_helpers";
import { V3SearchModal } from "../V3SearchModal";

enableReactAct();

let view: ReturnType<typeof createDomView>;
const store = useSearchSessionStore;
const sessions: never[] = [];
const requests: Array<{ url: string; resolve(response: Response): void }> = [];
const request: typeof fetch = async input => {
  const url = String(input);
  if (url.includes("search-index-retention")) return jsonResponse({});
  if (url.startsWith("/api/cards/search?")) return jsonResponse({ results: [], truncated: false });
  return new Promise(resolve => requests.push({ url, resolve }));
};
const render = (open = true) => view.render(
  <V3SearchModal open={open} sessions={sessions} onOpenSession={vi.fn()} onOpenChange={vi.fn()} request={request} />,
);
const type = (query: string) => act(() => store.getState().setQuery(query));
const result = (ids = ["hidden-id"]) => jsonResponse({ session_results: ids.map(session_id => ({
  session_id, title: "abc", excerpt: "", evidence: [],
  best_match: { event_id: null, match_source: "session_title", excerpt: "", event_type: null },
} satisfies Partial<SessionSearchResult>)) });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("CSS", { supports: () => false });
  requests.length = 0;
  store.setState({query: "", scope: "all", recentQueries: [], recentSessionIds: [], context: createSearchResultContext([])});
  view = createDomView();
});

afterEach(async () => {
  await view.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("restarts a cancelled query when the user undoes an edit during debounce", async () => {
  await render();
  await type("abc");
  await advance(300);
  expect(requests).toHaveLength(1);
  await type("abcd");
  await advance(100);
  await type("abc");
  expect(document.body.textContent).not.toContain("검색 결과가 없습니다");
  await advance(300);
  expect(requests).toHaveLength(2);
  expect(requests[1].url).toBe(requests[0].url);
  await act(async () => requests[1].resolve(result()));
  expect(document.querySelector(".search-desk-row strong")?.textContent).toBe("abc");
  await render(false);
  await render();
  await advance(300);
  expect(requests).toHaveLength(2);
  expect(document.querySelector(".search-desk-row strong")?.textContent).toBe("abc");
});

it("returns focus to the wide search input for arrow navigation after a recent query", async () => {
  store.setState({ recentQueries: ["abc"] });
  await render();
  await advance(500);
  const recent = document.querySelector<HTMLButtonElement>("[data-search-recent-query] button")!;
  recent.focus();
  expect(document.activeElement === recent).toBe(true);
  await click(recent);
  expect(document.activeElement?.tagName).toBe("INPUT");
  await advance(300);
  await act(async () => requests[0].resolve(result(["first", "second"])));
  const input = document.querySelector(".search-desk-input input")!;
  expect(document.activeElement === input).toBe(true);
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  expect(store.getState().context.rowIndex).toBe(1);
});

it("waits instead of showing zero results after clearing and choosing the same query", async () => {
  store.setState({recentQueries: ["abc"]});
  await render();
  await type("abc");
  await advance(300);
  await act(async () => requests[0].resolve(result()));
  await type("");
  await click(document.querySelector<HTMLButtonElement>("[data-search-recent-query] button")!);
  expect(document.body.textContent).not.toContain("검색 결과가 없습니다");
  await advance(300);
  expect(document.body.textContent).toContain("검색 중");
  expect(requests).toHaveLength(2);
});

it("retries a failed recent name on reopen without showing an untitled placeholder while pending", async () => {
  store.setState({recentSessionIds: ["hidden-id"]});
  await render();
  expect(document.body.textContent).not.toContain("제목 없음");
  await act(async () => requests[0].resolve(jsonResponse({}, 503)));
  expect(requests).toHaveLength(1);
  await render(false);
  await render();
  expect(requests).toHaveLength(2);
  expect(document.body.textContent).not.toContain("제목 없음");
  expect(document.body.textContent).not.toContain("hidden-id");
  await act(async () => requests[1].resolve(jsonResponse({sessions: [{agent_session_id:"hidden-id",display_name:"보충 이름"}]})));
  expect(document.body.textContent).toContain("보충 이름");
});
