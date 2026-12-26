import { setTimeout as sleepReal } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import pino from "pino";

import { AgentRegistry } from "../../src/agent_registry.js";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import {
  TaskRuntimeCommands,
  UnknownAgentProfileError,
  buildInterveneAck,
  buildSessionCreatedAck,
} from "../../src/upstream/task_runtime_commands.js";
import type { TaskExecutor } from "../../src/task/task_executor.js";
import type { TaskManager } from "../../src/task/task_manager.js";
import {
  createExecutionActivation,
  type Task,
} from "../../src/task/task_models.js";
import type { ModelPreset } from "@soulstream/model-catalog";
import type { NewSessionAgentProfileSource } from "../../src/agent_profile_source.js";
import { advanceUntilSettled, createSourceWithOutage, createSourceWithPendingRefresh } from "../helpers/controllable_agent_profile_source.js";

const profilesCacheReadDelay = vi.hoisted(() => ({ ms: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = (async (...args: Parameters<typeof actual.readFile>) => {
    if (profilesCacheReadDelay.ms > 0 && String(args[0]).endsWith("profiles.json")) await sleepReal(profilesCacheReadDelay.ms);
    return actual.readFile(...args);
  }) as typeof actual.readFile;
  return { ...actual, readFile };
});
import { CommandDispatchError } from "../../src/upstream/command_family.js";
import { createSessionCommandFamily } from "../../src/upstream/session_command_family.js";
import { createInterventionCommandFamily } from "../../src/upstream/intervention_command_family.js";
import { makeTaskFixture } from "../helpers/task_fixture.js";
import { TaskDeliveryLedgerGate } from "../../src/task/task_delivery_ledger_gate.js";
import { TaskInterventionRoute } from "../../src/task/task_intervention_route.js";
import {
  createNodeConcurrencyGate,
  registerNodeConcurrencyGate,
} from "../../src/task/node_concurrency_gate.js";
import { registerSessionMgmtTools } from "../../src/mcp/tools/session_mgmt.js";

const logger = pino({ level: "silent" });

const codexAgent: AgentProfile = {
  id: "codex-default",
  name: "Codex Default",
  backend: "codex",
  workspace_dir: "/tmp/codex-default",
};

const claudeAgent: AgentProfile = {
  id: "claude-agent-q",
  name: "Claude Rowan",
  backend: "claude",
  workspace_dir: "/tmp/claude-agent-q",
};

const writerOpusAgent: AgentProfile = {
  id: "writer-agent-s-opus",
  name: "Writer Sam Opus",
  backend: "claude",
  workspace_dir: "/tmp/writer-agent-s-opus",
};

function makeTask(params: Partial<Task> = {}): Task {
  return makeTaskFixture({
    profileId: codexAgent.id,
    createdAt: new Date("2026-05-23T00:00:00.000Z"),
    ...params,
  });
}

function createRuntime(opts: {
  agents?: AgentProfile[];
  agentRegistry?: Pick<AgentRegistry, "get">;
  createTask?: TaskManager["createTask"];
  addIntervention?: unknown;
  ensureRunning?: unknown;
  startNewExecution?: TaskExecutor["startNewExecution"];
  presets?: ModelPreset[];
  agentProfileSource?: NewSessionAgentProfileSource;
} = {}) {
  const agents = new Map(
    (opts.agents ?? [codexAgent]).map((agent) => [agent.id, agent]),
  );
  const taskManager = {
    createTask: opts.createTask ?? vi.fn(async (params) => makeTask(params)),
    addIntervention: opts.addIntervention ?? vi.fn(),
    ensureRunning: opts.ensureRunning ?? vi.fn(),
  } as unknown as Pick<TaskManager, "createTask" | "addIntervention" | "ensureRunning">;
  const taskExecutor = {
    startNewExecution: opts.startNewExecution ?? vi.fn(),
  } as Pick<TaskExecutor, "startNewExecution">;

  const runtime = new TaskRuntimeCommands({
    agentRegistry: opts.agentRegistry ?? {
      get: vi.fn((profileId: string) => agents.get(profileId)),
    },
    taskManager,
    taskExecutor,
    logger,
    ...(opts.presets
      ? {
          modelCatalog: {
            resolve: vi.fn((presetId: string) => {
              const preset = opts.presets?.find((entry) => entry.id === presetId);
              if (!preset) throw new Error(`Unknown model preset: ${presetId}`);
              return preset;
            }),
          },
        }
      : {}),
    ...(opts.agentProfileSource ? { agentProfileSource: opts.agentProfileSource } : {}),
  });

  return { runtime, taskManager, taskExecutor };
}

describe("TaskRuntimeCommands.createSession", () => {
  it("uses the refreshed DB overlay only for a newly created session", async () => {
    const dbAgent = { ...codexAgent, name: "DB Codex", atom_contexts: [] };
    const source: NewSessionAgentProfileSource = {
      resolve: vi.fn(),
      resolveForNewSession: vi.fn(async () => ({
        profile: dbAgent,
        source: "db" as const,
        stale: false,
        hasPortrait: false,
        portraitSource: "none" as const,
      })),
      list: vi.fn(async () => []),
      state: vi.fn(() => ({
        stale: false,
        checkedAt: "2026-08-07T00:00:00.000Z",
        lastError: null,
        counts: { db: 1 },
      })),
    };
    const { runtime, taskExecutor } = createRuntime({ agentProfileSource: source });

    const task = await runtime.createSession({
      agentSessionId: "sess-db",
      prompt: "new session",
      profileId: codexAgent.id,
    });

    expect(source.resolveForNewSession).toHaveBeenCalledWith(codexAgent.id, 15_000);
    expect(taskExecutor.startNewExecution).toHaveBeenCalledWith(task, dbAgent);
  });
  it("T5 starts a new session with the value written after the pending request started", async () => {
    const { source, releasePendingRefresh } = await createSourceWithPendingRefresh();
    const { runtime, taskManager } = createRuntime({ agentProfileSource: source });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const creating = runtime.createSession({ agentSessionId: "sess-new", prompt: "new session", profileId: "codex-default" });
      releasePendingRefresh();
      await creating;
      expect(vi.mocked(taskManager.createTask).mock.calls[0]?.[0].agentProfileSnapshot?.allowed_tools).toEqual(["New"]);
    } finally { vi.useRealTimers(); }
  });
  it.each([
    ["T1 retries after two failures", "recover", 0],
    ["T1 retries after two failures with the profiles cache read delayed by 50ms", "recover", 50],
    ["T2 fails after 15 seconds without using cached profiles", "fail", 0],
    ["T3 stops a hanging request at 15 seconds", "hang", 0],
  ] as const)("%s", async (_name, mode, cacheReadDelayMs) => {
    profilesCacheReadDelay.ms = cacheReadDelayMs;
    const { source, firstAttempt, attempts } = await createSourceWithOutage(mode);
    const { runtime, taskManager, taskExecutor } = createRuntime({ agentProfileSource: source });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const started = Date.now();
      const outcome = runtime.createSession({ agentSessionId: "sess-new", prompt: "new session", profileId: codexAgent.id })
        .then((task) => ({ task }), (error: unknown) => ({ error }));
      await firstAttempt;
      await advanceUntilSettled(outcome, { mode });
      const result = await outcome;
      if (mode === "recover") {
        expect(attempts()).toBe(3);
        expect(result).toHaveProperty("task");
        expect(vi.mocked(taskManager.createTask).mock.calls[0]?.[0].agentProfileSnapshot?.allowed_tools).toEqual(["New"]);
      } else {
        expect(result).toMatchObject({ error: { code: "AGENT_PROFILE_UNAVAILABLE", details: { retryable: true, waited_ms: 15_000 } } });
        expect(Date.now() - started).toBeLessThanOrEqual(16_000);
        expect(taskManager.createTask).not.toHaveBeenCalled();
        expect(taskExecutor.startNewExecution).not.toHaveBeenCalled();
      }
    } finally { vi.useRealTimers(); profilesCacheReadDelay.ms = 0; }
  });
  it("creates a task from upstream command params and starts execution with the resolved agent", async () => {
    const contextItems = [
      { key: "external", label: "External", content: "keep this" },
    ];
    const { runtime, taskManager, taskExecutor } = createRuntime();

    const task = await runtime.createSession({
      agentSessionId: "sess-create",
      prompt: "inspect",
      profileId: codexAgent.id,
      callerSessionId: "caller-1",
      predecessorSessionId: "sess-previous",
      callerInfo: { source: "agent", agent_id: "delegator" },
      model: "gpt-5",
      oauthToken: "should-not-pass-to-codex",
      reasoningEffort: "medium",
      allowedTools: ["Read"],
      disallowedTools: ["Bash"],
      useMcp: false,
      claudePermissionMode: "default",
      folderId: "folder-1",
      systemPrompt: "system override",
      extraContextItems: contextItems,
      attachmentPaths: ["/tmp/a.png", "/tmp/b.txt"],
    });

    expect(taskManager.createTask).toHaveBeenCalledWith({
      agentSessionId: "sess-create",
      prompt:
        "inspect\n\n" +
        "[첨부 파일 로컬 경로: /tmp/a.png]\n" +
        "[첨부 파일 로컬 경로: /tmp/b.txt]",
      profileId: codexAgent.id,
      callerSessionId: "caller-1",
      predecessorSessionId: "sess-previous",
      callerInfo: { source: "agent", agent_id: "delegator" },
      notifyCompletion: undefined,
      model: "gpt-5",
      oauthToken: undefined,
      reasoningEffort: "medium",
      allowedTools: ["Read"],
      disallowedTools: ["Bash"],
      useMcp: false,
      claudePermissionMode: "default",
      folderId: "folder-1",
      pageAnchor: undefined,
      cardId: null,
      worktreeId: undefined,
      worktreeActorSessionId: undefined,
      systemPrompt: "system override",
      contextItems,
      attachmentPaths: ["/tmp/a.png", "/tmp/b.txt"],
      initialModelPreset: undefined,
      modelPresetFallbacks: undefined,
    });
    expect(taskExecutor.startNewExecution).toHaveBeenCalledWith(task, codexAgent);
  });

  it("forwards the declared model preset fallback order to task creation", async () => {
    const { runtime, taskManager, taskExecutor } = createRuntime();

    const task = await runtime.createSession({
      agentSessionId: "sess-fallbacks",
      prompt: "use the fallback order",
      profileId: codexAgent.id,
      initialModelPreset: "gemini-4-argon",
      modelPresetFallbacks: ["claude-sigma", "codex-6.1-quebec"],
    });

    expect(taskManager.createTask).toHaveBeenCalledWith(expect.objectContaining({
      initialModelPreset: "gemini-4-argon",
      modelPresetFallbacks: ["claude-sigma", "codex-6.1-quebec"],
    }));
    expect(taskExecutor.startNewExecution).toHaveBeenCalledWith(task, codexAgent);
  });

  it("preserves the explicitly selected writer profile through task creation and engine start", async () => {
    const { runtime, taskManager, taskExecutor } = createRuntime({
      agents: [codexAgent, writerOpusAgent],
    });

    const task = await runtime.createSession({
      agentSessionId: "sess-writer-opus",
      prompt: "write with opus",
      profileId: writerOpusAgent.id,
    });

    expect(taskManager.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: "writer-agent-s-opus" }),
    );
    expect(taskExecutor.startNewExecution).toHaveBeenCalledWith(task, writerOpusAgent);
  });

  it("resolves an alias to canonical storage while preserving its historical preset", async () => {
    const registry = new AgentRegistry([{
      id: "agent-s",
      name: "새마음",
      backend: "codex",
      workspace_dir: "/tmp/agent-s",
      default_preset: "codex-sol",
      aliases: [{ id: "agent-s-opus", default_preset: "claude-sigma" }],
    }]);
    const { runtime, taskManager, taskExecutor } = createRuntime({
      agentRegistry: registry,
      presets: [{
        id: "claude-sigma",
        label: "Claude - Opus",
        backend: "claude",
        model: "claude-opus-4-1",
        env: {},
      }],
    });

    const task = await runtime.createSession({
      agentSessionId: "sess-alias",
      prompt: "resume old identity",
      profileId: "agent-s-opus",
    });

    expect(taskManager.createTask).toHaveBeenCalledWith(expect.objectContaining({
      profileId: "agent-s",
      modelPreset: "claude-sigma",
      model: "claude-opus-4-1",
    }));
    expect(taskExecutor.startNewExecution).toHaveBeenCalledWith(
      task,
      expect.objectContaining({
        id: "agent-s",
        default_preset: "claude-sigma",
      }),
    );
  });

  it("appends attachment path notes without duplicating attached-files context", async () => {
    const { runtime, taskManager } = createRuntime();

    await runtime.createSession({
      agentSessionId: "sess-attach",
      prompt: "read files",
      profileId: codexAgent.id,
      attachmentPaths: ["/tmp/image.png", "/tmp/notes.md"],
    });

    expect(taskManager.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt:
          "read files\n\n" +
          "[첨부 파일 로컬 경로: /tmp/image.png]\n" +
          "[첨부 파일 로컬 경로: /tmp/notes.md]",
        contextItems: undefined,
        attachmentPaths: ["/tmp/image.png", "/tmp/notes.md"],
      }),
    );
  });

  it("passes trimmed oauth token only for Claude backend profiles", async () => {
    const { runtime, taskManager } = createRuntime({
      agents: [codexAgent, claudeAgent],
    });

    await runtime.createSession({
      agentSessionId: "sess-claude",
      prompt: "use claude",
      profileId: claudeAgent.id,
      oauthToken: "  claude-token  ",
    });
    await runtime.createSession({
      agentSessionId: "sess-codex",
      prompt: "use codex",
      profileId: codexAgent.id,
      oauthToken: "codex-ignored",
    });

    expect(taskManager.createTask).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ oauthToken: "claude-token" }),
    );
    expect(taskManager.createTask).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ oauthToken: undefined }),
    );
  });

  it("resolves an explicit preset into the persisted model, backend, and env bundle", async () => {
    const { runtime, taskManager } = createRuntime({
      presets: [{
        id: "kimi-victor",
        label: "Kimi - 2",
        backend: "claude",
        model: "kimi-for-coding",
        env: {
          ANTHROPIC_BASE_URL: "https://api.kimi.com/coding/",
          ANTHROPIC_API_KEY: "${KIMI_API_KEY}",
        },
      }],
    });

    await runtime.createSession({
      agentSessionId: "sess-kimi",
      prompt: "inspect",
      profileId: codexAgent.id,
      modelPreset: "kimi-victor",
      model: "literal-model-is-ignored",
      oauthToken: "claude-token",
    });

    expect(taskManager.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        modelPreset: "kimi-victor",
        modelPresetBackend: "claude",
        modelPresetEnv: {
          ANTHROPIC_BASE_URL: "https://api.kimi.com/coding/",
          ANTHROPIC_API_KEY: "${KIMI_API_KEY}",
        },
        model: "kimi-for-coding",
        oauthToken: "claude-token",
      }),
    );
  });

  it("does not forward a Claude OAuth token when the selected preset backend is Codex", async () => {
    const claudeAgent: AgentProfile = {
      id: "one-profile",
      name: "One profile",
      backend: "claude",
      workspace_dir: "/tmp/one-profile",
    };
    const { runtime, taskManager } = createRuntime({
      agents: [claudeAgent],
      presets: [{
        id: "codex-5.6-quebec",
        label: "Codex - 5.6 Quebec",
        backend: "codex",
        model: "gpt-5.6-sol",
      }],
    });

    await runtime.createSession({
      agentSessionId: "sess-codex-preset",
      prompt: "inspect",
      profileId: claudeAgent.id,
      modelPreset: "codex-5.6-quebec",
      oauthToken: "claude-token",
    });

    expect(taskManager.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        modelPreset: "codex-5.6-quebec",
        modelPresetBackend: "codex",
        oauthToken: undefined,
      }),
    );
  });

  it("uses agent.default_preset only when neither preset nor legacy model is explicit", async () => {
    const defaultedAgent: AgentProfile = {
      ...codexAgent,
      default_preset: "codex-5.6-quebec",
    };
    const { runtime, taskManager } = createRuntime({
      agents: [defaultedAgent],
      presets: [{
        id: "codex-5.6-quebec",
        label: "Codex - 5.6 Quebec",
        backend: "codex",
        model: "gpt-5.6-sol",
      }],
    });

    await runtime.createSession({
      agentSessionId: "sess-default",
      prompt: "default",
      profileId: defaultedAgent.id,
    });
    await runtime.createSession({
      agentSessionId: "sess-legacy",
      prompt: "legacy",
      profileId: defaultedAgent.id,
      model: "gpt-legacy-explicit",
    });

    expect(taskManager.createTask).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        modelPreset: "codex-5.6-quebec",
        model: "gpt-5.6-sol",
      }),
    );
    expect(taskManager.createTask).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        model: "gpt-legacy-explicit",
      }),
    );
    expect(vi.mocked(taskManager.createTask).mock.calls[1]?.[0]).not.toHaveProperty("modelPreset");
  });

  it("fails before task creation when profile id is unknown", async () => {
    const { runtime, taskManager, taskExecutor } = createRuntime();

    await expect(
      runtime.createSession({
        agentSessionId: "sess-missing",
        prompt: "hi",
        profileId: "missing-profile",
      }),
    ).rejects.toBeInstanceOf(UnknownAgentProfileError);
    expect(taskManager.createTask).not.toHaveBeenCalled();
    expect(taskExecutor.startNewExecution).not.toHaveBeenCalled();
  });

  it("preserves attachment ids and bindings on the created session task", async () => {
    const bindings = [
      { attachment_id: "att-a", node_id: "node-1", path: "/tmp/a.png" },
      { attachment_id: "att-b", node_id: "node-1", path: "/tmp/b.txt" },
    ];
    const { runtime, taskManager } = createRuntime();

    const task = await runtime.createSession({
      agentSessionId: "sess-ids",
      prompt: "inspect",
      profileId: codexAgent.id,
      attachmentPaths: ["/tmp/a.png", "/tmp/b.txt"],
      attachmentIds: ["att-a", "att-b"],
      attachmentBindings: bindings,
    });

    expect(taskManager.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "inspect",
        attachmentIds: ["att-a", "att-b"],
        attachmentBindings: bindings,
      }),
    );
    // The ids/bindings handed to the manager survive onto the created Task.
    expect(task.attachmentIds).toEqual(["att-a", "att-b"]);
    expect(task.attachmentBindings).toEqual(bindings);
  });

  it("keeps the legacy no-attachment-ids request unchanged", async () => {
    const { runtime, taskManager } = createRuntime();

    await runtime.createSession({
      agentSessionId: "sess-no-ids",
      prompt: "inspect",
      profileId: codexAgent.id,
      attachmentPaths: ["/tmp/a.png"],
    });

    const calledParams = vi.mocked(taskManager.createTask).mock.calls[0]?.[0] as {
      attachmentIds?: string[];
      attachmentBindings?: unknown[];
    };
    expect(calledParams.attachmentIds).toBeUndefined();
    expect(calledParams.attachmentBindings).toBeUndefined();
  });
});

