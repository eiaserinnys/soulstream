/**
 * ExecutionContextBuilder 단위 회귀 — Python `service/execution_context_builder.py` 정본 정합.
 */

import { SYSTEM_PROMPT_DYNAMIC_BOUNDARY } from "@anthropic-ai/claude-agent-sdk";
import pino, { type Logger } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentRegistry } from "../../src/agent_registry.js";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { SessionDB } from "../../src/db/session_db.js";
import {
  SessionDataHostError,
  type SessionResumeContext,
} from "../../src/control_plane/session_data_host_client.js";
import {
  CLAUDE_ROLLOVER_HISTORY_MAX_CHARS,
  ExecutionContextBuilder,
  composeFirstTurnPrompt,
  composeFirstTurnPromptWithMaterial,
} from "../../src/context/context_builder.js";
import { createInputMaterialPart } from "../../src/context/input_material_parts.js";
import { buildCardAssigneeReplacementNotice } from "../../src/context/session_folder_context.js";
import type { CogitoContextConfig } from "../../src/context/cogito_context.js";
import type { NodeResourcesContextConfig } from "../../src/context/node_resources_context.js";
import { ATOM_CONTEXT_HEADER } from "../../src/context/atom_context.js";
import { CONTEXT_COMPILER_VERSION } from "../../src/context/compiler/index.js";
import {
  NoPageAnchorContextResolver,
  type PageContextResolver,
} from "../../src/context/page_context_resolver.js";
import type { Task } from "../../src/task/task_models.js";
import { makeTaskFixture } from "../helpers/task_fixture.js";

const silentLogger = pino({ level: "silent" });

function emptyPageContextManifest() {
  return {
    compiler_version: CONTEXT_COMPILER_VERSION,
    spec_hash: "0".repeat(64),
    source_count: 0,
    total_chars: 0,
    total_token_estimate: 0,
    sources: [],
  } as const;
}

const codexAgent: AgentProfile = {
  id: "codex-default",
  name: "Codex Default",
  backend: "codex",
  workspace_dir: "/agent/default",
};

function makeTask(overrides: Partial<Task> = {}): Task {
  return makeTaskFixture({
    prompt: "user prompt",
    profileId: "codex-default",
    ...overrides,
  });
}

it('injects the persisted report on initial PAS context rather than stale task metadata', async () => {
  const board=[{key:'latest',title:'최신 보고'}];
  const builder=makeBuilder({getSession:vi.fn(async()=>({session_id:'sess-1',metadata:[{type:'persistent_report',value:{entries:board}}]})) as never});
  const result=await builder.build(makeTask({persistent:true,metadata:[]}),codexAgent);
  expect(result.combinedContextItems.filter(i=>i.key==='persistent_report')).toEqual([{key:'persistent_report',label:'지금의 보고',content:`지금의 보고 (1장)\n${JSON.stringify(board)}`}]);
});

