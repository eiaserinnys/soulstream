import "./admin_owner_fixture.js";
import { toolResult } from "./typecheck-helpers.js";
import http from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentRegistry } from "../../src/agent_registry.js";
import { AgentProfileSource } from "../../src/agent_profile_source.js";
import type { CatalogService } from "../../src/catalog/catalog_service.js";
import type { SessionDB } from "../../src/db/session_db.js";
import type { McpRuntime, OrchProxyConfig } from "../../src/mcp/runtime.js";
import { UnknownModelPresetError } from "@soulstream/model-catalog";
import {
  buildInternalMcpServer,
  buildServer,
} from "../../src/server.js";
import { assertRunnerJsonValue } from "../../src/runner/frame_protocol.js";
import type { TaskExecutor } from "../../src/task/task_executor.js";
import { TaskCreation, type TaskCreationDeps } from "../../src/task/task_creation.js";
import { TaskOwnedByAnotherNodeError } from "../../src/task/task_hydration_errors.js";
import {
  createExecutionActivation,
  type Task,
} from "../../src/task/task_models.js";
import type {
  AddInterventionParams,
  AddInterventionResult,
  StartExecutionCallback,
  TaskManager,
} from "../../src/task/task_manager.js";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import { advanceUntilSettled, createSourceWithOutage, createSourceWithPendingRefresh } from "../helpers/controllable_agent_profile_source.js";

const openClients: Client[] = [];
const openServers: Awaited<ReturnType<typeof buildServer>>[] = [];

function createSilentLogger() {
  const noop = () => {};
  return {
    fatal: noop,
    error: noop,
    warn: noop,
    info: noop,
    debug: noop,
    trace: noop,
    silent: noop,
    level: "silent",
    child: () => createSilentLogger(),
  } as unknown as McpRuntime["logger"];
}

const queuedIntervention: AddInterventionResult = { delivered: false, queued: true, queuePosition: 1, consumeWhen: "next_turn", reason: "next_turn_required" };

function makeRuntime(
  addInterventionResult: AddInterventionResult | Error,
  orch?: OrchProxyConfig,
  agents?: AgentProfile[],
  callerFolderId: string | null = "caller-folder",
  callerBoardItems: Array<{
    id: string;
    folderId: string;
    containerKind?: "folder" | "task";
    containerId?: string;
    membershipKind?: "primary" | "reference";
    itemType: "session";
    itemId: string;
    x: number;
    y: number;
    metadata?: Record<string, unknown>;
  }> = [],
): McpRuntime & {
  addIntervention: ReturnType<typeof vi.fn>;
  createTask: ReturnType<typeof vi.fn>;
  onResume: ReturnType<typeof vi.fn<StartExecutionCallback>>;
  startNewExecution: ReturnType<typeof vi.fn>;
} {
  const addIntervention = vi.fn(
    async (_p: AddInterventionParams, _r: StartExecutionCallback) => {
      if (addInterventionResult instanceof Error) throw addInterventionResult;
      return addInterventionResult;
    },
  );
  const createTask = vi.fn(async (params) => ({
    agentSessionId: params.agentSessionId,
    status: "running" as const,
  }));
  const startNewExecution = vi.fn();
  const taskManager = {
    createTask,
    addIntervention,
    getTask: vi.fn((sessionId: string) => {
      if (sessionId === "caller-sess-1") {
        return {
          profileId: "codex-default",
          callerInfo: {
            source: "browser",
            email: "owner@example.com",
          },
        };
      }
      if (sessionId === "caller-sess-no-email") {
        return {
          profileId: "codex-default",
          callerInfo: { source: "browser" },
        };
      }
      return undefined;
    }),
    listTasks: vi.fn(() => []),
  } as unknown as TaskManager;
  const agentRegistry = new AgentRegistry(agents ?? [
    {
      id: "codex-default",
      name: "Codex Default",
      backend: "codex",
      workspace_dir: "/tmp/codex",
    },
  ]);
  const onResume = vi.fn<StartExecutionCallback>((task, activation) => {
    if (!task.profileId) {
      throw new Error(`Cannot auto-resume ${task.agentSessionId}: task is missing profileId`);
    }
    const agent = task.agentProfileSnapshot ?? agentRegistry.get(task.profileId);
    if (!agent) {
      throw new Error(
        `Cannot auto-resume ${task.agentSessionId}: unknown agent profile ${task.profileId}`,
      );
    }
    return startNewExecution(task, agent, activation);
  });
  return {
    nodeId: "node-test",
    agentsConfigPath: "/tmp/agents.yaml",
    db: {
      getSession: vi.fn(async (sessionId: string) =>
        sessionId === "caller-sess-1" ? { folder_id: callerFolderId } : null,
      ),
      getSessionOwnerNode: vi.fn(async () => null),
      getBoardItems: vi.fn(async () => callerBoardItems),
      getPrimarySessionBoardItem: vi.fn(async (sessionId: string) =>
        callerBoardItems.find((item) =>
          item.itemType === "session" &&
          item.itemId === sessionId &&
          (item.membershipKind ?? "primary") === "primary"
        ) ?? null,
      ),
      resolveBoardYjsContainerScope: vi.fn(async (container) =>
        container.containerKind === "task"
          ? {
              folderId: callerFolderId ?? "root",
              containerKind: container.containerKind,
              containerId: container.containerId,
            }
          : {
              folderId: container.containerId,
              containerKind: "folder",
              containerId: container.containerId,
            },
      ),
    } as unknown as SessionDB,
    taskManager,
    taskExecutor: { startNewExecution } as unknown as TaskExecutor,
    onResume,
    agentRegistry,
    catalogService: {} as CatalogService,
    logger: createSilentLogger(),
    orch,
    addIntervention,
    createTask,
    startNewExecution,
  };
}

function confirmRemoteOwnerAfterNotOwner(
  runtime: McpRuntime,
  targetSessionId: string,
): void {
  let targetLookups = 0;
  vi.mocked(runtime.db.getSessionOwnerNode).mockImplementation(async (sessionId) => {
    if (sessionId !== targetSessionId) return null;
    const nodeId = targetLookups++ === 0 ? "node-test" : "node-remote";
    return { node_id: nodeId };
  });
}
async function createClient(runtime: McpRuntime, options: { headers?: Record<string, string> } = {}): Promise<Client> {
 const server = await buildInternalMcpServer({ logger: createSilentLogger(), runtime, path: "/mcp/internal", statelessTransport: true, auth: { requireAuth: false, bearerToken: "", allowedHosts: ["127.0.0.1", "localhost"] } });
 openServers.push(server);const url=await server.listen({host:"127.0.0.1",port:0});
 const client=new Client({name:"session-mgmt-test",version:"0.0.0"});
 await client.connect(new StreamableHTTPClientTransport(new URL(url+"/mcp/internal"),options.headers?{requestInit:{headers:options.headers}}:undefined));openClients.push(client);return client;
}


