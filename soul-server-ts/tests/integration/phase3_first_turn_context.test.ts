import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import { DefaultPageContextAssembler } from "../../src/context/page_context_assembler.js";
import { HostPageContextRepository } from "../../src/context/page_context_repository.js";
import { AncestorPageContextResolver } from "../../src/context/page_context_resolver.js";
import type { SessionDB } from "../../src/db/session_db.js";
import { PageYjsHostClientError } from "../../src/page/page_host_client.js";
import { SessionPageBindingService } from "../../src/page/session_page_binding_service.js";
import type {
  EnqueueSessionPageBinding,
  SessionPageBindingRow,
} from "@soulstream/mcp-contract";
import type { SessionPageBindingHostClient } from "../../src/control_plane/persistence_host_clients.js";
import { TaskCreation } from "../../src/task/task_creation.js";
import type { Task } from "../../src/task/task_models.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";
import { TaskRuntimeCommands } from "../../src/upstream/task_runtime_commands.js";

const logger = pino({ level: "silent" });

describe("Phase 3 first-turn page context integration", () => {
  it.each(["paired", "older-orchestrator"])("starts the first turn and binds the page with a %s host", async (hostVersion) => {
    const warn = vi.fn();
    const olderOrchestrator = hostVersion === "older-orchestrator";
    const unsupported = new PageYjsHostClientError("PAGE_YJS_HOST_OPERATION_NOT_FOUND", 404,
      "Unknown Page Yjs host operation", {});
    const order: string[] = [];
    let row: SessionPageBindingRow | null = null;
    const repository = {
      enqueue: vi.fn(async (input: EnqueueSessionPageBinding) => {
        order.push("intent");
        row = {
          session_id: input.sessionId,
          node_id: input.nodeId,
          target_page_id: input.targetPageId,
          target_block_id: input.targetBlockId,
          target_expected_version: input.targetExpectedVersion,
          session_type: input.sessionType,
          legacy_folder_id: input.legacyFolderId,
          page_state: input.initialPageState,
          legacy_state: "pending",
          attempts: 0,
          last_error: null,
          next_retry_at: new Date(0),
        };
        return row;
      }),
      get: vi.fn(async () => row),
      markPageBound: vi.fn(async () => {
        order.push("bind");
        row = { ...row!, page_state: "bound" };
      }),
      markLegacyCompleted: vi.fn(async () => {
        row = { ...row!, legacy_state: "completed" };
      }),
    } as unknown as SessionPageBindingHostClient;

    const blocks = [
      {
        id: "guidance-root",
        page_id: "page-1",
        parent_id: null,
        position_key: "a",
        block_type: "guidance",
        text: "Keep the first turn grounded in the page.",
        properties: { enabled: true, scope: "first-turn" },
        collapsed: false,
      },
      {
        id: "block-session",
        page_id: "page-1",
        parent_id: "guidance-root",
        position_key: "b",
        block_type: "paragraph",
        text: "/세션",
        properties: {},
        collapsed: false,
      },
    ];
    const pageHost = {
      getPage: vi.fn(async () => {
        if (olderOrchestrator) throw unsupported;
        return {
          page: {
            id: "page-1",
            title: "Phase 3",
            daily_date: null,
            version: 7,
            archived: false,
            metadata: {},
            created_at: "2026-07-13T00:00:00Z",
            updated_at: "2026-07-13T00:00:00Z",
          },
          blocks,
        };
      }),
      getDailyPage: vi.fn(),
      getBacklinks: vi.fn(async () => {
        if (olderOrchestrator) throw unsupported;
        return { items: [], next_cursor: null };
      }),
      batchPageOperations: vi.fn(async (input: Record<string, any>) => {
        const operation = input.operations[0];
        const block = blocks.find((candidate) => candidate.id === operation.block_id)!;
        block.block_type = operation.block_type;
        block.properties = operation.properties;
      }),
    };
    const bindingService = new SessionPageBindingService({
      nodeId: "node-1",
      repository,
      pageHost: pageHost as unknown as ConstructorParameters<typeof SessionPageBindingService>[0]['pageHost'],
      legacyProjection: { project: vi.fn() },
      logger,
    });
    const db = {
      assignSessionToFolder: vi.fn(async () => { order.push("folder"); }),
      getFolderById: vi.fn(async () => ({ id: "folder-1" })),
      getAllFolders: vi.fn(async () => []),
    } as unknown as SessionDB;
    const registerSession = vi.fn(async () => { order.push("register"); });
    const tasks = new Map<string, Task>();
    const creation = new TaskCreation({
      nodeId: "node-1",
      db,
      sessionMutations: { registerSession } as never,
      persistence: { enqueueMetadataEffect: vi.fn().mockResolvedValue(1) } as never,
      broadcaster: {
        emitCatalogUpdated: vi.fn(async () => undefined),
        emitSessionCreated: vi.fn(async () => { order.push("created"); }),
      } as unknown as SessionBroadcaster,
      logger,
      taskCreationHook: bindingService,
      hasTask: (sessionId) => tasks.has(sessionId),
      rememberTask: (task) => tasks.set(task.agentSessionId, task),
    });
    const resolver = new AncestorPageContextResolver(
      new HostPageContextRepository(repository, pageHost as never),
      new DefaultPageContextAssembler(),
      { warn },
    );
    let contextResult: Awaited<ReturnType<typeof resolver.resolve>> | undefined;
    let contextPromise: Promise<void> | undefined;
    const runtime = new TaskRuntimeCommands({
      agentRegistry: {
        get: () => ({
          id: "codex-default",
          name: "Codex",
          backend: "codex",
          workspace_dir: "/tmp/codex",
        }),
      },
      taskManager: {
        createTask: (params) => creation.createTask(params),
        addIntervention: vi.fn(),
      },
      taskExecutor: {
        startNewExecution: async (task, agent) => {
          order.push("start");
          contextPromise = resolver.resolve(task, agent).then((result) => {
            contextResult = result;
            order.push("context");
          });
        },
      },
      logger,
    });

    await runtime.createSession({
      agentSessionId: "sess-first-turn",
      prompt: "Start from this page",
      profileId: "codex-default",
      callerInfo: { source: "browser" },
      folderId: "folder-1",
      pageAnchor: { pageId: "page-1", blockId: "block-session", expectedVersion: 7 },
    });
    await contextPromise;
    await creation.waitForDeferredEffects("sess-first-turn");

    expect(registerSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "sess-first-turn",
        nodeId: "node-1",
      }),
      "register_session:sess-first-turn",
    );
    expect(order.indexOf("register")).toBeLessThan(order.indexOf("intent"));
    expect(order.indexOf("intent")).toBeLessThan(order.indexOf("start"));
    expect(order.indexOf("start")).toBeLessThan(order.indexOf("created"));
    expect(blocks[1]).toMatchObject({
      block_type: "session_ref",
      properties: { sessionId: "sess-first-turn", primary: true },
    });
    if (olderOrchestrator) {
      expect(contextResult).toEqual({ kind: "no-page-anchor" });
      expect(warn).toHaveBeenCalledWith({ sessionId: "sess-first-turn" },
        "Page context skipped until the orchestrator supports session-scoped reads");
      return;
    }
    expect(contextResult).toMatchObject({
      kind: "page-context",
      atomNodeIds: [],
      contextItem: {
        key: "page_context",
        content: {
          anchor: { page_id: "page-1", block_id: "block-session" },
          items: [{ text: "Keep the first turn grounded in the page." }],
        },
      },
    });
  });
});
