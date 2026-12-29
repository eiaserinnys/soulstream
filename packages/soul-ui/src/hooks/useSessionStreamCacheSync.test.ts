/**
 * @vitest-environment happy-dom
 */

import type { QueryClient } from "@tanstack/react-query";
import { createElement, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CatalogState } from "../shared/types";
import { useDashboardStore } from "../stores/dashboard-store";
import { getChildFolders } from "../lib/folder-catalog";
import { useSessionStreamCacheSync } from "./useSessionStreamCacheSync";
import { useSessionStreamSSE } from "./useSessionStreamSSE";
import {
  activateSession,
  cachedSessions,
  createTestQueryClient,
  FEED_QUERY_KEY,
  mountTestRoot,
  seedFeedCache,
  withQueryClient,
  type TestMount,
} from "./tests/render-session.test-fixture";

vi.mock("./useSessionStreamSSE", () => ({
  useSessionStreamSSE: vi.fn(),
}));

function Harness() {
  useSessionStreamCacheSync({
    enabled: true,
    urlBuilder: () => "/api/sessions/stream",
    queryKey: FEED_QUERY_KEY,
  });
  return null;
}

function folder(id: string, name: string, sortOrder: number, extra: Partial<CatalogState["folders"][number]> = {}) {
  return { status: "open" as const, version: 1, archived: false, id, name, sortOrder, ...extra };
}