function callTool(client: Client, name: string, args: Record<string, unknown>) {
  return client.callTool({ name, arguments: args });
}

interface CapturedRequest {
  method?: string;
  url?: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface CapturedResponse {
  status?: number;
  body?: unknown;
}

async function createOrchCapture(
  status = 200,
  handler?: (request: CapturedRequest) => CapturedResponse,
): Promise<{
  orch: OrchProxyConfig;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}> {
  const requests: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
      });
      const captured = requests[requests.length - 1]!;
      const response = handler?.(captured) ?? { status, body: {} };
      res.writeHead(response.status ?? status, {
        "content-type": "application/json",
      });
      res.end(JSON.stringify(response.body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("listen failed");
  return {
    orch: {
      baseUrl: `http://127.0.0.1:${address.port}`,
      headers: { authorization: "Bearer test-token" },
    },
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

afterEach(async () => {
  while (openClients.length > 0) {
    const client = openClients.pop();
    try {
      await client?.close();
    } catch {
      // ignore cleanup failures
    }
  }
  while (openServers.length > 0) {
    const server = openServers.pop();
    try {
      if (server?.closeMcp) await server.closeMcp();
      await server?.internalMcpServer?.close();
      await server?.close();
    } catch {
      // ignore cleanup failures
    }
  }
});

describe("node-local worktree tools", () => {
  it.each([
    ["list_worktrees", "list", { repo_id: "repo-1" }],
    ["create_worktree", "create", { repo_id: "repo-1", branch: "feature/local", mode: "new" }],
    ["remove_worktree", "remove", { worktree_id: "worktree-1" }],
    ["delete_worktree_branch", "deleteBranch", { worktree_id: "worktree-1" }],
  ] as const)("%s always executes on the receiving node", async (name, method, args) => {
    const capture = await createOrchCapture(500, () => ({ body: { error: "unexpected remote call" } }));
    try {
      const runtime = makeRuntime(queuedIntervention, capture.orch);
      const localResult = method === "list"
        ? { worktrees: [{ worktreeId: "local-worktree" }], nextCursor: null, total: 1 }
        : { worktreeId: "local-worktree" };
      const execute = vi.fn(async () => localResult);
      runtime.worktreeService = { [method]: execute } as unknown as McpRuntime["worktreeService"];
      const client = await createClient(runtime);
      const result = await client.callTool({
        name,
        arguments: { ...args, node_id: "node-remote", caller_session_id: "caller-sess-1" },
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual(localResult);
      expect(execute).toHaveBeenCalledWith(expect.objectContaining({ actorSessionId: "caller-sess-1" }));
      expect(capture.requests).toEqual([]);
    } finally {
      await capture.close();
    }
  });
});

describe("agent profile backend boundary", () => {
  const codexAgent: AgentProfile = {
    id: "codex-default",
    name: "라온빈",
    backend: "codex",
    workspace_dir: "/tmp/codex",
  };
  const claudeAgent: AgentProfile = {
    id: "claude-agent-q",
    name: "라온빈",
    backend: "claude",
    workspace_dir: "/tmp/claude",
  };

  async function createTwoAgentClient() {
    const runtime = makeRuntime(queuedIntervention, undefined, [codexAgent, claudeAgent]);
    return { runtime, client: await createClient(runtime) };
  }

  it("list_local_agents는 registry agent를 backend와 함께 모두 반환", async () => {
    const agentWithPreset: AgentProfile = {
      ...codexAgent,
      default_preset: "codex-5.6-quebec",
      aliases: [
        {
          id: "codex-opus-alias",
          default_preset: "claude-sigma",
        },
      ],
    };
    const runtime = makeRuntime(
      queuedIntervention,
      undefined,
      [agentWithPreset, claudeAgent],
    );
    const client = await createClient(runtime);

    const result = await client.callTool({
      name: "list_local_agents",
      arguments: {},
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      agents: [
        {
          id: "codex-default",
          name: "라온빈",
          backend: "codex",
          max_turns: null,
          default_preset: "codex-5.6-quebec",
        },
        {
          id: "claude-agent-q",
          name: "라온빈",
          backend: "claude",
          max_turns: null,
        },
      ],
    });
    expect(result.structuredContent).not.toHaveProperty("agents.0.aliases");
  });

  it("list_local_agents는 중앙 출처와 stale 상태를 함께 노출", async () => {
    const runtime = makeRuntime(
      queuedIntervention,
      undefined,
      [codexAgent],
    );
    runtime.agentProfileSource = {
      list: vi.fn(async () => [{
        profile: codexAgent,
        source: "db" as const,
        stale: true,
        hasPortrait: false,
        portraitSource: "none" as const,
      }]),
      resolve: vi.fn(),
      resolveForNewSession: vi.fn(),
      state: vi.fn(() => ({
        stale: true,
        checkedAt: "2026-08-07T00:00:00.000Z",
        lastError: "orch down",
        counts: { db: 1 },
      })),
    };
    const client = await createClient(runtime);

    const result = await client.callTool({
      name: "list_local_agents",
      arguments: {},
    });

    expect(result.structuredContent).toEqual({
      agents: [{
        id: "codex-default",
        name: "라온빈",
        backend: "codex",
        max_turns: null,
        source: "db",
        stale: true,
      }],
    });
  });

  it("lists only bound executable central profiles even when local YAML conflicts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "profile-list-"));
    const runtime = makeRuntime(queuedIntervention, undefined, []);
    runtime.agentsConfigPath = join(dir, "agents.yaml");
    writeFileSync(join(dir, "agents.yaml"), "agents:\n  - id: agent-a\n    name: Local\n    backend: claude\n    workspace_dir: /virtual/local\n  - id: local-only\n    name: Local Only\n    backend: codex\n    workspace_dir: /virtual/other\n");
    const row = { agent_id: "agent-a", name: "Central", backend: "codex", node_binding: { workspace_dir: "/virtual/central" },
      atom_contexts: [], default_preset: null, aliases: [], has_portrait: false, version: 1, updated_at: "2000-01-01T00:00:00Z" };
    const source = new AgentProfileSource({ cachePath: join(dir, "cache.json"), runtimeUrl: "http://central.invalid/runtime",
      logger: createSilentLogger(), agentRegistry: runtime.agentRegistry,
      fetchRuntime: async () => ({ profiles: [row, { ...row, agent_id: "agent-b", node_binding: null }, { ...row, agent_id: "agent-c", backend: null }] }) });
    try {
      await source.initialize();
      runtime.agentProfileSource = source;
      const client = await createClient(runtime);
      const result = await client.callTool({ name: "list_local_agents", arguments: {} });
      expect(result.structuredContent).toEqual({ agents: [{ id: "agent-a", name: "Central", backend: "codex", max_turns: null, source: "db", stale: false }] });
    } finally {
      source.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("create_agent_session은 선택한 backend profile을 executor에 그대로 전달", async () => {
    const { runtime, client } = await createTwoAgentClient();

    const result = await callTool(client, "create_agent_session", {
      agent_id: "claude-agent-q",
      prompt: "hi",
      model_preset: "claude-mike",
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      status: "running",
    });
    expect(runtime.createTask).toHaveBeenCalledTimes(1);
    expect(runtime.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ modelPreset: "claude-mike" }),
    );
    expect(runtime.startNewExecution).toHaveBeenCalledWith(
      expect.objectContaining({ agentSessionId: expect.any(String) }),
      claudeAgent,
    );
  });

  it("create_agent_session은 명시 preset이 limit_rejected면 작업 생성 전에 오류를 반환", async () => {
    const capture = await createOrchCapture(200, () => ({
      body: {
        model_presets: [
          {
            id: "claude-explicit",
            available: false,
            reason: "limit_rejected",
            reason_label: "한도 거부 중",
            resets_at: "2026-10-12T04:00:00.000Z",
          },
          {
            id: "claude-default",
            available: true,
            reason: null,
            reason_label: null,
            resets_at: null,
          },
        ],
      },
    }));
    try {
      const runtime = makeRuntime(
        queuedIntervention,
        capture.orch,
        [{ ...claudeAgent, default_preset: "claude-default" }],
      );
      const client = await createClient(runtime);

      const result = await client.callTool({
        name: "create_agent_session",
        arguments: {
          agent_id: "claude-agent-q",
          prompt: "hi",
          model_preset: "claude-explicit",
        },
      });

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual({
        error:
          "Model preset 'claude-explicit' is unavailable on node node-test: 한도 거부 중 (resets_at: 2026-10-12T04:00:00.000Z)",
      });
      expect(runtime.createTask).not.toHaveBeenCalled();
      expect(runtime.startNewExecution).not.toHaveBeenCalled();
      expect(capture.requests).toHaveLength(2);
      expect(capture.requests[0]).toMatchObject({
        method: "GET",
        url: "/api/nodes/node-test/model-presets",
        body: "",
      });
    } finally {
      await capture.close();
    }
  });

  it("create_agent_session은 명시 preset이 소진된 Codex면 작업 생성 전에 오류를 반환", async () => {
    const capture = await createOrchCapture(200, () => ({
      body: {
        model_presets: [
          {
            id: "codex-exhausted",
            backend: "codex",
            available: true,
            reason: "quota_exhausted",
            reason_label: "7일 사용량 제한",
            resets_at: "2026-10-12T04:00:00.000Z",
          },
          {
            id: "claude-default",
            backend: "claude",
            available: true,
            reason: null,
            reason_label: null,
            resets_at: null,
          },
        ],
      },
    }));
    try {
      const runtime = makeRuntime(
        queuedIntervention,
        capture.orch,
        [{ ...codexAgent, default_preset: "claude-default" }],
      );
      const client = await createClient(runtime);

      const result = await client.callTool({
        name: "create_agent_session",
        arguments: {
          agent_id: "codex-default",
          prompt: "hi",
          model_preset: "codex-exhausted",
        },
      });

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual({
        error:
          "Model preset 'codex-exhausted' is unavailable on node node-test: 7일 사용량 제한 (resets_at: 2026-10-12T04:00:00.000Z)",
      });
      expect(runtime.createTask).not.toHaveBeenCalled();
      expect(runtime.startNewExecution).not.toHaveBeenCalled();
      expect(capture.requests).toHaveLength(2);
    } finally {
      await capture.close();
    }
  });

  it("create_agent_session은 명시 preset이 없으면 프로필 기본 preset을 사전 확인한다", async () => {
    const capture = await createOrchCapture(200, () => ({
      body: {
        model_presets: [{
          id: "codex-default",
          available: false,
          reason: "limit_rejected",
          reason_label: "7일 한도 거부 중",
          resets_at: "2026-10-13T04:00:00.000Z",
        }],
      },
    }));
    try {
      const runtime = makeRuntime(
        queuedIntervention,
        capture.orch,
        [{ ...codexAgent, default_preset: "codex-default" }],
      );
      const client = await createClient(runtime);

      const result = await client.callTool({
        name: "create_agent_session",
        arguments: { agent_id: "codex-default", prompt: "hi" },
      });

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual({
        error:
          "Model preset 'codex-default' is unavailable on node node-test: 7일 한도 거부 중 (resets_at: 2026-10-13T04:00:00.000Z)",
      });
      expect(runtime.createTask).not.toHaveBeenCalled();
      expect(runtime.startNewExecution).not.toHaveBeenCalled();
      expect(capture.requests).toHaveLength(2);
    } finally {
      await capture.close();
    }
  });

  it("create_agent_session은 fallback 순서에서 고른 preset과 원래 순서를 전달한다", async () => {
    const capture = await createOrchCapture(200, () => ({
      body: {
        model_presets: [
          {
            id: "gemini-4-argon",
            available: false,
            reason: "limit_rejected",
            reason_label: "한도 거부 중",
            resets_at: "2026-10-12T04:00:00.000Z",
          },
          {
            id: "claude-sigma",
            available: true,
            reason: null,
            reason_label: null,
            resets_at: null,
            weekly_headroom: { remaining_percent: 70 },
          },
          {
            id: "codex-6.1-quebec",
            available: true,
            reason: null,
            reason_label: null,
            resets_at: null,
            weekly_headroom: { remaining_percent: 80 },
          },
        ],
      },
    }));
    try {
      const runtime = makeRuntime(
        queuedIntervention,
        capture.orch,
        [{ ...claudeAgent, default_preset: "gemini-4-argon" }],
      );
      const client = await createClient(runtime);

      const result = await client.callTool({
        name: "create_agent_session",
        arguments: {
          agent_id: "claude-agent-q",
          prompt: "hi",
          model_preset_fallbacks: ["claude-sigma", "codex-6.1-quebec"],
          reasoning_effort: "high",
        },
      });

      expect(result.isError).not.toBe(true);
      expect(runtime.createTask).toHaveBeenCalledTimes(1);
      const createParams = runtime.createTask.mock.calls[0]![0] as Record<string, unknown>;
      expect(createParams).toMatchObject({
        modelPreset: "claude-sigma",
        initialModelPreset: "gemini-4-argon",
        modelPresetFallbacks: ["claude-sigma", "codex-6.1-quebec"],
      });
      expect(createParams).not.toHaveProperty("reasoningEffort");
      expect(runtime.startNewExecution).toHaveBeenCalledTimes(1);
    } finally {
      await capture.close();
    }
  });

  it("create_agent_session은 primary preset을 쓸 수 있으면 reasoning_effort를 유지한다", async () => {
    const capture = await createOrchCapture(200, () => ({
      body: {
        model_presets: [
          {
            id: "gemini-4-argon",
            available: true,
            reason: null,
            reason_label: null,
            resets_at: null,
            weekly_headroom: { remaining_percent: 60 },
          },
          {
            id: "claude-sigma",
            available: true,
            reason: null,
            reason_label: null,
            resets_at: null,
            weekly_headroom: { remaining_percent: 70 },
          },
        ],
      },
    }));
    try {
      const runtime = makeRuntime(
        queuedIntervention,
        capture.orch,
        [{ ...claudeAgent, default_preset: "gemini-4-argon" }],
      );
      const client = await createClient(runtime);

      const result = await client.callTool({
        name: "create_agent_session",
        arguments: {
          agent_id: "claude-agent-q",
          prompt: "hi",
          model_preset_fallbacks: ["claude-sigma"],
          reasoning_effort: "high",
        },
      });

      expect(result.isError).not.toBe(true);
      expect(runtime.createTask.mock.calls[0]![0]).toMatchObject({
        modelPreset: "gemini-4-argon",
        initialModelPreset: "gemini-4-argon",
        modelPresetFallbacks: ["claude-sigma"],
        reasoningEffort: "high",
      });
    } finally {
      await capture.close();
    }
  });

  it("create_agent_session은 재조회 뒤에도 거부된 후보를 건너뛰면 고른 preset과 까닭을 응답한다", async () => {
    const capture = await createOrchCapture(200, () => ({
      body: {
        model_presets: [
          { id: "claude-first", available: false, reason: "limit_rejected" },
          { id: "claude-second", available: true, reason: null },
        ],
      },
    }));
    try {
      const runtime = makeRuntime(queuedIntervention, capture.orch, [claudeAgent]);
      const client = await createClient(runtime);

      const result = await callTool(client, "create_agent_session", {
        agent_id: "claude-agent-q",
        prompt: "hi",
        model_preset: "claude-first",
        model_preset_fallbacks: ["claude-second"],
      });

      expect(result.structuredContent).toMatchObject({
        model_preset: "claude-second",
        model_preset_reason: {
          kind: "fallback",
          skipped: [{ preset: "claude-first", reason: "limit_rejected" }],
          refreshed: true,
        },
      });
      expect(capture.requests.map((request) => request.url)).toEqual([
        "/api/nodes/node-test/model-presets",
        "/api/nodes/node-test/model-presets?refresh=1",
      ]);
    } finally {
      await capture.close();
    }
  });

  it("create_agent_session은 agent_default Codex가 소진이면 fallback Claude를 고르고 건너뛴 Codex를 까닭에 남긴다", async () => {
    const capture = await createOrchCapture(200, () => ({
      body: {
        model_presets: [
          {
            id: "codex-default",
            backend: "codex",
            available: true,
            reason: "quota_exhausted",
            reason_label: "7일 사용량 제한",
            resets_at: "2026-10-12T04:00:00.000Z",
          },
          {
            id: "claude-fallback",
            backend: "claude",
            available: true,
            reason: null,
            reason_label: null,
            resets_at: null,
            weekly_headroom: { remaining_percent: 70 },
          },
        ],
      },
    }));
    try {
      const runtime = makeRuntime(
        queuedIntervention,
        capture.orch,
        [{ ...codexAgent, default_preset: "codex-default" }],
      );
      const client = await createClient(runtime);

      const result = await callTool(client, "create_agent_session", {
        agent_id: "codex-default",
        prompt: "hi",
        model_preset_fallbacks: ["claude-fallback"],
      });

      expect(result.structuredContent).toMatchObject({
        model_preset: "claude-fallback",
        model_preset_reason: {
          kind: "fallback",
          skipped: [{ preset: "codex-default", reason: "quota_exhausted" }],
          refreshed: true,
        },
      });
      expect(capture.requests.map((request) => request.url)).toEqual([
        "/api/nodes/node-test/model-presets",
        "/api/nodes/node-test/model-presets?refresh=1",
      ]);
    } finally {
      await capture.close();
    }
  });

  it("create_agent_session은 model_preset을 생략하면 에이전트 기본 preset을 까닭과 함께 응답한다", async () => {
    const capture = await createOrchCapture(200, () => ({
      body: { model_presets: [{ id: "codex-default-preset", available: true, reason: null }] },
    }));
    try {
      const runtime = makeRuntime(
        queuedIntervention,
        capture.orch,
        [{ ...codexAgent, default_preset: "codex-default-preset" }],
      );
      const client = await createClient(runtime);

      const result = await callTool(client, "create_agent_session", {
        agent_id: "codex-default",
        prompt: "hi",
      });

      expect(result.structuredContent).toMatchObject({ model_preset: "codex-default-preset" });
      expect((result.structuredContent as Record<string, unknown>).model_preset_reason)
        .toEqual({ kind: "agent_default" });
    } finally {
      await capture.close();
    }
  });

  it("create_agent_session은 Claude의 quota_exhausted는 available이면 기존 생성 경로를 탄다", async () => {
    const capture = await createOrchCapture(200, () => ({
      body: {
        model_presets: [{
          id: "claude-available",
          backend: "claude",
          available: true,
          reason: "quota_exhausted",
          reason_label: "사용량 한도 초과",
          resets_at: "2026-10-13T04:00:00.000Z",
        }],
      },
    }));
    try {
      const runtime = makeRuntime(
        queuedIntervention,
        capture.orch,
        [{ ...codexAgent, default_preset: "codex-default" }],
      );
      const client = await createClient(runtime);

      const result = await client.callTool({
        name: "create_agent_session",
        arguments: {
          agent_id: "codex-default",
          prompt: "hi",
          model_preset: "claude-available",
        },
      });

      expect(result.isError).not.toBe(true);
      expect(runtime.createTask).toHaveBeenCalledTimes(1);
      expect(runtime.createTask).toHaveBeenCalledWith(
        expect.objectContaining({ modelPreset: "claude-available" }),
      );
      expect(runtime.startNewExecution).toHaveBeenCalledTimes(1);
      expect(capture.requests).toHaveLength(1);
    } finally {
      await capture.close();
    }
  });

  it("create_agent_session은 명시 profile을 프로필 소스에서 한 번만 조회한다", async () => {
    const runtime = makeRuntime(
      queuedIntervention,
      undefined,
      [codexAgent],
    );
    const list = vi.fn();
    const resolveForNewSession = vi.fn(async () => ({
      profile: codexAgent,
      source: "db" as const,
      stale: false,
      hasPortrait: false,
      portraitSource: "none" as const,
    }));
    runtime.agentProfileSource = {
      list,
      resolve: vi.fn(),
      resolveForNewSession,
      state: vi.fn(() => ({
        stale: false,
        checkedAt: "2026-08-07T00:00:00.000Z",
        lastError: null,
        counts: { db: 1 },
      })),
    };
    const client = await createClient(runtime);

    const result = await callTool(client, "create_agent_session", {
      agent_id: "codex-default",
      prompt: "hi",
    });

    expect(result.isError).not.toBe(true);
    expect(resolveForNewSession).toHaveBeenCalledTimes(1);
    expect(resolveForNewSession).toHaveBeenCalledWith("codex-default", 30_000);
    expect(list).not.toHaveBeenCalled();
  });

  it("T5 create_agent_session은 요청이 떠 있는 뒤에 바뀐 값으로 세션을 만든다", async () => {
    const { source, releasePendingRefresh } = await createSourceWithPendingRefresh();
    const runtime = makeRuntime(queuedIntervention, undefined, [codexAgent]);
    runtime.agentProfileSource = source;
    const client = await createClient(runtime);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const creating = client.callTool({ name: "create_agent_session", arguments: { agent_id: "codex-default", prompt: "hi" } });
      releasePendingRefresh();
      const result = await creating;
      expect(result.isError).not.toBe(true);
      expect(runtime.createTask.mock.calls[0]?.[0].agentProfileSnapshot?.allowed_tools).toEqual(["New"]);
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ["T1 두 번 실패한 뒤 재시도", "recover"],
    ["T2 30초 동안 실패하면 캐시를 쓰지 않음", "fail"],
    ["T3 응답 없는 요청을 30초에 중단", "hang"],
  ] as const)("create_agent_session %s", async (_name, mode) => {
    const { source, firstAttempt, attempts } = await createSourceWithOutage(mode);
    const resolveForNewSession = vi.spyOn(source, "resolveForNewSession");
    const runtime = makeRuntime(queuedIntervention, undefined, [codexAgent]);
    runtime.agentProfileSource = source;
    const client = await createClient(runtime);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const started = Date.now();
      const creating = client.callTool({ name: "create_agent_session", arguments: { agent_id: "codex-default", prompt: "hi" } });
      // Cleanup can close the pending call if a deadline assertion fails.
      void creating.catch(() => {});
      await firstAttempt;
      if (mode === "hang") {
        // Check the server deadline before waiting for the real HTTP response.
        await vi.advanceTimersByTimeAsync(29_999);
        expect(resolveForNewSession.mock.settledResults).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(resolveForNewSession.mock.settledResults).toMatchObject([{ type: "rejected" }]);
      } else {
        await advanceUntilSettled(creating, { mode });
      }
      const result = await creating;
      if (mode === "recover") {
        expect(attempts()).toBe(3);
        expect(result.isError).not.toBe(true);
        expect(runtime.createTask.mock.calls[0]?.[0].agentProfileSnapshot?.allowed_tools).toEqual(["New"]);
      } else {
        expect(result).toMatchObject({ isError: true, structuredContent: { error: { code: "AGENT_PROFILE_UNAVAILABLE" }, details: { retryable: true, waited_ms: 30_000 } } });
        expect(Date.now() - started).toBeLessThanOrEqual(31_000);
        expect(runtime.createTask).not.toHaveBeenCalled();
        expect(runtime.startNewExecution).not.toHaveBeenCalled();
      }
    } finally { vi.useRealTimers(); }
  });

  it("create_agent_session은 잘못된 preset에 조회 도구와 현재 node 힌트를 제공", async () => {
    const runtime = makeRuntime(
      queuedIntervention,
      undefined,
      [codexAgent],
    );
    runtime.createTask.mockRejectedValueOnce(
      new UnknownModelPresetError("opus"),
    );
    const client = await createClient(runtime);

    const result = await callTool(client, "create_agent_session", {
      agent_id: "codex-default",
      prompt: "hi",
      model_preset: "opus",
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({
      error:
        "Unknown model preset: opus. Call list_node_model_presets with node_id 'node-test' to list valid preset ids.",
    });
  });

  it.each([undefined, "a661ff4c-4f01-4702-b623-581ca42c58fe"])("rejects an explicitly missing caller with worktree %s", async (worktree_id) => {
    const runtime = makeRuntime(queuedIntervention);
    const client = await createClient(runtime);
    const result = await client.callTool({ name: "create_agent_session", arguments: {
      agent_id: "codex-default", prompt: "child", caller_session_id: "missing", ...(worktree_id ? { worktree_id } : {}),
    } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({ error: "SESSION_NOT_FOUND: 호출 세션을 찾을 수 없습니다: missing. caller_session_id에는 지금 세션의 전체 ID(soulstream_session.agent_session_id)를 넣으세요." });
    expect(runtime.createTask).not.toHaveBeenCalled();
  });

  it("continues if explicit caller lookup throws", async () => {
    const runtime = makeRuntime(queuedIntervention);
    vi.mocked(runtime.db.getSession).mockRejectedValue(new Error("central unavailable"));
    const client = await createClient(runtime);
    const result = await client.callTool({ name: "create_agent_session", arguments: { agent_id: "codex-default", prompt: "child", caller_session_id: "caller-sess-1" } });
    expect(result.isError).not.toBe(true);
    expect(runtime.createTask).toHaveBeenCalledOnce();
  });

  it.each([
    [" caller-sess-1 ", {}],
    ["  ", { "x-soulstream-agent-session-id": "caller-sess-1" }],
  ])("preserves caller ID normalization for %j", async (caller_session_id, headers) => {
    const runtime = makeRuntime(queuedIntervention);
    const client = await createClient(runtime, { headers });
    const result = await client.callTool({ name: "create_agent_session", arguments: { agent_id: "codex-default", prompt: "child", caller_session_id } });
    expect(result.isError).not.toBe(true);
    expect(runtime.createTask).toHaveBeenCalledWith(expect.objectContaining({ callerSessionId: "caller-sess-1", folderId: "caller-folder" }));
  });

  it("create_agent_session은 caller_session_id와 caller_info를 로컬 task에 보존한다", async () => {
    const { runtime, client } = await createTwoAgentClient();

    const result = await callTool(client, "create_agent_session", {
      agent_id: "codex-default",
      prompt: "child work",
      caller_session_id: "caller-sess-1",
      folder_id: "folder-1",
    });

    expect(result.isError).not.toBe(true);
    expect(runtime.createTask).toHaveBeenCalledTimes(1);
    expect(runtime.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "child work",
        profileId: "codex-default",
        callerSessionId: "caller-sess-1",
        folderId: "folder-1",
        callerInfo: expect.objectContaining({
          source: "agent",
          agent_node: "node-test",
          agent_id: "codex-default",
        }),
      }),
    );
  });

  it("create_agent_session은 worktree와 검증할 caller session을 함께 전달한다", async () => {
    const { runtime, client } = await createTwoAgentClient();

    const result = await callTool(client, "create_agent_session", {
      agent_id: "codex-default",
      prompt: "child work",
      caller_session_id: "caller-sess-1",
      worktree_id: "11111111-1111-4111-8111-111111111111",
    });

    expect(result.isError).not.toBe(true);
    expect(runtime.createTask).toHaveBeenCalledWith(expect.objectContaining({
      worktreeId: "11111111-1111-4111-8111-111111111111",
      worktreeActorSessionId: "caller-sess-1",
    }));
  });

  it("create_agent_session은 notify_completion=false에서도 caller provenance를 유지한다", async () => {
    const runtime = makeRuntime(
      queuedIntervention,
      undefined,
      [codexAgent, claudeAgent],
      "root",
      [],
    );
    const client = await createClient(runtime);

    const result = await callTool(client, "create_agent_session", {
      agent_id: "codex-default",
      prompt: "child work",
      caller_session_id: "caller-sess-1",
      notify_completion: false,
    });

    expect(result.isError).not.toBe(true);
    expect(runtime.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        callerSessionId: "caller-sess-1",
        callerInfo: expect.objectContaining({
          source: "agent",
          agent_node: "node-test",
          agent_id: "codex-default",
        }),
        notifyCompletion: false,
        folderId: "root",
      }),
    );
  });

  it("create_agent_session은 predecessor_session_id를 로컬 task에 보존한다", async () => {
    const { runtime, client } = await createTwoAgentClient();

    const result = await callTool(client, "create_agent_session", {
      agent_id: "codex-default",
      prompt: "continue work",
      predecessor_session_id: "sess-previous",
    });

    expect(result.isError).not.toBe(true);
    expect(runtime.createTask).toHaveBeenCalledWith(expect.objectContaining({
      predecessorSessionId: "sess-previous",
    }));
  });

  it("create_agent_session은 MCP 요청 header의 caller id를 로컬 task에 보존한다", async () => {
    const runtime = makeRuntime(
      queuedIntervention,
      undefined,
      [codexAgent, claudeAgent],
    );
    const client = await createClient(runtime, {
      headers: {
        "x-soulstream-agent-session-id": "caller-sess-1",
      },
    });

    const result = await callTool(client, "create_agent_session", {
      agent_id: "codex-default",
      prompt: "child work",
    });

    expect(result.isError).not.toBe(true);
    expect(runtime.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        callerSessionId: "caller-sess-1",
        callerInfo: expect.objectContaining({
          source: "agent",
          agent_node: "node-test",
          agent_id: "codex-default",
        }),
      }),
    );
  });

  it("create_agent_session은 caller의 폴더를 단건 조회해 상속한다", async () => {
    const runtime = makeRuntime(
      queuedIntervention,
      undefined,
      [codexAgent, claudeAgent],
      "root",
      [],
    );
    const client = await createClient(runtime);

    const result = await callTool(client, "create_agent_session", {
      agent_id: "codex-default",
      prompt: "child work",
      caller_session_id: "caller-sess-1",
    });

    expect(result.isError).not.toBe(true);
    expect(runtime.db.getSession).toHaveBeenCalledWith("caller-sess-1");
    expect(runtime.db.getPrimarySessionBoardItem).not.toHaveBeenCalled();
    expect(runtime.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        callerSessionId: "caller-sess-1",
        folderId: "root",
      }),
    );
  });

  function mockCallerSessionCard(
    runtime: ReturnType<typeof makeRuntime>,
    cardId: string | null,
  ): void {
    vi.mocked(runtime.db.getSession).mockImplementation(async (sessionId) =>
      sessionId === "caller-sess-1"
        ? ({ folder_id: "caller-folder", card_id: cardId } as unknown as Awaited<ReturnType<typeof runtime.db.getSession>>)
        : null,
    );
  }

  it("create_agent_session은 card_id를 생략하면 부른 세션의 카드를 상속한다", async () => {
    const runtime = makeRuntime(queuedIntervention);
    mockCallerSessionCard(runtime, "card-A");
    const client = await createClient(runtime);

    const result = await callTool(client, "create_agent_session", {
      agent_id: "codex-default",
      prompt: "child work",
      caller_session_id: "caller-sess-1",
    });

    expect(result.isError).not.toBe(true);
    expect(runtime.createTask).toHaveBeenCalledWith(expect.objectContaining({ cardId: "card-A" }));
  });

  it("create_agent_session은 명시한 card_id를 부른 세션의 카드보다 우선한다", async () => {
    const runtime = makeRuntime(queuedIntervention);
    mockCallerSessionCard(runtime, "card-A");
    const client = await createClient(runtime);

    const result = await callTool(client, "create_agent_session", {
      agent_id: "codex-default",
      prompt: "child work",
      caller_session_id: "caller-sess-1",
      card_id: "card-B",
    });

    expect(result.isError).not.toBe(true);
    expect(runtime.createTask).toHaveBeenCalledWith(expect.objectContaining({ cardId: "card-B" }));
  });

  it("create_agent_session은 부른 세션에 카드가 없으면 cardId를 null로 만든다", async () => {
    const runtime = makeRuntime(queuedIntervention);
    mockCallerSessionCard(runtime, null);
    const client = await createClient(runtime, {
      headers: { "x-soulstream-agent-session-id": "caller-sess-1" },
    });

    const result = await callTool(client, "create_agent_session", {
      agent_id: "codex-default",
      prompt: "child work",
    });

    expect(result.isError).not.toBe(true);
    expect(runtime.createTask).toHaveBeenCalledWith(expect.objectContaining({ cardId: null }));
  });

  it("reflect_service level=3은 typed runtime snapshot 안에 registry agent 수를 보고", async () => {
    const { client } = await createTwoAgentClient();

    const result = await client.callTool({
      name: "reflect_service",
      arguments: { service: "soul-server-ts", level: 3 },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      schema_version: "soulstream.reflect.v1",
      agent_count: 2,
      data: {
        counts: {
          agent_count: 2,
        },
        dependencies: {
          database: {
            status: "not_configured",
          },
        },
      },
    });
  });

});