describe("TaskRuntimeCommands.intervene", () => {
  it("keeps the session-scoped DB profile on auto-resume instead of refreshing it", async () => {
    const snapshot = { ...codexAgent, name: "DB snapshot" };
    const resumedTask = makeTask({ agentProfileSnapshot: snapshot });
    const activation = createExecutionActivation();
    const addIntervention = vi.fn(async (_params, onResume) => {
      onResume(resumedTask, activation);
      return { autoResumed: true };
    });
    const source = {
      resolve: vi.fn(),
      list: vi.fn(),
      state: vi.fn(() => ({ stale: false, checkedAt: null, lastError: null, counts: { db: 1 } })),
    } as unknown as NewSessionAgentProfileSource;
    const { runtime, taskExecutor } = createRuntime({ addIntervention, agentProfileSource: source });

    await runtime.intervene({ agentSessionId: resumedTask.agentSessionId, text: "continue" });

    expect(source.resolve).not.toHaveBeenCalled();
    expect(taskExecutor.startNewExecution)
      .toHaveBeenCalledWith(resumedTask, snapshot, activation);
  });

  it("forwards intervention params and auto-resume callback starts execution with the task profile", async () => {
    const resumedTask = makeTask({ agentSessionId: "sess-resume", profileId: codexAgent.id });
    const activation = createExecutionActivation();
    const extraContextItems = [
      { key: "review", label: "Review", content: "fresh context" },
    ];
    const addIntervention = vi.fn(async (_params, onResume) => {
      onResume(resumedTask, activation);
      return { autoResumed: true };
    });
    const { runtime, taskManager, taskExecutor } = createRuntime({ addIntervention });

    const result = await runtime.intervene({
      agentSessionId: "sess-resume",
      text: "continue",
      callerInfo: { source: "agent" },
      attachmentPaths: ["/tmp/context.txt"],
      extraContextItems,
    });

    expect(taskManager.addIntervention).toHaveBeenCalledWith(
      {
        agentSessionId: "sess-resume",
        text: "continue\n\n[첨부 파일 로컬 경로: /tmp/context.txt]",
        user: "upstream",
        callerInfo: { source: "agent" },
        attachmentPaths: ["/tmp/context.txt"],
        context: extraContextItems,
      },
      expect.any(Function),
    );
    expect(taskExecutor.startNewExecution)
      .toHaveBeenCalledWith(resumedTask, codexAgent, activation);
    expect(result).toEqual({ autoResumed: true });
  });

  it("completed+evicted Claude auto-resume starts execution with the persisted Claude profile", async () => {
    const resumedTask = makeTask({
      agentSessionId: "sess-evicted-claude",
      profileId: claudeAgent.id,
      hydratedFromDb: true,
      sessionType: "claude",
      codexThreadId: "736ddf46-4c72-4b02-a44a-fab3e5e58fe5",
      lastEventId: 581,
    });
    const activation = createExecutionActivation();
    const addIntervention = vi.fn(async (_params, onResume) => {
      onResume(resumedTask, activation);
      return { autoResumed: true };
    });
    const { runtime, taskExecutor } = createRuntime({
      agents: [codexAgent, claudeAgent],
      addIntervention,
    });

    const result = await runtime.intervene({
      agentSessionId: "sess-evicted-claude",
      text: "continue after completion",
      user: "browser",
    });

    expect(addIntervention).toHaveBeenCalledWith(
      expect.objectContaining({
        agentSessionId: "sess-evicted-claude",
        text: "continue after completion",
        user: "browser",
      }),
      expect.any(Function),
    );
    expect(taskExecutor.startNewExecution)
      .toHaveBeenCalledWith(resumedTask, claudeAgent, activation);
    expect(result).toEqual({ autoResumed: true });
  });

  it("does not report auto-resume success when the persisted profile is unavailable", async () => {
    const resumedTask = makeTask({
      agentSessionId: "sess-missing-profile",
      profileId: "missing-profile",
    });
    const addIntervention = vi.fn(async (_params, onResume) => {
      onResume(resumedTask);
      return { autoResumed: true };
    });
    const { runtime, taskExecutor } = createRuntime({ addIntervention });

    await expect(
      runtime.intervene({
        agentSessionId: "sess-missing-profile",
        text: "continue",
      }),
    ).rejects.toBeInstanceOf(UnknownAgentProfileError);

    expect(taskExecutor.startNewExecution).not.toHaveBeenCalled();
  });

  it("forwards attachment ids and bindings to addIntervention", async () => {
    const bindings = [
      { attachment_id: "att-a", node_id: "node-1", path: "/tmp/a.png" },
    ];
    const addIntervention = vi.fn(async () => ({ delivered: true }));
    const { runtime, taskManager } = createRuntime({ addIntervention });

    await runtime.intervene({
      agentSessionId: "sess-ids",
      text: "continue",
      attachmentPaths: ["/tmp/a.png"],
      attachmentIds: ["att-a"],
      attachmentBindings: bindings,
    });

    expect(taskManager.addIntervention).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "continue",
        attachmentIds: ["att-a"],
        attachmentBindings: bindings,
      }),
      expect.any(Function),
    );
  });
});