it("records the elapsed milliseconds of every input preparation stage", async () => {
  const info = vi.fn();
  const logger = { info, warn: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const builder = makeBuilder({}, undefined, false, undefined, undefined, undefined, logger);

  await builder.build(makeTask(), codexAgent);

  const [fields] = info.mock.calls.find(([, message]) => message === "context build stage timing")!;
  expect(fields).toMatchObject({ sessionId: "sess-1", generation: false });
  expect(Object.keys(fields.timings).sort()).toEqual([
    "assignedCardMs", "atomMs", "boardMs", "cogitoMs", "filterContextMs", "folderMs",
    "pageContextMs", "parallelSourcesMs", "predecessorMs", "resumeContextMs", "totalMs",
  ]);
  for (const value of Object.values(fields.timings)) {
    expect(Number.isInteger(value) && (value as number) >= 0).toBe(true);
  }
});

it("injects node resources on initial, generation and non-full PAS follow-up contexts", async () => {
  const originalFetch = globalThis.fetch;
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ nodes: [] }),
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  try {
    const builder = makeBuilder({
      getGenerationCheckpointMaterial: vi.fn().mockResolvedValue({
        story: {
          highlight: null,
          narrative: null,
          unfoldedTurnSummaries: [],
          narrativeThroughEventId: null,
          foldCount: 0,
          updatedAt: null,
        },
        lastSummarizedFinalResponseEventId: null,
        recent: { records: [], omittedUnsummarized: 0 },
        childSessions: [],
        childSessionTotal: 0,
        totals: { events: 0, turnSummaries: 0 },
      }),
      getSupervisedCardContext: vi.fn().mockResolvedValue({
        capturedAt: "2026-10-22T03:00:00.000Z",
        counts: { running: 0, blocked: 0, review: 0, queued: 0, todo: 0 },
        cards: [],
        openQuestions: [],
        openQuestionTotal: 0,
      }),
    } as unknown as Partial<SessionDB>, undefined, false, undefined, undefined, {
      baseUrl: "https://orch.test",
      headers: {},
      timeoutMs: 50,
    });
    const task = makeTask({ persistent: true });
    const initial = await builder.build(task, codexAgent);
    const generation = await builder.buildGenerationContext(task, codexAgent);
    const followup = await builder.buildFollowupContext(task, codexAgent);

    for (const items of [initial.combinedContextItems, generation.combinedContextItems, followup.contextItems]) {
      expect(items).toContainEqual({
        key: "node_resources",
        label: "노드 자원 상태",
        content: "노드 자원 상태 (연결된 노드 없음)",
      });
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function makeBuilder(
  dbOverrides: Partial<SessionDB> = {},
  registry?: AgentRegistry,
  atomEnabled = false,
  cogito?: CogitoContextConfig,
  pageContextResolver?: PageContextResolver,
  nodeResources?: NodeResourcesContextConfig,
  logger = silentLogger,
  ruleRootIds?: readonly string[],
): ExecutionContextBuilder {
  const getSession = vi.fn().mockResolvedValue(null);
  const getFolderById = vi.fn().mockResolvedValue(null);
  const db = { getSession, getFolderById, ...dbOverrides } as unknown as SessionDB;
  if (typeof dbOverrides.getResumeContext !== "function") {
    (db as unknown as { getResumeContext: SessionDB["getResumeContext"] }).getResumeContext =
      vi.fn((sessionId: string, limit: number) => buildTestResumeContext(db, sessionId, limit));
  }
  return new ExecutionContextBuilder(
    db,
    registry ?? new AgentRegistry([codexAgent]),
    {
      nodeId: "node-A",
      atom: {
        enabled: atomEnabled,
        serverUrl: atomEnabled ? "https://atom.test" : "",
        apiKey: atomEnabled ? "k" : "",
        ruleRootIds,
      },
      ...(cogito ? { cogito } : {}),
      ...(nodeResources ? { nodeResources } : {}),
    },
    logger,
    pageContextResolver,
  );
}

async function buildTestResumeContext(
  db: SessionDB,
  sessionId: string,
  limit: number,
): Promise<SessionResumeContext> {
  let session = null;
  try {
    session = await db.getSession(sessionId);
  } catch {
    session = null;
  }
  const listSessionsSummary = (db as unknown as {
    listSessionsSummary?: SessionDB["listSessionsSummary"];
  }).listSessionsSummary;
  const listRunningSessionsSummary = (db as unknown as {
    listRunningSessionsSummary?: SessionDB["listRunningSessionsSummary"];
  }).listRunningSessionsSummary;
  const folderSessions = session?.folder_id && typeof listSessionsSummary === "function"
    ? await listSessionsSummary.call(db, {
        limit,
        offset: 0,
        folderId: session.folder_id,
      }).catch(() => ({ sessions: [], total: 0 }))
    : { sessions: [], total: 0 };
  const runningSessions = typeof listRunningSessionsSummary === "function"
    ? await listRunningSessionsSummary.call(db, {
        limit,
        excludeSessionId: sessionId,
      }).catch(() => ({ sessions: [], total: 0 }))
    : { sessions: [], total: 0 };
  const predecessorId = session?.predecessor_session_id;
  if (!predecessorId) {
    return { session, folderSessions, runningSessions, predecessor: null };
  }
  const predecessorSession = await db.getSession(predecessorId);
  if (!predecessorSession) {
    return { session, folderSessions, runningSessions, predecessor: null };
  }
  const story = await db.getSessionStory(predecessorId);
  let excerpt = null;
  if (story.narrative === null && story.unfoldedTurnSummaries.length === 0) {
    const totalEvents = await db.countEvents(predecessorId);
    const events = await db.readEvents(predecessorId, 0, Math.min(totalEvents, 200), [
      "user_message",
      "assistant_message",
      "user_text",
      "assistant_text",
    ]);
    excerpt = {
      totalEvents,
      turns: events.map((event) => ({
        event_id: event.id,
        event_type: event.event_type,
        text: String(event.payload.text ?? event.payload.content ?? JSON.stringify(event.payload)),
        created_at: event.created_at.toISOString(),
      })),
    };
  }
  return {
    session,
    folderSessions,
    runningSessions,
    predecessor: { session: predecessorSession, story, excerpt },
  };
}

function makeCogitoConfig(
  overrides: Partial<CogitoContextConfig> = {},
): CogitoContextConfig {
  return {
    baseUrl: "https://orch.test",
    headers: { authorization: "Bearer secret-token" },
    timeoutMs: 50,
    maxNodes: 4,
    maxChars: 4000,
    ...overrides,
  };
}

function emptyCheckpointMaterial(narrative: string) {
  return {
    story: {
      highlight: null,
      narrative,
      unfoldedTurnSummaries: [],
      narrativeThroughEventId: null,
      foldCount: 0,
      updatedAt: null,
    },
    lastSummarizedFinalResponseEventId: null,
    recent: { records: [], omittedUnsummarized: 0 },
    childSessions: [],
    childSessionTotal: 0,
    totals: { turnSummaries: 0 },
  };
}

describe("ExecutionContextBuilder.build — 기본 흐름", () => {
  it("calls the injected page resolver once while preserving legacy context for no-page-anchor", async () => {
    const resolve = vi.fn().mockResolvedValue({ kind: "no-page-anchor" });
    const cb = makeBuilder({}, undefined, false, undefined, { resolve });
    const task = makeTask();

    const ctx = await cb.build(task, codexAgent);

    expect(resolve).toHaveBeenCalledOnce();
    expect(resolve).toHaveBeenCalledWith(task, codexAgent, {
      enabled: false,
      serverUrl: "",
      apiKey: "",
    }, {
      pageIds: undefined,
      excludedAtomNodeIds: [],
    });
    expect(ctx.effectiveSystemPrompt).toBeUndefined();
    expect(ctx.combinedContextItems.map((item) => item.key)).toEqual([
      "soulstream_session",
      "assigned_cards",
    ]);
  });

  it("provides an explicit no-page-anchor default resolver", async () => {
    const resolver = new NoPageAnchorContextResolver();

    await expect(resolver.resolve(makeTask(), codexAgent)).resolves.toEqual({
      kind: "no-page-anchor",
    });
  });

  it("injects the predecessor session story through the shared context path", async () => {
    const getSession = vi.fn(async (sessionId: string) =>
      sessionId === "sess-current"
        ? { session_id: sessionId, predecessor_session_id: "sess-previous", folder_id: null }
        : {
            session_id: sessionId,
            predecessor_session_id: null,
            folder_id: null,
            away_summary: "이전 세션에서 서버 계약을 확정했다.",
          });
    const getSessionStory = vi.fn(async () => ({
      highlight: "핵심",
      narrative: "[T1-T5] 이전 세션에서 서버 계약을 확정했다.",
      unfoldedTurnSummaries: [],
      narrativeThroughEventId: 42,
      foldCount: 1,
      updatedAt: new Date("2026-07-31T00:00:00.000Z"),
    }));
    const cb = makeBuilder({ getSession, getSessionStory } as unknown as Partial<SessionDB>);

    const ctx = await cb.build(makeTask({ agentSessionId: "sess-current" }), codexAgent);
    const item = ctx.combinedContextItems.find(
      (candidate) => candidate.key === "predecessor_session_summary",
    );

    expect(JSON.parse(String(item?.content))).toEqual({
      session_id: "sess-previous",
      source: "session_story",
      narrative: "[T1-T5] 이전 세션에서 서버 계약을 확정했다.",
      unfolded_turn_summaries: [],
    });
    expect(getSessionStory).toHaveBeenCalledWith("sess-previous");
  });

  it("reuses the shared turn excerpt when the predecessor has no story data", async () => {
    const getSession = vi.fn(async (sessionId: string) =>
      sessionId === "sess-current"
        ? { session_id: sessionId, predecessor_session_id: "sess-previous", folder_id: null }
        : {
            session_id: sessionId,
            predecessor_session_id: null,
            folder_id: null,
            away_summary: null,
          });
    const countEvents = vi.fn(async () => 1);
    const getSessionStory = vi.fn(async () => ({
      highlight: null,
      narrative: null,
      unfoldedTurnSummaries: [],
      narrativeThroughEventId: null,
      foldCount: 0,
      updatedAt: null,
    }));
    const readEvents = vi.fn(async () => [{
      id: 7,
      event_type: "assistant_message",
      payload: { text: "완료 내용" },
      created_at: new Date("2026-07-14T00:00:00.000Z"),
    }]);
    const cb = makeBuilder({
      getSession,
      getSessionStory,
      countEvents,
      readEvents,
    } as unknown as Partial<SessionDB>);

    const ctx = await cb.build(makeTask({ agentSessionId: "sess-current" }), codexAgent);
    const item = ctx.combinedContextItems.find(
      (candidate) => candidate.key === "predecessor_session_summary",
    );

    expect(JSON.parse(String(item?.content))).toMatchObject({
      session_id: "sess-previous",
      source: "turn_excerpt",
      totalEvents: 1,
      turns: [{ event_id: 7, text: "완료 내용" }],
    });
  });

  it("unions page context with folder and agent context", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes("/api/tree/")) {
        return new Response(JSON.stringify({ markdown: "# agent identity" }), { status: 200 });
      }
      return new Response(JSON.stringify({
        status: "ok",
        checked_at: "2026-07-13T00:00:00Z",
        nodes: [{
          node_id: "node-A",
          status: "ok",
          data: { service: "soul-server-ts", status: "ok" },
        }],
        warnings: [],
      }), { status: 200 });
    }) as typeof fetch;
    try {
      const getSession = vi.fn().mockResolvedValue({ folder_id: "folder-1" });
      const getFolderById = vi.fn().mockResolvedValue({
        id: "folder-1",
        name: "Legacy Folder",
        sort_order: 0,
        settings: {
          folderPrompt: "legacy folder prompt",
          atomContextNode: {
            nodeId: "11111111-2222-3333-4444-555555555555",
            depth: 2,
          },
        },
      });
      const getAllFolders = vi.fn().mockResolvedValue([{
          id: "folder-1",
          name: "Legacy Folder",
          sort_order: 0,
          parent_folder_id: null,
          settings: {
            folderPrompt: "legacy folder prompt",
            atomContextNode: {
              nodeId: "11111111-2222-3333-4444-555555555555",
              depth: 2,
            },
          },
        }]);
      const listRunningSessionsSummary = vi.fn().mockResolvedValue({
        sessions: [{
          session_id: "other",
          display_name: "Other",
          node_id: "node-B",
          folder_id: null,
          folder_name: null,
          updated_at: new Date("2026-07-13T00:00:00Z"),
        }],
        total: 1,
      });
      const getPrimarySessionBoardItem = vi.fn().mockResolvedValue({
        id: "session:sess-1",
        folderId: "folder-1",
        membershipKind: "primary",
        cardId: "item-1",
        itemType: "session",
        itemId: "sess-1",
        x: 0,
        y: 0,
        metadata: {},
      });
      const pageContextItem = {
        key: "page_context",
        content: { items: [{ category: "guidance", text: "page guidance" }] },
      };
      const resolve = vi.fn().mockResolvedValue({
        kind: "page-context",
        contextItem: pageContextItem,
        contextManifest: emptyPageContextManifest(),
        atomNodeIds: [],
      });
      const agent: AgentProfile = {
        ...codexAgent,
        atom_contexts: [{
          node_id: "22222222-3333-4444-5555-666666666666",
          depth: 2,
          titles_only: false,
        }],
      };
      const cb = makeBuilder(
        {
          getSession,
          getFolderById,
          getAllFolders,
          listRunningSessionsSummary,
          getPrimarySessionBoardItem,
        } as unknown as Partial<SessionDB>,
        new AgentRegistry([agent]),
        true,
        makeCogitoConfig(),
        { resolve },
      );

      const ctx = await cb.build(makeTask({ systemPrompt: "task system" }), agent);
      const keys = ctx.combinedContextItems.map((item) => item.key);
      const sessionContent = ctx.combinedContextItems[0]?.content as Record<string, unknown>;

      expect(ctx.effectiveSystemPrompt).toContain("# agent identity");
      expect(ctx.effectiveSystemPrompt).toContain("task system");
      expect(ctx.effectiveSystemPrompt).toContain("legacy folder prompt");
      expect(ctx.claudeSystemPromptBlocks).toEqual([
        expect.stringContaining("# agent identity"),
        SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
        "legacy folder prompt",
        "task system",
      ]);
      expect(keys).toContain("page_context");
      expect(keys).toContain("running_sessions");
      expect(keys).toContain("cogito_context");
      expect(keys).toContain("board_workspace");
      expect(keys).toContain("atom_context");
      expect(sessionContent.folder).toEqual({ id: "folder-1", title: "Legacy Folder" });
      expect(sessionContent).not.toHaveProperty("folder_guidance");
      expect(vi.mocked(globalThis.fetch).mock.calls.filter(([url]) =>
        String(url).includes("/api/tree/"))).toHaveLength(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("keeps no-page-anchor legacy context semantically identical", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-13T00:00:00Z"));
    try {
      const db = {
        getSession: vi.fn().mockResolvedValue({ folder_id: "folder-1" }),
        getFolderById: vi.fn().mockResolvedValue({
          id: "folder-1",
          name: "Folder",
          sort_order: 0,
          settings: { folderPrompt: "folder prompt" },
        }),
        getAllFolders: vi.fn().mockResolvedValue([{
            id: "folder-1",
            name: "Folder",
            sort_order: 0,
            parent_folder_id: null,
            settings: { folderPrompt: "folder prompt" },
          }]),
      } as unknown as Partial<SessionDB>;
      const baseline = await makeBuilder(db).build(makeTask({ systemPrompt: "task" }), codexAgent);
      const explicitNoAnchor = await makeBuilder(
        db,
        undefined,
        false,
        undefined,
        new NoPageAnchorContextResolver(),
      ).build(makeTask({ systemPrompt: "task" }), codexAgent);
      expect(explicitNoAnchor).toEqual(baseline);
    } finally {
      vi.useRealTimers();
    }
  });

  it("folder 없음 → effectiveSystemPrompt undefined, soulstream_item만 combinedContextItems", async () => {
    const cb = makeBuilder();
    const ctx = await cb.build(makeTask(), codexAgent);
    expect(ctx.effectiveSystemPrompt).toBeUndefined();
    expect(ctx.combinedContextItems).toHaveLength(2);
    expect(ctx.combinedContextItems[0]!.key).toBe("soulstream_session");
  });

  it("folder.folderPrompt 있음 → effectiveSystemPrompt에 prepend", async () => {
    const getSession = vi.fn().mockResolvedValue({ folder_id: "f-1" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "f-1",
      name: "✨ 가상 프로젝트",
      sort_order: 0,
      settings: { folderPrompt: "폴더 페르소나 지시문" },
    });
    const cb = makeBuilder({ getSession, getFolderById } as Partial<SessionDB>);
    const ctx = await cb.build(makeTask(), codexAgent);
    expect(ctx.effectiveSystemPrompt).toBe("폴더 페르소나 지시문");
    expect(ctx.folderName).toBe("✨ 가상 프로젝트");
  });

  it("folder.folderPrompt + task.systemPrompt → 둘 다 \\n\\n으로 연결", async () => {
    const getSession = vi.fn().mockResolvedValue({ folder_id: "f-1" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "f-1",
      name: "n",
      sort_order: 0,
      settings: { folderPrompt: "폴더" },
    });
    const cb = makeBuilder({ getSession, getFolderById } as Partial<SessionDB>);
    const ctx = await cb.build(
      makeTask({ systemPrompt: "task system" }),
      codexAgent,
    );
    expect(ctx.effectiveSystemPrompt).toBe("폴더\n\ntask system");
  });

  it("folderPrompt는 root부터 leaf까지 상속 합성하고 빈 prompt는 건너뛴다", async () => {
    const getSession = vi.fn().mockResolvedValue({ folder_id: "leaf" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "leaf",
      name: "Leaf",
      sort_order: 2,
      parent_folder_id: "middle",
      settings: { folderPrompt: "leaf prompt" },
    });
    const getAllFolders = vi.fn().mockResolvedValue([
        {
          id: "root",
          name: "Root",
          sort_order: 0,
          parent_folder_id: null,
          settings: { folderPrompt: "root prompt" },
        },
        {
          id: "middle",
          name: "Middle",
          sort_order: 1,
          parent_folder_id: "root",
          settings: { folderPrompt: "" },
        },
        {
          id: "leaf",
          name: "Leaf",
          sort_order: 2,
          parent_folder_id: "middle",
          settings: { folderPrompt: "leaf prompt" },
        },
      ]);
    const cb = makeBuilder({ getSession, getFolderById, getAllFolders } as Partial<SessionDB>);

    const ctx = await cb.build(
      makeTask({ systemPrompt: "task system" }),
      codexAgent,
    );

    expect(ctx.effectiveSystemPrompt).toBe("root prompt\n\nleaf prompt\n\ntask system");
  });

  it("폴더 조상 사슬은 폴더 목록만으로 루트부터 만들고 세션 카탈로그를 받지 않는다", async () => {
    const getSession = vi.fn().mockResolvedValue({ folder_id: "leaf" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "leaf",
      name: "Leaf",
      sort_order: 3,
      parent_folder_id: "middle",
      settings: { folderPrompt: "leaf prompt" },
    });
    const getAllFolders = vi.fn().mockResolvedValue([
      { id: "other", name: "Other", sort_order: 0, parent_folder_id: "root", settings: { folderPrompt: "other prompt" } },
      { id: "leaf", name: "Leaf", sort_order: 3, parent_folder_id: "middle", settings: { folderPrompt: "leaf prompt" } },
      { id: "middle", name: "Middle", sort_order: 2, parent_folder_id: "root", settings: { folderPrompt: "middle prompt" } },
      { id: "root", name: "Root", sort_order: 1, parent_folder_id: null, settings: { folderPrompt: "root prompt" } },
    ]);
    const getCatalog = vi.fn().mockRejectedValue(new Error("session catalog must not be fetched"));
    const cb = makeBuilder({ getSession, getFolderById, getAllFolders, getCatalog } as Partial<SessionDB>);

    const ctx = await cb.build(makeTask({ systemPrompt: "task system" }), codexAgent);

    expect(ctx.effectiveSystemPrompt).toBe(
      "root prompt\n\nmiddle prompt\n\nleaf prompt\n\ntask system",
    );
    expect(getCatalog).not.toHaveBeenCalled();
  });

  it("folderPrompt 상속은 동일 텍스트 중복을 한 번만 유지한다", async () => {
    const getSession = vi.fn().mockResolvedValue({ folder_id: "leaf" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "leaf",
      name: "Leaf",
      sort_order: 2,
      parent_folder_id: "middle",
      settings: { folderPrompt: "shared prompt" },
    });
    const getAllFolders = vi.fn().mockResolvedValue([
        {
          id: "root",
          name: "Root",
          sort_order: 0,
          parent_folder_id: null,
          settings: { folderPrompt: "shared prompt" },
        },
        {
          id: "middle",
          name: "Middle",
          sort_order: 1,
          parent_folder_id: "root",
          settings: { folderPrompt: "middle prompt" },
        },
        {
          id: "leaf",
          name: "Leaf",
          sort_order: 2,
          parent_folder_id: "middle",
          settings: { folderPrompt: "shared prompt" },
        },
      ]);
    const cb = makeBuilder({ getSession, getFolderById, getAllFolders } as Partial<SessionDB>);

    const ctx = await cb.build(
      makeTask({ systemPrompt: "task system" }),
      codexAgent,
    );

    expect(ctx.effectiveSystemPrompt).toBe("shared prompt\n\nmiddle prompt\n\ntask system");
  });

  it("folder chain cycle이 있어도 방문한 경로만 합성하고 종료한다", async () => {
    const getSession = vi.fn().mockResolvedValue({ folder_id: "leaf" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "leaf",
      name: "Leaf",
      sort_order: 1,
      parent_folder_id: "parent",
      settings: { folderPrompt: "leaf prompt" },
    });
    const getAllFolders = vi.fn().mockResolvedValue([
        {
          id: "parent",
          name: "Parent",
          sort_order: 0,
          parent_folder_id: "leaf",
          settings: { folderPrompt: "parent prompt" },
        },
        {
          id: "leaf",
          name: "Leaf",
          sort_order: 1,
          parent_folder_id: "parent",
          settings: { folderPrompt: "leaf prompt" },
        },
      ]);
    const cb = makeBuilder({ getSession, getFolderById, getAllFolders } as Partial<SessionDB>);

    const ctx = await cb.build(makeTask(), codexAgent);

    expect(ctx.effectiveSystemPrompt).toBe("parent prompt\n\nleaf prompt");
  });

  it("folderPrompt 없고 task.systemPrompt만 있음 → 그대로 반환", async () => {
    const cb = makeBuilder();
    const ctx = await cb.build(
      makeTask({ systemPrompt: "task only" }),
      codexAgent,
    );
    expect(ctx.effectiveSystemPrompt).toBe("task only");
  });

  it("profile.workspace_dir → workingDir 반환, soulstream_item.workspace_dir에 박힘", async () => {
    const profile: AgentProfile = {
      id: "codex-folder",
      name: "Codex Folder",
      backend: "codex",
      workspace_dir: "/profile/path",
    };
    const cb = makeBuilder({}, new AgentRegistry([profile]));
    const ctx = await cb.build(
      makeTask({ profileId: "codex-folder" }),
      profile,
    );
    expect(ctx.workingDir).toBe("/profile/path");
    const item = ctx.combinedContextItems[0]!;
    expect((item.content as Record<string, unknown>).workspace_dir).toBe("/profile/path");
  });

  it("profile 미발견 → agent.workspace_dir로 폴백", async () => {
    const cb = makeBuilder({}, new AgentRegistry([]));
    const ctx = await cb.build(makeTask({ profileId: "missing" }), codexAgent);
    expect(ctx.workingDir).toBeUndefined();
    const item = ctx.combinedContextItems[0]!;
    expect((item.content as Record<string, unknown>).workspace_dir).toBe("/agent/default");
  });

  it("callerInfo 운반 → soulstream_item.content.caller_info (R-2 차단)", async () => {
    const cb = makeBuilder();
    const ctx = await cb.build(
      makeTask({ callerInfo: { source: "slack", display_name: "Alice" } }),
      codexAgent,
    );
    const content = ctx.combinedContextItems[0]!.content as Record<string, unknown>;
    expect(content.caller_info).toEqual({ source: "slack", display_name: "Alice" });
  });

  it("카드 연결 세션에 카드와 역할을 주입하고 안내문은 싣지 않는다", async () => {
    const getSession = vi.fn().mockResolvedValue({ folder_id: "folder-a", card_id: "rb-item-13" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "folder-a",
      name: "업무 폴더",
      sort_order: 0,
      settings: {},
    });
    const getPrimarySessionBoardItem = vi.fn().mockResolvedValue({
      id: "session:sess-1",
      folderId: "folder-a",
      membershipKind: "primary",
      cardId: "rb-item-13",
      itemType: "session",
      itemId: "sess-1",
      x: 0,
      y: 0,
      metadata: {},
    });
    const cb = makeBuilder({
      getSession,
      getFolderById,
      getCard: vi.fn().mockResolvedValue({ card: { id: "rb-item-13", folderId: "moved-folder", title: "연결 카드", status: "running" } }),
    } as Partial<SessionDB>);

    const ctx = await cb.build(makeTask(), codexAgent);
    const content = ctx.combinedContextItems[0]!.content as Record<string, unknown>;

    expect(content.folder).toEqual({ id: "folder-a", title: "업무 폴더" });
    expect(content.card).toEqual({ id: "rb-item-13", title: "연결 카드", status: "running", role: "member" });
    expect(content).not.toHaveProperty("card_guidance");
    expect(content).not.toHaveProperty("folder_guidance");
    expect(getPrimarySessionBoardItem).not.toHaveBeenCalled();
  });

  it("교체된 옛 담당의 안내를 직렬화된 카드 블록에 싣는다", async () => {
    const cb = makeBuilder({
      getSession: vi.fn().mockResolvedValue({
        folder_id: "folder-a",
        card_id: "rb-item-13",
        card_assignee_replacement: { current_assignee_session_id: "new-owner" },
      }),
      getFolderById: vi.fn().mockResolvedValue({
        id: "folder-a",
        name: "업무 폴더",
        sort_order: 0,
        settings: {},
      }),
      getCard: vi.fn().mockResolvedValue({ card: {
        id: "rb-item-13",
        folderId: "folder-a",
        title: "연결 카드",
        status: "running",
        assigneeSessionId: "new-owner",
      } }),
    } as Partial<SessionDB>);

    const ctx = await cb.build(makeTask(), codexAgent);
    const content = ctx.combinedContextItems[0]!.content as Record<string, unknown>;

    expect(content.card).toEqual({
      id: "rb-item-13",
      title: "연결 카드",
      status: "running",
      role: "member",
      replaced_by: "new-owner",
      notice: buildCardAssigneeReplacementNotice("sess-1", "new-owner"),
    });
  });

  it("카드 없는 일반 폴더 세션은 폴더 정보만 싣는다", async () => {
    const getSession = vi.fn().mockResolvedValue({ folder_id: "folder-a" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "folder-a",
      name: "일반 폴더",
      sort_order: 0,
      settings: {},
    });
    const getPrimarySessionBoardItem = vi.fn().mockResolvedValue({
      id: "session:sess-1",
      folderId: "folder-a",
      membershipKind: "primary",
      cardId: null,
      itemType: "session",
      itemId: "sess-1",
      x: 0,
      y: 0,
      metadata: {},
    });
    const cb = makeBuilder({
      getSession,
      getFolderById,
      getPrimarySessionBoardItem,
    } as Partial<SessionDB>);

    const ctx = await cb.build(makeTask(), codexAgent);
    const content = ctx.combinedContextItems[0]!.content as Record<string, unknown>;

    expect(content.folder).toEqual({ id: "folder-a", title: "일반 폴더" });
    expect(content).not.toHaveProperty("source_checklist_item_id");
    expect(content).not.toHaveProperty("card");
    expect(content).not.toHaveProperty("folder_guidance");
  });

  it("primary board item 없음 → 기존 soulstream_session 형태로 폴백", async () => {
    const getSession = vi.fn().mockResolvedValue({ folder_id: "folder-a" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "folder-a",
      name: "일반 폴더",
      sort_order: 0,
      settings: {},
    });
    const getPrimarySessionBoardItem = vi.fn().mockResolvedValue(null);
    const cb = makeBuilder({
      getSession,
      getFolderById,
      getPrimarySessionBoardItem,
    } as Partial<SessionDB>);

    const ctx = await cb.build(makeTask(), codexAgent);
    const content = ctx.combinedContextItems[0]!.content as Record<string, unknown>;

    expect(content.folder).toEqual({ id: "folder-a", title: "일반 폴더" });
    expect(content).not.toHaveProperty("source_checklist_item_id");
    expect(content).not.toHaveProperty("card");
    expect(content).not.toHaveProperty("folder_guidance");
  });

  it("primary board item 조회 실패 → 세션 기동을 막지 않고 기존 형태로 폴백", async () => {
    const getSession = vi.fn().mockResolvedValue({ folder_id: "folder-a" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "folder-a",
      name: "일반 폴더",
      sort_order: 0,
      settings: {},
    });
    const getPrimarySessionBoardItem = vi.fn().mockRejectedValue(new Error("db down"));
    const cb = makeBuilder({
      getSession,
      getFolderById,
      getPrimarySessionBoardItem,
    } as Partial<SessionDB>);

    const ctx = await cb.build(makeTask(), codexAgent);
    const content = ctx.combinedContextItems[0]!.content as Record<string, unknown>;

    expect(content.folder).toEqual({ id: "folder-a", title: "일반 폴더" });
    expect(content).not.toHaveProperty("folder_guidance");
  });

  it("getSession throw → graceful, folder 없는 흐름과 동일", async () => {
    const getSession = vi.fn().mockRejectedValue(new Error("db down"));
    const cb = makeBuilder({ getSession } as Partial<SessionDB>);
    const ctx = await cb.build(makeTask(), codexAgent);
    expect(ctx.effectiveSystemPrompt).toBeUndefined();
    expect(ctx.combinedContextItems).toHaveLength(2);  // soulstream_item만
  });
});

describe("ExecutionContextBuilder.build — atom_context fetch", () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => {
    globalThis.fetch = vi.fn() as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("agent.atom_contexts 있으면 system prompt 맨 앞에 atom markdown 주입", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ markdown: "# agent atom\nbody" }), { status: 200 }),
    );
    const getSession = vi.fn().mockResolvedValue({ folder_id: "f-1" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "f-1",
      name: "f",
      sort_order: 0,
      settings: { folderPrompt: "folder prompt" },
    });
    const agent: AgentProfile = {
      ...codexAgent,
      atom_contexts: [
        {
          node_id: "11111111-2222-3333-4444-555555555555",
          depth: 2,
          titles_only: true,
          include_ids: false,
        },
      ],
    };
    const cb = makeBuilder(
      { getSession, getFolderById } as Partial<SessionDB>,
      new AgentRegistry([agent]),
      true,
    );
    const ctx = await cb.build(makeTask({ systemPrompt: "task system" }), agent);
    expect(ctx.effectiveSystemPrompt).toContain("# agent atom");
    expect(vi.mocked(globalThis.fetch).mock.calls[0]?.[0]?.toString()).toContain(
      "include_ids=false",
    );
    expect(ctx.effectiveSystemPrompt?.startsWith("# atom 트리 | 드릴다운:")).toBe(true);
    expect(ctx.effectiveSystemPrompt).toContain("\n\nfolder prompt\n\ntask system");
    expect(ctx.combinedContextItems.map((item) => item.key)).toEqual([
      "soulstream_session",
      "assigned_cards",
    ]);
  });

  it("evaluates agent applies_when from caller, worker node, folder, and base agent id", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ markdown: "# matched agent context" }), { status: 200 }),
    );
    const getPrimarySessionBoardItem = vi.fn().mockResolvedValue({
      itemType: "session",
      membershipKind: "primary",
      folderId: "folder-a",
      metadata: { title: "업무 A" },
    });
    const agent: AgentProfile = {
      ...codexAgent,
      atom_contexts: [
        {
          node_id: "11111111-2222-3333-4444-555555555555",
          depth: 2,
          titles_only: false,
          applies_when: {
            source: ["agent"],
            node_id: ["node-A"],
            folder_id: ["folder-a"],
            agent: ["codex-default"],
          },
        },
        {
          node_id: "66666666-7777-4888-8999-aaaaaaaaaaaa",
          depth: 2,
          titles_only: false,
          applies_when: { source: ["browser"] },
        },
      ],
    };
    const cb = makeBuilder(
      {
        getSession: vi.fn().mockResolvedValue({ folder_id: "folder-a" }),
        getFolderById: vi.fn().mockResolvedValue({ id: "folder-a", name: "업무 A", settings: {} }),
        getPrimarySessionBoardItem,
      } as Partial<SessionDB>,
      new AgentRegistry([agent]),
      true,
    );

    const ctx = await cb.build(makeTask({
      callerInfo: { source: "agent", agent_id: "agent-s" },
    }), agent);

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(ctx.effectiveSystemPrompt).toContain("# matched agent context");
    expect(ctx.contextManifest?.sources).toEqual([
      expect.objectContaining({
        node_id: "11111111-2222-3333-4444-555555555555",
        status: "ok",
      }),
      expect.objectContaining({
        node_id: "66666666-7777-4888-8999-aaaaaaaaaaaa",
        status: "filtered",
        chars: 0,
        token_estimate: null,
      }),
    ]);
  });

  it("folder.settings.atomContextNode 있고 atom 활성 → atom_context item 추가", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ markdown: "## atom node\nbody" }), { status: 200 }),
    );
    const getSession = vi.fn().mockResolvedValue({ folder_id: "f-1" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "f-1",
      name: "f",
      sort_order: 0,
      settings: {
        atomContextNode: { nodeId: "11111111-2222-3333-4444-555555555555", depth: 2 },
      },
    });
    const cb = makeBuilder({ getSession, getFolderById } as Partial<SessionDB>, undefined, true);
    const ctx = await cb.build(makeTask(), codexAgent);
    expect(ctx.combinedContextItems).toHaveLength(3);  // soulstream + atom
    expect(ctx.combinedContextItems[1]!.key).toBe("atom_context");
    expect(ctx.combinedContextItems[1]!.content).toBe(
      `${ATOM_CONTEXT_HEADER}## atom node\nbody`,
    );
  });

  it("folder atomContextNode의 명시 mode를 컴파일러 렌더로 전달", async () => {
    const rootNode = "11111111-2222-4333-8444-555555555555";
    const rootCard = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const childNode = "66666666-7777-4888-8999-aaaaaaaaaaaa";
    const childCard = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const depth = new URL(input.toString()).searchParams.get("depth");
      const markdown = depth === "0"
        ? `# Root <!-- node:${rootNode} card:${rootCard} depth:0 -->\nroot body`
        : `Root <!-- node:${rootNode} card:${rootCard} depth:0 chars:100 -->\n  └── Child <!-- node:${childNode} card:${childCard} depth:1 chars:20 -->`;
      return new Response(JSON.stringify({ markdown }), { status: 200 });
    });
    const getSession = vi.fn().mockResolvedValue({ folder_id: "f-1" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "f-1",
      name: "f",
      sort_order: 0,
      settings: {
        atomContextNode: { nodeId: rootNode, depth: 2, mode: "index" },
      },
    });
    const cb = makeBuilder({ getSession, getFolderById } as Partial<SessionDB>, undefined, true);

    const ctx = await cb.build(makeTask(), codexAgent);

    expect(ctx.combinedContextItems[1]?.content).toContain("## 드릴다운 색인");
    expect(ctx.contextManifest?.sources).toEqual([
      expect.objectContaining({ node_id: rootNode, mode: "index", anchor_count: 1 }),
    ]);
  });

  it("folder atomContextNode는 root부터 leaf까지 상속 fetch한다", async () => {
    vi.mocked(globalThis.fetch)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ markdown: "# root atom\nbody" }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ markdown: "# leaf atom\nbody" }), { status: 200 }),
      );
    const getSession = vi.fn().mockResolvedValue({ folder_id: "leaf" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "leaf",
      name: "Leaf",
      sort_order: 2,
      parent_folder_id: "root",
      settings: {
        atomContextNode: {
          nodeId: "22222222-3333-4444-5555-666666666666",
          depth: 4,
          titlesOnly: false,
        },
      },
    });
    const getAllFolders = vi.fn().mockResolvedValue([
        {
          id: "root",
          name: "Root",
          sort_order: 0,
          parent_folder_id: null,
          settings: {
            atomContextNode: {
              nodeId: "11111111-2222-3333-4444-555555555555",
              depth: 2,
              titlesOnly: true,
            },
          },
        },
        {
          id: "leaf",
          name: "Leaf",
          sort_order: 2,
          parent_folder_id: "root",
          settings: {
            atomContextNode: {
              nodeId: "22222222-3333-4444-5555-666666666666",
              depth: 4,
              titlesOnly: false,
            },
          },
        },
      ]);
    const cb = makeBuilder({ getSession, getFolderById, getAllFolders } as Partial<SessionDB>, undefined, true);

    const ctx = await cb.build(makeTask(), codexAgent);

    const urls = vi.mocked(globalThis.fetch).mock.calls.map(([url]) => new URL(String(url)));
    expect(urls).toHaveLength(2);
    expect(urls[0]!.pathname).toContain("/api/tree/11111111-2222-3333-4444-555555555555/compile");
    expect(urls[0]!.searchParams.get("depth")).toBe("2");
    expect(urls[0]!.searchParams.get("titles_only")).toBe("true");
    expect(urls[1]!.pathname).toContain("/api/tree/22222222-3333-4444-5555-666666666666/compile");
    expect(urls[1]!.searchParams.get("depth")).toBe("4");
    expect(urls[1]!.searchParams.has("titles_only")).toBe(false);
    const atomItem = ctx.combinedContextItems.find((item) => item.key === "atom_context");
    expect(atomItem).toBeDefined();
    const content = String(atomItem?.content);
    expect(content.indexOf("# root atom")).toBeLessThan(content.indexOf("# leaf atom"));
  });

  it("folder atomContextNode의 같은 nodeId 다른 뷰를 모두 fetch한다", async () => {
    vi.mocked(globalThis.fetch)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ markdown: "# root atom\nbody" }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ markdown: "# leaf atom\nbody" }), { status: 200 }),
      );
    const getSession = vi.fn().mockResolvedValue({ folder_id: "leaf" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "leaf",
      name: "Leaf",
      sort_order: 1,
      parent_folder_id: "root",
      settings: {
        atomContextNode: {
          nodeId: "11111111-2222-3333-4444-555555555555",
          depth: 5,
          titlesOnly: false,
        },
      },
    });
    const getAllFolders = vi.fn().mockResolvedValue([
        {
          id: "root",
          name: "Root",
          sort_order: 0,
          parent_folder_id: null,
          settings: {
            atomContextNode: {
              nodeId: "11111111-2222-3333-4444-555555555555",
              depth: 2,
              titlesOnly: true,
            },
          },
        },
        {
          id: "leaf",
          name: "Leaf",
          sort_order: 1,
          parent_folder_id: "root",
          settings: {
            atomContextNode: {
              nodeId: "11111111-2222-3333-4444-555555555555",
              depth: 5,
              titlesOnly: false,
            },
          },
        },
      ]);
    const cb = makeBuilder({ getSession, getFolderById, getAllFolders } as Partial<SessionDB>, undefined, true);

    const ctx = await cb.build(makeTask(), codexAgent);

    const urls = vi.mocked(globalThis.fetch).mock.calls.map(([url]) => new URL(String(url)));
    expect(urls).toHaveLength(2);
    expect(urls[0]!.searchParams.get("depth")).toBe("2");
    expect(urls[0]!.searchParams.get("titles_only")).toBe("true");
    expect(urls[1]!.searchParams.get("depth")).toBe("5");
    expect(urls[1]!.searchParams.has("titles_only")).toBe(false);
    const atomItem = ctx.combinedContextItems.find((item) => item.key === "atom_context");
    expect(atomItem?.content).toContain("# root atom");
    expect(atomItem?.content).toContain("# leaf atom");
  });

  it("atom 호출 실패 → atom_context 미포함, turn 진행 계속 (graceful)", async () => {
    vi.mocked(globalThis.fetch).mockRejectedValueOnce(new Error("network"));
    const getSession = vi.fn().mockResolvedValue({ folder_id: "f-1" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "f-1",
      name: "f",
      sort_order: 0,
      settings: {
        atomContextNode: { nodeId: "11111111-2222-3333-4444-555555555555" },
      },
    });
    const cb = makeBuilder({ getSession, getFolderById } as Partial<SessionDB>, undefined, true);
    const ctx = await cb.build(makeTask(), codexAgent);
    expect(ctx.combinedContextItems).toHaveLength(2);  // soulstream만
  });

  it("atomContextNode 설정 없음 → atom 호출 자체 안 함", async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    const getSession = vi.fn().mockResolvedValue({ folder_id: "f-1" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "f-1",
      name: "f",
      sort_order: 0,
      settings: { folderPrompt: "x" },
    });
    const cb = makeBuilder({ getSession, getFolderById } as Partial<SessionDB>, undefined, true);
    await cb.build(makeTask(), codexAgent);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("atom env 비활성 + atomContextNode 있음 → atom 호출 안 함", async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    const getSession = vi.fn().mockResolvedValue({ folder_id: "f-1" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "f-1",
      name: "f",
      sort_order: 0,
      settings: {
        atomContextNode: { nodeId: "11111111-2222-3333-4444-555555555555" },
      },
    });
    const cb = makeBuilder({ getSession, getFolderById } as Partial<SessionDB>, undefined, false);
    const ctx = await cb.build(makeTask(), codexAgent);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(ctx.combinedContextItems).toHaveLength(2);
  });

  it("task.contextItems를 soulstream/atom 뒤에 추가", async () => {
    const cb = makeBuilder();
    const attachmentContext = {
      key: "attached_files",
      label: "첨부 파일",
      content: "- /tmp/a.png",
    };
    const ctx = await cb.build(
      makeTask({ contextItems: [attachmentContext] }),
      codexAgent,
    );
    expect(ctx.combinedContextItems.map((item) => item.key)).toEqual([
      "soulstream_session",
      "attached_files",
      "assigned_cards",
    ]);
    expect(ctx.combinedContextItems[1]).toEqual(attachmentContext);
  });

  it("page context source marker는 resolver 전용이며 모델 context에는 노출하지 않음", async () => {
    const cb = makeBuilder({}, undefined, false, undefined, {
      resolve: vi.fn().mockResolvedValue({
        kind: "page-context",
        contextItem: { key: "page_context", content: { items: [] } },
        contextManifest: emptyPageContextManifest(),
        atomNodeIds: [],
      }),
    });
    const ctx = await cb.build(makeTask({
      contextItems: [
        { key: "page_context_sources", content: { pages: [{ page_id: "project-root" }] } },
        { key: "attached_files", content: "- /tmp/a.png" },
      ],
    }), codexAgent);

    expect(ctx.combinedContextItems.map((item) => item.key)).toContain("page_context");
    expect(ctx.combinedContextItems.map((item) => item.key)).toContain("attached_files");
    expect(ctx.combinedContextItems.map((item) => item.key)).not.toContain("page_context_sources");
  });

  it("page context truncation accounting을 context manifest에 동봉", async () => {
    const truncation = {
      categories: {
        guidance: { limit: 8_000, used: 42, omitted: 0 },
        atom_ref: { limit: 52_000, used: 100, omitted: 1 },
        session_defaults: { limit: 0, used: 0, omitted: 2 },
      },
      total: { limit: 60_000, used: 142, omitted: 1 },
    };
    const pageSource = {
      id: "page:task-page:atom-ref",
      label: "page atom_ref: node-a",
      instance: "atom" as const,
      node_id: "node-a",
      mode: "index" as const,
      depth: 3,
      titles_only: false,
      include_ids: true,
      priority: -1,
      never_truncate: false,
      chars: 12,
      token_estimate: 3,
      status: "ok" as const,
      truncated: true,
      anchor_count: 1,
    };
    const cb = makeBuilder({}, undefined, false, undefined, {
      resolve: vi.fn().mockResolvedValue({
        kind: "page-context",
        contextItem: {
          key: "page_context",
          content: { items: [], metadata: { truncation } },
        },
        contextManifest: {
          ...emptyPageContextManifest(),
          source_count: 1,
          total_chars: 12,
          total_token_estimate: 3,
          sources: [pageSource],
        },
        atomNodeIds: [],
      }),
    });

    const ctx = await cb.build(makeTask(), codexAgent);

    expect(ctx.contextManifest).toMatchObject({
      source_count: 1,
      total_chars: 12,
      total_token_estimate: null,
      sources: [pageSource],
      page_context: { truncation },
    });
    expect(ctx.contextManifest?.spec_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("session atom source marker를 컴파일하고 예약 마커는 모델 context에 노출하지 않음", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ markdown: "# 선택한 atom 컨텍스트" }), { status: 200 }),
    );
    const cb = makeBuilder({}, undefined, true);
    const ctx = await cb.build(makeTask({
      contextItems: [
        {
          key: "atom_context_sources",
          content: { nodes: [{ node_id: "node-a", depth: 3, titles_only: false }] },
        },
        { key: "session_guidance", label: "기본 지침", content: "결과부터 보고한다." },
      ],
    }), codexAgent);

    expect(ctx.combinedContextItems.map((item) => item.key)).toEqual([
      "soulstream_session",
      "session_atom_context",
      "session_guidance",
      "assigned_cards",
    ]);
    expect(ctx.combinedContextItems[1]?.content).toContain("선택한 atom 컨텍스트");
    expect(ctx.combinedContextItems.map((item) => item.key)).not.toContain("atom_context_sources");
    expect(String(vi.mocked(globalThis.fetch).mock.calls[0]?.[0])).toContain(
      "/api/tree/node-a/compile?depth=3",
    );
  });

  it("compiles only scoped rule nodes at depth zero for restricted session context", async () => {
    const fetch = vi.mocked(globalThis.fetch).mockImplementation(async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/outline")) return Response.json({
        canonical_node_id: "rules",
        nodes: [
          { id: "rule", children: [] },
          { id: "alias", is_symlink: true, children: [] },
        ],
      });
      if (url.pathname.endsWith("/rule/compile") && url.searchParams.get("depth") === "0") {
        return Response.json({ markdown: "permitted rule" });
      }
      throw new Error(`Unexpected Atom fetch: ${url}`);
    });
    const cb = makeBuilder({}, undefined, true, undefined, undefined, undefined, silentLogger, ["rules"]);
    const ctx = await cb.build(makeTask({
      explicitTools: [],
      contextItems: [{
        key: "atom_context_sources",
        content: { nodes: ["rule", "alias", "private"].map(node_id => ({ node_id, depth: 3, titles_only: false })) },
      }],
    }), codexAgent);
    expect(ctx.combinedContextItems.find(item => item.key === "session_atom_context")?.content)
      .toContain("permitted rule");
    expect(fetch.mock.calls.map(([url]) => String(url)).filter(url => url.includes("/compile")))
      .toEqual([expect.stringContaining("/rule/compile?depth=0")]);
  });

  it("현재 폴더의 직접 자식만 board_workspace context item에 최소 필드로 주입", async () => {
    const getSession = vi.fn().mockResolvedValue({ folder_id: "root" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "root",
      name: "Root",
      sort_order: 0,
      settings: {},
    });
    const listSessionsSummary = vi.fn().mockImplementation(async (params: { folderId?: string }) => {
      if (params.folderId === "root") {
        return {
          sessions: [
            {
              session_id: "sess-direct",
              display_name: "Direct Session",
              updated_at: new Date("2026-06-07T04:00:00.000Z"),
            },
          ],
          total: 1,
        };
      }
      return { sessions: [], total: params.folderId === "child" ? 1 : 0 };
    });
    const getAllFolders = vi.fn().mockResolvedValue([
        { id: "root", name: "Root", sort_order: 0, settings: {}, parent_folder_id: null },
        { id: "child", name: "Child", sort_order: 1, settings: {}, parent_folder_id: "root" },
        { id: "grandchild", name: "Grandchild", sort_order: 2, settings: {}, parent_folder_id: "child" },
      ]);
    const cb = makeBuilder({
      getSession,
      getFolderById,
      getAllFolders,
      listSessionsSummary,
    } as Partial<SessionDB>);

    const ctx = await cb.build(makeTask(), codexAgent);
    const boardItem = ctx.combinedContextItems.find((item) => item.key === "board_workspace");

    expect(boardItem).toBeDefined();
    expect(boardItem?.content).toEqual({
      folder_id: "root",
      folders: [
        {
          id: "child",
          name: "Child",
          direct_child_count: 2,
        },
      ],
      sessions: [
        {
          agent_session_id: "sess-direct",
          title: "Direct Session",
        },
      ],
    });
    expect(listSessionsSummary).toHaveBeenCalledWith({
      limit: 15,
      offset: 0,
      folderId: "root",
    });
  });

});

