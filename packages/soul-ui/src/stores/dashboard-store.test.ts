import { describe, it, expect, beforeEach, vi } from "vitest";
import { QueryClient, type InfiniteData } from "@tanstack/react-query";
import {
  getRawDetailEventId,
  getRawReadAcknowledgementEventId,
  isSessionUnread,
  useDashboardStore,
} from "./dashboard-store";
import type { PendingChatSend } from "./dashboard-store-types";
import { flattenTree } from "../lib/flatten-tree";
import { projectPersistentChatDisplayMessages } from "../lib/persistent-jev-candidates";
import type { SessionPage } from "../hooks/session-stream-helpers";
import type {
  SessionSummary,
  CatalogState,
  SessionEvent,
  ProgressEvent,
  EventTreeNode,
  SoulSSEEvent,
  ToolNode,
  SessionNode,
  ResultNode,
} from "../shared/types";
import {
  at, complete, historyUser, interventionSent, jevCandidatesEvent, subagentStart, subagentStop, textDelta, textEnd,
  textStart, thinking, toolResult, toolStart, userMessage, wire,
} from "./event-fixtures.test-fixture";

function collectNodes(node: EventTreeNode | null, type?: EventTreeNode["type"]): EventTreeNode[] {
  if (!node) return [];
  const own = !type || node.type === type ? [node] : [];
  return [...own, ...node.children.flatMap((child) => collectNodes(child, type))];
}

const findTreeNode = (root: EventTreeNode | null, id: string): EventTreeNode | null =>
  collectNodes(root).find((node) => node.id === id) ?? null;

function feed(...events: SoulSSEEvent[]) {
  events.forEach((event, eventId) => useDashboardStore.getState().processEvent(event, eventId));
}

const displaySettings = (overrides: Record<string, unknown> = {}) => ({
  show_generation_separator: true,
  show_jev_candidates: true,
  show_character: true,
  animate_character: true,
  turn_usage_mode: "collapsed" as const,
  ...overrides,
});

const folder = (id: string, name: string, sortOrder: number, fields: Partial<CatalogState["folders"][number]> = {}) =>
  ({ status: "open" as const, version: 1, archived: false, id, name, sortOrder, ...fields });

describe("feed unread coordinate", () => {
  it("uses the semantic watermark when known, preserves 0, and keeps read ACK raw", () => {
    const base = {
      agentSessionId: "session-a",
      status: "running",
      eventCount: 0,
      lastEventId: 80,
      lastReadEventId: 70,
    } as SessionSummary;

    expect(isSessionUnread({ ...base, feedLastEventId: null })).toBe(true);
    expect(isSessionUnread({ ...base, feedLastEventId: 70 })).toBe(false);
    expect(isSessionUnread({ ...base, feedLastEventId: 71 })).toBe(true);
    expect(isSessionUnread({ ...base, feedLastEventId: 0, lastReadEventId: 0 })).toBe(false);
    expect(getRawDetailEventId({ ...base, feedLastEventId: 70 })).toBe(80);
    expect(getRawReadAcknowledgementEventId({ ...base, feedLastEventId: 70 })).toBe(70);
  });
});

describe("session-scoped search event focus", () => {
  it("associates the event with the selected session and clears it on session change", () => {
    const store = useDashboardStore.getState();
    store.setActiveSession("session-focus-a");
    useDashboardStore.getState().setFocusEventId(42);

    expect(useDashboardStore.getState()).toMatchObject({
      focusEventId: 42,
      focusEventSessionId: "session-focus-a",
    });

    useDashboardStore.getState().setActiveSession("session-focus-b");
    expect(useDashboardStore.getState()).toMatchObject({
      focusEventId: null,
      focusEventSessionId: null,
    });
  });

  it("gives repeated focus requests distinct IDs and advances the ID on store reset", () => {
    const initialRequestId = useDashboardStore.getState().focusEventRequestId;
    useDashboardStore.getState().setFocusEventId(7, "session-focus-a");
    const firstRequestId = useDashboardStore.getState().focusEventRequestId;
    useDashboardStore.getState().setFocusEventId(7, "session-focus-a");
    const secondRequestId = useDashboardStore.getState().focusEventRequestId;

    expect(firstRequestId).toBe(initialRequestId + 1);
    expect(secondRequestId).toBe(firstRequestId + 1);

    useDashboardStore.getState().reset();
    expect(useDashboardStore.getState().focusEventRequestId).toBe(secondRequestId + 1);
  });
});

describe("persistent session display settings", () => {
  it("stores character and turn usage settings for the active session", () => {
    useDashboardStore.getState().setActiveSession("persistent-session-settings");
    useDashboardStore.getState().setPersistentSessionDisplaySettings("persistent-session-settings",
      displaySettings({ show_character: false, animate_character: false, turn_usage_mode: "hidden" }));

    expect(useDashboardStore.getState().persistentSessionDisplaySettings).toEqual({
      sessionId: "persistent-session-settings",
      showGenerationSeparator: true,
      showJevCandidates: true,
      showCharacter: false,
      animateCharacter: false,
      showWorkDetails: false,
      turnUsageMode: "hidden",
    });
  });

  it("maps show_work_details to showWorkDetails and defaults to false when absent", () => {
    useDashboardStore.getState().setPersistentSessionDisplaySettings("persistent-session-settings",
      displaySettings({ show_work_details: true }));
    expect(useDashboardStore.getState().persistentSessionDisplaySettings?.showWorkDetails).toBe(true);

    useDashboardStore.getState().setPersistentSessionDisplaySettings("persistent-session-settings", displaySettings());
    expect(useDashboardStore.getState().persistentSessionDisplaySettings?.showWorkDetails).toBe(false);
  });
});
// === QueryClient 테스트 헬퍼 ===

/** addOptimisticSession 테스트용 QueryClient 생성 */
function makeTestQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/** QueryClient에 특정 세션 목록 queryKey로 초기 데이터를 시드 */
function seedQueryClientAt(qc: QueryClient, queryKey: readonly unknown[], sessions: SessionSummary[]) {
  qc.setQueryData<InfiniteData<SessionPage>>(queryKey, {
    pages: [{ sessions, total: sessions.length }],
    pageParams: [0],
  });
}

const seedQueryClient = (qc: QueryClient, sessions: SessionSummary[]) => seedQueryClientAt(qc, ["sessions"], sessions);

/** QueryClient 특정 queryKey 캐시에서 세션 목록 조회 */
function getQuerySessionsAt(qc: QueryClient, queryKey: readonly unknown[]): SessionSummary[] {
  const data = qc.getQueryData<InfiniteData<SessionPage>>(queryKey);
  return data?.pages.flatMap((p) => p.sessions) ?? [];
}

const getQuerySessions = (qc: QueryClient) => getQuerySessionsAt(qc, ["sessions"]);