describe("pre-dispatched intervene command", () => {
  it("rejects a restricted intervene command before delivery to a full runner", async () => {
    const task = makeTask({
      agentSessionId: "sess-full",
      status: "running",
      runner: { dispatcher: { hasActiveExecution: () => true } } as never,
    });
    const deliver = vi.fn();
    const queueOnly = vi.fn();
    const route = new TaskInterventionRoute({
      getTask: () => task,
      loadEvictedTask: async () => null,
      rememberTask: () => undefined,
      runningInterventionTransition: { deliver, queueOnly },
      autoResumeTransition: { resume: vi.fn() },
    });
    const { runtime } = createRuntime({ addIntervention: route.addIntervention.bind(route) });
    const send = vi.fn();
    const handlers = createInterventionCommandFamily({
      send,
      deliveryCommands: {} as never,
      taskRuntimeCommands: runtime,
    });

    const command = {
      type: "intervene",
      requestId: "req-restricted",
      agentSessionId: task.agentSessionId,
      text: "continue",
      required_execution_tier: "restricted",
    };
    await expect(handlers.intervene!(command)).rejects.toMatchObject({ code: "SESSION_ISOLATION_UNAVAILABLE" });
    expect(deliver).not.toHaveBeenCalled();
    expect(queueOnly).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("delivers without ledger round trips and defers the record to the host", async () => {
    const repository = {
      get: vi.fn(), register: vi.fn(), claimAttemptForTarget: vi.fn(), beginDispatch: vi.fn(),
      markQueued: vi.fn(), markRunnerHandoff: vi.fn(), markUncertain: vi.fn(),
    };
    const task = makeTask({
      agentSessionId: "sess-pre",
      status: "running",
      runner: { dispatcher: { hasActiveExecution: () => true } } as never,
    });
    const deliver = vi.fn(async () => ({ delivered: true as const, reason: "steered" }));
    const route = new TaskInterventionRoute({
      getTask: () => task,
      loadEvictedTask: async () => null,
      rememberTask: () => undefined,
      runningInterventionTransition: { deliver, queueOnly: vi.fn() } as never,
      autoResumeTransition: { resume: vi.fn() } as never,
      deliveryLedgerGate: new TaskDeliveryLedgerGate(true, repository as never),
    });
    const { runtime } = createRuntime({ addIntervention: route.addIntervention.bind(route) });
    const send = vi.fn();
    const handlers = createInterventionCommandFamily({
      send,
      deliveryCommands: {} as never,
      taskRuntimeCommands: runtime,
    });

    await handlers.intervene!({
      type: "intervene",
      requestId: "req-pre",
      agentSessionId: "sess-pre",
      text: "continue",
      user: "operator",
      attachment_paths: ["/tmp/a.png"],
      delivery_id: "delivery-pre",
      delivery_intent: "human_live_steer",
      completion_id: "message:delivery-pre",
      relation_key: "user_message:sess-pre:delivery-pre",
      source: "user_message",
      delivery_attempt_token: "orch:attempt",
      delivery_pre_dispatched: true,
      delivery_payload_hash: "hash-1",
      delivery_attempt_count: 0,
    } as never);

    expect(deliver).toHaveBeenCalledWith(
      task,
      expect.objectContaining({
        text: "continue",
        attachmentPaths: ["/tmp/a.png"],
        deliveryId: "delivery-pre",
        deliveryAttemptToken: "orch:attempt",
      }),
      expect.anything(),
    );
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      type: "intervene_ack",
      outcome: "delivered",
      deliveryLedgerDeferred: true,
    }));
    for (const method of Object.values(repository)) expect(method).not.toHaveBeenCalled();
  });
});