describe("ExecutionContextBuilder.build — cogito_context fetch", () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => {
    globalThis.fetch = vi.fn() as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("cogito 설정 있음 → soulstream_session과 별도 cogito_context item 추가", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          schema_version: "soulstream.reflect.aggregate.v1",
          kind: "orchestrator_node_brief_aggregate",
          status: "ok",
          node_count: 1,
          nodes: [
            {
              node_id: "node-A",
              status: "ok",
              data: {
                service: "soul-server-ts",
                status: "ok",
                capabilities: [{ name: "cogito" }],
                sections: {
                  runtime: {
                    status: "ok",
                    data: {
                      process: { uptime_seconds: 10 },
                      counts: { active_task_count: 1 },
                      dependencies: { database: { status: "ok" } },
                    },
                  },
                },
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const cb = makeBuilder({}, undefined, false, makeCogitoConfig());

    const ctx = await cb.build(makeTask(), codexAgent);

    expect(ctx.combinedContextItems.map((item) => item.key)).toEqual([
      "soulstream_session",
      "cogito_context",
      "assigned_cards",
    ]);
    expect(ctx.combinedContextItems[1]?.content).toMatchObject({
      status: "ok",
      nodes: [
        expect.objectContaining({
          node_id: "node-A",
          runtime: expect.objectContaining({
            dependency_statuses: { database: "ok" },
          }),
        }),
      ],
    });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://orch.test/cogito/briefs",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("cogito 조회 실패 → 블록을 싣지 않고 build는 계속", async () => {
    vi.mocked(globalThis.fetch).mockRejectedValueOnce(new Error("network"));
    const cb = makeBuilder({}, undefined, false, makeCogitoConfig());

    const ctx = await cb.build(makeTask(), codexAgent);

    expect(ctx.combinedContextItems.map((item) => item.key)).toEqual([
      "soulstream_session",
      "assigned_cards",
    ]);
  });
});

describe("ExecutionContextBuilder.build — board_workspace/running_sessions context", () => {
  it("board_workspace.sessions는 updated_at DESC page의 최근 15개만 주입하고 잘림 메타를 붙인다", async () => {
    const getSession = vi.fn().mockResolvedValue({ folder_id: "root" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "root",
      name: "Root",
      sort_order: 0,
      settings: {},
    });
    const getAllFolders = vi.fn().mockResolvedValue([
        { id: "root", name: "Root", sort_order: 0, settings: {}, parent_folder_id: null },
      ]);
    const rows = Array.from({ length: 15 }, (_, idx) => ({
      session_id: `sess-${idx}`,
      display_name: `Recent ${idx}`,
      status: idx === 0 ? "running" : "completed",
      session_type: "claude",
      created_at: new Date(`2026-06-${String(idx + 1).padStart(2, "0")}T00:00:00Z`),
      updated_at: new Date(`2026-06-${String(20 - idx).padStart(2, "0")}T00:00:00Z`),
      event_count: idx,
      away_summary: null,
      caller_session_id: null,
    }));
    const listSessionsSummary = vi.fn().mockResolvedValue({ sessions: rows, total: 16 });
    const cb = makeBuilder({
      getSession,
      getFolderById,
      getAllFolders,
      listSessionsSummary,
    } as unknown as Partial<SessionDB>);

    const ctx = await cb.build(makeTask(), codexAgent);
    const boardItem = ctx.combinedContextItems.find((item) => item.key === "board_workspace");
    const content = boardItem?.content as Record<string, unknown>;

    expect(listSessionsSummary).toHaveBeenCalledWith({
      folderId: "root",
      limit: 15,
      offset: 0,
    });
    expect(content.sessions).toEqual(
      rows.map((row) => ({
        agent_session_id: row.session_id,
        title: row.display_name,
      })),
    );
    expect(content.sessions_truncated).toEqual({
      total: 16,
      shown: 15,
      sort: "updated_at_desc",
      message: "Showing 15 most recently active sessions out of 16.",
    });
  });

  it("board_workspace.sessions가 정확히 15개이거나 0개이면 잘림 메타를 붙이지 않는다", async () => {
    async function buildWithPage(total: number) {
      const getSession = vi.fn().mockResolvedValue({ folder_id: "root" });
      const getFolderById = vi.fn().mockResolvedValue({
        id: "root",
        name: "Root",
        sort_order: 0,
        settings: {},
      });
      const getAllFolders = vi.fn().mockResolvedValue([
          { id: "root", name: "Root", sort_order: 0, settings: {}, parent_folder_id: null },
        ]);
      const sessions = Array.from({ length: total }, (_, idx) => ({
        session_id: `sess-${idx}`,
        display_name: `Session ${idx}`,
        status: "completed",
        session_type: "claude",
        created_at: new Date("2026-06-01T00:00:00Z"),
        updated_at: new Date("2026-06-01T00:00:00Z"),
        event_count: 0,
        away_summary: null,
        caller_session_id: null,
      }));
      const listSessionsSummary = vi.fn().mockResolvedValue({ sessions, total });
      const cb = makeBuilder({
        getSession,
        getFolderById,
        getAllFolders,
        listSessionsSummary,
      } as unknown as Partial<SessionDB>);
      const ctx = await cb.build(makeTask(), codexAgent);
      const boardItem = ctx.combinedContextItems.find((item) => item.key === "board_workspace");
      return boardItem?.content as Record<string, unknown>;
    }

    expect(await buildWithPage(15)).not.toHaveProperty("sessions_truncated");
    expect(await buildWithPage(0)).not.toHaveProperty("sessions_truncated");
  });

  it("running_sessions는 현재 세션을 제외하고 최근 15개와 잘림 메타를 주입한다", async () => {
    const rows = Array.from({ length: 15 }, (_, idx) => ({
      session_id: `running-${idx}`,
      display_name: idx === 0 ? null : `Running ${idx}`,
      node_id: idx % 2 === 0 ? "node-A" : "node-B",
      folder_id: idx % 2 === 0 ? "folder-A" : null,
      folder_name: idx % 2 === 0 ? "Folder A" : null,
      updated_at: new Date(`2026-06-${String(20 - idx).padStart(2, "0")}T00:00:00Z`),
    }));
    const listRunningSessionsSummary = vi.fn().mockResolvedValue({
      sessions: rows,
      total: 16,
    });
    const cb = makeBuilder({
      listRunningSessionsSummary,
    } as unknown as Partial<SessionDB>);

    const ctx = await cb.build(makeTask({ agentSessionId: "sess-current" }), codexAgent);
    const runningItem = ctx.combinedContextItems.find((item) => item.key === "running_sessions");
    const content = runningItem?.content as Record<string, unknown>;

    expect(listRunningSessionsSummary).toHaveBeenCalledWith({
      limit: 15,
      excludeSessionId: "sess-current",
    });
    expect(content).toMatchObject({
      status: "ok",
      scope: "cluster_database_running_sessions",
      current_session_id: "sess-current",
      running_sessions_truncated: {
        total: 16,
        shown: 15,
        sort: "updated_at_desc",
        message: "Showing 15 most recently active running sessions out of 16.",
      },
    });
    expect(content.sessions).toEqual([
      {
        agent_session_id: "running-0",
        title: "running-0",
        node_id: "node-A",
        folder_id: "folder-A",
        folder_name: "Folder A",
      },
      ...rows.slice(1).map((row) => ({
        agent_session_id: row.session_id,
        title: row.display_name,
        node_id: row.node_id,
        ...(row.folder_id ? { folder_id: row.folder_id } : {}),
        ...(row.folder_name ? { folder_name: row.folder_name } : {}),
      })),
    ]);
  });

  it("running_sessions가 정확히 15개이거나 0개이면 잘림 메타를 붙이지 않는다", async () => {
    async function buildWithPage(total: number) {
      const rows = Array.from({ length: total }, (_, idx) => ({
        session_id: `running-${idx}`,
        display_name: `Running ${idx}`,
        node_id: "node-A",
        folder_id: null,
        folder_name: null,
        updated_at: new Date("2026-06-01T00:00:00Z"),
      }));
      const listRunningSessionsSummary = vi.fn().mockResolvedValue({ sessions: rows, total });
      const cb = makeBuilder({
        listRunningSessionsSummary,
      } as unknown as Partial<SessionDB>);
      const ctx = await cb.build(makeTask({ agentSessionId: "sess-current" }), codexAgent);
      const runningItem = ctx.combinedContextItems.find((item) => item.key === "running_sessions");
      return runningItem?.content as Record<string, unknown>;
    }

    expect(await buildWithPage(15)).not.toHaveProperty("running_sessions_truncated");
    expect(await buildWithPage(0)).not.toHaveProperty("running_sessions_truncated");
  });

  it("retryable resume_context host 실패 뒤에도 신규 첫 turn context를 조립한다", async () => {
    const error = new SessionDataHostError({
      operation: "resume_context",
      retryable: true,
      message: "aborted due to timeout",
    });
    const getSession = vi.fn().mockResolvedValue(null);
    const cb = makeBuilder({
      getResumeContext: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        throw error;
      }),
      getSession,
    } as unknown as Partial<SessionDB>);

    const context = await cb.build(
      makeTask({ agentSessionId: "sess-current" }),
      codexAgent,
    );

    expect(context.assembledPrompt).toBe("user prompt");
    expect(getSession).toHaveBeenCalledWith("sess-current");
  });

  it.each([
    { operation: "resume_context", retryable: false },
    { operation: "get", retryable: true },
  ])("강등 대상이 아닌 host 실패는 전파한다: $operation/$retryable", async ({
    operation,
    retryable,
  }) => {
    const error = new SessionDataHostError({
      operation,
      retryable,
      message: "invalid host response",
    });
    const cb = makeBuilder({
      getResumeContext: vi.fn().mockRejectedValue(error),
    } as unknown as Partial<SessionDB>);

    await expect(cb.build(makeTask(), codexAgent)).rejects.toBe(error);
  });
});