describe("create_remote_agent_session forwarding attribution", () => {
  it.each([
    ["agent_id가 정확히 일치하면 caller provenance를 전달한다", {}, { caller_session_id: "caller-sess-1", notify_completion: false }],
    ["MCP 요청 header의 caller id로 remote caller_info를 전달한다", { "x-soulstream-agent-session-id": "caller-sess-1" }, {}],
    ["명시 caller_session_id가 MCP 요청 header보다 우선한다", { "x-soulstream-agent-session-id": "stale-header-sess" }, { caller_session_id: "caller-sess-1" }],
    ["notify_completion=false도 caller provenance를 보존한다", {}, { caller_session_id: "caller-sess-1", notify_completion: false }],
  ] as const)("%s", async (_label, headers, args) => {
    const capture = await createOrchCapture(200, () => ({ body: { content: [], structuredContent: { agentSessionId: "sess-child", nodeId: "node-remote" } } }));
    try {
      const runtime = makeRuntime(queuedIntervention, capture.orch);
      const client = await createClient(runtime, { headers });
      const result = await client.callTool({ name: "create_remote_agent_session", arguments: {
        node_id: "node-remote", agent_id: "agent-q_codex", prompt: "delegate", ...args,
      } });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual({ agentSessionId: "sess-child", nodeId: "node-remote" });
      expect(capture.requests.map(r => `${r.method} ${r.url}`)).toEqual(["POST /api/mcp/host/create_remote_agent_session"]);
      const body = JSON.parse(capture.requests[0]!.body);
      expect(body.args).toMatchObject({ node_id: "node-remote", agent_id: "agent-q_codex", ...args });
      expect(body.context.callerInfo).toMatchObject({ source: "agent", agent_node: "node-test", agent_id: "codex-default", email: "owner@example.com" });
    } finally { await capture.close(); }
  });
});