describe("dashboard-store", () => {
  beforeEach(() => {
    useDashboardStore.getState().reset();
  });

  describe("active session", () => {
    it("should set active session and clear tree", () => {
      feed(userMessage(), textStart());
      expect(useDashboardStore.getState().tree).not.toBeNull();

      useDashboardStore.getState().setActiveSession("sess-abc");
      expect(useDashboardStore.getState().activeSessionKey).toBe("sess-abc");
      expect(useDashboardStore.getState().tree).toBeNull();
      expect(useDashboardStore.getState().lastEventId).toBe(0);
    });

    it("should clear active session when set to null", () => {
      useDashboardStore.getState().setActiveSession("sess-abc");
      useDashboardStore.getState().setActiveSession(null);
      expect(useDashboardStore.getState().activeSessionKey).toBeNull();
    });

    it.each([
      ["board document", "setActiveBoardDocument", "doc-1", "activeBoardDocumentId"],
      ["custom view", "setActiveCustomView", "view-1", "activeCustomViewId"],
    ] as const)("should clear %s overlay when reselecting the active session", (_label, open, id, field) => {
      const store = useDashboardStore.getState();
      store.setActiveSession("sess-abc");
      store[open](id);

      useDashboardStore.getState().setActiveSession("sess-abc");

      const state = useDashboardStore.getState();
      expect(state.activeSessionKey).toBe("sess-abc");
      expect(state[field]).toBeNull();
      expect(state.activeRightTab).toBe("chat");
    });

    it("should keep board document selection semantics while a session stays active", () => {
      const store = useDashboardStore.getState();
      store.setActiveSession("sess-abc");

      store.setActiveBoardDocument("doc-1");
      expect(useDashboardStore.getState().activeSessionKey).toBe("sess-abc");
      expect(useDashboardStore.getState().activeBoardDocumentId).toBe("doc-1");
      expect(useDashboardStore.getState().activeCustomViewId).toBeNull();
      expect(useDashboardStore.getState().activeRightTab).toBe("chat");

      store.setActiveBoardDocument("doc-2");
      expect(useDashboardStore.getState().activeSessionKey).toBe("sess-abc");
      expect(useDashboardStore.getState().activeBoardDocumentId).toBe("doc-2");
      expect(useDashboardStore.getState().activeCustomViewId).toBeNull();
      expect(useDashboardStore.getState().activeRightTab).toBe("chat");
    });

    it("should not rewrite selected folder when selecting a session", () => {
      useDashboardStore.getState().setCatalog({
        folders: [
          folder("folder-a", "Folder A", 0),
          folder("folder-b", "Folder B", 1),
        ],
        sessions: {
          "sess-b": { folderId: "folder-b", displayName: null },
        },
      });
      useDashboardStore.getState().selectFolder("folder-a");

      useDashboardStore.getState().setActiveSession("sess-b");

      const state = useDashboardStore.getState();
      expect(state.activeSessionKey).toBe("sess-b");
      expect(state.selectedFolderId).toBe("folder-a");
      expect(state.viewMode).toBe("folder");
    });
  });

  // === SSE 이벤트 처리: 텍스트 카드 ===

  describe("processEvent - text card lifecycle", () => {
    it("should create text node on text_start", () => {
      feed(userMessage(), textStart());

      const tree = useDashboardStore.getState().tree;
      expect(tree).not.toBeNull();
      const textNodes = collectNodes(tree, "text");
      expect(textNodes).toHaveLength(1);
      expect(textNodes[0].id).toBe("text-1");
      expect(textNodes[0].content).toBe("");
      expect(textNodes[0].completed).toBe(false);
      expect(useDashboardStore.getState().lastEventId).toBe(1);
    });

    it("should accumulate text on text_delta", () => {
      feed(userMessage(), textStart(), textDelta("Hello "), textDelta("World"));

      const textNode = findTreeNode(useDashboardStore.getState().tree, "text-1");
      expect(textNode?.content).toBe("Hello World");
      expect(textNode?.completed).toBe(false);
    });

    it("should mark completed on text_end", () => {
      feed(userMessage(), textStart(), textDelta("Done"), textEnd());

      const textNode = findTreeNode(useDashboardStore.getState().tree, "text-1");
      expect(textNode?.content).toBe("Done");
      expect(textNode?.completed).toBe(true);
      expect(useDashboardStore.getState().lastEventId).toBe(3);
    });
  });

  // === SSE 이벤트 처리: 도구 카드 ===

  describe("processEvent - tool card lifecycle", () => {
    it("should create tool node on tool_start", () => {
      const { processEvent } = useDashboardStore.getState();
      feed(userMessage(), textStart());

      processEvent(toolStart("Read", "toolu_abc", { file_path: "/test.ts" }), 10);

      const toolNode = findTreeNode(useDashboardStore.getState().tree, "tool-10");
      expect(toolNode).not.toBeNull();
      expect(toolNode!.type).toBe("tool");
      expect((toolNode as ToolNode).toolName).toBe("Read");
      expect((toolNode as ToolNode).toolInput).toEqual({ file_path: "/test.ts" });
      expect((toolNode as ToolNode).toolUseId).toBe("toolu_abc");
      expect(toolNode!.completed).toBe(false);
    });

    it("should complete tool node on tool_result", () => {
      feed(
        userMessage(), textStart(), toolStart("Bash", "toolu_bash1", { command: "ls" }),
        toolResult("Bash", "file1.txt\nfile2.txt", "toolu_bash1"),
      );

      const toolNode = findTreeNode(useDashboardStore.getState().tree, "tool-2");
      expect((toolNode as ToolNode).toolResult).toBe("file1.txt\nfile2.txt");
      expect((toolNode as ToolNode).isError).toBe(false);
      expect(toolNode?.completed).toBe(true);
    });

    it("should handle tool error", () => {
      feed(
        userMessage(), textStart(), toolStart("Bash", "toolu_bash2", { command: "invalid" }),
        toolResult("Bash", "command not found", "toolu_bash2", true),
      );

      const toolNode = findTreeNode(useDashboardStore.getState().tree, "tool-2");
      expect((toolNode as ToolNode).isError).toBe(true);
      expect(toolNode?.completed).toBe(true);
    });

    it("tool_start → root.children에 배치", () => {
      const { processEvent } = useDashboardStore.getState();
      feed(userMessage(), textStart());
      processEvent(toolStart("Read"), 42);

      const tree = useDashboardStore.getState().tree!;
      const toolNode = findTreeNode(tree, "tool-42");
      expect(toolNode).not.toBeNull();

      // Phase 2-A 평탄화: 모든 노드는 root.children에 시간순 push
      const userMsg = tree.children[0];
      expect(userMsg.type).toBe("user_message");
      expect(tree.children.some(c => c.id === "tool-42")).toBe(true);

      // 에러 노드 없음
      const errorNodes = collectNodes(tree, "error");
      expect(errorNodes).toHaveLength(0);
    });

    it("tool_result without tool_use_id is silently ignored (no fallback matching)", () => {
      const { processEvent } = useDashboardStore.getState();
      feed(userMessage(), textStart());

      processEvent(toolStart("Bash", "tu1", { command: "echo hello" }), 10);

      processEvent(toolResult("Bash", "hello"), 11);

      const toolNodes = collectNodes(useDashboardStore.getState().tree, "tool");
      expect(toolNodes).toHaveLength(1);
      // tool_use_id가 없는 tool_result는 매칭 실패 → tool은 미완료 상태 유지
      expect(toolNodes[0].completed).toBe(false);
      expect((toolNodes[0] as ToolNode).toolResult).toBeUndefined();
    });

    it("tool_result with matching tool_use_id completes the tool", () => {
      feed(userMessage(), textStart(), toolStart("Bash", "tu1"), toolResult("Bash", "done", "tu1"));

      const toolNodes = collectNodes(useDashboardStore.getState().tree, "tool");
      expect(toolNodes).toHaveLength(1);
      expect(toolNodes[0].completed).toBe(true);
      expect((toolNodes[0] as ToolNode).toolResult).toBe("done");
    });
  });

  // === 무시되는 이벤트 ===

  describe("processEvent - ignored events", () => {
    it("should update lastEventId for unhandled event types", () => {
      const event: ProgressEvent = { type: "progress", text: "working..." };
      useDashboardStore.getState().processEvent(event, 99);

      expect(useDashboardStore.getState().tree).toBeNull();
      expect(useDashboardStore.getState().lastEventId).toBe(99);
    });
  });

  // === 복합 시나리오 ===

  describe("mixed card sequence", () => {
    it("should handle interleaved text and tool cards", () => {
      feed(
        userMessage(), textStart(), textDelta("Analyzing..."), textEnd(),
        toolStart("Bash", "toolu_bash1", { command: "ls" }), toolResult("Bash", "ok", "toolu_bash1"), textStart(),
        textDelta("Done!"),
      );

      const tree = useDashboardStore.getState().tree!;
      const textNodes = collectNodes(tree, "text");
      expect(textNodes).toHaveLength(2);
      expect(textNodes[0].id).toBe("text-1");
      expect(textNodes[0].completed).toBe(true);
      expect(textNodes[1].id).toBe("text-6");
      expect(textNodes[1].completed).toBe(false);

      const toolNodes = collectNodes(tree, "tool");
      expect(toolNodes).toHaveLength(1);
      expect(toolNodes[0].id).toBe("tool-4");
      expect(toolNodes[0].completed).toBe(true);
      expect((toolNodes[0] as ToolNode).toolUseId).toBe("toolu_bash1");

      const userMsg = tree.children[0];
      expect(userMsg.type).toBe("user_message");
      expect(tree.children.some((c) => c.id === "tool-4")).toBe(true);
    });
  });

  // === 트리 구조 검증 ===

  describe("tree structure", () => {
    it("user_message is root's child", () => {
      const { processEvent } = useDashboardStore.getState();
      processEvent(userMessage("hello"), 1);

      const tree = useDashboardStore.getState().tree!;
      expect(tree.type).toBe("session");
      expect(tree.children).toHaveLength(1);
      expect(tree.children[0].type).toBe("user_message");
      expect(tree.children[0].content).toBe("hello");
    });

    it("Phase 2-A 평탄화: text는 root.children에 user_message와 형제로 push", () => {
      feed(userMessage(), textStart());

      const tree = useDashboardStore.getState().tree!;
      expect(tree.children).toHaveLength(2);
      expect(tree.children[0].type).toBe("user_message");
      expect(tree.children[1].type).toBe("text");
    });

    it("Phase 2-A 평탄화: tool은 root.children에 push", () => {
      feed(userMessage(), textStart(), toolStart("Bash"));

      const tree = useDashboardStore.getState().tree!;
      expect(tree.children.some(c => c.type === "tool")).toBe(true);
    });

    it("Phase 2-A 평탄화: complete은 root.children에 push", () => {
      feed(userMessage(), complete());

      const tree = useDashboardStore.getState().tree!;
      expect(tree.children.some((c) => c.type === "complete")).toBe(true);
    });

    it("intervention is root's child (sibling of user_message)", () => {
      feed(userMessage(), interventionSent({ user: "admin", text: "stop" }));

      const tree = useDashboardStore.getState().tree!;
      expect(tree.children).toHaveLength(2);
      expect(tree.children[0].type).toBe("user_message");
      expect(tree.children[1].type).toBe("intervention");
    });

    it("resume creates a sibling user_message", () => {
      feed(userMessage("first"), textStart(), textEnd(), complete(), userMessage("resume"), textStart());

      const tree = useDashboardStore.getState().tree!;
      const userMsgs = tree.children.filter((c) => c.type === "user_message");
      expect(userMsgs).toHaveLength(2);
      expect(userMsgs[0].content).toBe("first");
      expect(userMsgs[1].content).toBe("resume");

      // Phase 2-A 평탄화: text-5는 root.children에 push (두 번째 user_message와 형제)
      expect(tree.children.some((c) => c.id === "text-5")).toBe(true);
    });

    it("session event sets root sessionId", () => {
      const { processEvent } = useDashboardStore.getState();
      processEvent({ type: "session", session_id: "s1" } as SessionEvent, 1);

      const tree = useDashboardStore.getState().tree!;
      expect((tree as SessionNode).sessionId).toBe("s1");
    });
  });

  // === New Session 모달 ===

  describe("openNewSessionModal / closeNewSessionModal", () => {
    it("should open and close the new session modal", () => {
      expect(useDashboardStore.getState().isNewSessionModalOpen).toBe(false);

      useDashboardStore.getState().openNewSessionModal();
      expect(useDashboardStore.getState().isNewSessionModalOpen).toBe(true);

      useDashboardStore.getState().closeNewSessionModal();
      expect(useDashboardStore.getState().isNewSessionModalOpen).toBe(false);
    });

    it("should keep and clear new session defaults", () => {
      const defaults = { folderId: "folder-parent", nodeId: "node-parent", agentId: "agent-parent", modelPreset: "preset-parent" };
      useDashboardStore.getState().openNewSessionModal({ ...defaults });

      expect(useDashboardStore.getState().newSessionDefaults).toEqual(defaults);

      useDashboardStore.getState().closeNewSessionModal();
      expect(useDashboardStore.getState().newSessionDefaults).toBeNull();
    });
  });

  // === addOptimisticSession ===

  describe("addOptimisticSession", () => {
    it("should add session and set it as active", () => {
      const qc = makeTestQueryClient();
      useDashboardStore.getState().addOptimisticSession(qc, "sess-new", "hello");
      const state = useDashboardStore.getState();

      expect(state.activeSessionSummary?.agentSessionId).toBe("sess-new");
      expect(state.activeSessionSummary?.prompt).toBe("hello");
      expect(state.activeSessionKey).toBe("sess-new");
    });

    it("should not duplicate session if already exists", () => {
      const qc = makeTestQueryClient();
      seedQueryClient(qc, [{ agentSessionId: "sess-new", status: "running", eventCount: 0, createdAt: "2026-01-01T00:00:00Z", prompt: "hello" }]);

      useDashboardStore.getState().addOptimisticSession(qc, "sess-new", "hello again");

      expect(getQuerySessions(qc)).toHaveLength(1);
    });
  });

  // === clearTree ===

  describe("clearTree", () => {
    it("should clear tree and related state", () => {
      feed(userMessage(), textStart(), textDelta("content"), { type: "session", session_id: "s1" } as SessionEvent);
      expect(useDashboardStore.getState().tree).not.toBeNull();
      expect(useDashboardStore.getState().lastEventId).toBeGreaterThan(0);

      useDashboardStore.getState().clearTree();
      const state = useDashboardStore.getState();

      expect(state.tree).toBeNull();
      expect(state.treeVersion).toBe(0);
      expect(state.lastEventId).toBe(0);
    });

    it("should not affect activeSessionKey", () => {
      useDashboardStore.getState().setActiveSession("sess-abc");
      feed(userMessage(), textStart());

      useDashboardStore.getState().clearTree();

      expect(useDashboardStore.getState().activeSessionKey).toBe("sess-abc");
    });
  });

  // === 낙관적 세션 추가 ===

  describe("addOptimisticSession", () => {
    it("should prepend new session to queryClient cache", () => {
      const qc = makeTestQueryClient();
      seedQueryClient(qc, [
        { agentSessionId: "sess-old", status: "completed", eventCount: 10, createdAt: "2026-01-01T00:00:00Z" },
      ]);

      useDashboardStore.getState().addOptimisticSession(qc, "sess-new", "hello");
      const sessions = getQuerySessions(qc);

      expect(sessions).toHaveLength(2);
      expect(sessions[0].agentSessionId).toBe("sess-new");
      expect(sessions[0].status).toBe("running");
      expect(sessions[0].eventCount).toBe(0);
      expect(sessions[0].prompt).toBe("hello");
      expect(sessions[1].agentSessionId).toBe("sess-old");
    });

    it("should not duplicate if session already exists in cache", () => {
      const qc = makeTestQueryClient();
      seedQueryClient(qc, [
        { agentSessionId: "sess-abc", status: "running", eventCount: 3, createdAt: "2026-01-01T00:00:00Z" },
      ]);

      useDashboardStore.getState().addOptimisticSession(qc, "sess-abc", "dup");
      expect(getQuerySessions(qc)).toHaveLength(1);
    });

    it("should assign folderId in catalog.sessions when folderId is provided", () => {
      useDashboardStore.getState().setCatalog({ folders: [folder("folder-1", "Test Folder", 0)], sessions: {} });

      const qc = makeTestQueryClient();
      useDashboardStore.getState().addOptimisticSession(qc, "sess-folder", "hi", "folder-1");
      const state = useDashboardStore.getState();

      expect(state.catalog?.sessions["sess-folder"]).toEqual({ folderId: "folder-1", displayName: null });
      // activeSessionSummary로 새 세션 확인
      expect(state.activeSessionSummary?.agentSessionId).toBe("sess-folder");
    });

    it("should not modify catalog.sessions when folderId is null/undefined", () => {
      const catalog: CatalogState = {
        folders: [folder("folder-1", "Test Folder", 0)],
        sessions: { "sess-existing": { folderId: "folder-1", displayName: null } },
      };
      useDashboardStore.getState().setCatalog(catalog);

      const qc = makeTestQueryClient();
      useDashboardStore.getState().addOptimisticSession(qc, "sess-no-folder", "hi");
      const state = useDashboardStore.getState();

      // 기존 catalog.sessions는 그대로, 새 세션에 대한 할당은 없음
      expect(state.catalog?.sessions["sess-no-folder"]).toBeUndefined();
      expect(state.catalog?.sessions["sess-existing"]).toEqual({ folderId: "folder-1", displayName: null });
    });

    it("should include nodeId when provided", () => {
      const qc = makeTestQueryClient();
      useDashboardStore.getState().addOptimisticSession(qc, "sess-node", "hi", null, "node-n");

      expect(useDashboardStore.getState().activeSessionSummary?.agentSessionId).toBe("sess-node");
      expect(useDashboardStore.getState().activeSessionSummary?.nodeId).toBe("node-n");
    });

    it("should include agent backend when provided", () => {
      const qc = makeTestQueryClient();
      seedQueryClient(qc, []);

      useDashboardStore.getState().addOptimisticSession(
        qc, "sess-backend", "hi", "folder-1", "node-1", "codex-default", "Codex Default",
        "/api/nodes/node-1/agents/codex-default/portrait", "codex",
      );

      expect(useDashboardStore.getState().activeSessionSummary?.backend).toBe("codex");
      expect(getQuerySessions(qc)[0].backend).toBe("codex");
    });

    it("should only prepend a folder-scoped optimistic session to matching folder caches", () => {
      const qc = makeTestQueryClient();
      const feedKey = ["sessions", "feed", null] as const;
      const folderAKey = ["sessions", "folder", "folder-A"] as const;
      const folderBKey = ["sessions", "folder", "folder-B"] as const;
      seedQueryClientAt(qc, feedKey, []);
      seedQueryClientAt(qc, folderAKey, []);
      seedQueryClientAt(qc, folderBKey, []);

      useDashboardStore.getState().addOptimisticSession(qc, "sess-folder-a", "hi", "folder-A");

      expect(getQuerySessionsAt(qc, feedKey).map((s) => s.agentSessionId)).toEqual(["sess-folder-a"]);
      expect(getQuerySessionsAt(qc, folderAKey).map((s) => s.agentSessionId)).toEqual(["sess-folder-a"]);
      expect(getQuerySessionsAt(qc, folderBKey)).toHaveLength(0);
    });

    it("should not prepend an excluded-folder optimistic session to the feed cache", () => {
      const qc = makeTestQueryClient();
      const feedKey = ["sessions", "feed", null] as const;
      const hiddenFolderKey = ["sessions", "folder", "hidden-folder"] as const;
      seedQueryClientAt(qc, feedKey, []);
      seedQueryClientAt(qc, hiddenFolderKey, []);
      useDashboardStore.getState().setCatalog({
        folders: [folder("hidden-folder", "Hidden", 0, { settings: { excludeFromFeed: true } })],
        sessions: {},
      });

      useDashboardStore.getState().addOptimisticSession(qc, "sess-hidden", "hi", "hidden-folder");

      expect(getQuerySessionsAt(qc, feedKey)).toHaveLength(0);
      expect(getQuerySessionsAt(qc, hiddenFolderKey).map((s) => s.agentSessionId)).toEqual(["sess-hidden"]);
    });

    it("should not include nodeId when not provided", () => {
      const qc = makeTestQueryClient();
      useDashboardStore.getState().addOptimisticSession(qc, "sess-no-node", "hi");

      expect(useDashboardStore.getState().activeSessionSummary?.agentSessionId).toBe("sess-no-node");
      expect(useDashboardStore.getState().activeSessionSummary?.nodeId).toBeUndefined();
    });

    it("should place session in correct folder via catalog assignment", () => {
      useDashboardStore.getState().setCatalog({ folders: [folder("folder-1", "Test Folder", 0)], sessions: {} });

      const qc = makeTestQueryClient();
      // queryClient에 빈 페이지를 시드해야 setQueriesData updater가 동작함
      seedQueryClient(qc, []);
      useDashboardStore.getState().addOptimisticSession(qc, "sess-in-folder", "hi", "folder-1");
      const updatedCatalog = useDashboardStore.getState().catalog;

      expect(updatedCatalog?.sessions["sess-in-folder"]?.folderId).toBe("folder-1");
      expect(getQuerySessions(qc).map((s) => s.agentSessionId)).toContain("sess-in-folder");
    });

    it.each([
      ["to the new session's folder", "other-folder", "folder-1"],
      ["to null when folderId is null (uncategorized)", "folder-1", null],
    ] as const)("should switch selectedFolderId %s", (_label, initialFolderId, folderId) => {
      useDashboardStore.getState().selectFolder(initialFolderId);
      expect(useDashboardStore.getState().selectedFolderId).toBe(initialFolderId);

      const qc = makeTestQueryClient();
      useDashboardStore.getState().addOptimisticSession(qc, "sess-new", "hi", folderId);

      const state = useDashboardStore.getState();
      expect(state.selectedFolderId).toBe(folderId);
      expect(state.viewMode).toBe("folder");
      expect(state.leftNavigationMode).toBe("folders");
    });

    it("should not change selectedFolderId when folderId is undefined", () => {
      // 초기 폴더 선택: 'folder-1'
      useDashboardStore.getState().selectFolder("folder-1");
      expect(useDashboardStore.getState().selectedFolderId).toBe("folder-1");

      // folderId 인자 생략 (undefined)
      const qc = makeTestQueryClient();
      useDashboardStore.getState().addOptimisticSession(qc, "sess-new", "hi");

      expect(useDashboardStore.getState().selectedFolderId).toBe("folder-1");
    });
  });

  // === R4: 서브에이전트 이벤트 무시 ===

  describe("processEvent - R4: subagent events ignored", () => {
    it("subagent_start is silently ignored (no node created)", () => {
      feed(
        userMessage(), textStart(), toolStart("Task", "toolu_task_1", { subagent_type: "Explore" }), subagentStart(),
      );

      const tree = useDashboardStore.getState().tree!;
      // No error nodes
      expect(collectNodes(tree, "error")).toHaveLength(0);
      // Task tool is still there with no children
      const taskNode = findTreeNode(tree, "tool-2");
      expect(taskNode).not.toBeNull();
      expect(taskNode?.children).toHaveLength(0);
    });

    it("subagent_stop is silently ignored", () => {
      feed(userMessage(), textStart(), toolStart("Task", "toolu_task_1"), subagentStart(), subagentStop());

      const tree = useDashboardStore.getState().tree!;
      expect(collectNodes(tree, "error")).toHaveLength(0);
    });
  });

  describe("processEvent - thinking + text lifecycle", () => {
    it("thinking 노드 생성 → user_message와 형제로 배치", () => {
      feed(userMessage(), thinking("Let me think..."));

      const tree = useDashboardStore.getState().tree!;
      // Phase 2-A 평탄화: thinking은 root.children에 user_message와 형제로 push
      expect(tree.children).toHaveLength(2);
      expect(tree.children[0].type).toBe("user_message");
      expect(tree.children[1].type).toBe("thinking");
      expect(tree.children[1].content).toBe("Let me think...");
      expect(tree.children[1].id).toBe("thinking-1");
    });

    it("text_start가 독립 TextNode를 생성 (thinking과 형제)", () => {
      feed(userMessage(), thinking("Reasoning..."), textStart());

      const tree = useDashboardStore.getState().tree!;
      expect(tree.children).toHaveLength(3);
      expect(tree.children[0].type).toBe("user_message");
      expect(tree.children[1].type).toBe("thinking");
      expect(tree.children[2].type).toBe("text");
    });

    it("text_delta가 독립 TextNode의 content를 갱신", () => {
      feed(userMessage(), thinking("Deep thought"), textStart(), textDelta("Here is "), textDelta("the answer."));

      const textNode = findTreeNode(useDashboardStore.getState().tree, "text-2")!;
      expect(textNode.type).toBe("text");
      expect(textNode.content).toBe("Here is the answer.");
      // thinking 원문은 변경되지 않음
      const thinkingNode = findTreeNode(useDashboardStore.getState().tree, "thinking-1")!;
      expect(thinkingNode.content).toBe("Deep thought");
    });

    it("text_end가 독립 TextNode의 completed를 설정", () => {
      feed(userMessage(), thinking("Pondering"), textStart(), textDelta("Answer"), textEnd());

      const textNode = findTreeNode(useDashboardStore.getState().tree, "text-2")!;
      expect(textNode.completed).toBe(true);
      // thinking 노드의 completed는 true (생성 시 설정)
      const thinkingNode = findTreeNode(useDashboardStore.getState().tree, "thinking-1")!;
      expect(thinkingNode.completed).toBe(true);
    });

    it("tool_start → thinking과 형제로 배치", () => {
      feed(
        userMessage(), thinking("Planning to read file"), toolStart("Read", "toolu_read1", { file_path: "/test.ts" }),
      );

      const tree = useDashboardStore.getState().tree!;
      // Phase 2-A 평탄화: tool과 thinking 모두 root.children에 user_message와 형제
      expect(tree.children.some(c => c.type === "tool")).toBe(true);
      expect(tree.children.some(c => c.type === "thinking")).toBe(true);
    });

    it("thinking 없이 text_start → 독립 text 노드 생성", () => {
      feed(userMessage(), textStart(), textDelta("Direct text"), textEnd());

      const tree = useDashboardStore.getState().tree!;
      // Phase 2-A 평탄화: text 노드는 root.children에 push (collectNodes는 root에서 시작)
      const textNodes = collectNodes(tree, "text");
      expect(textNodes).toHaveLength(1);
      expect(textNodes[0].content).toBe("Direct text");
      expect(textNodes[0].completed).toBe(true);
    });

    it("text_start → 독립 text 노드 생성, text_delta로 activeTextTarget 갱신", () => {
      const { processEvent } = useDashboardStore.getState();
      feed(userMessage(), textStart());

      const tree = useDashboardStore.getState().tree!;
      const textNodes = collectNodes(tree, "text");
      expect(textNodes).toHaveLength(1);
      expect(textNodes[0].id).toBe("text-1");

      // text_delta는 activeTextTarget을 통해 정상 갱신
      processEvent(textDelta("hello"), 2);
      const updatedTextNode = findTreeNode(useDashboardStore.getState().tree, "text-1");
      expect(updatedTextNode?.content).toBe("hello");
    });

    it("연속 thinking 블록이 각각 독립 노드로 배치", () => {
      const { processEvent } = useDashboardStore.getState();
      processEvent(userMessage(), 0);

      // 첫 번째 thinking
      processEvent(thinking("First thought"), 1);
      processEvent(textStart(), 2);
      processEvent(textDelta("Response 1"), 3);
      processEvent(textEnd(), 4);

      processEvent(toolStart("Read", "toolu_1"), 5);
      processEvent(toolResult("Read", "file content", "toolu_1"), 6);

      // 두 번째 thinking
      processEvent(thinking("Second thought"), 7);
      processEvent(textStart(), 8);
      processEvent(textDelta("Response 2"), 9);
      processEvent(textEnd(), 10);

      const tree = useDashboardStore.getState().tree!;
      // Phase 2-A 평탄화: 모든 노드는 root.children에 평면 push
      const thinkingNodes = collectNodes(tree, "thinking");
      expect(thinkingNodes).toHaveLength(2);
      expect(thinkingNodes[0].content).toBe("First thought");
      expect(thinkingNodes[1].content).toBe("Second thought");

      const textNodes = collectNodes(tree, "text");
      expect(textNodes).toHaveLength(2);
      expect(textNodes[0].content).toBe("Response 1");
      expect(textNodes[1].content).toBe("Response 2");

      const toolNodes = collectNodes(tree, "tool");
      expect(toolNodes).toHaveLength(1);
      expect((toolNodes[0] as ToolNode).toolName).toBe("Read");
      expect(tree.children.some(c => c.type === "tool")).toBe(true);
    });
  });

  // === result 이벤트 ===

  describe("processEvent - result event", () => {
    it("result 이벤트가 root의 자식으로 배치", () => {
      const { processEvent } = useDashboardStore.getState();

      feed(userMessage(), textStart(), textEnd());

      processEvent(wire("result", {
        timestamp: 1000.0, success: true, output: "Task completed successfully",
        usage: { input_tokens: 1000, output_tokens: 500 }, total_cost_usd: 0.01,
      }), 3);

      const tree = useDashboardStore.getState().tree!;
      const resultNodes = collectNodes(tree, "result");
      expect(resultNodes).toHaveLength(1);
      expect(resultNodes[0].content).toBe("Task completed successfully");
      expect(resultNodes[0].timestamp).toBe(1000.0);
      expect((resultNodes[0] as ResultNode).usage).toEqual({ input_tokens: 1000, output_tokens: 500 });
      expect((resultNodes[0] as ResultNode).totalCostUsd).toBe(0.01);
    });
  });

  // === 세션 재오픈 무결성 ===

  describe("processEvent - session reopen integrity", () => {
    function replaySessionA() {
      feed(
        userMessage("Session A"), textStart(), textDelta("Analyzing..."), textEnd(),
        toolStart("Read", "tu-a1", { file_path: "/test.ts" }), toolResult("Read", "content", "tu-a1"), textStart(),
        textDelta("Done."), textEnd(), complete("Session A done"),
      );
    }

    function replaySessionB() {
      feed(userMessage("Session B"), textStart(), textDelta("Simple answer."), textEnd(), complete("Session B done"));
    }

    function snapshotTree(tree: EventTreeNode | null): Record<string, number> {
      const counts: Record<string, number> = {};
      for (const node of collectNodes(tree)) {
        counts[node.type] = (counts[node.type] ?? 0) + 1;
      }
      return counts;
    }

    it("A→B→A roundtrip: tree should match first load", () => {
      const { setActiveSession } = useDashboardStore.getState();

      // Session A: first load
      setActiveSession("sess-A");
      replaySessionA();
      const snapA1 = snapshotTree(useDashboardStore.getState().tree);

      // Switch to B
      setActiveSession("sess-B");
      replaySessionB();
      const snapB = snapshotTree(useDashboardStore.getState().tree);

      // B should differ from A (no tool nodes)
      expect(snapB["tool"]).toBeUndefined();
      expect(snapA1["tool"]).toBe(1);

      // Switch back to A (cache replay)
      setActiveSession("sess-A");
      replaySessionA();
      const snapA2 = snapshotTree(useDashboardStore.getState().tree);

      // A2 should match A1
      expect(snapA2).toEqual(snapA1);

      // No B nodes leaked into A
      const allNodes = collectNodes(useDashboardStore.getState().tree);
      const bNodeLeaks = allNodes.filter(n => n.content.includes("Session B"));
      expect(bNodeLeaks).toHaveLength(0);
    });

    it("fast switch: no duplicate nodes from incomplete replay", () => {
      const { setActiveSession } = useDashboardStore.getState();

      setActiveSession("sess-A");
      feed(userMessage("Session A"), textStart(), toolStart("Read", "tu-a1"));

      setActiveSession("sess-B");
      replaySessionB();

      // Immediately switch back to A — full replay
      setActiveSession("sess-A");
      replaySessionA();

      // Should have exactly 1 user_message and 1 tool (no leftover from partial replay)
      const tree = useDashboardStore.getState().tree!;
      const userNodes = collectNodes(tree, "user_message");
      const toolNodes = collectNodes(tree, "tool");
      expect(userNodes).toHaveLength(1);
      expect(toolNodes).toHaveLength(1);
    });

    it("same eventId across sessions: no type confusion", () => {
      const { processEvent, setActiveSession } = useDashboardStore.getState();

      setActiveSession("sess-A");
      feed(userMessage("A"), textStart());
      processEvent(toolStart("Read", "tu-a1"), 4);
      processEvent(toolResult("Read", "ok", "tu-a1"), 5);
      processEvent(complete(), 9);

      setActiveSession("sess-B");
      feed(userMessage("B"), textStart());
      processEvent(textEnd(), 3);
      processEvent(complete("B done"), 4);

      setActiveSession("sess-A");
      feed(userMessage("A"), textStart());
      processEvent(toolStart("Read", "tu-a1"), 4);
      processEvent(toolResult("Read", "ok", "tu-a1"), 5);
      processEvent(complete(), 9);

      const tree = useDashboardStore.getState().tree!;
      const toolNode = findTreeNode(tree, "tool-4");
      expect(toolNode).not.toBeNull();
      expect(toolNode!.type).toBe("tool");
      expect((toolNode as ToolNode).toolName).toBe("Read");
    });
  });

  // === 멀티턴 서브에이전트 ===

  describe("processEvent - multi-turn (subagent events ignored)", () => {
    it("멀티턴 시퀀스에서 subagent 이벤트가 무시되고 나머지가 정상 동작", () => {
      feed(
        userMessage("Load skill"), textStart(), toolStart("Skill", "tu-skill", { skill: "dialogue" }),
        toolResult("Skill", "ok", "tu-skill"), textDelta("Loaded."), textEnd(), complete("Skill loaded"),
        userMessage("Analyze"), textStart(), textDelta("Exploring..."), textEnd(),
        toolStart("Task", "tu-task1", { subagent_type: "Explore" }), subagentStart(), toolStart("Grep", "tu-sub-grep"),
        toolResult("Grep", "found", "tu-sub-grep"), subagentStop(), toolResult("Task", "Explored", "tu-task1"),
        textStart(), textDelta("Found results."), textEnd(), complete("Done"),
      );

      const tree = useDashboardStore.getState().tree!;

      // No error nodes
      expect(collectNodes(tree, "error")).toHaveLength(0);

      // Phase 2-A 평탄화: 두 턴의 user_message + 모든 tool/text가 root.children에 평면 push.
      // 두 user_message는 시간순으로 [0]·[N] 위치 (사이에 다른 노드들이 있음).
      const userMsgs = tree.children.filter(c => c.type === "user_message");
      expect(userMsgs).toHaveLength(2);
      expect(userMsgs[0].content).toBe("Load skill");
      expect(userMsgs[1].content).toBe("Analyze");

      // 모든 tool은 root.children에 평면 — turn 분리 없음. tool_use_id로 매칭만 검증.
      const allTools = collectNodes(tree, "tool");
      const skillTool = allTools.find(t => (t as ToolNode).toolName === "Skill");
      const taskTool = allTools.find(t => (t as ToolNode).toolName === "Task");
      const grepTool = allTools.find(t => (t as ToolNode).toolName === "Grep");
      expect(skillTool).toBeDefined();
      expect(taskTool).toBeDefined();
      expect(grepTool).toBeDefined();
    });

    it("tool은 Task tool의 자식으로 배치 (subagent 없이)", () => {
      feed(
        userMessage("Turn 1"), textStart(), textEnd(), complete(), userMessage("Turn 2"), textStart(), textEnd(),
        toolStart("Task", "tu-task"), toolStart("Grep", "tu-grep"), toolResult("Grep", "ok", "tu-grep"),
        toolResult("Task", "done", "tu-task"), complete(),
      );

      const tree = useDashboardStore.getState().tree!;

      // Should not crash, 2 user_message turns
      const userMsgs = tree.children.filter(c => c.type === "user_message");
      expect(userMsgs).toHaveLength(2);

      // Phase 2-A 평탄화: 모든 tool은 root.children에 평면 push, parent-child 트리 없음.
      const allTools = collectNodes(tree, "tool");
      expect(allTools.some(t => (t as ToolNode).toolName === "Task")).toBe(true);
      expect(allTools.some(t => (t as ToolNode).toolName === "Grep")).toBe(true);

      const errorNodes = collectNodes(tree, "error");
      expect(errorNodes).toHaveLength(0);
    });
  });

  // === 순차 서브에이전트 격리 ===

  describe("processEvent - sequential subagent isolation (R4)", () => {
    it("서브에이전트 내부 이벤트가 tool 노드에 배치, 후속 Task는 user_message에 배치", () => {
      feed(
        userMessage("Run tasks"), textStart(), textDelta("Planning..."), textEnd(),
        // Task-1
        toolStart("Task", "toolu_task_1", { prompt: "Explore" }), subagentStart(), toolStart("Grep", "toolu_grep"),
        toolResult("Grep", "found", "toolu_grep"), subagentStop(), toolResult("Task", "Explored", "toolu_task_1"),
        // Task-2: user_message level
        toolStart("Task", "toolu_task_2", { prompt: "Review" }),
      );

      const tree = useDashboardStore.getState().tree!;

      // Phase 2-A 평탄화: 모든 tool은 root.children에 평면 push (Task-1, Grep, Task-2 셋 다)
      const tools = collectNodes(tree, "tool");
      const taskTools = tools.filter(t => (t as ToolNode).toolName === "Task");
      expect(taskTools).toHaveLength(2);
      expect(tools.some(t => (t as ToolNode).toolName === "Grep")).toBe(true);

      // No error nodes
      expect(collectNodes(tree, "error")).toHaveLength(0);
    });
  });

  describe("processEvent - orphan error node insertion", () => {
    it("tool이 root.children에 배치", () => {
      feed(userMessage(), textStart(), toolStart("Read"));

      const tree = useDashboardStore.getState().tree!;
      // Phase 2-A 평탄화: tool은 root.children에 push
      expect(tree.children.some(c => c.type === "tool")).toBe(true);
      const toolNode = tree.children.find(c => c.type === "tool");
      expect((toolNode as ToolNode).toolName).toBe("Read");

      // 에러 노드 없음
      const errorNodes = collectNodes(tree, "error");
      expect(errorNodes).toHaveLength(0);
    });

    it("복수 tool이 모두 root.children에 push (Phase 2-A 평면)", () => {
      feed(userMessage(), textStart(), textStart(), toolStart("Read"));

      const tree = useDashboardStore.getState().tree!;

      // Phase 2-A 평탄화: tool은 root.children에 push (text 2개 + tool 1개 + user_message)
      const toolNodes = tree.children.filter(c => c.type === "tool");
      expect(toolNodes).toHaveLength(1);
      expect((toolNodes[0] as ToolNode).toolName).toBe("Read");
    });

    it("currentTurnNode 없이 thinking → root 직접 배치 (implicit turn 생성 안 함)", () => {
      const { processEvent } = useDashboardStore.getState();

      // user_message 없이 바로 thinking 이벤트
      processEvent(thinking("Analyzing..."), 0);

      const tree = useDashboardStore.getState().tree!;

      // implicit-turn 노드가 생성되지 않아야 함
      const userMsgs = collectNodes(tree, "user_message");
      expect(userMsgs).toHaveLength(0);

      // thinking이 root의 직접 자식
      const thinkingNodes = collectNodes(tree, "thinking");
      expect(thinkingNodes).toHaveLength(1);
      expect(thinkingNodes[0].content).toBe("Analyzing...");
      expect(tree.children.some(c => c.type === "thinking")).toBe(true);
    });

    it("currentTurnNode 없이 text_start → root 직접 배치 (implicit turn 생성 안 함)", () => {
      // user_message 없이 바로 text_start 이벤트
      feed(textStart(), textDelta("hello"));

      const tree = useDashboardStore.getState().tree!;

      // implicit-turn 노드가 생성되지 않아야 함
      const userMsgs = collectNodes(tree, "user_message");
      expect(userMsgs).toHaveLength(0);

      // text가 root의 직접 자식
      const textNode = findTreeNode(tree, "text-0")!;
      expect(textNode.content).toBe("hello");
      expect(tree.children.some(c => c.id === "text-0")).toBe(true);
    });
  });

  describe("reset", () => {
    it("should reset all state to initial values", () => {
      const { setActiveSession } = useDashboardStore.getState();

      setActiveSession("sess-abc");
      feed(userMessage(), textStart());
      useDashboardStore.getState().reset();
      const state = useDashboardStore.getState();

      expect(state.activeSessionKey).toBeNull();
      expect(state.tree).toBeNull();
      expect(state.lastEventId).toBe(0);
    });
  });

  // === Dedup 가드 테스트 ===

  describe("dedup guard", () => {
    it("processEvent should skip events with eventId <= lastEventId", () => {
      const store = useDashboardStore.getState();

      store.setActiveSession("sess-dedup");

      // 이벤트를 처리하여 lastEventId를 5로 설정
      store.processEvent(userMessage("hello", { user: "test" }), 5);
      expect(useDashboardStore.getState().lastEventId).toBe(5);

      // treeVersion 기록
      const versionBefore = useDashboardStore.getState().treeVersion;

      // eventId=3 (이미 처리된 것) → 건너뛰어야 함
      store.processEvent(textStart({ timestamp: 0 }), 3);

      // treeVersion이 변하지 않아야 함 (노드가 추가되지 않음)
      expect(useDashboardStore.getState().treeVersion).toBe(versionBefore);
      expect(useDashboardStore.getState().lastEventId).toBe(5); // 변하지 않음
    });

    it("processEvent should allow eventId=0 (history_sync)", () => {
      const store = useDashboardStore.getState();

      store.setActiveSession("sess-dedup2");

      // lastEventId를 10으로 설정
      store.processEvent(userMessage("hello", { user: "test" }), 10);
      expect(useDashboardStore.getState().lastEventId).toBe(10);

      // history_sync (eventId=0) → 건너뛰지 않아야 함
      store.processEvent(wire("history_sync", { last_event_id: 10, is_live: true }), 0);

      // lastEventId는 그대로 (history_sync는 eventId=0)
      // 중요한 것은 에러 없이 처리되는 것
      expect(useDashboardStore.getState().lastEventId).toBe(10);
    });

    it("processEvents batch should skip duplicate events", () => {
      const store = useDashboardStore.getState();

      store.setActiveSession("sess-batch");

      // lastEventId를 5로 설정
      store.processEvent(userMessage("hello", { user: "test" }), 5);

      const versionBefore = useDashboardStore.getState().treeVersion;

      // 배치: eventId 3, 4 (이미 처리됨) + 6, 7 (새 이벤트)
      store.processEvents([
        at(3, textStart({ timestamp: 0 })),
        at(4, textDelta("dup", { timestamp: 0 })),
        at(6, textStart({ timestamp: 0 })),
        at(7, textDelta("new", { timestamp: 0 })),
      ]);

      // lastEventId는 7이어야 함 (새 이벤트의 최대값)
      expect(useDashboardStore.getState().lastEventId).toBe(7);
      // treeVersion은 증가해야 함 (새 이벤트가 처리됨)
      expect(useDashboardStore.getState().treeVersion).toBeGreaterThan(versionBefore);
    });

    it("processEvents batch should handle history_sync with eventId=0", () => {
      const store = useDashboardStore.getState();

      store.setActiveSession("sess-sync");

      // lastEventId를 5로 설정
      store.processEvent(userMessage("hello", { timestamp: 0, user: "test" }), 5);

      // history_sync (eventId=0)를 배치로 처리 → 건너뛰지 않아야 함
      store.processEvents([at(0, wire("history_sync", { last_event_id: 5, is_live: true }))]);

      // 에러 없이 처리되고, processingCtx.historySynced가 true가 되어야 함
      expect(useDashboardStore.getState().processingCtx.historySynced).toBe(true);
    });

    it.each([
      ["system_message", { text: "init", timestamp: 0 }],
      ["compact", { trigger: "manual", message: "Context compacted" }],
    ] as const)("processEvents should not crash when %s is the first event (tree=null)", (type, fields) => {
      const store = useDashboardStore.getState();
      store.clearTree(); // tree=null, nodeMap=empty

      store.processEvents([at(1, wire(type, fields))]);

      const tree = useDashboardStore.getState().tree;
      expect(tree).not.toBeNull();
      expect(tree!.children).toHaveLength(1);
      expect(tree!.children[0].type).toBe(type);
    });
  });

  describe("reorderFolders", () => {
    const makeFolder = (id: string, name: string, sortOrder: number) =>
      folder(id, name, sortOrder, { createdAt: "2026-01-01T00:00:00Z" });

    it("시스템 폴더와 일반 폴더가 혼재할 때 reorderFolders 호출 후 시스템 폴더가 보존된다", () => {
      const store = useDashboardStore.getState();

      const systemFolder = makeFolder("sys-1", "⚙️ 클로드 코드 세션", 0);
      const folderA = makeFolder("folder-a", "Alpha", 1);
      const folderB = makeFolder("folder-b", "Beta", 2);
      const folderC = makeFolder("folder-c", "Gamma", 3);

      store.setCatalog({
        folders: [systemFolder, folderA, folderB, folderC],
        sessions: {},
      });

      // 일반 폴더를 역순으로 재정렬 (시스템 폴더 ID는 포함하지 않음)
      store.reorderFolders([
        { id: "folder-c", sortOrder: 0, parentFolderId: null },
        { id: "folder-b", sortOrder: 1, parentFolderId: null },
        { id: "folder-a", sortOrder: 2, parentFolderId: null },
      ]);

      const { catalog } = useDashboardStore.getState();
      expect(catalog).not.toBeNull();

      const folderIds = catalog!.folders.map((f) => f.id);
      // 시스템 폴더가 반드시 포함되어야 함
      expect(folderIds).toContain("sys-1");
      // 일반 폴더 3개 모두 포함
      expect(folderIds).toContain("folder-a");
      expect(folderIds).toContain("folder-b");
      expect(folderIds).toContain("folder-c");
      // 전체 개수 유지 (시스템 1 + 일반 3)
      expect(catalog!.folders).toHaveLength(4);

      // 재정렬된 일반 폴더의 sortOrder 확인
      const reorderedC = catalog!.folders.find((f) => f.id === "folder-c");
      const reorderedB = catalog!.folders.find((f) => f.id === "folder-b");
      const reorderedA = catalog!.folders.find((f) => f.id === "folder-a");
      expect(reorderedC!.sortOrder).toBe(0);
      expect(reorderedB!.sortOrder).toBe(1);
      expect(reorderedA!.sortOrder).toBe(2);
    });
  });

  describe("removeFolder", () => {
    it("부모 폴더 삭제 시 직접 자식 폴더를 루트로 승격한다", () => {
      const store = useDashboardStore.getState();

      store.setCatalog({
        folders: [
          folder("parent", "Parent", 0, { parentFolderId: null }),
          folder("child", "Child", 1, { parentFolderId: "parent" }),
        ],
        sessions: {},
      });

      store.removeFolder("parent");

      const child = useDashboardStore.getState().catalog?.folders.find((f) => f.id === "child");
      expect(child?.parentFolderId).toBeNull();
    });
  });

  // === catalog 자동 폴더 선택 가드 — store 사전 조건 회귀 테스트 ===
  // useSessionListProvider.ts L339의 guard 조건:
  //   store.selectedFolderId === null && !store.activeSessionKey && store.viewMode !== "feed"
  // 이 guard는 store의 폴더·뷰 상태에 의존하므로 상태 변경을 회귀 검증한다.

  describe("catalog 자동 폴더 선택 가드 — store 사전 조건 회귀 테스트", () => {
    it("left navigation mode defaults to folders and persists feed selection", () => {
      const store = useDashboardStore.getState();

      expect(store.leftNavigationMode).toBe("folders");

      store.setLeftNavigationMode("feed");

      const state = useDashboardStore.getState();
      expect(state.leftNavigationMode).toBe("feed");
      const persisted = useDashboardStore.persist.getOptions().partialize?.(state);
      expect(persisted).toMatchObject({ leftNavigationMode: "feed" });
    });

    it("selectFolder 호출 시 viewMode가 'folder'로 변경되고 selectedFolderId가 설정된다", () => {
      useDashboardStore.getState().selectFolder("folder-1");

      const state = useDashboardStore.getState();
      expect(state.viewMode).toBe("folder");
      expect(state.selectedFolderId).toBe("folder-1");
      expect(state.activeBoardContainer).toEqual({ kind: "folder", id: "folder-1" });
      expect(state.leftNavigationMode).toBe("folders");
    });

    it("폴더 보드를 열 때 선택과 렌더 대상이 같은 폴더를 가리킨다", () => {
      useDashboardStore.getState().selectFolder("folder-1");

      useDashboardStore.getState().openFolderWorkspace("rb-1", "folder-1");

      const state = useDashboardStore.getState();
      expect(state.selectedFolderId).toBe("rb-1");
      expect(state.activeBoardContainer).toEqual({ kind: "folder", id: "rb-1" });
      expect(state.viewMode).toBe("folder");
      expect(state.activeTab).toBe("folder");
      expect(state.leftNavigationMode).toBe("folders");
    });
  });

  describe("processHistoryEvents - 옵션 D 단일 트리 통합", () => {
    it("빈 events 배열 → addedCount 0, store 무영향", () => {
      const before = useDashboardStore.getState();
      const beforeTree = before.tree;
      const beforeLastEventId = before.lastEventId;

      const result = useDashboardStore.getState().processHistoryEvents([]);

      expect(result.addedCount).toBe(0);
      const after = useDashboardStore.getState();
      expect(after.tree).toBe(beforeTree);
      expect(after.lastEventId).toBe(beforeLastEventId);
    });

    it("activeTextTarget이 호출 후 복원됨 (라이브 text 스트림 격리)", () => {
      // Phase 2-A 평탄화 후: historyMode 토글은 폐기. activeTextTarget 격리만 try/finally로 보존.
      // 라이브 SSE로 진행 중인 text 시퀀스 시뮬레이션
      useDashboardStore.getState().processEvent(historyUser(), 100);
      useDashboardStore.getState().processEvent(textStart(), 101);
      const ctx = useDashboardStore.getState().processingCtx;
      const liveTextTarget = ctx.activeTextTarget;
      expect(liveTextTarget).not.toBeNull();

      // history 페이지 처리 (페이지에 다른 text_start 포함)
      useDashboardStore.getState().processHistoryEvents([
        at(50, historyUser("old-u")),
        at(51, textStart()),
      ]);

      // 라이브 text 노드가 보호되어야 함 (try/finally로 복원)
      expect(ctx.activeTextTarget).toBe(liveTextTarget);
    });

    it("동일 eventId 중복 호출 시 두 번째는 dedup으로 addedCount 0", () => {
      const events = [at(1000, historyUser())];

      const first = useDashboardStore.getState().processHistoryEvents(events);
      expect(first.addedCount).toBeGreaterThan(0);

      // 같은 eventId 두 번째 호출 — processEventsBatch 내부 `eventId <= lastEventId` dedup
      const second = useDashboardStore.getState().processHistoryEvents(events);
      expect(second.addedCount).toBe(0);
    });

    it("라이브 후보를 과거 이력 입력에 붙이고 재요청·표시 토글에서도 객체와 자리를 보존한다", () => {
      const sessionId = "session-pas-candidate-history";
      useDashboardStore.getState().setActiveSession(sessionId);
      useDashboardStore.getState().processEvent(jevCandidatesEvent("input-from-history"), 15);
      expect(flattenTree(useDashboardStore.getState().tree)).toEqual([]);

      const page = [at(10, wire("user_message", { timestamp: 10, text: "내 입력", input_id: "input-from-history" }))];
      expect(useDashboardStore.getState().processHistoryEvents(page).addedCount).toBeGreaterThan(0);
      const afterPage = flattenTree(useDashboardStore.getState().tree);
      expect(afterPage.map((message) => [message.treeNodeType, message.inputId ?? message.preparedInputId])).toEqual([
        ["user_message", "input-from-history"],
        ["persistent_jev_candidates", "input-from-history"],
      ]);
      const candidate = afterPage[1];

      expect(useDashboardStore.getState().processHistoryEvents(page).addedCount).toBe(0);
      const afterRepeat = flattenTree(useDashboardStore.getState().tree);
      expect(afterRepeat.map((message) => message.treeNodeId)).toEqual(afterPage.map((message) => message.treeNodeId));
      expect(afterRepeat[1]).toBe(candidate);

      const store = useDashboardStore.getState();
      store.setPersistentSessionDisplaySettings(sessionId, displaySettings());
      const hidden = projectPersistentChatDisplayMessages(afterRepeat, { show_generation_separator: false, show_jev_candidates: false });
      expect(hidden).toHaveLength(1);
      store.setPersistentSessionDisplaySettings(sessionId, displaySettings());
      const restored = projectPersistentChatDisplayMessages(afterRepeat, { show_generation_separator: true, show_jev_candidates: true });
      expect(restored[1]).toBe(candidate);
    });
  });

  // === 좌표 단위 통일 — grouped 차분 + atomic chatPrependedCount ===

  describe("processHistoryEvents - grouped 차분 + chatPrependedCount atomic", () => {
    function seedLiveTurn(userEventId: number, toolEventId: number, toolUseId: string) {
      useDashboardStore.getState().processEvent(historyUser("live-u"), userEventId);
      useDashboardStore.getState().processEvent(toolStart("Read", toolUseId), toolEventId);
    }

    it("케이스 A — 단순: 기존 [user, tool] + prepend [tool_new] → grouped 3, addedCount=1", () => {
      // 라이브 SSE: user(eventId=200) + tool(eventId=210)을 트리에 깐다
      seedLiveTurn(200, 210, "tu_live");

      const beforeChat = useDashboardStore.getState().chatPrependedCount;

      const events = [
        at(50, historyUser("old-u")),
        at(60, toolStart("Bash", "tu_old")),
      ];

      const result = useDashboardStore.getState().processHistoryEvents(events);
      // grouped: [user(old), tool(old), user(live), tool(live)] → grouped 4 (전·후 tool 비연속)
      // before grouped = 2, after grouped = 4 → addedCount=2
      expect(result.addedCount).toBeGreaterThan(0);
      const afterChat = useDashboardStore.getState().chatPrependedCount;
      expect(afterChat).toBe(beforeChat + result.addedCount);

      // cross-page 시간순 보존 (260508.03 fix invariant): root.children 의 eventId ASC 순서.
      // sorted insert 부재 시 push 순서대로 [user-msg-200, tool-210, user-msg-50, tool-60] 가
      // 되어 시간순이 깨진다. sorted insert 가 cross-page 시간순을 보장한다.
      const tree = useDashboardStore.getState().tree;
      expect(tree).not.toBeNull();
      const childrenIds = tree!.children.map((n) => n.id);
      expect(childrenIds).toEqual(["user-msg-50", "tool-60", "user-msg-200", "tool-210"]);
    });

    it("케이스 B (핵심) — tool 연속 병합: 기존 [tool] + prepend [tool, tool] → grouped 1, addedCount=0", () => {
      // 라이브: user_message(부모) + tool 1개
      seedLiveTurn(100, 110, "tu_1");

      const beforeChat = useDashboardStore.getState().chatPrependedCount;

      // prepend: 같은 부모(100)에 tool 2개 추가 → 트리에 tool 3개 연속(자식 순서로)
      // grouping은 형제 tool 메시지를 모두 1 group으로 합침
      // → grouped.length 변화 없음
      const events = [
        at(120, toolStart("Bash", "tu_2")),
        at(130, toolStart("Glob", "tu_3")),
      ];

      const result = useDashboardStore.getState().processHistoryEvents(events);

      // 핵심: messages는 2개 늘었지만 grouped는 변화 없음
      expect(result.addedCount).toBe(0);
      const afterChat = useDashboardStore.getState().chatPrependedCount;
      expect(afterChat).toBe(beforeChat);
    });

    it("케이스 C — 비연속: 기존 [user, tool] + prepend [user, tool] → grouped 4, addedCount=2", () => {
      seedLiveTurn(200, 210, "tu_live");

      const beforeChat = useDashboardStore.getState().chatPrependedCount;

      const events = [
        at(50, historyUser("old-u1")),
        at(60, toolStart("Bash", "tu_old1")),
        at(70, historyUser("old-u2")),
        at(80, toolStart("Glob", "tu_old2")),
      ];

      const result = useDashboardStore.getState().processHistoryEvents(events);
      // 새 user 2개와 새 tool 2개가 들어옴 (각자 다른 부모이므로 비연속)
      expect(result.addedCount).toBeGreaterThanOrEqual(2);
      const afterChat = useDashboardStore.getState().chatPrependedCount;
      expect(afterChat).toBe(beforeChat + result.addedCount);

      // cross-page 시간순 보존 (260508.03 fix invariant): root.children 의 eventId ASC 순서.
      const tree = useDashboardStore.getState().tree;
      expect(tree).not.toBeNull();
      const childrenIds = tree!.children.map((n) => n.id);
      expect(childrenIds).toEqual(["user-msg-50", "tool-60", "user-msg-70", "tool-80", "user-msg-200", "tool-210"]);
    });

    it("케이스 D — 빈 events: addedCount=0, chatPrependedCount 변화 없음", () => {
      const before = useDashboardStore.getState().chatPrependedCount;
      const result = useDashboardStore.getState().processHistoryEvents([]);
      expect(result.addedCount).toBe(0);
      expect(useDashboardStore.getState().chatPrependedCount).toBe(before);
    });

    it("케이스 E — dedup: 동일 eventId 두 번째 호출 시 addedCount=0, chatPrependedCount 불변", () => {
      const events = [at(5000, historyUser())];

      useDashboardStore.getState().processHistoryEvents(events);
      const afterFirst = useDashboardStore.getState().chatPrependedCount;

      const result = useDashboardStore.getState().processHistoryEvents(events);
      expect(result.addedCount).toBe(0);
      expect(useDashboardStore.getState().chatPrependedCount).toBe(afterFirst);
    });

    it("케이스 F — 세션 리셋: setActiveSession 호출 시 chatPrependedCount=0", () => {
      // 먼저 prepend 누적
      useDashboardStore.getState().processHistoryEvents([at(999, historyUser())]);
      expect(useDashboardStore.getState().chatPrependedCount).toBeGreaterThan(0);

      // 세션 전환
      useDashboardStore.getState().setActiveSession("sess-new");
      expect(useDashboardStore.getState().chatPrependedCount).toBe(0);
    });

    it("케이스 G — atomic 갱신: tree와 chatPrependedCount가 한 set() 안에서 갱신됨", () => {
      // 라이브 트리 셋업
      useDashboardStore.getState().processEvent(historyUser("live-u"), 100);

      const events = [at(50, historyUser("old-u"))];

      // subscribe로 알림 횟수 측정
      const listener = vi.fn();
      const unsubscribe = useDashboardStore.subscribe(listener);
      try {
        useDashboardStore.getState().processHistoryEvents(events);

        // 한 번의 알림으로 tree와 chatPrependedCount가 모두 갱신
        expect(listener).toHaveBeenCalledTimes(1);
        const state = useDashboardStore.getState();
        expect(state.chatPrependedCount).toBeGreaterThan(0);
        expect(state.tree).not.toBeNull();
      } finally {
        unsubscribe();
      }
    });

    it("케이스 H — 다중 페이지 prepend: 페이지 경계마다 시간순 보존", () => {
      // 라이브 SSE: u300, t310 (가장 최근)
      seedLiveTurn(300, 310, "tu_live");

      useDashboardStore.getState().processHistoryEvents([
        at(100, historyUser("mid-u")),
        at(110, toolStart("Bash", "tu_m")),
      ]);

      // 2차 prepend (가장 오래된 페이지): u10, t20
      useDashboardStore.getState().processHistoryEvents([
        at(10, historyUser("old-u")),
        at(20, toolStart("Glob", "tu_o")),
      ]);

      const tree = useDashboardStore.getState().tree;
      expect(tree).not.toBeNull();
      const childrenIds = tree!.children.map((n) => n.id);
      // 두 페이지 경계를 거쳐도 root.children 은 항상 eventId ASC 순서.
      expect(childrenIds).toEqual(["user-msg-10", "tool-20", "user-msg-100", "tool-110", "user-msg-300", "tool-310"]);
    });

    it("케이스 I — text_start prepend 시간순: handleTextStart 도 sorted insert", () => {
      // 라이브 text_start (eventId=400)
      const { processEvent } = useDashboardStore.getState();
      processEvent(textStart({ timestamp: 0 }), 400);

      // 과거 text_start (eventId=50) prepend
      const result = useDashboardStore.getState().processHistoryEvents([at(50, textStart({ timestamp: 0 }))]);
      // 빈 text_start는 트리에는 남지만 표시 행으로는 추가되지 않는다.
      expect(result.addedCount).toBe(0);

      const tree = useDashboardStore.getState().tree;
      expect(tree).not.toBeNull();
      const childrenIds = tree!.children.map((n) => n.id);
      // handleTextStart 도 placeInTree 와 동일한 sorted insert 패턴을 사용해야 시간순 정합.
      expect(childrenIds).toEqual(["text-50", "text-400"]);
    });
  });

  describe("pending chat send delivery matching", () => {
    const messageText = "처리해 주세요\n\n[첨부 파일 로컬 경로: /tmp/scene.png]";
    const pending: PendingChatSend = {
      id: "pending-1",
      status: "failed",
      text: "처리해 주세요",
      messageText,
      attachmentPaths: ["/tmp/scene.png"],
      attachments: [],
      mode: "intervention",
      reason: "전달을 확인하지 못했습니다",
    };

    beforeEach(() => {
      useDashboardStore.getState().setActiveSession("session-pending");
      useDashboardStore.getState().setPendingChatSend("session-pending", pending);
    });

    const scene = (timestamp: number) => ({ timestamp, attachments: ["/tmp/scene.png"] });
    const setSending = () =>
      useDashboardStore.getState().setPendingChatSend("session-pending", { ...pending, status: "sending" });
    const expectDelivered = (type: "intervention" | "user_message") => {
      expect(useDashboardStore.getState().pendingChatSends["session-pending"]).toBeUndefined();
      expect(useDashboardStore.getState().tree?.children[0]).toMatchObject({ type, content: messageText });
    };

    it("clears the failed cell when a real-shaped intervention_sent event enters the live path", () => {
      const event = interventionSent({ user: "dashboard", text: messageText, ...scene(1_790_000_000) });

      useDashboardStore.getState().processEvent(event, 10);

      expectDelivered("intervention");
    });

    it("clears the sending cell for a real-shaped user_message in the batch path", () => {
      setSending();

      useDashboardStore.getState().processEvents([
        at(11, userMessage(messageText, { user: "director", ...scene(1_790_000_001) })),
      ]);

      expectDelivered("user_message");
    });

    it.each([
      ["user_message", "director", 1_790_000_003, 13],
      ["intervention_sent", "dashboard", 1_790_000_004, 14],
    ] as const)("clears a sending cell when %s stores attachment paths separately", (type, user, timestamp, eventId) => {
      setSending();

      useDashboardStore.getState().processEvents([at(eventId, wire(type, {
        user,
        text: "처리해 주세요",
        context: [{ key: "persistent_report_visible", content: { key: "card-example", title: "보고서" } }],
        input_id: "input-example",
        attachment_ids: ["attachment-example"],
        attachment_count: 1,
        ...scene(timestamp),
      }))]);

      expect(useDashboardStore.getState().pendingChatSends["session-pending"]).toBeUndefined();
    });

    it("clears the cell for a matching user_message loaded from history", () => {
      useDashboardStore.getState().processHistoryEvents([
        at(12, userMessage(messageText, { user: "director", ...scene(1_790_000_002) })),
      ]);

      expectDelivered("user_message");
    });
  });
});