describe("composeFirstTurnPrompt — 합성 알고리즘", () => {
  it("systemPrompt + context + userPrompt 합성", () => {
    const out = composeFirstTurnPrompt({
      effectiveSystemPrompt: "SP",
      combinedContextItems: [{ key: "ctx", content: "value" }],
      assembledPrompt: "USER",
    });
    expect(out).toBe(
      "SP\n\n<context>\n<ctx>\nvalue\n</ctx>\n</context>\n\nUSER",
    );
  });

  it("systemPrompt 없음 → context + userPrompt", () => {
    const out = composeFirstTurnPrompt({
      combinedContextItems: [{ key: "c", content: "v" }],
      assembledPrompt: "U",
    });
    expect(out).toBe("<context>\n<c>\nv\n</c>\n</context>\n\nU");
  });

  it("context 없음 → systemPrompt + userPrompt", () => {
    const out = composeFirstTurnPrompt({
      effectiveSystemPrompt: "SP",
      combinedContextItems: [],
      assembledPrompt: "U",
    });
    expect(out).toBe("SP\n\nU");
  });

  it("systemPrompt·context 둘 다 없음 → userPrompt만", () => {
    const out = composeFirstTurnPrompt({
      combinedContextItems: [],
      assembledPrompt: "U",
    });
    expect(out).toBe("U");
  });

  it("keeps the legacy prompt while carrying compiler parts through context framing", () => {
    const context = {
      effectiveSystemPrompt: "SP",
      combinedContextItems: [
        { key: "atom_context", content: "atom body" },
        { key: "page_context", content: { summary: "visible page" } },
      ],
      assembledPrompt: "USER",
      inputMaterialBreakdown: {
        systemParts: [createInputMaterialPart("system_prompt", "system/task_system_prompt", "SP")],
        contextParts: [[createInputMaterialPart(
          "soulstream_injection",
          "source/atom/node-1/0",
          "atom body",
          0,
        )], null],
      },
    };

    const result = composeFirstTurnPromptWithMaterial(context);

    expect(result.prompt).toBe(composeFirstTurnPrompt(context));
    expect(result.parts.reduce((sum, part) => sum + (part.raw_chars_utf16 ?? 0), 0))
      .toBe(result.prompt.length);
    expect(result.parts).toContainEqual(expect.objectContaining({
      source_key: "context/0/atom/source/atom/node-1/0",
      approximate_tokens: 0,
      estimate_source: "manifest",
    }));
    expect(result.parts).toContainEqual(expect.objectContaining({
      source_key: "context/1/content",
      category: "soulstream_injection",
    }));
  });
});