describe("useSessionStreamCacheSync", () => {
  let view: TestMount;

  function renderHarness(queryClient: QueryClient, harness: ComponentType = Harness) {
    view.render(withQueryClient(queryClient, createElement(harness)));
    return vi.mocked(useSessionStreamSSE).mock.calls[0][0];
  }

  beforeEach(() => {
    view = mountTestRoot();
    vi.mocked(useSessionStreamSSE).mockClear();
    useDashboardStore.getState().reset();
  });

  afterEach(() => {
    view.dispose();
  });

  it("applies live lifecycle transitions from the sessions stream without broad invalidation", () => {
    const queryClient = createTestQueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    seedFeedCache(queryClient, [{
      agentSessionId: "session-a",
      sessionType: "claude",
      status: "completed",
      reviewState: "needs_review",
      prompt: "preserved",
      createdAt: "2026-08-12T00:00:00Z",
    }]);

    const streamOptions = renderHarness(queryClient);
    streamOptions.onSessionUpdated?.({
      type: "session_updated",
      agent_session_id: "session-a",
      status: "running",
      review_state: "not_required",
      updated_at: "2026-08-12T00:01:00Z",
    });

    expect(cachedSessions<Record<string, unknown>>(queryClient)?.[0]).toMatchObject({
      status: "running",
      reviewState: "not_required",
      prompt: "preserved",
    });
    expect(invalidateQueries).not.toHaveBeenCalled();
  });

  it('syncs report SSE into the store, active summary and session cache while preserving omitted fields', () => {
    const queryClient = createTestQueryClient();
    const summary = { agentSessionId: 'report-session', status: 'running' as const, eventCount: 1 };
    seedFeedCache(queryClient, [summary]);
    activateSession(summary);
    const options = renderHarness(queryClient);
    const report = [{ key: 'one', kind: 'see' as const, title: '보고', card_numbers: [], context: '맥락', action: '읽어 줘', options: [], state: 'open' as const, answer: '', updated_at: 'now' }];
    options.onSessionUpdated?.({ type: 'session_updated', agent_session_id: summary.agentSessionId, persistent_report: report });
    expect(useDashboardStore.getState().persistentReports[summary.agentSessionId]).toBe(report);
    expect(useDashboardStore.getState().activeSessionSummary?.persistentReport).toEqual(report);
    expect(cachedSessions<{ persistentReport: unknown }>(queryClient)?.[0].persistentReport).toEqual(report);
    options.onSessionUpdated?.({ type: 'session_updated', agent_session_id: summary.agentSessionId, status: 'running' });
    expect(useDashboardStore.getState().persistentReports[summary.agentSessionId]).toBe(report);
    options.onSessionUpdated?.({ type: 'session_updated', agent_session_id: summary.agentSessionId, persistent_report: [] });
    expect(useDashboardStore.getState().persistentReports[summary.agentSessionId]).toEqual([]);
    expect(useDashboardStore.getState().activeSessionSummary?.persistentReport).toEqual([]);
  });

  it("applies a pre-subscription resume from the initial session_list snapshot", () => {
    const queryClient = createTestQueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const staleSession = {
      agentSessionId: "session-a",
      sessionType: "claude" as const,
      status: "completed" as const,
      reviewState: "needs_review" as const,
      prompt: "preserved",
      eventCount: 4,
      createdAt: "2026-08-12T00:00:00Z",
      llmModel: "old-model",
      metadata: [{ type: "branch", value: "old" }],
    };
    const unchangedSession = {
      agentSessionId: "session-b",
      sessionType: "claude" as const,
      status: "completed" as const,
      reviewState: "not_required" as const,
      eventCount: 2,
      createdAt: "2026-08-11T00:00:00Z",
    };
    seedFeedCache(queryClient, [staleSession, unchangedSession]);
    useDashboardStore.getState().setCatalog({
      folders: [],
      sessions: {},
      sessionList: [staleSession, unchangedSession],
    });
    activateSession(staleSession);

    const streamOptions = renderHarness(queryClient);
    streamOptions.onSessionList?.({
      type: "session_list",
      sessions: [{
        agentSessionId: "session-a",
        sessionType: "claude",
        status: "running",
        reviewState: "not_required",
        eventCount: 5,
        createdAt: "2026-08-12T00:00:00Z",
        prompt: "updated prompt",
        llmModel: "new-model",
        metadata: [{ type: "branch", value: "new" }],
      }],
      total: 1,
    });

    const cached = cachedSessions<typeof staleSession | typeof unchangedSession>(queryClient);
    expect(cached?.[0]).toMatchObject({
      status: "running",
      reviewState: "not_required",
      prompt: "updated prompt",
      eventCount: 5,
      llmModel: "new-model",
      metadata: [{ type: "branch", value: "new" }],
    });
    expect(cached?.[1]).toBe(unchangedSession);
    expect(useDashboardStore.getState().catalog?.sessionList?.[0]).toMatchObject({
      status: "running",
      reviewState: "not_required",
      prompt: "updated prompt",
      eventCount: 5,
      llmModel: "new-model",
      metadata: [{ type: "branch", value: "new" }],
    });
    expect(useDashboardStore.getState().catalog?.sessionList?.[1]).toBe(unchangedSession);
    expect(useDashboardStore.getState().activeSessionSummary).toMatchObject({
      status: "running",
      reviewState: "not_required",
      prompt: "updated prompt",
      eventCount: 5,
      llmModel: "new-model",
      metadata: [{ type: "branch", value: "new" }],
    });
    expect(invalidateQueries).not.toHaveBeenCalled();
  });

  it("ignores a stale initial session_list snapshot across cache, catalog, and active summary", () => {
    const queryClient = createTestQueryClient();
    const currentSession = {
      agentSessionId: "session-a",
      sessionType: "claude" as const,
      status: "running" as const,
      reviewState: "not_required" as const,
      prompt: "preserved",
      eventCount: 5,
      createdAt: "2026-08-12T00:00:00Z",
      updatedAt: "2026-08-12T00:02:00Z",
      lastEventId: 41,
    };
    const catalogSessionList = [currentSession];
    const cachedData = seedFeedCache(queryClient, [currentSession]);
    useDashboardStore.getState().setCatalog({
      folders: [],
      sessions: {},
      sessionList: catalogSessionList,
    });
    activateSession(currentSession);

    const streamOptions = renderHarness(queryClient);
    streamOptions.onSessionList?.({
      type: "session_list",
      sessions: [{
        agentSessionId: "session-a",
        sessionType: "claude",
        status: "completed",
        reviewState: "needs_review",
        eventCount: 4,
        createdAt: "2026-08-12T00:00:00Z",
        updatedAt: "2026-08-12T00:01:00Z",
        lastEventId: 40,
      }],
      total: 1,
    });

    expect(queryClient.getQueryData(FEED_QUERY_KEY)).toBe(cachedData);
    expect(useDashboardStore.getState().catalog?.sessionList).toBe(catalogSessionList);
    expect(useDashboardStore.getState().activeSessionSummary).toBe(currentSession);
  });

  it("applies folder rename, move, and delete snapshots to the store immediately", () => {
    const initialCatalog: CatalogState = {
      folders: [
        folder("parent", "Parent", 0, { parentFolderId: null }),
        folder("child", "Child", 0, { parentFolderId: "parent" }),
        folder("deleted", "Deleted", 1, { parentFolderId: null }),
      ],
      sessions: {},
    };
    const nextCatalog: CatalogState = {
      folders: [
        folder("parent", "Renamed Parent", 0, { parentFolderId: null }),
        folder("child", "Child", 1, { parentFolderId: null }),
      ],
      sessions: {},
    };

    useDashboardStore.getState().setCatalog(initialCatalog);
    const queryClient = createTestQueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");

    const streamOptions = renderHarness(queryClient);
    streamOptions.onCatalogUpdated?.({ type: "catalog_updated", catalog: nextCatalog, lastEventId: "7" });

    const catalog = useDashboardStore.getState().catalog;
    expect(catalog?.folders.map((folder) => folder.name)).toEqual(["Renamed Parent", "Child"]);
    expect(getChildFolders(catalog?.folders ?? [], "parent")).toEqual([]);
    expect(getChildFolders(catalog?.folders ?? [], null).map((folder) => folder.id)).toEqual(["parent", "child"]);
    const predicate = invalidateQueries.mock.calls[0]?.[0]?.predicate;
    expect(predicate?.({ queryKey: ["sessions", "ids", null, ["session-a"]] } as never)).toBe(false);
    expect(predicate?.({ queryKey: ["sessions", "feed", null] } as never)).toBe(true);
  });

  it("preserves bound and explicit-null project page ids from catalog snapshots", () => {
    const initialCatalog: CatalogState = {
      folders: [
        folder("bound", "Bound", 0, { parentFolderId: null, projectPageId: null }),
        folder("unbound", "Unbound", 1, { parentFolderId: null, projectPageId: "stale-page" }),
      ],
      sessions: {},
    };
    const nextCatalog: CatalogState = {
      folders: [
        folder("bound", "Bound", 0, { parentFolderId: null, projectPageId: "page-parent" }),
        folder("unbound", "Unbound", 1, { parentFolderId: null, projectPageId: null }),
      ],
      sessions: {},
    };

    useDashboardStore.getState().setCatalog(initialCatalog);
    const queryClient = createTestQueryClient();

    const streamOptions = renderHarness(queryClient);
    streamOptions.onCatalogUpdated?.({ type: "catalog_updated", catalog: nextCatalog, lastEventId: "8" });

    expect(
      useDashboardStore.getState().catalog?.folders.map(({ id, projectPageId }) => [id, projectPageId]),
    ).toEqual([
      ["bound", "page-parent"],
      ["unbound", null],
    ]);
  });

  it("merges a delta catalog event into the current sessions without replacing unrelated catalog data", () => {
    const sessionList = [{
      agentSessionId: "unchanged",
      sessionType: "claude",
      status: "running",
    }] as never[];
    const boardItems = [{
      id: "board-item",
      folderId: "folder-a",
      itemType: "session",
      itemId: "unchanged",
      x: 0,
      y: 0,
    }] as never[];
    useDashboardStore.getState().setCatalog({
      folders: [{ status: "open", version: 1, archived: false, id: "folder-a", name: "A", sortOrder: 0 }],
      sessions: {
        unchanged: { folderId: "folder-a", displayName: "Unchanged" },
        updated: { folderId: "folder-a", displayName: "Before" },
        removed: { folderId: "folder-a", displayName: "Remove me" },
      },
      boardItems,
      sessionList,
    });
    const queryClient = createTestQueryClient();

    const streamOptions = renderHarness(queryClient);
    streamOptions.onCatalogUpdated?.({
      type: "catalog_updated",
      folders: [{ status: "open", version: 1, archived: false, id: "folder-b", name: "B", sortOrder: 0 }],
      sessions_delta: {
        added: { folderId: "folder-b", displayName: "Added" },
        updated: { folderId: "folder-b", displayName: "After" },
        removed: null,
      },
      board_items_delta: {},
      lastEventId: "9",
    });

    const catalog = useDashboardStore.getState().catalog;
    expect(catalog).toMatchObject({
      folders: [{ status: "open", version: 1, archived: false, id: "folder-b", name: "B", sortOrder: 0 }],
      sessions: {
        unchanged: { folderId: "folder-a", displayName: "Unchanged" },
        updated: { folderId: "folder-b", displayName: "After" },
        added: { folderId: "folder-b", displayName: "Added" },
      },
    });
    expect(catalog?.sessions.removed).toBeUndefined();
    expect(catalog?.boardItems).toBe(boardItems);
    expect(catalog?.sessionList).toBe(sessionList);
  });

  it("requires both delta keys before accepting the new catalog contract", () => {
    const initialCatalog: CatalogState = {
      folders: [{ status: "open", version: 1, archived: false, id: "folder-a", name: "A", sortOrder: 0 }],
      sessions: {
        unchanged: { folderId: "folder-a", displayName: "Unchanged" },
      },
    };
    useDashboardStore.getState().setCatalog(initialCatalog);
    const queryClient = createTestQueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");

    const streamOptions = renderHarness(queryClient);
    streamOptions.onCatalogUpdated?.({
      type: "catalog_updated",
      folders: [{ status: "open", version: 1, archived: false, id: "folder-b", name: "B", sortOrder: 0 }],
      sessions_delta: {},
      board_items_delta: undefined,
    } as never);

    expect(useDashboardStore.getState().catalog).toBe(initialCatalog);
    expect(invalidateQueries).not.toHaveBeenCalled();
  });

  it("advances the replay cursor and forwards page_updated to generic consumers", () => {
    const onEventIdAdvance = vi.fn();
    const onStreamEvent = vi.fn();
    function PageEventHarness() {
      useSessionStreamCacheSync({
        enabled: true,
        urlBuilder: () => "/api/sessions/stream",
        queryKey: FEED_QUERY_KEY,
        onEventIdAdvance,
        onStreamEvent,
      });
      return null;
    }
    const queryClient = createTestQueryClient();

    const event = {
      type: "page_updated" as const,
      page_id: "page-1",
      version: 7,
      lastEventId: "19",
    };
    const streamOptions = renderHarness(queryClient, PageEventHarness);
    streamOptions.onPageUpdated?.(event);
    streamOptions.onEvent?.(event);

    expect(onEventIdAdvance).toHaveBeenCalledWith("19");
    expect(onStreamEvent).toHaveBeenCalledWith(event);
  });
});