describe("TaskRuntimeCommands.ensureSessionRunning", () => {
  it("forwards attachment ids and bindings to ensureRunning", async () => {
    const bindings = [
      { attachment_id: "att-a", node_id: "node-1", path: "/tmp/a.png" },
    ];
    const ensureRunning = vi.fn(async () => ({ state: "started", execution: {} }));
    const { runtime, taskManager } = createRuntime({ ensureRunning });

    await runtime.ensureSessionRunning({
      agentSessionId: "sess-ids",
      text: "start",
      deliveryId: "delivery-1",
      attachmentPaths: ["/tmp/a.png"],
      attachmentIds: ["att-a"],
      attachmentBindings: bindings,
    });

    expect(taskManager.ensureRunning).toHaveBeenCalledWith(
      expect.objectContaining({
        attachmentIds: ["att-a"],
        attachmentBindings: bindings,
      }),
      expect.any(Function),
    );
  });
});

describe("upstream command families accept attachment-only input", () => {
  function sessionFamily(runtime: TaskRuntimeCommands, send = vi.fn()) {
    return {
      send,
      handlers: createSessionCommandFamily({
        send,
        logger,
        taskManager: {} as never,
        taskRuntimeCommands: runtime,
        sessionListCommands: {} as never,
      }),
    };
  }

  function interventionFamily(runtime: TaskRuntimeCommands, send = vi.fn()) {
    return createInterventionCommandFamily({
      send,
      deliveryCommands: {} as never,
      taskRuntimeCommands: runtime,
    });
  }

  it("create_session passes an empty prompt through when attachment ids are present", async () => {
    const { runtime, taskManager } = createRuntime();
    const { handlers } = sessionFamily(runtime);
    const bindings = [
      { attachment_id: "att-a", node_id: "node-1", path: "/tmp/a.png" },
    ];

    await handlers.create_session!({
      type: "create_session",
      agentSessionId: "sess-ids",
      prompt: "",
      profile: codexAgent.id,
      attachment_ids: ["att-a"],
      attachment_bindings: bindings,
    } as never);

    expect(taskManager.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "",
        attachmentIds: ["att-a"],
        attachmentBindings: bindings,
      }),
    );
  });

  it("create_session maps the declared fallback order to runtime params", async () => {
    const { runtime, taskManager } = createRuntime();
    const { handlers } = sessionFamily(runtime);

    await handlers.create_session!({
      type: "create_session",
      agentSessionId: "sess-fallbacks",
      prompt: "hello",
      profile: codexAgent.id,
      initial_model_preset: "gemini-4-argon",
      model_preset_fallbacks: ["claude-sigma", "codex-6.1-quebec"],
    } as never);

    expect(taskManager.createTask).toHaveBeenCalledWith(expect.objectContaining({
      initialModelPreset: "gemini-4-argon",
      modelPresetFallbacks: ["claude-sigma", "codex-6.1-quebec"],
    }));
  });

  it("create_session still rejects a missing or non-string prompt even with attachments", async () => {
    const { runtime, taskManager } = createRuntime();
    const { handlers } = sessionFamily(runtime);

    for (const prompt of [undefined, null, 7]) {
      await expect(
        handlers.create_session!({
          type: "create_session",
          agentSessionId: "sess-ids",
          prompt,
          profile: codexAgent.id,
          attachment_ids: ["att-a"],
        } as never),
      ).rejects.toBeInstanceOf(CommandDispatchError);
    }
    expect(taskManager.createTask).not.toHaveBeenCalled();
  });

  it("intervene forwards attachment ids for an empty text", async () => {
    const addIntervention = vi.fn(async () => ({ delivered: true }));
    const { runtime, taskManager } = createRuntime({ addIntervention });
    const handlers = interventionFamily(runtime);
    const bindings = [
      { attachment_id: "att-a", node_id: "node-1", path: "/tmp/a.png" },
    ];

    await handlers.intervene!({
      type: "intervene",
      agentSessionId: "sess-ids",
      text: "",
      attachment_paths: ["/tmp/a.png"],
      attachment_ids: ["att-a"],
      attachment_bindings: bindings,
    } as never);

    expect(taskManager.addIntervention).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "",
        attachmentIds: ["att-a"],
        attachmentBindings: bindings,
      }),
      expect.any(Function),
    );
  });

  it("intervene rejects a non-string text", async () => {
    const { runtime, taskManager } = createRuntime();
    const handlers = interventionFamily(runtime);

    await expect(
      handlers.intervene!({
        type: "intervene",
        agentSessionId: "sess-ids",
        text: 7,
        attachment_ids: ["att-a"],
      } as never),
    ).rejects.toBeInstanceOf(CommandDispatchError);
    expect(taskManager.addIntervention).not.toHaveBeenCalled();
  });

  it("ensure_session_running forwards attachment ids for an empty text", async () => {
    const ensureRunning = vi.fn(async () => ({ state: "started", execution: {} }));
    const { runtime, taskManager } = createRuntime({ ensureRunning });
    const handlers = interventionFamily(runtime);
    const bindings = [
      { attachment_id: "att-a", node_id: "node-1", path: "/tmp/a.png" },
    ];

    await handlers.ensure_session_running!({
      type: "ensure_session_running",
      agentSessionId: "sess-ids",
      text: "",
      delivery_id: "delivery-1",
      attachment_paths: ["/tmp/a.png"],
      attachment_ids: ["att-a"],
      attachment_bindings: bindings,
    } as never);

    expect(taskManager.ensureRunning).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "",
        attachmentIds: ["att-a"],
        attachmentBindings: bindings,
      }),
      expect.any(Function),
    );
  });
});