describe("ExecutionContextBuilder.buildResumeContextItems — legacy follow-up wrapper", () => {
  it("legacy wrapper도 soulstream_session 재주입 없이 running_sessions와 assigned_cards를 반환한다", async () => {
    const listRunningSessionsSummary = vi.fn().mockResolvedValue({ sessions: [], total: 0 });
    const cb = makeBuilder({ listRunningSessionsSummary } as Partial<SessionDB>);

    const items = await cb.buildResumeContextItems(makeTask(), codexAgent);

    expect(items.map((item) => item.key)).toEqual(["running_sessions" , "assigned_cards"]);
  });

  it("legacy wrapper는 claude_session_id/caller_info delta를 running_sessions 앞에 붙인다", async () => {
    const listRunningSessionsSummary = vi.fn().mockResolvedValue({ sessions: [], total: 0 });
    const cb = makeBuilder({ listRunningSessionsSummary } as Partial<SessionDB>);

    const items = await cb.buildResumeContextItems(
      makeTask({
        codexThreadId: "claude-session-1",
        callerInfo: { source: "agent", display_name: "새마음", agent_id: "agent-s" },
      }),
      codexAgent,
    );

    expect(items.map((item) => item.key)).toEqual([
      "claude_session_id_update",
      "caller_info_update",
      "running_sessions",
      "assigned_cards",
    ]);
    expect(items.map((item) => item.key)).not.toContain("soulstream_session");
  });
});

describe("ExecutionContextBuilder.buildFollowupContext — turn별 동적 context", () => {
  it("일반 후속 턴은 claude_session_id delta + caller_info delta + running_sessions만 끝에 싣는다", async () => {
    const listRunningSessionsSummary = vi.fn().mockResolvedValue({
      sessions: [{
        session_id: "other-session",
        display_name: "다른 세션",
        node_id: "node-A",
        folder_id: "folder-1",
        folder_name: "✨ 가상 프로젝트",
        updated_at: new Date("2026-07-13T00:00:00Z"),
      }],
      total: 1,
    });
    const cb = makeBuilder({ listRunningSessionsSummary } as Partial<SessionDB>);

    const ctx = await cb.buildFollowupContext(
      makeTask({ codexThreadId: "claude-session-1" }),
      codexAgent,
      {
        includeClaudeSessionIdUpdate: true,
        previousCallerInfo: { source: "browser", display_name: "Alice" },
        currentCallerInfo: {
          source: "agent",
          display_name: "새마음",
          agent_id: "agent-s",
        },
      },
    );

    expect(ctx.effectiveSystemPrompt).toBeUndefined();
    expect(ctx.contextItems.map((item) => item.key)).toEqual([
      "claude_session_id_update",
      "caller_info_update",
      "running_sessions",
      "assigned_cards",
    ]);
    expect(ctx.contextItems.map((item) => item.key)).not.toContain("soulstream_session");
    expect(ctx.contextItems.map((item) => item.key)).not.toContain("board_workspace");
    expect(ctx.contextItems.map((item) => item.key)).not.toContain("atom_context");
    expect(ctx.contextItems[0]!.content).toEqual({
      agent_session_id: "sess-1",
      claude_session_id: "claude-session-1",
    });
    expect(ctx.contextItems[1]!.content).toEqual({
      previous_caller_info: { source: "browser", display_name: "Alice" },
      current_caller_info: {
        source: "agent",
        display_name: "새마음",
        agent_id: "agent-s",
      },
    });
    expect(ctx.contextItems.at(-1)?.key).toBe("assigned_cards");
  });

  it("변경 없는 일반 후속 턴은 running_sessions와 assigned_cards를 주입한다", async () => {
    const listRunningSessionsSummary = vi.fn().mockResolvedValue({ sessions: [], total: 0 });
    const cb = makeBuilder({ listRunningSessionsSummary } as Partial<SessionDB>);

    const ctx = await cb.buildFollowupContext(
      makeTask({ codexThreadId: "claude-session-1" }),
      codexAgent,
      {
        includeClaudeSessionIdUpdate: false,
        previousCallerInfo: { source: "browser", display_name: "Alice" },
        currentCallerInfo: { source: "browser", display_name: "Alice" },
      },
    );

    expect(ctx.contextItems.map((item) => item.key)).toEqual(["running_sessions" , "assigned_cards"]);
  });

  it("교체된 옛 담당의 일반 후속 턴에 현재 담당 안내를 싣는다", async () => {
    const getSession = vi.fn().mockResolvedValue({
      card_id: "card-1",
      card_assignee_replacement: { current_assignee_session_id: "new-owner" },
    });
    const cb = makeBuilder({
      getSession: getSession as never,
      listRunningSessionsSummary: vi.fn().mockResolvedValue({ sessions: [], total: 0 }) as never,
      getAssignedCardContext: vi.fn().mockResolvedValue({
        capturedAt: "2026-10-30T00:00:00.000Z", total: 1, omitted: 0,
        cards: [{ id: "other-card", title: "다른 카드", status: "running", latestCommentAt: null, latestReportAt: null }],
      }) as never,
    });

    const ctx = await cb.buildFollowupContext(makeTask(), codexAgent);

    expect(getSession).toHaveBeenCalledWith("sess-1");
    expect(ctx.contextItems.map((item) => item.key)).toEqual([
      "running_sessions",
      "assigned_cards",
      "card_assignee_replacement",
    ]);
    expect(ctx.contextItems.at(-1)).toEqual({
      key: "card_assignee_replacement",
      content: {
        card_id: "card-1",
        replaced_by: "new-owner",
        notice: buildCardAssigneeReplacementNotice("sess-1", "new-owner"),
      },
    });
  });

  it.each([
    ["현재 담당", { card_id: "card-1", card_assignee_replacement: null }],
    ["일반 소속 세션", { card_id: "card-1", card_assignee_replacement: null }],
    ["카드 없는 세션", { card_id: null, card_assignee_replacement: null }],
  ])("%s에는 교체 안내 항목을 싣지 않는다", async (_name, session) => {
    const getSession = vi.fn().mockResolvedValue(session);
    const cb = makeBuilder({
      getSession: getSession as never,
      listRunningSessionsSummary: vi.fn().mockResolvedValue({ sessions: [], total: 0 }) as never,
      getAssignedCardContext: vi.fn().mockResolvedValue({
        capturedAt: "2026-10-30T00:00:00.000Z", total: 0, omitted: 0, cards: [],
      }) as never,
    });

    const ctx = await cb.buildFollowupContext(makeTask(), codexAgent);

    expect(getSession).toHaveBeenCalledWith("sess-1");
    expect(ctx.contextItems.map((item) => item.key)).toEqual(["running_sessions"]);
  });

  it("교체 안내 조회가 실패하면 경고만 남기고 나머지 후속 문맥을 유지한다", async () => {
    const error = new Error("session lookup unavailable");
    const getSession = vi.fn().mockRejectedValue(error);
    const logger = { warn: vi.fn() } as unknown as Logger;
    const cb = makeBuilder({
      getSession: getSession as never,
      listRunningSessionsSummary: vi.fn().mockResolvedValue({ sessions: [], total: 0 }) as never,
      getAssignedCardContext: vi.fn().mockResolvedValue({
        capturedAt: "2026-10-30T00:00:00.000Z", total: 0, omitted: 0, cards: [],
      }) as never,
    }, undefined, false, undefined, undefined, undefined, logger);

    const ctx = await cb.buildFollowupContext(makeTask(), codexAgent);

    expect(ctx.contextItems.map((item) => item.key)).toEqual(["running_sessions"]);
    expect(logger.warn).toHaveBeenCalledWith(
      { err: error, sessionId: "sess-1" },
      "card assignee replacement context read failed",
    );
  });

  it("compact 후 첫 사용자 메시지는 full context를 1회 재사용한다", async () => {
    const getSession = vi.fn().mockResolvedValue({ folder_id: "f-1" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "f-1",
      name: "✨ 가상 프로젝트",
      sort_order: 0,
      settings: { folderPrompt: "폴더 프롬프트" },
    });
    const getAllFolders = vi.fn().mockResolvedValue([]);
    const listRunningSessionsSummary = vi.fn().mockResolvedValue({ sessions: [], total: 0 });
    const cb = makeBuilder({
      getSession,
      getFolderById,
      getAllFolders,
      listRunningSessionsSummary,
    } as Partial<SessionDB>);

    const ctx = await cb.buildFollowupContext(makeTask(), codexAgent, {
      includeFullContext: true,
    });

    expect(ctx.effectiveSystemPrompt).toBe("폴더 프롬프트");
    expect(ctx.contextItems.map((item) => item.key)).toEqual([
      "soulstream_session",
      "board_workspace",
      "running_sessions",
      "assigned_cards",
    ]);
    expect(ctx.contextItems.map((item) => item.key)).not.toContain("card_assignee_replacement");
  });
});

