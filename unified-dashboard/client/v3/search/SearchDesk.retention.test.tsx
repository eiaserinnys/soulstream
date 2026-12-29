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
  type SearchFilters,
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
  createDomView,
  enableReactAct,
  jsonResponse,
  settle,
} from "../../tests/dom_test_helpers";

enableReactAct();

function load(filters: SearchFilters) {
  useSearchSessionStore.setState({
    scope: "all",
    filters,
    query: "재시도",
    recentQueries: [],
    recentSessionIds: [],
    context: createSearchResultContext([]),
  });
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

function retentionRequest(days: number | null) {
  return vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes("search-index-retention")) {
      return jsonResponse({ value: { toolIndexRetentionDays: days } });
    }
    return jsonResponse({});
  });
}

describe("search desk retention notice", () => {
  let view: ReturnType<typeof createDomView> | null = null;

  beforeEach(() => {
    vi.stubGlobal("CSS", { supports: () => false });
    useDashboardStore.getState().reset();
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

  it("shows the received retention period when internal thinking is enabled", async () => {
    load({
      ...DEFAULT_SEARCH_FILTERS,
      eventCategories: ["messages", "responses", "thinking"],
    });
    view = renderDesk(retentionRequest(7));
    await settle(2);

    expect(document.body.textContent).toContain("에이전트 내부 사고는 최근 7일 것만 검색됩니다");
  });

  it("does not show the notice while internal thinking is off", async () => {
    load({
      ...DEFAULT_SEARCH_FILTERS,
      eventCategories: [...DEFAULT_SEARCH_FILTERS.eventCategories],
    });
    const request = retentionRequest(7);
    view = renderDesk(request);
    await settle(2);

    expect(request).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain("최근 7일 것만 검색됩니다");
  });

  it("does not show the notice when the period is null", async () => {
    load({
      ...DEFAULT_SEARCH_FILTERS,
      eventCategories: ["messages", "responses", "thinking"],
    });
    view = renderDesk(retentionRequest(null));
    await settle(2);

    expect(document.body.textContent).not.toContain("최근 7일 것만 검색됩니다");
  });
});