describe("TaskRuntimeCommands ACK builders", () => {
  it("builds stable session_created ACK", () => {
    expect(buildSessionCreatedAck({ requestId: "req-1", agentSessionId: "sess-1" })).toEqual({
      type: "session_created",
      requestId: "req-1",
      agentSessionId: "sess-1",
    });
  });

  it("maps intervention route results to stable intervene_ack outcomes", () => {
    expect(
      buildInterveneAck({
        requestId: "req-queued",
        agentSessionId: "sess-1",
        result: {
          delivered: false,
          queued: true,
          queuePosition: 3,
          consumeWhen: "next_turn",
          reason: "next_turn_required",
        },
      }),
    ).toEqual({
      type: "intervene_ack",
      requestId: "req-queued",
      status: "ok",
      outcome: "queued",
      agentSessionId: "sess-1",
      delivered: false,
      queuePosition: 3,
      consumeWhen: "next_turn",
      reason: "next_turn_required",
    });

    expect(
      buildInterveneAck({
        requestId: "req-queued-unknown",
        agentSessionId: "sess-1",
        result: {
          delivered: false,
          queued: true,
          queuePosition: 1,
          consumeWhen: "next_turn",
          reason: "verdict_unknown",
        },
      }),
    ).toEqual({
      type: "intervene_ack",
      requestId: "req-queued-unknown",
      status: "ok",
      outcome: "queued",
      agentSessionId: "sess-1",
      delivered: false,
      queuePosition: 1,
      consumeWhen: "next_turn",
      reason: "verdict_unknown",
    });

    expect(
      buildInterveneAck({
        requestId: "req-resumed",
        agentSessionId: "sess-1",
        result: { autoResumed: true },
      }),
    ).toEqual({
      type: "intervene_ack",
      requestId: "req-resumed",
      status: "ok",
      outcome: "auto_resumed",
      agentSessionId: "sess-1",
      delivered: true,
    });

    expect(
      buildInterveneAck({
        requestId: "req-deferred",
        agentSessionId: "sess-1",
        result: {
          delivered: false,
          deferred: true,
          retryWhen: "engine_available",
          reason: "no_active_turn",
        },
      }),
    ).toEqual({
      type: "intervene_ack",
      requestId: "req-deferred",
      status: "ok",
      outcome: "deferred",
      agentSessionId: "sess-1",
      delivered: false,
      retryWhen: "engine_available",
      reason: "no_active_turn",
    });

    expect(
      buildInterveneAck({
        requestId: "req-delivered",
        agentSessionId: "sess-1",
        result: { delivered: true },
      }),
    ).toEqual({
      type: "intervene_ack",
      requestId: "req-delivered",
      status: "ok",
      outcome: "delivered",
      agentSessionId: "sess-1",
      delivered: true,
    });

    expect(
      buildInterveneAck({
        requestId: "req-unknown",
        agentSessionId: "sess-1",
        result: {
          delivered: null,
          consumeWhen: null,
          reason: "verdict_unknown",
        },
      }),
    ).toEqual({
      type: "intervene_ack",
      requestId: "req-unknown",
      status: "ok",
      outcome: "unknown",
      agentSessionId: "sess-1",
      delivered: null,
      consumeWhen: null,
      reason: "verdict_unknown",
    });

    expect(
      buildInterveneAck({
        requestId: "req-suppressed",
        agentSessionId: "sess-1",
        result: {
          suppressed: true,
          deliveryId: "77777777-7777-4777-8777-777777777777",
          reason: "delivery_consumed",
        },
      }),
    ).toEqual({
      type: "intervene_ack",
      requestId: "req-suppressed",
      status: "ok",
      outcome: "suppressed",
      agentSessionId: "sess-1",
      deliveryId: "77777777-7777-4777-8777-777777777777",
      delivered: false,
      reason: "delivery_consumed",
    });
  });
});

