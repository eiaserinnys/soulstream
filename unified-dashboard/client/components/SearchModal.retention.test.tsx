/**
 * @vitest-environment jsdom
 */

import { createElement } from "react";
import { flushSync } from "react-dom";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDashboardStore } from "@seosoyoung/soul-ui";

const searchHarness = vi.hoisted(() => ({
  results: [],
  navigationResults: [],
  sessionResults: [],
  searchStatus: null,
  expansionPending: false,
  expansionFailed: false,
  search: vi.fn(),
  clear: vi.fn(),
  invalidate: vi.fn(),
  currentSearchFlowId: vi.fn(() => "search-flow-1"),
}));

vi.mock("../hooks/useSessionSearch", () => ({
  useSessionSearch: () => ({
    results: searchHarness.results,
    navigationResults: searchHarness.navigationResults,
    sessionResults: searchHarness.sessionResults,
    searchStatus: searchHarness.searchStatus,
    loading: false,
    expansionPending: searchHarness.expansionPending,
    expansionFailed: searchHarness.expansionFailed,
    error: null,
    search: searchHarness.search,
    clear: searchHarness.clear,
    invalidate: searchHarness.invalidate,
    currentSearchFlowId: searchHarness.currentSearchFlowId,
  }),
}));

import { SearchModal } from "./SearchModal";
import { createDomView, settle } from "../tests/dom_test_helpers";

function retentionResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function renderSearchModal(request: typeof fetch) {
  const view = createDomView();
  flushSync(() => {
    view.root.render(createElement(SearchModal, {
      open: true,
      request,
      onOpenChange: vi.fn(),
      sessions: [],
      onOpenSession: vi.fn(),
      onOpenFolder: vi.fn(),
    }));
  });
  return view;
}

describe("SearchModal search retention notice", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  beforeEach(() => {
    vi.stubGlobal("CSS", { supports: vi.fn(() => false) });
    useDashboardStore.getState().reset();
  });

  afterEach(() => {
    if (root) {
      flushSync(() => root?.unmount());
    }
    container?.remove();
    document.body.innerHTML = "";
    root = undefined;
    container = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("받은 기간이 7이면 7일 안내를 보인다", async () => {
    const request = vi.fn(async () => retentionResponse({
      value: { toolIndexRetentionDays: 7 },
      version: 0,
      source: "settings",
    }));
    const view = renderSearchModal(request);
    container = view.container;
    root = view.root;

    await settle(2);

    expect(document.body.textContent).toContain("도구 출력은 최근 7일 것만 검색됩니다");
  });

  it("기간이 null이면 안내를 보이지 않는다", async () => {
    const request = vi.fn(async () => retentionResponse({
      value: null,
      version: 0,
      source: "default",
    }));
    const view = renderSearchModal(request);
    container = view.container;
    root = view.root;

    await settle(2);

    expect(document.body.textContent).not.toContain("도구 출력은 최근");
  });
});