describe("reflect_cluster_brief registration", () => {
  it("returns explicit error when orchestrator proxy is not configured", async () => {
    const client = await createClient(makeRuntime(queuedIntervention));
    expect(await client.callTool({ name: "reflect_cluster_brief", arguments: {} })).toMatchObject({
      isError: true, structuredContent: { error: "multi-node not configured" },
    });
  });
});

describe("send_message_to_session", () => {
  it("forwards the exact auto-resume activation through the canonical runtime callback", async () => {
    const capture = await createOrchCapture();
    try {
      const runtime = makeRuntime({ autoResumed: true }, capture.orch);
      const activation = createExecutionActivation();
      const task = {
        agentSessionId: "target-sess-1",
        profileId: "codex-default",
        status: "initializing",
        executionActivation: activation,
      } as Task;
      runtime.addIntervention.mockImplementationOnce(async (_params, onResume) => {
        await onResume(task, activation);
        return { autoResumed: true };
      });
      const client = await createClient(runtime);

      const result = await client.callTool({
        name: "send_message_to_session",
        arguments: {
          target_session_id: task.agentSessionId,
          message: "resume locally",
          caller_session_id: "caller-sess-1",
        },
      });

      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual({
        ok: true,
        detail: { autoResumed: true, delivery_id: expect.any(String) },
      });
      expect(runtime.onResume).toHaveBeenCalledOnce();
      expect(runtime.onResume).toHaveBeenCalledWith(task, activation);
      expect(runtime.onResume.mock.calls[0]![1]).toBe(activation);
      expect(runtime.startNewExecution).toHaveBeenCalledOnce();
      expect(runtime.startNewExecution).toHaveBeenCalledWith(
        task,
        runtime.agentRegistry.get("codex-default"),
        activation,
      );
      expect(runtime.startNewExecution.mock.calls[0]![2]).toBe(activation);
      expect(capture.requests).toHaveLength(0);
    } finally {
      await capture.close();
    }
  });

  it("local delivery succeeds without orch fallback", async () => {
    const runtime = makeRuntime({
      delivered: false,
      queued: true,
      queuePosition: 1,
      consumeWhen: "next_turn",
      reason: "next_turn_required",
    });
    const client = await createClient(runtime);

    const result = await callTool(client, "send_message_to_session", {
      target_session_id: "target-sess-1",
      message: "hello",
      caller_session_id: "caller-sess-1",
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      ok: true,
      detail: {
        delivered: false,
        queued: true,
        queuePosition: 1,
        consumeWhen: "next_turn",
        reason: "next_turn_required",
        delivery_id: expect.any(String),
      },
    });
    expect(runtime.addIntervention).toHaveBeenCalledTimes(1);
    const params = runtime.addIntervention.mock.calls[0]![0] as AddInterventionParams;
    expect(params.agentSessionId).toBe("target-sess-1");
    expect(params.text).toBe("hello");
    expect(params.user).toBe("agent");
    expect(params.callerInfo?.source).toBe("agent");
    expect(params.callerInfo?.agent_node).toBe("node-test");
    expect(params.callerInfo?.agent_id).toBe("codex-default");
  });

  it("local live-steer omits absent caller email and passes strict runner JSON without fallback", async () => {
    const runtime = makeRuntime({ delivered: true });
    const client = await createClient(runtime);

    const result = await callTool(client, "send_message_to_session", {
      target_session_id: "target-sess-1",
      message: "steer now",
      caller_session_id: "caller-sess-no-email",
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      ok: true,
      detail: { delivered: true, delivery_id: expect.any(String) },
    });
    expect(runtime.addIntervention).toHaveBeenCalledTimes(1);
    const params = runtime.addIntervention.mock.calls[0]![0] as AddInterventionParams;
    expect(params.callerInfo).not.toHaveProperty("email");
    expect(() => assertRunnerJsonValue(
      params.callerInfo,
      "send_message_to_session caller_info",
    )).not.toThrow();
  });

  it("confirmed remote owner relays to orch /intervene with snake_case caller_info", async () => {
    const capture = await createOrchCapture();
    try {
      const runtime = makeRuntime(
        new TaskOwnedByAnotherNodeError("target-sess-2", "node-remote", "node-test"),
        capture.orch,
      );
      confirmRemoteOwnerAfterNotOwner(runtime, "target-sess-2");
      const client = await createClient(runtime);

      const result = await client.callTool({
        name: "send_message_to_session",
        arguments: {
          target_session_id: "target-sess-2",
          message: "cross-node hello",
          caller_session_id: "caller-sess-1",
        },
      });

      expect(result.isError).not.toBe(true);
      // The relay carries the owning node's verdict through orch. This capture
      // answers without one, so the caller must see "unknown" — never a
      // fabricated `delivered: false`, which would make it re-send an
      // intervention the agent may already have consumed.
      expect(result.structuredContent).toEqual({
        ok: true,
        detail: {
          relayed: true,
          target_session_id: "target-sess-2",
          local_error: "Task owned by another node: target-sess-2 owner=node-remote current=node-test",
          delivered: null,
          outcome: null,
          reason: "orch returned no intervene verdict",
          consume_when: null,
          queue_position: null,
          delivery_id: expect.any(String),
        },
      });
      expect(capture.requests).toHaveLength(1);
      const req = capture.requests[0]!;
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/api/sessions/target-sess-2/intervene");
      expect(req.headers.authorization).toBe("Bearer test-token");
      expect(req.headers["content-type"]).toMatch(/^application\/json/);
      const body = JSON.parse(req.body);
      expect(body.text).toBe("cross-node hello");
      expect(body.user).toBe("agent");
      expect(body.caller_info).toBeDefined();
      expect(body.caller_info.source).toBe("agent");
      expect(body.caller_info.agent_node).toBe("node-test");
      expect(body.caller_info.agent_id).toBe("codex-default");
      expect(body.caller_info.email).toBe("owner@example.com");
      expect(body.callerInfo).toBeUndefined();
    } finally {
      await capture.close();
    }
  });

  it("local failure without orch reports explicit fallback unavailability", async () => {
    const runtime = makeRuntime(
      new TaskOwnedByAnotherNodeError("target-sess-3", "node-remote", "node-test"),
    );
    confirmRemoteOwnerAfterNotOwner(runtime, "target-sess-3");
    const client = await createClient(runtime);

    const result = await callTool(client, "send_message_to_session", {
      target_session_id: "target-sess-3",
      message: "hello",
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      ok: false,
      error: "Task owned by another node: target-sess-3 owner=node-remote current=node-test",
      fallback_error: "orch fallback unavailable",
    });
  });

  it("orch non-2xx response returns ok=false with fallback_error", async () => {
    const capture = await createOrchCapture(502);
    try {
      const runtime = makeRuntime(
        new TaskOwnedByAnotherNodeError("target-sess-4", "node-remote", "node-test"),
        capture.orch,
      );
      confirmRemoteOwnerAfterNotOwner(runtime, "target-sess-4");
      const client = await createClient(runtime);

      const result = await callTool(client, "send_message_to_session", {
        target_session_id: "target-sess-4",
        message: "hello",
      });

      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual({
        ok: false,
        error: "Task owned by another node: target-sess-4 owner=node-remote current=node-test",
        fallback_error:
          "orch POST /api/sessions/target-sess-4/intervene failed: 502 Bad Gateway",
      });
    } finally {
      await capture.close();
    }
  });
});