describe("central MCP initial sync gate", () => {
  it("rejects session creation before a central snapshot is received", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { makeTempDirSync } = await import("../helpers/temp_dir.js");
    const { McpConfigService } = await import("../../src/mcp_config_service.js");
    const dir = makeTempDirSync("central-session-");
    try {
      const marker = path.join(dir, "marker.json");
      fs.writeFileSync(marker, JSON.stringify({ central_mode: true, revision: 1 }));
      const service = new McpConfigService({ agentsConfigPath: path.join(dir, "agents.yaml"), modePath: marker });
      const createTask = vi.fn();
      const commands = new TaskRuntimeCommands({ agentRegistry: new AgentRegistry([codexAgent]),
        taskManager: { createTask, addIntervention: vi.fn() } as never,
        taskExecutor: { startNewExecution: vi.fn() }, logger, mcpConfigService: service, centralSyncTimeoutMs: 5 });
      await expect(commands.createSession({ agentSessionId: "session", prompt: "hi", profileId: codexAgent.id })).rejects.toMatchObject({ code: "CENTRAL_MCP_CONFIG_NOT_SYNCED" });
      expect(createTask).not.toHaveBeenCalled();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("node concurrency gate on new session entry points", () => {
  function sessionFamily(runtime: TaskRuntimeCommands, send = vi.fn()) {
    return {
      send,
      handlers: createSessionCommandFamily({
        send,
        logger,
        taskManager: {} as never,
        taskRuntimeCommands: runtime,
        sessionListCommands: {} as never,
      }),
    };
  }

  it("rejects createSession at capacity without creating or starting a task", async () => {
    const { runtime, taskManager, taskExecutor } = createRuntime();
    registerNodeConcurrencyGate(taskManager, createNodeConcurrencyGate({
      getActiveCount: () => 2,
      getMaxConcurrent: () => 2,
    }));

    await expect(runtime.createSession({
      agentSessionId: "sess-full",
      prompt: "hello",
      profileId: codexAgent.id,
    })).rejects.toMatchObject({
      code: "NODE_CONCURRENCY_LIMIT",
      details: { active: 2, max_concurrent: 2 },
    });
    expect(taskManager.createTask).not.toHaveBeenCalled();
    expect(taskExecutor.startNewExecution).not.toHaveBeenCalled();
  });

  it("allows bypass_concurrency_limit through the create_session command family", async () => {
    const { runtime, taskManager, taskExecutor } = createRuntime();
    let active = 0;
    registerNodeConcurrencyGate(taskManager, createNodeConcurrencyGate({
      getActiveCount: () => active,
      getMaxConcurrent: () => 2,
    }));
    const { handlers } = sessionFamily(runtime);

    await handlers.create_session!({
      type: "create_session",
      agentSessionId: "sess-bypass",
      prompt: "hello",
      profile: codexAgent.id,
    } as never);
    expect(taskManager.createTask).toHaveBeenCalledTimes(1);

    active = 2;
    await expect(handlers.create_session!({
      type: "create_session",
      agentSessionId: "sess-rejected",
      prompt: "hello",
      profile: codexAgent.id,
    } as never)).rejects.toMatchObject({ code: "NODE_CONCURRENCY_LIMIT" });

    await handlers.create_session!({
      type: "create_session",
      agentSessionId: "sess-bypass-2",
      prompt: "hello",
      profile: codexAgent.id,
      bypass_concurrency_limit: true,
    } as never);
    expect(taskManager.createTask).toHaveBeenCalledTimes(2);
    expect(taskExecutor.startNewExecution).toHaveBeenCalledTimes(2);
  });

  it("leaves intervene and ensureSessionRunning unaffected at capacity", async () => {
    const addIntervention = vi.fn(async () => ({ delivered: true }));
    const ensureRunning = vi.fn(async () => ({ state: "started" }));
    const { runtime, taskManager } = createRuntime({ addIntervention, ensureRunning });
    registerNodeConcurrencyGate(taskManager, createNodeConcurrencyGate({
      getActiveCount: () => 2,
      getMaxConcurrent: () => 2,
    }));

    await expect(runtime.intervene({
      agentSessionId: "sess-1",
      text: "steer",
    })).resolves.toBeDefined();
    await expect(runtime.ensureSessionRunning({
      agentSessionId: "sess-1",
      text: "resume",
      deliveryId: "88888888-8888-4888-8888-888888888888",
    })).resolves.toBeDefined();
    expect(addIntervention).toHaveBeenCalledTimes(1);
    expect(ensureRunning).toHaveBeenCalledTimes(1);
  });

  function captureCreateAgentSession(runtime: unknown) {
    let handler: ((args: Record<string, unknown>) => Promise<Record<string, unknown>>) | undefined;
    const server = {
      registerTool(name: string, _config: unknown, fn: (args: Record<string, unknown>) => Promise<Record<string, unknown>>) {
        if (name === "create_agent_session") handler = fn;
      },
    };
    registerSessionMgmtTools(server as never, runtime as never);
    if (!handler) throw new Error("create_agent_session handler was not registered");
    return handler;
  }

  it("returns NODE_CONCURRENCY_LIMIT from the local create_agent_session tool at capacity", async () => {
    let active = 0;
    const createTask = vi.fn(async (params: { agentSessionId: string }) => makeTask({
      agentSessionId: params.agentSessionId,
      status: "running",
    }));
    const startNewExecution = vi.fn();
    const taskManager = {
      createTask,
      getTask: vi.fn(),
      listTasks: vi.fn(() => []),
    };
    registerNodeConcurrencyGate(taskManager, createNodeConcurrencyGate({
      getActiveCount: () => active,
      getMaxConcurrent: () => 1,
    }));
    const runtime = {
      nodeId: "node-test",
      agentsConfigPath: "/tmp/agents.yaml",
      db: {
        getSession: vi.fn(async () => null),
      },
      taskManager,
      taskExecutor: { startNewExecution },
      agentRegistry: new AgentRegistry([codexAgent]),
      modelCatalog: { snapshot: () => ({ presets: [] }) },
      logger,
    };
    const create = captureCreateAgentSession(runtime);

    const first = await create({ agent_id: codexAgent.id, prompt: "first" });
    expect(first.isError).not.toBe(true);
    const second = await create({ agent_id: codexAgent.id, prompt: "second" });
    expect(second.isError).not.toBe(true);
    expect(createTask).toHaveBeenCalledTimes(2);
    expect(startNewExecution).toHaveBeenCalledTimes(2);

    active = 1;
    const rejected = await create({ agent_id: codexAgent.id, prompt: "third" });
    expect(rejected).toMatchObject({
      isError: true,
      structuredContent: {
        error: "Node concurrency limit reached (1/1)",
        code: "NODE_CONCURRENCY_LIMIT",
        details: { active: 1, max_concurrent: 1 },
      },
    });
    expect(createTask).toHaveBeenCalledTimes(2);
  });
});