describe("ExecutionContextBuilder — 후속 턴 running_sessions delta", () => {
  const runningRow = (id: string, title: string | null = `Title ${id}`) => ({
    session_id: id,
    display_name: title,
    node_id: "node-A",
    folder_id: "folder-1",
    folder_name: "✨ 가상 프로젝트",
    updated_at: new Date("2026-07-13T00:00:00Z"),
  });

  it("마커가 없으면 전체 목록을 싣고 보낸 그 목록으로 마커를 갱신한다", async () => {
    const listRunningSessionsSummary = vi.fn().mockResolvedValue({
      sessions: [runningRow("session-new")],
      total: 1,
    });
    const cb = makeBuilder({ listRunningSessionsSummary } as Partial<SessionDB>);

    const ctx = await cb.buildFollowupContext(makeTask(), codexAgent);

    expect(listRunningSessionsSummary).toHaveBeenCalledWith({
      limit: 200,
      excludeSessionId: "sess-1",
    });
    expect(ctx.contextItems).toContainEqual({
      key: "running_sessions",
      label: "Running Soulstream sessions",
      content: {
        status: "ok",
        scope: "cluster_database_running_sessions",
        current_session_id: "sess-1",
        sessions: [{
          agent_session_id: "session-new",
          title: "Title session-new",
          node_id: "node-A",
          folder_id: "folder-1",
          folder_name: "✨ 가상 프로젝트",
        }],
      },
    });
    expect(ctx.runningSessionsMarkerUpdate).toEqual({
      marker: { "session-new": "Title session-new" },
    });
  });

  it("마커가 있으면 새 세션과 끝난 세션만 delta로 싣는다", async () => {
    const listRunningSessionsSummary = vi.fn().mockResolvedValue({
      sessions: [runningRow("session-stays"), runningRow("session-new")],
      total: 2,
    });
    const cb = makeBuilder({ listRunningSessionsSummary } as Partial<SessionDB>);
    const task = makeTask({
      lastInjectedRunningSessions: {
        "session-stays": "Stays title",
        "session-ended": "Ended title",
      },
    });

    const ctx = await cb.buildFollowupContext(task, codexAgent);

    expect(ctx.contextItems).toContainEqual({
      key: "running_sessions",
      label: "Running Soulstream sessions (changes since previous turn)",
      content: {
        status: "ok",
        scope: "cluster_database_running_sessions",
        mode: "delta",
        current_session_id: "sess-1",
        running_total: 2,
        started: [{
          agent_session_id: "session-new",
          title: "Title session-new",
          node_id: "node-A",
          folder_id: "folder-1",
          folder_name: "✨ 가상 프로젝트",
        }],
        ended: [{ agent_session_id: "session-ended", title: "Ended title" }],
        message:
          "Only changes since the previous turn. started lists running sessions that were not in the previously reported list; ended lists previously reported sessions that are no longer running. Use list_sessions for the full list.",
      },
    });
    expect(ctx.runningSessionsMarkerUpdate).toEqual({
      marker: {
        "session-stays": "Title session-stays",
        "session-new": "Title session-new",
      },
    });
  });

  it("마커와 지금 집합이 같으면 running_sessions를 싣지 않는다", async () => {
    const listRunningSessionsSummary = vi.fn().mockResolvedValue({
      sessions: [runningRow("session-a")],
      total: 1,
    });
    const cb = makeBuilder({ listRunningSessionsSummary } as Partial<SessionDB>);
    const task = makeTask({
      lastInjectedRunningSessions: { "session-a": "Title session-a" },
    });

    const ctx = await cb.buildFollowupContext(task, codexAgent);

    expect(ctx.contextItems.map((item) => item.key)).not.toContain("running_sessions");
    expect(ctx.runningSessionsMarkerUpdate).toEqual({
      marker: { "session-a": "Title session-a" },
    });
  });

  it("includeFullContext면 마커가 있어도 전체 목록과 마커 갱신을 싣는다", async () => {
    const listRunningSessionsSummary = vi.fn().mockResolvedValue({
      sessions: [runningRow("session-a")],
      total: 1,
    });
    const cb = makeBuilder({ listRunningSessionsSummary } as Partial<SessionDB>);
    const task = makeTask({
      lastInjectedRunningSessions: { "session-a": "Title session-a" },
    });

    const ctx = await cb.buildFollowupContext(task, codexAgent, {
      includeFullContext: true,
    });

    expect(ctx.contextItems).toContainEqual(expect.objectContaining({
      key: "running_sessions",
      label: "Running Soulstream sessions",
    }));
    expect(ctx.runningSessionsMarkerUpdate).toEqual({
      marker: { "session-a": "Title session-a" },
    });
  });

  it("minimal scope면 running_sessions 항목도 마커 갱신도 없다", async () => {
    const listRunningSessionsSummary = vi.fn().mockResolvedValue({
      sessions: [runningRow("session-a")],
      total: 1,
    });
    const agent: AgentProfile = { ...codexAgent, context_scope: "minimal" };
    const cb = makeBuilder(
      { listRunningSessionsSummary } as Partial<SessionDB>,
      new AgentRegistry([agent]),
    );
    const task = makeTask({
      lastInjectedRunningSessions: { "session-gone": "Gone title" },
    });

    const ctx = await cb.buildFollowupContext(task, agent);

    expect(ctx.contextItems.map((item) => item.key)).not.toContain("running_sessions");
    expect(ctx.runningSessionsMarkerUpdate).toBeUndefined();
    expect(listRunningSessionsSummary).not.toHaveBeenCalled();
  });

  it("build 경로는 항목의 세션 목록과 마커를 같은 스냅샷에서 만든다", async () => {
    const listRunningSessionsSummary = vi.fn().mockResolvedValue({
      sessions: [runningRow("session-shared"), runningRow("session-snapshot-only")],
      total: 2,
    });
    const getResumeContext = vi.fn().mockResolvedValue({
      session: null,
      folderSessions: { sessions: [], total: 0 },
      runningSessions: {
        sessions: [runningRow("session-resume-only"), runningRow("session-shared")],
        total: 2,
      },
      predecessor: null,
    });
    const cb = makeBuilder({
      listRunningSessionsSummary,
      getResumeContext,
    } as Partial<SessionDB>);

    const ctx = await cb.build(makeTask(), codexAgent);
    const runningItem = ctx.combinedContextItems.find((item) => item.key === "running_sessions");
    const content = runningItem?.content as { sessions: Array<Record<string, unknown>> };

    expect(content.sessions.map((session) => session.agent_session_id)).toEqual([
      "session-shared",
      "session-snapshot-only",
    ]);
    expect(ctx.runningSessionsMarkerUpdate).toEqual({
      marker: {
        "session-shared": "Title session-shared",
        "session-snapshot-only": "Title session-snapshot-only",
      },
    });
  });
});

describe("ExecutionContextBuilder.buildBackendRolloverContext", () => {
  it("현재 세션 excerpt를 총 문자 상한으로 조회해 full context와 함께 반환한다", async () => {
    const getTurnExcerpt = vi.fn().mockResolvedValue({
      totalEvents: 50,
      turns: [{
        event_id: 49,
        event_type: "assistant_message",
        text: "recent tail",
        created_at: "2026-08-12T00:00:00.000Z",
      }],
    });
    const cb = makeBuilder({ getTurnExcerpt } as Partial<SessionDB>);
    const task = makeTask();

    const context = await cb.buildBackendRolloverContext(task, codexAgent, "prompt_too_long");

    expect(getTurnExcerpt).toHaveBeenCalledWith(
      task.agentSessionId,
      CLAUDE_ROLLOVER_HISTORY_MAX_CHARS,
    );
    expect(context.currentSessionExcerpt?.turns[0]?.text).toBe("recent tail");
    expect(context.contextItems.map((item) => item.key)).toContain("soulstream_session");
  });

  it("full context 조립 실패도 bounded excerpt 승계를 막지 않는다", async () => {
    const getResumeContext = vi.fn().mockRejectedValue(new Error("context unavailable"));
    const getTurnExcerpt = vi.fn().mockResolvedValue({
      totalEvents: 1,
      turns: [{
        event_id: 1,
        event_type: "user_message",
        text: "survives",
        created_at: "2026-08-12T00:00:00.000Z",
      }],
    });
    const cb = makeBuilder({ getResumeContext, getTurnExcerpt } as Partial<SessionDB>);

    const context = await cb.buildBackendRolloverContext(
      makeTask(),
      codexAgent,
      "prompt_too_long",
    );

    expect(context.contextItems).toEqual([]);
    expect(context.currentSessionExcerpt?.turns[0]?.text).toBe("survives");
  });

  it("transcript_missing은 turn excerpt 대신 세션 스토리를 싣는다", async () => {
    const getTurnExcerpt = vi.fn();
    const getGenerationCheckpointMaterial = vi.fn().mockResolvedValue({
      story: {
        highlight: null,
        narrative: "파일이 사라진 세션의 줄거리",
        unfoldedTurnSummaries: [],
        narrativeThroughEventId: null,
        foldCount: 1,
        updatedAt: null,
      },
      lastSummarizedFinalResponseEventId: null,
      recent: { records: [], omittedUnsummarized: 0 },
      childSessions: [],
      childSessionTotal: 0,
      totals: { turnSummaries: 0 },
    });
    const getAssignedCardContext = vi.fn().mockResolvedValue({
      capturedAt: "2026-11-21T00:00:00.000Z",
      total: 0,
      omitted: 0,
      cards: [],
    });
    const cb = makeBuilder({
      getTurnExcerpt,
      getGenerationCheckpointMaterial,
      getAssignedCardContext,
    } as unknown as Partial<SessionDB>);
    const task = makeTask();

    const context = await cb.buildBackendRolloverContext(task, codexAgent, "transcript_missing");

    expect(getTurnExcerpt).not.toHaveBeenCalled();
    expect(context.currentSessionExcerpt).toBeUndefined();
    expect(context.sessionStory).toContain("파일이 사라진 세션의 줄거리");
    expect(context.contextItems.map((item) => item.key)).toContain("soulstream_session");
  });
});

