/**
 * @vitest-environment happy-dom
 */

import { createElement, useState } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import {
  DEFAULT_SEARCH_FILTERS,
  createSearchResultContext,
  type SessionSearchResult,
} from "@soulstream/search-contract";

vi.mock("../../hooks/useSessionSearch", () => ({
  useSessionSearch: () => ({
    searchedFor: useSearchSessionStore.getState(),
    results: [],
    navigationResults: [],
    sessionResults: [],
    rows: [],
    searchStatus: null,
    loading: false,
    expansionPending: false,
    expansionFailed: false,
    error: null,
    search: vi.fn(),
    clear: vi.fn(),
    invalidate: vi.fn(),
    supplementSessions: vi.fn(async () => []),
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

function sessionResult(): SessionSearchResult {
  return {
    session_id: "session-a",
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
    title: "기준과 재시도 기록",
    excerpt: "",
    updated_at: null,
    folder_name: null,
    parent_session_id: null,
    best_match: {
      event_id: 42,
      match_source: "message",
      excerpt: "본문의 기준과 재시도",
      event_type: "user_message",
    },
    evidence: [],
    session_url: "",
  };
}

function renderDesk(request: typeof fetch) {
  const view = createDomView();
  function Harness() {
    const [open, setOpen] = useState(true);
    return createElement(V3SearchModal, {
      open,
      onOpenChange: setOpen,
      sessions: [],
      onOpenSession: vi.fn(() => true),
      request,
    });
  }
  flushSync(() => view.root.render(createElement(Harness)));
  return view;
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]');
}

function preview(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[aria-label="검색 결과 미리보기"]');
}

function buttonByText(label: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
    .find((button) => button.textContent?.trim() === label);
  if (!found) throw new Error(`단추가 없습니다: ${label}`);
  return found;
}

describe("search desk source viewer", () => {
  let view: ReturnType<typeof createDomView> | null = null;

  beforeEach(() => {
    vi.stubGlobal("CSS", { supports: () => false });
    useDashboardStore.getState().reset();
    useSearchSessionStore.setState({
      scope: "all",
      filters: { ...DEFAULT_SEARCH_FILTERS, eventCategories: [...DEFAULT_SEARCH_FILTERS.eventCategories] },
      query: "재시도",
      recentQueries: [],
      recentSessionIds: [],
      context: createSearchResultContext([{
        session_id: "session-a",
        session: sessionResult(),
        matches: [{
          event_id: 42,
          event_type: "user_message",
          excerpt: "본문의 기준과 재시도",
          source: "message",
        }],
      }]),
    });
  });

  afterEach(() => {
    const mounted = view;
    if (mounted) flushSync(() => mounted.root.unmount());
    view?.container.remove();
    document.body.innerHTML = "";
    view = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows the fetched event body in the preview", async () => {
    const request = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("search-index-retention")) {
        return jsonResponse({ value: { toolIndexRetentionDays: 7 } });
      }
      if (url.includes("/api/sessions/session-a/events/42")) {
        return jsonResponse({
          id: 42,
          event: { type: "user_message", text: "본문의 기준과 재시도를 다시 적는다" },
        });
      }
      return jsonResponse({});
    });
    view = renderDesk(request);

    await click(buttonByText("원문 보기"));
    await settle();

    expect(request).toHaveBeenCalledWith(
      "/api/sessions/session-a/events/42",
      expect.anything(),
    );
    expect(preview()?.textContent).toContain("본문의 기준과 재시도를 다시 적는다");
    const marks = Array.from(
      preview()?.querySelectorAll("[data-search-source] mark") ?? [],
    );
    expect(marks.map((node) => node.textContent).join("")).toContain("재시도");
  });

  it("shows an error message in the preview when the event cannot be read", async () => {
    const request = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("search-index-retention")) {
        return jsonResponse({ value: { toolIndexRetentionDays: 7 } });
      }
      return new Response(JSON.stringify({ detail: "unavailable" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      });
    });
    view = renderDesk(request);

    await click(buttonByText("원문 보기"));
    await settle();

    expect(preview()?.textContent).toContain("원문을 불러오지 못했습니다");
    expect(dialog()).not.toBeNull();
  });
});