describe("number references reach local tools as full IDs", () => {
  const FULL_CARD_ID = "9f3e1c2a-0000-4000-8000-000000000007";
  const FULL_SESSION_ID = "5d0c1a2b-0000-4000-8000-000000000001";
  function withCardLookup(runtime: ReturnType<typeof makeRuntime>) {
    const lookup = vi.fn(async (refs: string[]) => refs.map((ref) => ref === "#7"
      ? { ref, kind: "card" as const, id: FULL_CARD_ID, title: "카드 제목" }
      : { ref, kind: "session" as const, id: FULL_SESSION_ID, title: "세션 이름" }));
    (runtime.db as unknown as { resolveCardReferences: typeof lookup }).resolveCardReferences = lookup;
    return lookup;
  }

  it("create_agent_session passes the full card ID to createTask", async () => {
    const runtime = makeRuntime(queuedIntervention);
    const lookup = withCardLookup(runtime);
    const client = await createClient(runtime);

    const result = toolResult(await client.callTool({
      name: "create_agent_session",
      arguments: { agent_id: "codex-default", prompt: "child work", caller_session_id: "caller-sess-1", card_id: "#7" },
    }));

    expect(result.isError).not.toBe(true);
    expect(lookup).toHaveBeenCalledWith(["#7"]);
    expect(runtime.createTask).toHaveBeenCalledWith(expect.objectContaining({ cardId: FULL_CARD_ID }));
    expect(result.content?.[0]).toEqual({ type: "text", text: "번호 참조 #7 → 카드 「카드 제목」" });
  });

  it("send_message_to_session passes the full session ID to the intervention", async () => {
    const runtime = makeRuntime({ delivered: true });
    const lookup = withCardLookup(runtime);
    const client = await createClient(runtime);

    const result = toolResult(await client.callTool({
      name: "send_message_to_session",
      arguments: { target_session_id: "#7.s1", message: "hello", caller_session_id: "caller-sess-1" },
    }));

    expect(result.isError).not.toBe(true);
    expect(lookup).toHaveBeenCalledWith(["#7.s1"]);
    expect(runtime.addIntervention).toHaveBeenCalledTimes(1);
    expect((runtime.addIntervention.mock.calls[0]![0] as AddInterventionParams).agentSessionId).toBe(FULL_SESSION_ID);
    expect(result.content?.[0]).toEqual({ type: "text", text: "번호 참조 #7.s1 → 세션 「세션 이름」" });
  });
});