describe("ExecutionContextBuilder.buildSystemPrompt — Claude resume system prompt", () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => {
    globalThis.fetch = vi.fn() as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("always keeps the folder prompt without traversing page ancestry", async () => {
    const getSession = vi.fn().mockResolvedValue({ folder_id: "f-1" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "f-1",
      name: "folder",
      sort_order: 0,
      settings: { folderPrompt: "legacy folder prompt" },
    });
    const resolve = vi.fn().mockRejectedValue(new Error("full traversal must not run"));
    const cb = makeBuilder(
      { getSession, getFolderById } as Partial<SessionDB>,
      undefined,
      false,
      undefined,
      { resolve },
    );
    const task = makeTask({ systemPrompt: "task prompt" });

    await expect(cb.buildSystemPrompt(task, codexAgent)).resolves.toMatchObject({
      effectiveSystemPrompt: "legacy folder prompt\n\ntask prompt",
    });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("agent atom_contexts + folderPrompt + task.systemPrompt만 조립하고 context item용 atomContextNode는 제외", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ markdown: "# agent rules\nbody" }), { status: 200 }),
    );
    const getSession = vi.fn().mockResolvedValue({ folder_id: "f-1" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "f-1",
      name: "folder",
      sort_order: 0,
      settings: {
        folderPrompt: "folder prompt",
        atomContextNode: {
          nodeId: "11111111-2222-3333-4444-555555555555",
          depth: 2,
        },
      },
    });
    const agent: AgentProfile = {
      ...codexAgent,
      atom_contexts: [
        {
          node_id: "22222222-3333-4444-5555-666666666666",
          depth: 3,
          titles_only: false,
        },
      ],
    };
    const cb = makeBuilder(
      { getSession, getFolderById } as Partial<SessionDB>,
      new AgentRegistry([agent]),
      true,
    );

    const { effectiveSystemPrompt: prompt } = await cb.buildSystemPrompt(
      makeTask({ systemPrompt: "task prompt" }),
      agent,
    );

    expect(prompt).toContain("# agent rules");
    expect(prompt).toContain("\n\nfolder prompt\n\ntask prompt");
    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(1);
  });

  it("resume system prompt도 folderPrompt 상속 chain을 사용한다", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ markdown: "# agent rules\nbody" }), { status: 200 }),
    );
    const getSession = vi.fn().mockResolvedValue({ folder_id: "leaf" });
    const getFolderById = vi.fn().mockResolvedValue({
      id: "leaf",
      name: "Leaf",
      sort_order: 2,
      parent_folder_id: "root",
      settings: { folderPrompt: "leaf prompt" },
    });
    const getAllFolders = vi.fn().mockResolvedValue([
        {
          id: "root",
          name: "Root",
          sort_order: 0,
          parent_folder_id: null,
          settings: { folderPrompt: "root prompt" },
        },
        {
          id: "leaf",
          name: "Leaf",
          sort_order: 2,
          parent_folder_id: "root",
          settings: { folderPrompt: "leaf prompt" },
        },
      ]);
    const agent: AgentProfile = {
      ...codexAgent,
      atom_contexts: [
        {
          node_id: "22222222-3333-4444-5555-666666666666",
          depth: 3,
          titles_only: false,
        },
      ],
    };
    const cb = makeBuilder(
      { getSession, getFolderById, getAllFolders } as Partial<SessionDB>,
      new AgentRegistry([agent]),
      true,
    );

    const { effectiveSystemPrompt: prompt } = await cb.buildSystemPrompt(
      makeTask({ systemPrompt: "task prompt" }),
      agent,
    );

    expect(prompt).toContain("\n\nroot prompt\n\nleaf prompt\n\ntask prompt");
    expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(1);
  });
});


describe("assigned card input refresh",()=>{
  it("refreshes the same read-only slot on initial, ordinary resume and compact/rollover full context",async()=>{
    let status="todo";
    const read=vi.fn(async()=>({capturedAt:"2026-10-02T00:00:00Z",total:1,omitted:0,cards:[{id:"card",title:"현재",status,latestCommentAt:null,latestReportAt:null}]}));
    const builder=makeBuilder({getAssignedCardContext:read});
    const task=makeTask({contextItems:[{key:"assigned_cards",content:"stale supplied slot"}]});
    const initial=await builder.build(task,codexAgent);
    expect(initial.combinedContextItems.filter(i=>i.key==="assigned_cards")).toHaveLength(1);
    expect(initial.combinedContextItems.find(i=>i.key==="assigned_cards")!.content).toMatchObject({cards:[{status:"할 일"}]});
    status="running";
    expect((await builder.buildFollowupContext(task,codexAgent)).contextItems.find(i=>i.key==="assigned_cards")!.content).toMatchObject({cards:[{status:"실행 중"}]});
    status="review";
    expect((await builder.buildFollowupContext(task,codexAgent,{includeFullContext:true})).contextItems.find(i=>i.key==="assigned_cards")!.content).toMatchObject({cards:[{status:"검수 대기"}]});
    expect(read).toHaveBeenCalledTimes(3);
    expect(task.interventionQueue).toHaveLength(0);
  });
});

describe("assigned-card prepared input capture identity",()=>{
  it("uses available execution/input IDs without fabricating a canonical turn and leaves missing IDs null",async()=>{
    const snapshot={capturedAt:"2026-10-02T00:00:00Z",total:0,omitted:0,cards:[]};
    const capture=vi.fn(async()=>{});
    const builder=new ExecutionContextBuilder({getAssignedCardContext:vi.fn(async()=>snapshot)} as unknown as SessionDB,new AgentRegistry([codexAgent]),{
      nodeId:"node",atom:{enabled:false,serverUrl:"",apiKey:""},captureAssignedCardContext:capture,
    },silentLogger);
    const task=makeTask({executionRegistration:{registrationId:"reg",executionCommandId:"command"} as never});
    await builder.buildAssignedCardContext(task,"segment-input");
    expect(capture).toHaveBeenCalledWith({source:"prepared_model_input",sessionId:task.agentSessionId,registrationId:"reg",executionCommandId:"command",inputId:"segment-input",snapshot});
    await builder.buildAssignedCardContext(makeTask());
    expect(capture).toHaveBeenLastCalledWith(expect.objectContaining({registrationId:null,executionCommandId:null,inputId:null}));
  });
});

describe("generation checkpoint context", () => {
  it("replaces predecessor context, blanks the native ID, and reads both state sources", async () => {
    const getGenerationCheckpointMaterial = vi.fn().mockResolvedValue(emptyCheckpointMaterial("줄거리"));
    const getSupervisedCardContext = vi.fn().mockResolvedValue({
      capturedAt: "2026-10-05T00:00:00.000Z",
      counts: { running: 0, blocked: 0, review: 0, queued: 0, todo: 0 },
      cards: [],
      openQuestions: [],
      openQuestionTotal: 0,
    });
    const getAssignedCardContext = vi.fn().mockResolvedValue({
      capturedAt: "2026-10-05T00:00:00.000Z", total: 1, omitted: 0,
      cards: [{ id: "card", title: "현재", status: "running", latestCommentAt: null, latestReportAt: null }],
    });
    const builder = makeBuilder({
      getGenerationCheckpointMaterial,
      getSupervisedCardContext,
      getAssignedCardContext,
    } as unknown as Partial<SessionDB>);
    const task = makeTask({ agentSessionId: ownSessionIdForContextTest, persistent: true, codexThreadId: "native-old-session" });

    const context = await builder.buildGenerationContext(task, codexAgent, "generation-input");
    const keys = context.combinedContextItems.map((item) => item.key);
    const soulstream = context.combinedContextItems.find((item) => item.key === "soulstream_session");

    expect(keys).toContain("persistent_checkpoint");
    expect(keys).not.toContain("predecessor_session_summary");
    expect(keys.indexOf("persistent_checkpoint")).toBeLessThan(keys.indexOf("assigned_cards"));
    expect(soulstream?.content).toMatchObject({ claude_session_id: "(new session)" });
    expect(getGenerationCheckpointMaterial).toHaveBeenCalledWith(ownSessionIdForContextTest, expect.any(Object));
    expect(getSupervisedCardContext).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: ownSessionIdForContextTest,
      folderIds: null,
      cardLimit: 60,
      questionLimit: 10,
    }));
    expect(getAssignedCardContext).toHaveBeenCalledTimes(1);
  });

  it("continues a generation with cards and instructions when checkpoint history is unavailable", async () => {
    const getGenerationCheckpointMaterial = vi.fn().mockRejectedValue(new SessionDataHostError({
      operation: "generation_checkpoint_material",
      retryable: true,
      message: "aborted due to timeout",
    }));
    const getSupervisedCardContext = vi.fn().mockResolvedValue({
      capturedAt: "2026-10-05T00:00:00.000Z",
      counts: { running: 1, blocked: 0, review: 0, queued: 0, todo: 0 },
      cards: [{
        id: "checkpoint-card",
        title: "Card survives history timeout",
        status: "running",
        blockedKind: null,
        assignee: { kind: "human", agentId: null, sessionId: null },
      }],
      openQuestions: [],
      openQuestionTotal: 0,
    });
    const builder = makeBuilder({
      getGenerationCheckpointMaterial,
      getSupervisedCardContext,
      getAssignedCardContext: vi.fn().mockResolvedValue({
        capturedAt: "2026-10-05T00:00:00.000Z", total: 0, omitted: 0, cards: [],
      }),
    } as unknown as Partial<SessionDB>);
    const task = makeTask({
      agentSessionId: ownSessionIdForContextTest,
      persistent: true,
      metadata: [{
        type: "persistent_instructions",
        value: [{
          id: "instruction-1",
          text: "Keep the active deployment constraint.",
          source_turns: ["T42"],
          source_event_ids: [42],
          created_at: "2026-10-05T00:00:00.000Z",
          updated_at: "2026-10-05T00:00:00.000Z",
          status: "active",
          origin: "user",
        }],
      }],
    });

    const context = await builder.buildGenerationContext(task, codexAgent, "generation-input");
    const checkpoint = String(context.combinedContextItems.find((item) => item.key === "persistent_checkpoint")?.content);

    expect(checkpoint).toContain("## 이전 대화 기록을 불러오지 못함");
    expect(checkpoint).toContain("## 현재 상태");
    expect(checkpoint).toContain("Card survives history timeout");
    expect(checkpoint).toContain("Keep the active deployment constraint.");
    expect(context.checkpointStats.materialUnavailable).toBe(true);
    expect(getSupervisedCardContext).toHaveBeenCalledOnce();
  });

  it("continues to propagate ordinary errors from checkpoint material reads", async () => {
    const error = new Error("unexpected material failure");
    const builder = makeBuilder({
      getGenerationCheckpointMaterial: vi.fn().mockRejectedValue(error),
      getSupervisedCardContext: vi.fn().mockResolvedValue({
        capturedAt: "2026-10-05T00:00:00.000Z",
        counts: { running: 0, blocked: 0, review: 0, queued: 0, todo: 0 },
        cards: [],
        openQuestions: [],
        openQuestionTotal: 0,
      }),
      getAssignedCardContext: vi.fn().mockResolvedValue({
        capturedAt: "2026-10-05T00:00:00.000Z", total: 0, omitted: 0, cards: [],
      }),
    } as unknown as Partial<SessionDB>);

    await expect(builder.buildGenerationContext(
      makeTask({ agentSessionId: ownSessionIdForContextTest }),
      codexAgent,
      "generation-input",
    )).rejects.toBe(error);
  });

  it("injects active instructions newest first with their source turns", async () => {
    const getGenerationCheckpointMaterial = vi.fn().mockResolvedValue(emptyCheckpointMaterial(""));
    const getSupervisedCardContext = vi.fn().mockResolvedValue({
      capturedAt: "2026-10-05T00:00:00.000Z",
      counts: { running: 0, blocked: 0, review: 0, queued: 0, todo: 0 },
      cards: [],
      openQuestions: [],
      openQuestionTotal: 0,
    });
    const builder = makeBuilder({ getGenerationCheckpointMaterial, getSupervisedCardContext } as unknown as Partial<SessionDB>);
    const task = makeTask({
      agentSessionId: ownSessionIdForContextTest,
      persistent: true,
      metadata: [{
        type: "persistent_instructions",
        value: [
          {
            id: "older",
            text: "Multi-turn preference.",
            source_turns: ["T195", "T210"],
            source_event_ids: [31],
            created_at: "2026-10-01T00:00:00.000Z",
            updated_at: "2026-10-05T00:00:00.000Z",
            status: "active",
            origin: "extracted",
          },
          {
            id: "newest",
            text: "Newest preference.",
            source_turns: ["T220"],
            source_event_ids: [42],
            created_at: "2026-10-05T00:00:00.000Z",
            updated_at: "2026-10-06T00:00:00.000Z",
            status: "active",
            origin: "agent",
          },
          {
            id: "without-turn",
            text: "Manual preference.",
            source_turns: [],
            source_event_ids: [],
            created_at: "2026-10-01T00:00:00.000Z",
            updated_at: "2026-10-04T00:00:00.000Z",
            status: "active",
            origin: "user",
          },
          {
            id: "removed",
            text: "Removed preference.",
            source_turns: ["T225"],
            source_event_ids: [43],
            created_at: "2026-10-01T00:00:00.000Z",
            updated_at: "2026-10-03T00:00:00.000Z",
            status: "removed",
            origin: "extracted",
          },
        ],
      }],
    });

    const context = await builder.buildGenerationContext(task, codexAgent, "generation-input");
    const checkpoint = String(context.combinedContextItems.find((item) => item.key === "persistent_checkpoint")?.content);

    expect(checkpoint).toContain([
      "## 지속 지시",
      "- (T220) Newest preference.",
      "- (T195, T210) Multi-turn preference.",
      "- Manual preference.",
    ].join("\n"));
    expect(checkpoint).not.toContain("Removed preference.");
  });

  it.each([
    ["kept", true],
    ["omitted", false],
  ])("builds reset checkpoint state and %s stored instructions", async (_label, keepInstructions) => {
    const getGenerationCheckpointMaterial = vi.fn().mockResolvedValue({
      story: {
        highlight: null,
        narrative: "reset-story-marker",
        unfoldedTurnSummaries: [{
          eventId: 12,
          turnNumber: 12,
          content: "reset-summary-marker",
          turnStartEventId: 11,
          finalResponseEventId: 12,
          createdAt: new Date("2026-10-05T08:00:00.000Z"),
        }],
        narrativeThroughEventId: 12,
        foldCount: 1,
        updatedAt: new Date("2026-10-05T08:00:00.000Z"),
      },
      lastSummarizedFinalResponseEventId: null,
      recent: {
        records: [{
          event_id: 13,
          event_type: "user_message",
          text: "reset-recent-marker",
          created_at: "2026-10-05T08:10:00.000Z",
        }],
        omittedUnsummarized: 0,
      },
      childSessions: [],
      childSessionTotal: 0,
      totals: { turnSummaries: 12 },
    });
    const getSupervisedCardContext = vi.fn().mockResolvedValue({
      capturedAt: "2026-10-05T08:00:00.000Z",
      counts: { running: 0, blocked: 0, review: 0, queued: 0, todo: 0 },
      cards: [],
      openQuestions: [],
      openQuestionTotal: 0,
    });
    const builder = makeBuilder({
      getGenerationCheckpointMaterial,
      getSupervisedCardContext,
    } as unknown as Partial<SessionDB>);
    const instructionMetadata = {
      type: "persistent_instructions",
      value: [{
        id: "stored-1",
        text: "Stored reset instruction.",
        source_turns: [],
        source_event_ids: [],
        created_at: "2026-10-01T00:00:00.000Z",
        updated_at: "2026-10-05T00:00:00.000Z",
        status: "active",
        origin: "agent",
      }],
    };
    const task = makeTask({
      agentSessionId: ownSessionIdForContextTest,
      persistent: true,
      metadata: [instructionMetadata],
      activeGenerationRollover: {
        number: 2,
        reason: "context reset",
        requestedAt: "2026-10-05T09:00:00.000Z",
        fromBackendSessionId: "native-old",
        resetContext: true,
        keepInstructions,
      },
    });

    const context = await builder.buildGenerationContext(task, codexAgent, "generation-input");
    const checkpoint = String(context.combinedContextItems.find((item) => item.key === "persistent_checkpoint")?.content);

    expect(checkpoint).toContain("## 현재 상태");
    expect(checkpoint.includes("Stored reset instruction.")).toBe(keepInstructions);
    expect(checkpoint).not.toContain("reset-story-marker");
    expect(checkpoint).not.toContain("reset-summary-marker");
    expect(checkpoint).not.toContain("reset-recent-marker");
    expect(task.metadata).toContain(instructionMetadata);
  });

  it("writes numbered cards and sessions as #N lines in the first input of a new generation", async () => {
    const getGenerationCheckpointMaterial = vi.fn().mockResolvedValue({
      story: {
        highlight: null,
        narrative: "줄거리",
        unfoldedTurnSummaries: [],
        narrativeThroughEventId: null,
        foldCount: 0,
        updatedAt: null,
      },
      lastSummarizedFinalResponseEventId: null,
      recent: { records: [], omittedUnsummarized: 0 },
      childSessions: [{
        sessionId: "8a13f280-86be-4bd5-a2e4-9199f82aa63c",
        displayName: "카드 번호 구현",
        agentId: "agent-q",
        modelPreset: "claude-tango",
        status: "running",
        cardId: "61954137-8402-4ca3-947e-4105bf7a8139",
        reference: "#412.s2",
        createdAt: "2026-10-05T00:00:00.000Z",
      }],
      childSessionTotal: 1,
      totals: { turnSummaries: 0 },
    });
    const getSupervisedCardContext = vi.fn().mockResolvedValue({
      capturedAt: "2026-10-05T00:00:00.000Z",
      counts: { running: 1, blocked: 0, review: 0, queued: 0, todo: 0 },
      cards: [{
        id: "7349e4a2-d679-4702-83b4-fe7c3b1f2511",
        number: 412,
        title: "영구 관제 세션",
        status: "running",
        blockedKind: null,
        assignee: { kind: "session", agentId: "agent-q", sessionId: ownSessionIdForContextTest },
      }],
      openQuestions: [],
      openQuestionTotal: 0,
    });
    const getAssignedCardContext = vi.fn().mockResolvedValue({
      capturedAt: "2026-10-05T00:00:00.000Z", total: 0, omitted: 0, cards: [],
    });
    const builder = makeBuilder({
      getGenerationCheckpointMaterial,
      getSupervisedCardContext,
      getAssignedCardContext,
    } as unknown as Partial<SessionDB>);
    const task = makeTask({ agentSessionId: ownSessionIdForContextTest, persistent: true, codexThreadId: "native-old-session" });

    const context = await builder.buildGenerationContext(task, codexAgent, "generation-input");
    const checkpoint = String(context.combinedContextItems.find((item) => item.key === "persistent_checkpoint")?.content);

    expect(checkpoint).toContain("- #412 「영구 관제 세션」 실행 중 · 담당 이 세션");
    expect(checkpoint).toContain("- #412.s2 「카드 번호 구현」 · agent-q / claude-tango\n");
    expect(checkpoint).not.toContain("7349e4a2-d679-4702-83b4-fe7c3b1f2511 「");
  });
});

const ownSessionIdForContextTest = "4f795856-a9bf-4ae2-8adb-2e8ea15f9951";

describe("ExecutionContextBuilder — context_scope minimal", () => {
  const FOLDER_ATOM = "11111111-2222-3333-4444-555555555555";
  const AGENT_ATOM = "22222222-3333-4444-5555-666666666666";
  const SESSION_ATOM = "33333333-4444-5555-6666-777777777777";
  const FIVE_BLOCKS = [
    "page_context",
    "board_workspace",
    "running_sessions",
    "cogito_context",
    "atom_context",
  ];
  const originalFetch = globalThis.fetch;
  let fetchedUrls: string[];

  beforeEach(() => {
    fetchedUrls = [];
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
      const treeMatch = /\/api\/tree\/([^/]+)\/compile/.exec(url);
      if (treeMatch) {
        return new Response(JSON.stringify({ markdown: `# atom ${treeMatch[1]}` }), { status: 200 });
      }
      return new Response(JSON.stringify({
        status: "ok",
        checked_at: "2026-07-13T00:00:00Z",
        nodes: [{
          node_id: "node-A",
          status: "ok",
          data: { service: "soul-server-ts", status: "ok" },
        }],
        warnings: [],
      }), { status: 200 });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function makeScopeFixture(contextScope?: "full" | "focused" | "minimal", agentId?: string) {
    const folderSettings = {
      folderPrompt: "legacy folder prompt",
      atomContextNode: { nodeId: FOLDER_ATOM, depth: 2 },
    };
    const listRunningSessionsSummary = vi.fn().mockResolvedValue({
      sessions: [{
        session_id: "other",
        display_name: "Other",
        node_id: "node-B",
        folder_id: null,
        folder_name: null,
        updated_at: new Date("2026-07-13T00:00:00Z"),
      }],
      total: 1,
    });
    const resolve = vi.fn().mockResolvedValue({
      kind: "page-context",
      contextItem: {
        key: "page_context",
        content: { items: [{ category: "guidance", text: "page guidance" }] },
      },
      contextManifest: emptyPageContextManifest(),
      atomNodeIds: [],
    });
    const agent: AgentProfile = {
      ...codexAgent,
      ...(agentId ? { id: agentId } : {}),
      ...(contextScope ? { context_scope: contextScope } : {}),
      atom_contexts: [{ node_id: AGENT_ATOM, depth: 2, titles_only: false }],
    };
    const db = {
      getSession: vi.fn().mockResolvedValue({ folder_id: "folder-1" }),
      getFolderById: vi.fn().mockResolvedValue({
        id: "folder-1",
        name: "Legacy Folder",
        sort_order: 0,
        settings: folderSettings,
      }),
      getAllFolders: vi.fn().mockResolvedValue([{
          id: "folder-1",
          name: "Legacy Folder",
          sort_order: 0,
          parent_folder_id: null,
          settings: folderSettings,
        }]),
      listRunningSessionsSummary,
      getPrimarySessionBoardItem: vi.fn().mockResolvedValue({
        id: "session:sess-1",
        folderId: "folder-1",
        membershipKind: "primary",
        cardId: "item-1",
        itemType: "session",
        itemId: "sess-1",
        x: 0,
        y: 0,
        metadata: {},
      }),
      // 일반 세션의 대체 세대 체크포인트는 그 세션의 담당 카드만 읽는다.
      getAssignedCardContext: vi.fn().mockResolvedValue({
        capturedAt: "2026-07-13T00:00:00.000Z", total: 1, omitted: 0,
        cards: [{ id: "item-1", title: "카드", status: "running", latestCommentAt: null, latestReportAt: null }],
      }),
      getGenerationCheckpointMaterial: vi.fn().mockResolvedValue(emptyCheckpointMaterial("줄거리")),
      getSupervisedCardContext: vi.fn().mockResolvedValue({
        capturedAt: "2026-10-05T00:00:00.000Z",
        counts: { running: 0, blocked: 0, review: 0, queued: 0, todo: 0 },
        cards: [],
        openQuestions: [],
        openQuestionTotal: 0,
      }),
    } as unknown as Partial<SessionDB>;
    const builder = makeBuilder(
      db,
      new AgentRegistry([agent]),
      true,
      makeCogitoConfig(),
      { resolve },
    );
    const task = makeTask({
      systemPrompt: "task system",
      contextItems: [
        {
          key: "atom_context_sources",
          content: { nodes: [{ node_id: SESSION_ATOM, depth: 3, titles_only: false }] },
        },
        { key: "delegator_note", label: "위임자 자료", content: "위임자가 직접 준 자료" },
      ],
    });
    return { agent, builder, task, resolve, listRunningSessionsSummary };
  }

  it("minimal drops the five folder-inherited blocks on the first turn and keeps the rest", async () => {
    const full = makeScopeFixture("full", "agent-c");
    const fullKeys = (await full.builder.build(full.task, full.agent))
      .combinedContextItems.map((item) => item.key);
    for (const key of FIVE_BLOCKS) expect(fullKeys).toContain(key);
    fetchedUrls = [];

    const minimal = makeScopeFixture("minimal");
    const ctx = await minimal.builder.build(minimal.task, minimal.agent);
    const soulstream = ctx.combinedContextItems[0]?.content as Record<string, unknown>;

    expect(ctx.combinedContextItems.map((item) => item.key)).toEqual([
      "soulstream_session",
      "session_atom_context",
      "delegator_note",
      "assigned_cards",
    ]);
    expect(ctx.combinedContextItems[1]?.content).toContain(`# atom ${SESSION_ATOM}`);
    expect(soulstream.folder).toEqual({ id: "folder-1", title: "Legacy Folder" });
    expect(ctx.folderName).toBe("Legacy Folder");
    expect(ctx.effectiveSystemPrompt).toContain(`# atom ${AGENT_ATOM}`);
    expect(ctx.effectiveSystemPrompt).toContain("legacy folder prompt");
    expect(ctx.effectiveSystemPrompt).toContain("task system");
    expect(minimal.resolve).not.toHaveBeenCalled();
    expect(fetchedUrls.filter((url) => !url.includes("/api/tree/"))).toEqual([]);
    expect(fetchedUrls.some((url) => url.includes(FOLDER_ATOM))).toBe(false);
  });

  it("minimal generation context drops the five blocks and keeps the checkpoint", async () => {
    const { agent, builder, task } = makeScopeFixture("minimal");

    const ctx = await builder.buildGenerationContext(task, agent, "generation-input");
    const keys = ctx.combinedContextItems.map((item) => item.key);

    expect(keys).toEqual([
      "soulstream_session",
      "persistent_checkpoint",
      "session_atom_context",
      "delegator_note",
      "assigned_cards",
    ]);
    expect(ctx.effectiveSystemPrompt).toContain("legacy folder prompt");
  });

  it("minimal follow-up turns skip running_sessions but keep deltas and assigned_cards", async () => {
    const { agent, builder, task, listRunningSessionsSummary } = makeScopeFixture("minimal");

    const followup = await builder.buildFollowupContext(
      { ...task, codexThreadId: "claude-session-1" },
      agent,
      {
        includeClaudeSessionIdUpdate: true,
        previousCallerInfo: { source: "browser", display_name: "Alice" },
        currentCallerInfo: { source: "agent", display_name: "새마음", agent_id: "agent-s" },
      },
    );
    expect(followup.contextItems.map((item) => item.key)).toEqual([
      "claude_session_id_update",
      "caller_info_update",
      "assigned_cards",
    ]);
    expect(listRunningSessionsSummary).not.toHaveBeenCalled();

    const fullContext = await builder.buildFollowupContext(task, agent, { includeFullContext: true });
    const keys = fullContext.contextItems.map((item) => item.key);
    for (const key of FIVE_BLOCKS) expect(keys).not.toContain(key);
    expect(keys).toContain("assigned_cards");
  });

  it.each(["agent-a", "agent-b"])("focused profile %s keeps page and folder atom context but drops workspace lists", async (id) => {
    const { agent, builder, task, resolve, listRunningSessionsSummary } =
      makeScopeFixture("focused", id);
    expect(agent.context_scope).toBe("focused");

    const ctx = await builder.build(task, agent);
    const keys = ctx.combinedContextItems.map((item) => item.key);
    expect(keys).toContain("page_context");
    expect(keys).toContain("atom_context");
    expect(keys).not.toContain("board_workspace");
    expect(keys).not.toContain("running_sessions");
    expect(keys).not.toContain("cogito_context");
    expect(resolve).toHaveBeenCalled();
    expect(fetchedUrls.some((url) => url.includes(FOLDER_ATOM))).toBe(true);

    listRunningSessionsSummary.mockClear();
    const followup = await builder.buildFollowupContext(task, agent);
    expect(followup.contextItems.map((item) => item.key)).not.toContain("running_sessions");
    expect(listRunningSessionsSummary).not.toHaveBeenCalled();
  });
});

describe("session model fallback generation context", () => {
  it("reads only the session's own card and re-delivers the original request", async () => {
    const getGenerationCheckpointMaterial = vi.fn().mockResolvedValue(emptyCheckpointMaterial("줄거리"));
    const getSupervisedCardContext = vi.fn();
    const getAssignedCardContext = vi.fn().mockResolvedValue({
      capturedAt: "2026-11-10T00:00:00.000Z", total: 1, omitted: 0,
      cards: [{ id: "clip-card", title: "클립 다이제스트", status: "running", latestCommentAt: null, latestReportAt: null }],
    });
    const readEvents = vi.fn().mockResolvedValue([{
      event_type: "user_message",
      payload: { text: "이 클립의 다이제스트를 만들어 주세요" },
    }]);
    const builder = makeBuilder({
      getGenerationCheckpointMaterial,
      getSupervisedCardContext,
      getAssignedCardContext,
      readEvents,
    } as unknown as Partial<SessionDB>);
    // 재개 직후 task.prompt는 깨우기 문구로 덮여 있다.
    const task = makeTask({
      agentSessionId: ownSessionIdForContextTest,
      persistent: false,
      prompt: "[Scheduled wakeup]\n\n이어서 진행",
      codexThreadId: "native-argon",
    });

    const context = await builder.buildGenerationContext(task, codexAgent, "generation-input");
    const original = context.combinedContextItems.find((item) => item.key === "original_request");
    const checkpoint = context.combinedContextItems.find((item) => item.key === "persistent_checkpoint");

    expect(getSupervisedCardContext).not.toHaveBeenCalled();
    expect(getAssignedCardContext).toHaveBeenCalled();
    expect(String(checkpoint?.content)).toContain("클립 다이제스트");
    expect(String(original?.content)).toContain("이 클립의 다이제스트를 만들어 주세요");
    expect(String(original?.content)).not.toContain("이어서 진행");
  });
});