describe("a session created for a card receives the card attachments", () => {
  const CARD_ID = "9f3e1c2a-0000-4000-8000-000000000009";

  async function createCardSession(getCard: ReturnType<typeof vi.fn>) {
    const runtime = makeRuntime(queuedIntervention);
    Object.assign(runtime.db, { getCard });
    const creation = new TaskCreation({
      nodeId: "node-test",
      db: runtime.db,
      sessionMutations: { registerSession: vi.fn(async () => undefined) } as unknown as TaskCreationDeps["sessionMutations"],
      persistence: { enqueueMetadataEffect: vi.fn(async () => 1) } as unknown as TaskCreationDeps["persistence"],
      broadcaster: { emitSessionCreated: vi.fn(), emitCatalogUpdated: vi.fn() } as unknown as TaskCreationDeps["broadcaster"],
      logger: runtime.logger,
      hasTask: () => false,
      rememberTask: () => {},
    });
    runtime.createTask.mockImplementation((params) => creation.createTask(params));
    const client = await createClient(runtime);
    const result = toolResult(await client.callTool({
      name: "create_agent_session",
      arguments: { agent_id: "codex-default", prompt: "child work", caller_session_id: "caller-sess-1", card_id: CARD_ID },
    }));
    expect(result.isError).not.toBe(true);
    return runtime.startNewExecution.mock.calls[0]![0] as Task;
  }

  it("fills the first-turn attachment ids from the card refs", async () => {
    const getCard = vi.fn(async () => ({ card: { id: CARD_ID, attachmentRefs: [{ attachment_id: "a" }, { attachment_id: "b" }] } }));
    const task = await createCardSession(getCard);
    expect(getCard).toHaveBeenCalledWith(CARD_ID, task.agentSessionId);
    expect(task.attachmentIds).toEqual(["a", "b"]);
  });

  it("still creates the session without attachments when the card cannot be read", async () => {
    const getCard = vi.fn(async () => { throw new Error("card host unavailable"); });
    const task = await createCardSession(getCard);
    expect(getCard).toHaveBeenCalledWith(CARD_ID, task.agentSessionId);
    expect(task.attachmentIds ?? []).toEqual([]);
  });
});
