import { sampleModelCatalog } from "../helpers/model_catalog.js";
import { CLAUDE_COMPACT_INSTRUCTIONS } from "../../src/engine/claude_compact_instructions.js";
import {
  SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  type PermissionResult,
  type Query as ClaudeSdkQuery,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { ClaudeSdkClient } from "../../src/engine/claude_adapter.js";
import { readClaudeBackgroundProvenance } from
  "../../src/engine/claude_background_provenance.js";
import {
  resolveClaudeExecutableFromPath,
  type ClaudeSdkQueryFn,
  type ClaudeSdkQueryParams,
} from "../../src/engine/claude_sdk_client.js";
import { mapClaudeClientEvent } from "../../src/engine/claude_event_mapper.js";
import type { ClaudeClientEvent } from "../../src/engine/claude_client_event.js";
import { ClaudeSdkEventMapper } from "../../src/engine/claude_sdk_event_mapper.js";
import { ClaudeRuntimeState } from "../../src/engine/claude_sdk_runtime_state.js";
import {
  inputResponseControlFrame,
  runnerControlResponseFrame,
} from "../../src/runner/frame_protocol.js";

import { collect, createSilentLogger, deferred } from "../helpers/claude_runner_test_helpers.js";
import { makeTempDirSync } from "../helpers/temp_dir.js";

const MODEL_CATALOG = sampleModelCatalog();
const getModelCatalog = () => MODEL_CATALOG;

type ClientDependencies = ConstructorParameters<typeof ClaudeSdkClient>[0];
type RunOptions = Parameters<ClaudeSdkClient["run"]>[0];
type SdkScript = (params: ClaudeSdkQueryParams) => AsyncGenerator<SDKMessage>;
type HookName = keyof NonNullable<NonNullable<ClaudeSdkQueryParams["options"]>["hooks"]>;

function createClient(dependencies: ClientDependencies): ClaudeSdkClient {
  return new ClaudeSdkClient(dependencies, createSilentLogger());
}

function runClient(client: ClaudeSdkClient, overrides: Partial<RunOptions> = {}) {
  return client.run(
    { prompt: "hi", workspaceDir: "/tmp/claude-work", env: {}, ...overrides },
    new AbortController().signal,
  );
}

async function runSdkClientMessages(
  messages: unknown[],
  dependencies: Partial<ClientDependencies> = {},
): Promise<ClaudeClientEvent[]> {
  const client = createClient({
    query: () => makeQuery(sdkMessages(messages)),
    ...dependencies,
  });
  return collect(runClient(client));
}

function scriptedQuery(script: SdkScript): ClaudeSdkQueryFn {
  return (params) => makeQuery(script(params));
}

async function runSdkClientScript(
  script: SdkScript,
  dependencies: Partial<ClientDependencies> = {},
): Promise<ClaudeClientEvent[]> {
  const client = createClient({ query: scriptedQuery(script), ...dependencies });
  return collect(runClient(client));
}

function capturingQuery(sessionId: string) {
  const captured: ClaudeSdkQueryParams[] = [];
  const query: ClaudeSdkQueryFn = (params) => {
    captured.push(params);
    return makeQuery(sdkMessages([sdkSuccessResult(sessionId, "done")]));
  };
  return { captured, query };
}

function trackedQuery(script: SdkScript) {
  const ref: { current?: ClaudeSdkQuery } = {};
  const query: ClaudeSdkQueryFn = (params) => {
    ref.current = makeQuery(script(params));
    return ref.current;
  };
  return { ref, query };
}

function askPermission(
  params: ClaudeSdkQueryParams,
  toolName: string,
  input: Record<string, unknown>,
  toolUseID: string,
) {
  return params.options?.canUseTool?.(toolName, input, {
    signal: new AbortController().signal,
    requestId: "test-request",
    toolUseID,
  });
}

function invokeHook(
  params: ClaudeSdkQueryParams,
  hookName: HookName,
  input: Record<string, unknown>,
  toolUseId?: string,
  matcherIndex = 0,
) {
  return params.options?.hooks?.[hookName]?.[matcherIndex]?.hooks[0]?.(
    { hook_event_name: hookName, ...input } as never,
    toolUseId,
    { signal: new AbortController().signal },
  );
}

function schedulerReply(message: string, data: Record<string, unknown>) {
  return async (frame: { correlationId: string }) =>
    runnerControlResponseFrame(frame.correlationId, {
      status: "ok",
      data: { message, data },
    });
}

function toolUse(id: string, name: string, input: Record<string, unknown>) {
  return { type: "tool_use", id, name, input };
}

function toolResult(toolUseId: string, content: unknown, extra: Record<string, unknown> = {}) {
  return { type: "tool_result", tool_use_id: toolUseId, content, ...extra };
}

function sdkAssistant(
  sessionId: string,
  uuid: string,
  message: Record<string, unknown>,
  envelope: Record<string, unknown> = { parent_tool_use_id: null },
): SDKMessage {
  return {
    type: "assistant",
    message,
    ...envelope,
    uuid,
    session_id: sessionId,
  } as unknown as SDKMessage;
}

function sdkText(sessionId: string, uuid: string, text: string): SDKMessage {
  return sdkAssistant(sessionId, uuid, { content: [{ type: "text", text }] });
}

function sdkUsageText(
  sessionId: string,
  uuid: string,
  model: string,
  usage: Record<string, number>,
  text: string,
  envelope?: Record<string, unknown>,
): SDKMessage {
  const message = { model, usage, content: [{ type: "text", text }] };
  return sdkAssistant(sessionId, uuid, message, envelope);
}

function tokenUsage(input: number, output: number, cacheRead: number, cacheCreation: number) {
  return {
    input_tokens: input,
    output_tokens: output,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheCreation,
  };
}

function usageWithIteration(usage: Record<string, number>) {
  return { ...usage, iterations: [{ type: "message", ...usage }] };
}

function sdkUser(
  sessionId: string,
  uuid: string,
  content: unknown,
  envelope: Record<string, unknown> = { parent_tool_use_id: null },
): SDKMessage {
  return {
    type: "user",
    message: { role: "user", content },
    ...envelope,
    uuid,
    session_id: sessionId,
  } as unknown as SDKMessage;
}

function sdkTopLevelBash(toolUseId: string, sessionId: string): SDKMessage {
  return sdkAssistant(sessionId, `assistant-${toolUseId}`, {
    role: "assistant",
    content: [toolUse(toolUseId, "Bash", { command: "true" })],
  });
}

function sdkSystem(
  sessionId: string,
  subtype: string,
  fields: Record<string, unknown> = {},
): SDKMessage {
  return { type: "system", subtype, ...fields, session_id: sessionId } as unknown as SDKMessage;
}

function sdkTaskStarted(
  sessionId: string,
  taskId: string,
  toolUseId: string,
  fields: Record<string, unknown> = {},
): SDKMessage {
  return sdkSystem(sessionId, "task_started", {
    task_id: taskId,
    tool_use_id: toolUseId,
    ...fields,
  });
}

function sdkTaskNotification(
  sessionId: string,
  taskId: string,
  toolUseId: string,
  fields: Record<string, unknown> = {},
): SDKMessage {
  return sdkSystem(sessionId, "task_notification", {
    task_id: taskId,
    tool_use_id: toolUseId,
    status: "completed",
    ...fields,
  });
}

function sdkBackgroundAgentCall(sessionId: string, uuid: string, toolUseId: string): SDKMessage {
  return sdkAssistant(sessionId, uuid, {
    content: [
      toolUse(toolUseId, "Agent", {
        prompt: "review the diff",
        description: "Review diff",
        run_in_background: true,
      }),
    ],
  });
}

function sdkAgentTaskStarted(sessionId: string, taskId: string, toolUseId: string): SDKMessage {
  return sdkTaskStarted(sessionId, taskId, toolUseId, { description: "Review diff" });
}

function sdkAgentTaskCompleted(sessionId: string, taskId: string, toolUseId: string): SDKMessage {
  return sdkTaskNotification(sessionId, taskId, toolUseId, {
    output_file: `/tmp/${taskId}.out`,
    summary: "review complete",
  });
}

function sdkCompactBoundary(
  sessionId: string,
  uuid: string,
  trigger = "auto",
  preTokens = 199000,
): SDKMessage {
  return sdkSystem(sessionId, "compact_boundary", {
    compact_metadata: { trigger, pre_tokens: preTokens },
    uuid,
  });
}

function sdkSessionState(sessionId: string, uuid: string, state: "running" | "idle"): SDKMessage {
  return sdkSystem(sessionId, "session_state_changed", { state, uuid });
}

function sdkPermissionDenied(
  sessionId: string,
  toolName: string,
  toolUseId: string,
  message: string,
): SDKMessage {
  return sdkSystem(sessionId, "permission_denied", {
    tool_name: toolName,
    tool_use_id: toolUseId,
    message,
  });
}

function sdkErrorResult(
  sessionId: string,
  subtype: string,
  error: string,
  stopReason: string | null,
): SDKMessage {
  return {
    type: "result",
    subtype,
    is_error: true,
    result: "",
    errors: [error],
    session_id: sessionId,
    usage: { input_tokens: 1, output_tokens: 1 },
    total_cost_usd: 0.01,
    stop_reason: stopReason,
    modelUsage: {},
    permission_denials: [],
  } as unknown as SDKMessage;
}

function edeDiagnosticQuery(sessionId: string, stopReason: "tool_use" | null): ClaudeSdkQueryFn {
  return scriptedQuery(async function* (params) {
    const input = params.prompt as AsyncIterable<SDKUserMessage>;
    const iterator = input[Symbol.asyncIterator]();
    await iterator.next();
    yield sdkSystemInit(sessionId);
    yield sdkErrorResult(
      sessionId,
      "error_during_execution",
      `[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=${stopReason}`,
      stopReason,
    );
  });
}

function eventTypes(events: ClaudeClientEvent[]) {
  return events.map((event) => event.type);
}

function findEvent<T extends ClaudeClientEvent["type"]>(events: ClaudeClientEvent[], type: T) {
  return events.find(
    (event): event is Extract<ClaudeClientEvent, { type: T }> => event.type === type,
  );
}

function contextUsage(usedTokens: number, maxTokens: number, percent: number) {
  return { type: "context_usage", usedTokens, maxTokens, percent };
}

function modeState(
  mode: "plan" | "worktree",
  active: boolean,
  source: "tool_use" | "hook",
  fields: Record<string, unknown>,
) {
  return expect.objectContaining({
    type: "claude_runtime_mode_state",
    mode,
    active,
    source,
    ...fields,
  });
}

function createMapper(catalog?: () => typeof MODEL_CATALOG): ClaudeSdkEventMapper {
  return new ClaudeSdkEventMapper(new ClaudeRuntimeState(), catalog);
}

function writeTurnTranscript(
  olderEntries: Array<{ uuid: string; usage: Record<string, number> }> = [],
): string {
  const entries = [
    ...olderEntries,
    { uuid: "turn-first", usage: { input_tokens: 12, output_tokens: 4, cache_read_input_tokens: 400 } },
    { uuid: "turn-last", usage: tokenUsage(6, 8, 5_000, 100) },
  ];
  const directory = makeTempDirSync("claude-transcript-");
  const path = join(directory, "session.jsonl");
  writeFileSync(
    path,
    `${entries.map((entry) => JSON.stringify({
      type: "assistant",
      uuid: entry.uuid,
      message: { role: "assistant", content: [], usage: entry.usage },
    })).join("\n")}\n`,
  );
  return path;
}

function createTranscriptMapper(
  transcriptPath: string,
  catalog?: () => typeof MODEL_CATALOG,
  model?: string,
): ClaudeSdkEventMapper {
  const mapper = createMapper(catalog);
  mapper.recordTranscriptPath(transcriptPath);
  mapZeroTokenAssistant(mapper, "turn-first", model);
  mapZeroTokenAssistant(mapper, "turn-last", model);
  return mapper;
}

function mapSingleIterationResult(
  mapper: ClaudeSdkEventMapper,
  sessionId: string,
  modelUsage: Record<string, unknown>,
): ClaudeClientEvent[] {
  return mapper.mapSdkMessage(sdkSuccessResult(sessionId, "done", {
    usage: { iterations: [{ type: "message", input_tokens: 1_000, output_tokens: 100 }] },
    modelUsage,
  }));
}

async function withTempDir(prefix: string, run: (dir: string) => unknown): Promise<void> {
  const dir = makeTempDirSync(prefix);
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeMcpServers(dir: string, fileName: string, mcpServers: Record<string, unknown>): void {
  writeFileSync(join(dir, fileName), JSON.stringify({ mcpServers }));
}

async function resolveWorkspaceMcpServers(workspaceDir: string, env: Record<string, string> = {}) {
  const { captured, query } = capturingQuery("claude-sess-mcp");
  const client = createClient({ query, postResultDrainMs: 10 });

  await collect(runClient(client, {
    workspaceDir,
    env,
    agentSessionId: "parent-sess-1",
    internalMcpUrl: "http://127.0.0.1:3106/mcp/internal",
  }));

  return captured[0]?.options?.mcpServers as Record<string, {
    type: string;
    url?: string;
    headers?: Record<string, string>;
  }>;
}

async function runRateLimitEvent(
  sessionId: string,
  uuid: string,
  rateLimitInfo: Record<string, unknown>,
) {
  const events = await runSdkClientMessages([
    { type: "rate_limit_event", rate_limit_info: rateLimitInfo, session_id: sessionId, uuid },
    sdkSuccessResult(sessionId, "done"),
  ]);
  return findEvent(events, "rate_limit");
}

describe("ClaudeSdkClient", () => {
  it("SDK query options match Python Claude runner parity and map SDK messages to client events", async () => {
    const captured: ClaudeSdkQueryParams[] = [];
    const queryFn: ClaudeSdkQueryFn = (params) => {
      captured.push(params);
      return makeQuery(
        sdkMessages([
          sdkSystemInit("claude-sess-1"),
          sdkAssistant("claude-sess-1", "assistant-1", {
            content: [
              { type: "text", text: "hello" },
              { type: "thinking", thinking: "checking", signature: "sig" },
              toolUse("toolu_1", "Read", { file_path: "a.ts" }),
            ],
          }),
          sdkUser(
            "claude-sess-1",
            "user-1",
            [toolResult("toolu_1", "file", { is_error: false })],
          ),
          {
            type: "prompt_suggestion",
            suggestion: "next?",
            uuid: "suggestion-1",
            session_id: "claude-sess-1",
          },
          sdkSuccessResult("claude-sess-1", "done"),
        ]),
      );
    };
    const client = createClient({ query: queryFn });

    const events = await collect(
      client.run(
        {
          prompt: "hi",
          workspaceDir: "/tmp/claude-work",
          resumeSessionId: "resume-1",
          model: "claude-sonnet-4.5",
          systemPrompt: "system",
          systemPromptBlocks: [
            "atom rules",
            SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
            "folder prompt",
          ],
          env: {
            HOME: "/home/test",
            CLAUDE_CODE_OAUTH_TOKEN: "task-token",
            CLAUDE_CODE_EXECPATH: "/opt/claude",
          },
        },
        new AbortController().signal,
      ),
    );

    const initialPrompt = captured[0]?.prompt as AsyncIterable<SDKUserMessage>;
    await expect(initialPrompt[Symbol.asyncIterator]().next()).resolves.toMatchObject({
      value: { type: "user", message: { role: "user", content: "hi" } },
    });
    expect(captured[0]?.options).toMatchObject({
      cwd: "/tmp/claude-work",
      env: {
        HOME: "/home/test",
        CLAUDE_CODE_OAUTH_TOKEN: "task-token",
        CLAUDE_CODE_EXECPATH: "/opt/claude",
      },
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      settingSources: ["project"],
      promptSuggestions: true,
      includePartialMessages: false,
      model: "claude-sonnet-4.5",
      systemPrompt: [
        "atom rules",
        SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
        "folder prompt",
      ],
      resume: "resume-1",
      pathToClaudeCodeExecutable: "/opt/claude",
    });
    expect(captured[0]?.options?.canUseTool).toEqual(expect.any(Function));
    expect(captured[0]?.options?.spawnClaudeCodeProcess).toEqual(expect.any(Function));
    expect(captured[0]?.options?.hooks).toMatchObject({
      PreToolUse: [
        { matcher: "Agent", hooks: [expect.any(Function)] },
        { matcher: "Bash", hooks: [expect.any(Function)] },
      ],
      PreCompact: [{ hooks: [expect.any(Function)] }],
      SessionStart: [{ matcher: "compact", hooks: [expect.any(Function)] }],
      SubagentStart: [{ hooks: [expect.any(Function)] }],
      SubagentStop: [{ hooks: [expect.any(Function)] }],
      TaskCreated: [{ hooks: [expect.any(Function)] }],
      TaskCompleted: [{ hooks: [expect.any(Function)] }],
      Notification: [{ hooks: [expect.any(Function)] }],
      Stop: [{ hooks: [expect.any(Function)] }],
      PostToolUse: [{ hooks: [expect.any(Function)] }],
      PostToolUseFailure: [{ hooks: [expect.any(Function)] }],
      PostToolBatch: [{ hooks: [expect.any(Function)] }],
      PermissionRequest: [{ hooks: [expect.any(Function)] }],
      PermissionDenied: [{ hooks: [expect.any(Function)] }],
      WorktreeCreate: [{ hooks: [expect.any(Function)] }],
      WorktreeRemove: [{ hooks: [expect.any(Function)] }],
    });
    expect(eventTypes(events)).toEqual([
      "session",
      "text",
      "thinking",
      "tool_start",
      "tool_result",
      "prompt_suggestion",
      "result",
      "context_usage",
      "complete",
    ]);
    expect(events[0]).toEqual({ type: "session", sessionId: "claude-sess-1" });
    expect(events[3]).toMatchObject({
      type: "tool_start",
      toolName: "Read",
      toolInput: { file_path: "a.ts" },
      toolUseId: "toolu_1",
      sdkDedupeKey: "claude-sdk:assistant:assistant-1:2",
    });
    expect(events[4]).toMatchObject({
      type: "tool_result",
      toolName: "Read",
      result: "file",
      toolUseId: "toolu_1",
      sdkDedupeKey: "claude-sdk:user:user-1:0",
    });
    expect(events[5]).toMatchObject({
      type: "prompt_suggestion",
      text: "next?",
      sdkDedupeKey: "claude-sdk:prompt_suggestion:suggestion-1:0",
    });
    expect(events[1]).toMatchObject({
      type: "text",
      sdkDedupeKey: "claude-sdk:assistant:assistant-1:0",
    });
    expect(events[2]).toMatchObject({
      type: "thinking",
      sdkDedupeKey: "claude-sdk:assistant:assistant-1:1",
    });
    expect(events[7]).toMatchObject({
      type: "context_usage",
      usedTokens: 2,
      maxTokens: 200000,
      percent: 0,
    });
    expect(events[8]).toMatchObject({
      type: "complete",
      result: "done",
      claudeSessionId: "claude-sess-1",
    });
  });

  it("dedupes uuid-less SDK messages by role and content hash", () => {
    const mapper = createMapper();
    const message = {
      type: "assistant",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "same resumed message" }],
      },
      parent_tool_use_id: null,
      session_id: "claude-sess-1",
    } as unknown as SDKMessage;

    const first = mapper.mapSdkMessage(message)[0] as ClaudeClientEvent & {
      sdkDedupeKey?: string;
    };
    const second = mapper.mapSdkMessage(message)[0] as ClaudeClientEvent & {
      sdkDedupeKey?: string;
    };

    expect(first.sdkDedupeKey).toMatch(
      /^claude-sdk:assistant:content:assistant:[a-f0-9]{32}:0$/,
    );
    expect(second.sdkDedupeKey).toBe(first.sdkDedupeKey);
  });

  it("classifies task notifications as background only after explicit SDK membership", () => {
    const mapper = createMapper();
    mapper.mapSdkMessage(sdkTopLevelBash("toolu-foreground", "claude-sess-provenance"));
    const foregroundEvents = mapper.mapSdkMessage(sdkTaskNotification(
      "claude-sess-provenance",
      "foreground-agent",
      "toolu-foreground",
      { uuid: "foreground-notification" },
    ));
    const foreground = foregroundEvents.find(
      (event) => event.type === "claude_runtime_task_notification",
    )!;

    expect(foreground.type).toBe("claude_runtime_task_notification");
    expect(readClaudeBackgroundProvenance(foreground)).toBeUndefined();
    expect(
      readClaudeBackgroundProvenance(mapClaudeClientEvent(foreground)[0]!),
    ).toBeUndefined();

    mapper.mapSdkMessage(sdkTopLevelBash("toolu-background", "claude-sess-provenance"));
    const membership = mapper.mapSdkMessage(sdkSystem(
      "claude-sess-provenance",
      "background_tasks_changed",
      {
        tasks: [
          {
            task_id: "background-agent",
            tool_use_id: "toolu-background",
            description: "explicit background work",
            task_type: "agent",
          },
        ],
        uuid: "background-membership",
      },
    ));
    expect(membership).toEqual([
      expect.objectContaining({
        type: "claude_runtime_task_updated",
        taskId: "background-agent",
        patch: expect.objectContaining({
          is_backgrounded: true,
          background_provenance: "sdk_membership",
        }),
      }),
    ]);
    expect(readClaudeBackgroundProvenance(membership[0]!)).toBe("sdk_membership");

    const backgroundEvents = mapper.mapSdkMessage(sdkTaskNotification(
      "claude-sess-provenance",
      "background-agent",
      "toolu-background",
      { uuid: "background-notification" },
    ));
    const background = backgroundEvents.find(
      (event) => event.type === "claude_runtime_task_notification",
    )!;
    expect(readClaudeBackgroundProvenance(background)).toBe("sdk_membership");
    const [wirePayload] = mapClaudeClientEvent(background);
    expect(readClaudeBackgroundProvenance(wirePayload!)).toBe("sdk_membership");
  });

  it.each([false, true])(
    "keeps %s Agent sidechain Bash ordinary and scopes parent provenance",
    (runInBackground) => {
    const mapper = createMapper();
    mapper.mapSdkMessage(sdkAssistant("claude-sess-sidechain", "assistant-parent-agent", {
      role: "assistant",
      content: [toolUse("toolu-parent-agent", "Agent", {
        prompt: "inspect code",
        ...(runInBackground ? { run_in_background: true } : {}),
      })],
    }));
    mapper.mapSdkMessage(sdkAssistant(
      "claude-sess-sidechain",
      "assistant-child-bash",
      {
        role: "assistant",
        content: [toolUse("toolu-child-bash", "Bash", { command: "sleep 1 &" })],
      },
      { parent_tool_use_id: "toolu-parent-agent" },
    ));

    const events = mapper.mapSdkMessage(sdkUser(
      "claude-sess-sidechain",
      "user-child-bash",
      [toolResult("toolu-child-bash", JSON.stringify({
        backgroundTaskId: "child-bash-task",
        rawOutputPath: "/tmp/child-bash-task.out",
      }), { is_error: false })],
      { parent_tool_use_id: "toolu-parent-agent" },
    ));

    expect(events.filter((event) => event.type === "tool_result")).toHaveLength(1);
    expect(events.filter((event) => event.type.startsWith("claude_runtime_task_")))
      .toEqual([]);
    expect(events.some((event) => readClaudeBackgroundProvenance(event) !== undefined))
      .toBe(false);

    const parentStarted = mapper.mapSdkMessage(sdkTaskStarted(
      "claude-sess-sidechain",
      "parent-agent-task",
      "toolu-parent-agent",
      { uuid: "started-parent-agent" },
    ));
    const parentCompleted = mapper.mapSdkMessage(sdkTaskNotification(
      "claude-sess-sidechain",
      "parent-agent-task",
      "toolu-parent-agent",
      { uuid: "completed-parent-agent" },
    ));
    expect(parentStarted.filter((event) => event.type === "claude_runtime_task_started"))
      .toHaveLength(1);
    expect(parentCompleted.filter((event) => event.type === "claude_runtime_task_notification"))
      .toHaveLength(1);
    expect(readClaudeBackgroundProvenance(parentCompleted.find(
      (event) => event.type === "claude_runtime_task_notification",
    )!)).toBe(runInBackground ? "sdk_membership" : undefined);
    },
  );

  it("emits one parent runtime lifecycle for an explicit top-level Bash result", () => {
    const mapper = createMapper();
    mapper.mapSdkMessage(sdkAssistant("claude-sess-parent-bash", "assistant-parent-bash", {
      role: "assistant",
      content: [toolUse("toolu-parent-bash", "Bash", { command: "sleep 1 &" })],
    }));
    const started = mapper.mapSdkMessage(sdkUser(
      "claude-sess-parent-bash",
      "user-parent-bash",
      [toolResult("toolu-parent-bash", JSON.stringify({ backgroundTaskId: "parent-bash-task" }), {
        is_error: false,
      })],
    ));
    const terminal = mapper.mapSdkMessage(sdkTaskNotification(
      "claude-sess-parent-bash",
      "parent-bash-task",
      "toolu-parent-bash",
      { summary: "done", uuid: "notification-parent-bash" },
    ));

    expect(started.filter((event) => event.type === "claude_runtime_task_started"))
      .toHaveLength(1);
    expect(terminal.filter((event) => event.type === "claude_runtime_task_notification"))
      .toHaveLength(1);
    expect(readClaudeBackgroundProvenance(terminal.find(
      (event) => event.type === "claude_runtime_task_notification",
    )!)).toBeDefined();
  });

  it("abstains when parent_tool_use_id is missing", () => {
    const mapper = createMapper();
    mapper.mapSdkMessage(sdkAssistant(
      "claude-sess-unknown",
      "assistant-unknown-bash",
      { role: "assistant", content: [
        toolUse("toolu-unknown-bash", "Bash", { command: "sleep 1 &" }),
      ] },
      {},
    ));
    const ordinary = mapper.mapSdkMessage(sdkUser(
      "claude-sess-unknown",
      "user-unknown-bash",
      [toolResult("toolu-unknown-bash", JSON.stringify({ backgroundTaskId: "unknown-bash-task" }))],
      {},
    ));
    const terminal = mapper.mapSdkMessage(sdkTaskNotification(
      "claude-sess-unknown",
      "unknown-bash-task",
      "toolu-unknown-bash",
      { uuid: "notification-unknown-bash" },
    ));

    expect(ordinary.filter((event) => event.type === "tool_result")).toHaveLength(1);
    expect([...ordinary, ...terminal].filter(
      (event) => event.type.startsWith("claude_runtime_task_"),
    )).toEqual([]);
    expect([...ordinary, ...terminal].some(
      (event) => readClaudeBackgroundProvenance(event) !== undefined,
    )).toBe(false);
  });

  it.each([undefined, "agent-parent"])(
    "uses hook-first agent_id=%s as the missing-parent ancestry source",
    async (agentId) => {
    const client = createClient({
      query: scriptedQuery(async function* (params) {
        await invokeHook(params, "PreToolUse", {
          tool_name: "Bash",
          tool_use_id: "toolu-hook-child-bash",
          tool_input: { command: "sleep 1 &" },
          ...(agentId ? { agent_id: agentId } : {}),
        }, "hook-child-bash", 1);
        yield sdkTaskStarted(
          "claude-sess-hook-child",
          "hook-child-task",
          "toolu-hook-child-bash",
        );
        yield sdkSystem("claude-sess-hook-child", "background_tasks_changed", {
          tasks: [{ task_id: "hook-child-task", tool_use_id: "toolu-hook-child-bash" }],
        });
        yield sdkAssistant(
          "claude-sess-hook-child",
          "assistant-hook-child",
          { role: "assistant", content: [
            toolUse("toolu-hook-child-bash", "Bash", { command: "sleep 1 &" }),
          ] },
          agentId ? { parent_tool_use_id: "toolu-parent-agent" } : {},
        );
        yield sdkUser(
          "claude-sess-hook-child",
          "user-hook-child",
          [toolResult("toolu-hook-child-bash", JSON.stringify({ backgroundTaskId: "hook-child-task" }))],
          agentId ? { parent_tool_use_id: "toolu-parent-agent" } : {},
        );
        yield sdkTaskNotification(
          "claude-sess-hook-child",
          "hook-child-task",
          "toolu-hook-child-bash",
        );
        yield sdkSuccessResult("claude-sess-hook-child", "done");
      }),
    });

    const events = await collect(runClient(client));
    expect(events.filter((event) => event.type === "tool_start")).toHaveLength(1);
    expect(events.filter((event) => event.type === "tool_result")).toHaveLength(1);
    const runtimeEvents = events.filter(
      (event) => event.type.startsWith("claude_runtime_task_"),
    );
    if (agentId) {
      expect(runtimeEvents).toEqual([]);
    } else {
      const terminal = runtimeEvents.filter(
        (event) => event.type === "claude_runtime_task_notification",
      );
      expect(terminal).toHaveLength(1);
      expect(readClaudeBackgroundProvenance(terminal[0]!)).toBeDefined();
    }
    },
  );

  it("omits SDK env options when run options omit env so the SDK can default to process.env", async () => {
    const { captured, query } = capturingQuery("claude-sess-env");
    const client = createClient({ resolveClaudeExecutablePath: () => undefined, query });

    await collect(client.run(
      { prompt: "hi", workspaceDir: "/tmp/claude-work" },
      new AbortController().signal,
    ));

    expect(captured[0]?.options).not.toHaveProperty("env");
    expect(captured[0]?.options).not.toHaveProperty("pathToClaudeCodeExecutable");
  });

  it("intercepts Claude schedule tools into the Soulstream durable scheduler and suppresses native denial noise", async () => {
    const permissionResults: PermissionResult[] = [];
    const runnerRequest = vi.fn(schedulerReply(
      "Soulstream durable scheduler accepted ScheduleWakeup as sched-1.",
      { scheduleId: "sched-1" },
    ));
    const client = createClient({
      query: scriptedQuery(async function* (params) {
        const permission = await askPermission(
          params,
          "ScheduleWakeup",
          { delaySeconds: 60, prompt: "wake me" },
          "toolu-schedule",
        );
        if (permission) permissionResults.push(permission);
        yield sdkPermissionDenied(
          "claude-sess-schedule",
          "ScheduleWakeup",
          "toolu-schedule",
          "Soulstream durable scheduler accepted ScheduleWakeup as sched-1.",
        );
        yield sdkUser(
          "claude-sess-schedule",
          "user-schedule-result",
          [toolResult("toolu-schedule", "permission denied", { is_error: true })],
          {},
        );
        yield sdkSuccessResult("claude-sess-schedule", "done");
      }),
    });

    const events = await collect(runClient(client, { agentSessionId: "sess-1", runnerRequest }));

    expect(runnerRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "request",
        request: expect.objectContaining({
          agentSessionId: "sess-1",
          toolUseId: "toolu-schedule",
          toolName: "ScheduleWakeup",
          input: { delaySeconds: 60, prompt: "wake me" },
          now: expect.any(String),
        }),
      }),
    );
    expect(permissionResults).toEqual([
      {
        behavior: "deny",
        message: "Soulstream durable scheduler accepted ScheduleWakeup as sched-1.",
        toolUseID: "toolu-schedule",
      },
    ]);
    expect(eventTypes(events)).toEqual([
      "result",
      "context_usage",
      "complete",
    ]);
  });

  it("passes CronList schedule details through the permission-deny message so the model can choose ids", async () => {
    const permissionResults: PermissionResult[] = [];
    const runnerRequest = vi.fn(schedulerReply(
      "Soulstream durable scheduler has 1 schedule(s).\n"
        + 'id=sched-visible kind=cron status=active nextRunAt=2026-01-01T01:00:00.000Z prompt="summarize open loops"',
      {
        schedules: [{
          scheduleId: "sched-visible",
          nextRunAt: "2026-01-01T01:00:00.000Z",
        }],
      },
    ));
    const client = createClient({
      query: scriptedQuery(async function* (params) {
        const permission = await askPermission(params, "CronList", {}, "toolu-cron-list");
        if (permission) permissionResults.push(permission);
        yield sdkSuccessResult("claude-sess-cron-list", "done");
      }),
    });

    await collect(runClient(client, {
      prompt: "list schedules",
      agentSessionId: "sess-1",
      runnerRequest,
    }));

    expect(permissionResults[0]).toMatchObject({
      behavior: "deny",
      toolUseID: "toolu-cron-list",
    });
    expect((permissionResults[0] as Extract<PermissionResult, { behavior: "deny" }> | undefined)?.message).toContain("id=sched-visible");
    expect((permissionResults[0] as Extract<PermissionResult, { behavior: "deny" }> | undefined)?.message).toContain("nextRunAt=2026-01-01T01:00:00.000Z");
    expect((permissionResults[0] as Extract<PermissionResult, { behavior: "deny" }> | undefined)?.message).toContain('prompt="summarize open loops"');
  });

  it("clears intercepted schedule tool ids between runs so reused ids do not hide unrelated denials", async () => {
    let callCount = 0;
    const client = createClient({
      query: (params) => {
        callCount += 1;
        if (callCount === 1) {
          return makeQuery(
            (async function* () {
              await askPermission(
                params,
                "ScheduleWakeup",
                { delaySeconds: 60 },
                "toolu-reused",
              );
              yield sdkSuccessResult("claude-sess-schedule", "done");
            })(),
          );
        }
        return makeQuery(
          sdkMessages([
            sdkPermissionDenied(
              "claude-sess-read",
              "Read",
              "toolu-reused",
              "blocked by policy",
            ),
            sdkSuccessResult("claude-sess-read", "done"),
          ]),
        );
      },
    });

    await collect(runClient(client, {
      prompt: "schedule",
      agentSessionId: "sess-1",
      runnerRequest: schedulerReply(
        "Soulstream durable scheduler accepted ScheduleWakeup as sched-1.",
        { scheduleId: "sched-1" },
      ),
    }));

    const events = await collect(runClient(client, { prompt: "read" }));

    expect(events).toContainEqual({
      type: "error",
      fatal: false,
      errorCode: "permission_denied",
      message: "Read: blocked by policy",
    });
  });

  it("uses resolved Claude Code executable path without passing it through env", async () => {
    const { captured, query } = capturingQuery("claude-sess-path");
    const client = createClient({ resolveClaudeExecutablePath: () => "/usr/local/bin/claude", query });

    await collect(client.run(
      { prompt: "hi", workspaceDir: "/tmp/claude-work" },
      new AbortController().signal,
    ));

    expect(captured[0]?.options).not.toHaveProperty("env");
    expect(captured[0]?.options?.pathToClaudeCodeExecutable).toBe("/usr/local/bin/claude");
  });

  it.each([
    ["resolves claude.cmd from a Windows PATH using PATHEXT", {
      prefix: "claude-windows-path-",
      subdirectory: "npm",
      executable: "claude.cmd",
      extraEnv: { PATHEXT: ".EXE;.CMD;.PS1" },
      platform: "win32" as const,
    }],
    ["keeps non-Windows Claude Code PATH resolution unchanged", {
      prefix: "claude-posix-path-",
      subdirectory: "bin",
      executable: "claude",
      extraEnv: {},
      platform: "linux" as const,
    }],
  ])("%s", async (_name, { prefix, subdirectory, executable, extraEnv, platform }) => {
    await withTempDir(prefix, (dir) => {
      const binDir = join(dir, subdirectory);
      mkdirSync(binDir, { recursive: true });
      writeFileSync(join(binDir, executable), "", { mode: 0o755 });

      expect(
        resolveClaudeExecutableFromPath({ PATH: binDir, ...extraEnv }, platform),
      ).toBe(join(binDir, executable));
    });
  });

  it("context_usage keeps the main session usage when a subagent message follows", async () => {
    const events = await runSdkClientMessages([
      sdkUsageText(
        "claude-sess-1",
        "assistant-context-usage",
        "claude-opus-4-6",
        tokenUsage(400_000, 42, 8_000, 10_000),
        "done",
      ),
      sdkUsageText(
        "claude-sess-1",
        "assistant-context-usage-subagent",
        "claude-opus-4-6",
        tokenUsage(19_000, 15, 20, 100),
        "subagent",
        { parent_tool_use_id: "toolu-parent-agent" },
      ),
      sdkSuccessResult("claude-sess-1", "done", {
        usage: tokenUsage(900_000, 50_000, 20_000, 10_000),
        modelUsage: {
          "claude-opus-4-6": {
            inputTokens: 900_000,
            outputTokens: 50_000,
            cacheCreationInputTokens: 10_000,
            cacheReadInputTokens: 20_000,
            webSearchRequests: 0,
            costUSD: 1,
            contextWindow: 1_000_000,
            maxOutputTokens: 32_000,
          },
        },
      }),
    ]);

    expect(findEvent(events, "context_usage"))
      .toMatchObject(contextUsage(418_042, 1_000_000, 41.8));
  });

  it("uses result iterations for the V1 final context usage", async () => {
    const events = await runSdkClientMessages([
      sdkUsageText(
        "claude-sess-v1",
        "assistant-context-usage-v1",
        "claude-model-a",
        tokenUsage(4, 5, 245_563, 1_141),
        "done",
      ),
      sdkSuccessResult("claude-sess-v1", "done", {
        usage: usageWithIteration(tokenUsage(4, 272, 245_563, 1_141)),
        modelUsage: { "claude-model-a": { contextWindow: 1_000_000 } },
      }),
    ]);

    expect(findEvent(events, "context_usage"))
      .toMatchObject(contextUsage(246_980, 1_000_000, 24.7));
    const completeEvent = findEvent(events, "complete");
    expect(completeEvent).toMatchObject({
      type: "complete",
      model: "claude-model-a",
    });
    expect(completeEvent?.turnCostUsd).toBeUndefined();
  });

  it("uses the main SDK model and V4 result usage for the completed turn price", async () => {
    const events = await runSdkClientMessages([
      sdkAssistant("claude-sess-v4", "assistant-v4-price", {
        model: "claude-model-a",
        content: [{ type: "text", text: "done" }],
      }),
      sdkSuccessResult("claude-sess-v4", "done", {
        usage: {
          input_tokens: 48,
          service_tier: "standard",
          inference_geo: "not_available",
          output_tokens: 15_972,
          cache_creation: { ephemeral_1h_input_tokens: 104_313, ephemeral_5m_input_tokens: 0 },
          fallback_credit: null,
          server_tool_use: { web_fetch_requests: 0, web_search_requests: 0 },
          output_tokens_details: { thinking_tokens: 4_975 },
          cache_read_input_tokens: 1_971_030,
          cache_creation_input_tokens: 104_313,
        },
      }),
    ], { getModelCatalog });

    expect(findEvent(events, "complete")).toMatchObject({
      type: "complete",
      model: "claude-model-a",
      turnCostUsd: 2.468238,
    });
  });

  it.each([
    ["keeps the first foreground assistant input usage on complete", {
      sessionId: "claude-sess-first-call",
      messages: [
        sdkUsageText(
          "claude-sess-first-call",
          "assistant-first-call-a",
          "claude-model-a",
          tokenUsage(4, 5, 245_563, 1_141),
          "checking",
        ),
        sdkUsageText(
          "claude-sess-first-call",
          "assistant-first-call-b",
          "claude-model-a",
          tokenUsage(9, 12, 24, 3),
          "done",
        ),
      ],
    }],
    ["takes first-call usage from the first foreground message after a subagent", {
      sessionId: "claude-sess-first-call-subagent",
      messages: [
        sdkUsageText(
          "claude-sess-first-call-subagent",
          "assistant-first-call-subagent",
          "claude-model-a",
          tokenUsage(90, 5, 700, 10),
          "subagent",
          { parent_tool_use_id: "toolu-parent-agent" },
        ),
        sdkUsageText(
          "claude-sess-first-call-subagent",
          "assistant-first-call-foreground",
          "claude-model-a",
          tokenUsage(4, 5, 245_563, 1_141),
          "foreground",
        ),
      ],
    }],
  ])("%s", async (_name, { sessionId, messages }) => {
    const events = await runSdkClientMessages([
      ...messages,
      sdkSuccessResult(sessionId, "done"),
    ]);

    expect(findEvent(events, "complete")).toMatchObject({
      type: "complete",
      firstCall: { inputTokens: 246_708, cachedInputTokens: 245_563 },
    });
  });

  it("resets first-call usage for the next completed turn", async () => {
    const mapper = createMapper();
    const firstAssistant = sdkAssistant(
      "claude-sess-first-call-turns",
      "assistant-turn-one-first-call",
      { usage: { input_tokens: 4, cache_read_input_tokens: 100 } },
    );
    const secondAssistant = sdkAssistant(
      "claude-sess-first-call-turns",
      "assistant-turn-two-first-call",
      {
        usage: {
          input_tokens: 10,
          cache_read_input_tokens: 20,
          cache_creation_input_tokens: 30,
        },
      },
    );
    mapper.mapSdkMessage(firstAssistant);
    const firstComplete = mapper.mapSdkMessage(
      sdkSuccessResult("claude-sess-first-call-turns", "first"),
    ).find((event) => event.type === "complete");
    mapper.mapSdkMessage(secondAssistant);
    const secondComplete = mapper.mapSdkMessage(
      sdkSuccessResult("claude-sess-first-call-turns", "second"),
    ).find((event) => event.type === "complete");

    expect(firstComplete).toMatchObject({
      firstCall: { inputTokens: 104, cachedInputTokens: 100 },
    });
    expect(secondComplete).toMatchObject({
      firstCall: { inputTokens: 60, cachedInputTokens: 20 },
    });
  });

  it.each([
    ["uses result iterations for the V2 final context usage", {
      sessionId: "claude-sess-v2",
      uuid: "assistant-context-usage-v2",
      resultUsage: usageWithIteration(tokenUsage(2, 12, 366_455, 57)),
      usedTokens: 366_526,
    }],
    ["falls back to the foreground stream usage when result iterations are empty", {
      sessionId: "claude-sess-empty-iterations",
      uuid: "assistant-context-usage-empty-iterations",
      resultUsage: { iterations: [] },
      usedTokens: 366_522,
    }],
  ])("%s", async (_name, { sessionId, uuid, resultUsage, usedTokens }) => {
    const events = await runSdkClientMessages([
      sdkUsageText(sessionId, uuid, "claude-sonnet-5-5", tokenUsage(2, 8, 366_455, 57), "done"),
      sdkSuccessResult(sessionId, "done", {
        usage: resultUsage,
        modelUsage: { "claude-sonnet-5-5": { contextWindow: 1_000_000 } },
      }),
    ]);

    expect(findEvent(events, "context_usage"))
      .toMatchObject(contextUsage(usedTokens, 1_000_000, 36.7));
  });

  it("omits context usage when result totals are the only usage source", async () => {
    const events = await runSdkClientMessages([
      sdkSuccessResult("claude-sess-no-iteration", "done", {
        usage: { input_tokens: 100, output_tokens: 20 },
        modelUsage: { "claude-test-model": { contextWindow: 200_000 } },
      }),
    ]);

    expect(eventTypes(events)).toEqual(["result", "complete"]);
    expect(events[1]).not.toHaveProperty("model");
    expect(events[1]).not.toHaveProperty("turnCostUsd");
    expect(events[1]).not.toHaveProperty("firstCall");
  });

  it("recovers zero-token iteration usage and first call from the turn transcript", () => {
    const transcriptPath = writeTurnTranscript([
      { uuid: "older-turn", usage: { input_tokens: 900, output_tokens: 900, cache_read_input_tokens: 9_000 } },
    ]);
    const mapper = createTranscriptMapper(transcriptPath);

    const events = mapper.mapSdkMessage(sdkSuccessResult("claude-sess-transcript", "done", {
      usage: { iterations: [] },
      modelUsage: { "claude-sonnet-5-5": { contextWindow: 1_000_000 } },
    }));

    expect(findEvent(events, "context_usage"))
      .toMatchObject(contextUsage(5_114, 1_000_000, 0.5));
    expect(findEvent(events, "complete")).toMatchObject({
      firstCall: { inputTokens: 412, cachedInputTokens: 400 },
    });
  });

  it("prices a DeepSeek-compatible turn recovered from transcript usage", () => {
    const mapper = createTranscriptMapper(
      writeTurnTranscript(),
      getModelCatalog,
      "deepseek-model-e",
    );

    const events = mapper.mapSdkMessage(sdkSuccessResult("claude-sess-deepseek", "done", {
      usage: {
        input_tokens: 15,
        cache_read_input_tokens: 150,
        output_tokens: 53,
        iterations: [],
      },
      modelUsage: { "deepseek-model-e": { contextWindow: 200_000 } },
    }));

    expect(findEvent(events, "complete")).toMatchObject({
      model: "deepseek-model-e",
      turnCostUsd: 0.000151,
      firstCall: { inputTokens: 412, cachedInputTokens: 400 },
    });
    expect(findEvent(events, "result")).toMatchObject({
      turnCostUsd: 0.000151,
    });
  });

  it("treats a zero-token result iteration as missing and recovers from the transcript", () => {
    const mapper = createTranscriptMapper(writeTurnTranscript());

    const events = mapper.mapSdkMessage(sdkSuccessResult("claude-sess-zero-result", "done", {
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        iterations: [{ type: "message", input_tokens: 0, output_tokens: 0 }],
      },
      modelUsage: { "claude-sonnet-5-5": { contextWindow: 1_000_000 } },
    }));

    expect(findEvent(events, "context_usage"))
      .toMatchObject(contextUsage(5_114, 1_000_000, 0.5));
    expect(findEvent(events, "complete")).toMatchObject({
      firstCall: { inputTokens: 412, cachedInputTokens: 400 },
    });
  });

  it("uses the catalogue context window when modelUsage carries no contextWindow", () => {
    const transcriptPath = writeTurnTranscript();
    const mapDeepSeekTurn = (overrides: Record<string, unknown>) => {
      const mapper = createTranscriptMapper(transcriptPath, getModelCatalog, "deepseek-model-e");
      return mapper.mapSdkMessage(sdkSuccessResult(
        "claude-sess-deepseek-window",
        "done",
        { usage: { iterations: [] }, ...overrides },
      ));
    };

    for (const overrides of [
      { modelUsage: { "deepseek-model-e": { inputTokens: 1_200, outputTokens: 80 } } },
      { modelUsage: undefined },
    ]) {
      expect(findEvent(mapDeepSeekTurn(overrides), "context_usage"))
        .toMatchObject(contextUsage(5_114, 262_144, 2));
    }
  });

  it.each([
    ["prefers an SDK-declared context window over the catalogue value", {
      assistantModel: "deepseek-model-e",
      sessionId: "claude-sess-sdk-window",
      modelUsage: { "deepseek-model-e": { contextWindow: 200_000 } },
      maxTokens: 200_000,
      percent: 0.6,
    }],
    ["maps the DeepSeek 1017 alias reported only in modelUsage to the catalogue window", {
      assistantModel: undefined,
      sessionId: "claude-sess-alias-window",
      modelUsage: { "deepseek-alias-e": { inputTokens: 1_000, outputTokens: 100 } },
      maxTokens: 262_144,
      percent: 0.4,
    }],
    ["fills the KiMi 3.1 Pro window from the catalogue when the SDK omits it", {
      assistantModel: "deepseek-alias-f",
      sessionId: "claude-sess-k31-window",
      modelUsage: { "deepseek-alias-f": { inputTokens: 1_000, outputTokens: 100 } },
      maxTokens: 262_144,
      percent: 0.4,
    }],
  ])("%s", (_name, { assistantModel, sessionId, modelUsage, maxTokens, percent }) => {
    const mapper = createMapper(getModelCatalog);
    if (assistantModel) mapZeroTokenAssistant(mapper, "turn-first", assistantModel);

    const events = mapSingleIterationResult(mapper, sessionId, modelUsage);

    expect(findEvent(events, "context_usage"))
      .toMatchObject(contextUsage(1_100, maxTokens, percent));
  });

  it.each([
    "deepseek-alias-e",
    "deepseek-model-e",
    "deepseek-alias-g",
    "deepseek-sample-unlisted",
    "deepseek-alias-h",
    "deepseek-alias-f",
    "deepseek-alias-f",
  ])("keeps the catalogue 262144 window for the previously recognised %s", (reportedModel) => {
    const mapper = createMapper(getModelCatalog);
    mapZeroTokenAssistant(mapper, `turn-${reportedModel}`, reportedModel);

    const events = mapSingleIterationResult(mapper, `sess-${reportedModel}`, {
      [reportedModel]: { inputTokens: 1_000, outputTokens: 100 },
    });

    expect(findEvent(events, "context_usage")).toMatchObject({
      type: "context_usage",
      usedTokens: 1_100,
      maxTokens: 262_144,
    });
  });

  it("leaves the context window empty when matching presets disagree", () => {
    const conflictingCatalog = {
      ...MODEL_CATALOG,
      presets: [
        ...MODEL_CATALOG.presets,
        {
          id: "window-probe-100k",
          label: "Window probe 100k",
          backend: "claude" as const,
          model: "window-probe",
          context_window: 100_000,
        },
        {
          id: "window-probe-200k",
          label: "Window probe 200k",
          backend: "claude" as const,
          model: "window-probe",
          context_window: 200_000,
        },
      ],
    };
    const mapper = createMapper(() => conflictingCatalog);
    mapZeroTokenAssistant(mapper, "turn-window-probe", "window-probe");

    const events = mapSingleIterationResult(mapper, "claude-sess-window-conflict", {
      "window-probe": { inputTokens: 1_000, outputTokens: 100 },
    });

    expect(findEvent(events, "context_usage")).toBeUndefined();
  });

  it("initial image attachments are embedded as Claude image content blocks", async () => {
    await withTempDir("claude-image-", async (dir) => {
      const imagePath = join(dir, "sample.png");
      const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      writeFileSync(imagePath, bytes);
      const { captured, query } = capturingQuery("claude-sess-img");
      const client = createClient({ query });

      await collect(runClient(client, { prompt: "이미지 설명해줘", imageAttachmentPaths: [imagePath] }));

      const prompt = captured[0]?.prompt as AsyncIterable<SDKUserMessage>;
      const first = await prompt[Symbol.asyncIterator]().next();
      expect(first.value.message.content).toEqual([
        { type: "text", text: "이미지 설명해줘" },
        {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: bytes.toString("base64"),
          },
        },
      ]);
    });
  });

  it("forwards allowedTools / disallowedTools / maxTurns to SDK options (Python agents.yaml parity)", async () => {
    const { captured, query } = capturingQuery("claude-sess-opts");
    const client = createClient({ query, postResultDrainMs: 10 });

    await collect(runClient(client, {
      allowedTools: ["Read", "Bash"],
      disallowedTools: ["WebFetch"],
      maxTurns: 25,
    }));

    expect(captured[0]?.options).toMatchObject({
      allowedTools: ["Read", "Bash"],
      disallowedTools: ["WebFetch", "Monitor"],
      maxTurns: 25,
    });
  });

  it("keeps bypassPermissions as the default and forwards opt-in permission mode", async () => {
    const { captured, query } = capturingQuery("claude-sess-perm");
    const client = createClient({ query, postResultDrainMs: 10 });

    await collect(runClient(client));
    await collect(runClient(client, { claudePermissionMode: "default" }));

    expect(captured[0]?.options).toMatchObject({
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
    });
    expect(captured[1]?.options).toMatchObject({ permissionMode: "default" });
    expect(captured[1]?.options).not.toHaveProperty("allowDangerouslySkipPermissions");
  });

  it("captures PushNotification and RemoteTrigger tools as Soulstream runtime events without invoking external push infra", async () => {
    const permissionResults: PermissionResult[] = [];
    const events = await runSdkClientScript(async function* (params) {
      const push = await askPermission(
        params,
        "PushNotification",
        { title: "Heads up", message: "review is waiting", priority: "high" },
        "toolu-push",
      );
      if (push) permissionResults.push(push);
      const remote = await askPermission(
        params,
        "RemoteTrigger",
        { trigger: "intervention", prompt: "continue now" },
        "toolu-remote",
      );
      if (remote) permissionResults.push(remote);
      yield sdkPermissionDenied(
        "claude-sess-remote-tools",
        "PushNotification",
        "toolu-push",
        "Soulstream in-app notification captured. External APNs/Expo push is not configured for this runtime.",
      );
      yield sdkPermissionDenied(
        "claude-sess-remote-tools",
        "RemoteTrigger",
        "toolu-remote",
        "Soulstream intervention/capability routing is already the remote trigger path for this session.",
      );
      yield sdkUser(
        "claude-sess-remote-tools",
        "user-runtime-tool-result",
        [
          toolResult("toolu-push", "permission denied", { is_error: true }),
          toolResult("toolu-remote", "permission denied", { is_error: true }),
        ],
        {},
      );
      yield sdkSuccessResult("claude-sess-remote-tools", "done");
    }, { postResultDrainMs: 10 });

    expect(permissionResults).toEqual([
      expect.objectContaining({
        behavior: "deny",
        toolUseID: "toolu-push",
        message: expect.stringContaining("Soulstream in-app notification"),
      }),
      expect.objectContaining({
        behavior: "deny",
        toolUseID: "toolu-remote",
        message: expect.stringContaining("Soulstream intervention"),
      }),
    ]);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "claude_runtime_notification",
          notificationId: "toolu-push",
          source: "tool_use",
          toolUseId: "toolu-push",
          title: "Heads up",
          message: "review is waiting",
          priority: "high",
        }),
        expect.objectContaining({
          type: "claude_runtime_remote_trigger",
          triggerId: "toolu-remote",
          source: "tool_use",
          toolUseId: "toolu-remote",
          triggerType: "intervention",
          prompt: "continue now",
          payload: { trigger: "intervention", prompt: "continue now" },
        }),
      ]),
    );
    expect(events).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "error", errorCode: "permission_denied" }),
      ]),
    );
    expect(events).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "tool_result", toolUseId: "toolu-push" }),
      ]),
    );
    expect(events).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "tool_result", toolUseId: "toolu-remote" }),
      ]),
    );
  });

  it("maps SDK notification, remote-origin user message, and mirror_error into runtime events", async () => {
    const events = await runSdkClientMessages([
      sdkSystem("claude-sess-p2", "notification", {
        text: "permission prompt waiting",
        key: "permission",
        priority: "high",
        uuid: "notif-1",
      }),
      sdkUser("claude-sess-p2", "remote-user-1", "continue from phone", {
        origin: {
          kind: "peer",
          from: "ios-device",
          name: "iPhone",
        },
        priority: "now",
      }),
      sdkSystem("claude-sess-p2", "mirror_error", {
        error: "db unavailable",
        key: {
          projectKey: "project-a",
          sessionId: "claude-sess-p2",
          subpath: "subagents/agent-a",
        },
        uuid: "mirror-1",
      }),
      sdkSuccessResult("claude-sess-p2", "done"),
    ], { postResultDrainMs: 10 });

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "claude_runtime_notification",
          notificationId: "notif-1",
          source: "system",
          message: "permission prompt waiting",
          key: "permission",
          priority: "high",
          sessionId: "claude-sess-p2",
        }),
        expect.objectContaining({
          type: "claude_runtime_remote_trigger",
          triggerId: "remote-user-1",
          source: "message_origin",
          originKind: "peer",
          originFrom: "ios-device",
          originName: "iPhone",
          priority: "now",
          prompt: "continue from phone",
          sessionId: "claude-sess-p2",
        }),
        expect.objectContaining({
          type: "claude_runtime_transcript_mirror_error",
          mirrorId: "mirror-1",
          sessionId: "claude-sess-p2",
          projectKey: "project-a",
          transcriptSessionId: "claude-sess-p2",
          subpath: "subagents/agent-a",
          error: "db unavailable",
        }),
      ]),
    );
  });

  it("preserves generic SDK hooks and updates worktree mode from worktree hooks", async () => {
    const events = await runSdkClientScript(async function* (params) {
      await invokeHook(
        params,
        "PostToolUse",
        {
          session_id: "claude-sess-hooks",
          tool_name: "Read",
          tool_use_id: "toolu-read",
          tool_input: { file_path: "a.ts" },
          tool_response: "large file contents",
          tool_calls: [
            {
              tool_name: "Read",
              tool_response: "nested large file contents",
            },
          ],
        },
        "toolu-read",
      );
      await invokeHook(params, "PermissionRequest", {
        tool_name: "Bash",
        tool_input: { command: "date" },
      });
      await invokeHook(
        params,
        "PermissionDenied",
        {
          tool_name: "Bash",
          tool_use_id: "toolu-denied",
          tool_input: { command: "rm -rf /tmp/x" },
          reason: "policy",
        },
        "toolu-denied",
      );
      await invokeHook(params, "WorktreeCreate", {
        session_id: "claude-sess-hooks",
        name: "feature-x",
      });
      await invokeHook(params, "WorktreeRemove", {
        session_id: "claude-sess-hooks",
        worktree_path: "/tmp/worktrees/feature-x",
      });
      yield sdkSuccessResult("claude-sess-hooks", "done");
    }, { postResultDrainMs: 10 });

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "claude_runtime_hook_event",
          hookEventName: "PostToolUse",
          sessionId: "claude-sess-hooks",
          toolName: "Read",
          toolUseId: "toolu-read",
        }),
        expect.objectContaining({
          type: "claude_runtime_hook_event",
          hookEventName: "PermissionRequest",
          toolName: "Bash",
        }),
        modeState("worktree", true, "hook", { worktreeName: "feature-x" }),
        modeState("worktree", false, "hook", { worktreePath: "/tmp/worktrees/feature-x" }),
      ]),
    );
    const postToolUseEvent = events.find(
      (event) =>
        event.type === "claude_runtime_hook_event" &&
        event.hookEventName === "PostToolUse",
    );
    expect(postToolUseEvent).toMatchObject({
      hookInput: {
        tool_input: { file_path: "a.ts" },
        tool_response: "[stripped: persisted in tool_result]",
        tool_calls: [
          {
            tool_name: "Read",
            tool_response: "[stripped: persisted in tool_result]",
          },
        ],
      },
    });
  });

  it("updates plan and worktree mode from assistant tool_use events", async () => {
    const events = await runSdkClientMessages([
      sdkAssistant("claude-sess-mode", "assistant-mode", {
        content: [
          toolUse("toolu-plan-enter", "EnterPlanMode", {}),
          toolUse("toolu-wt-enter", "EnterWorktree", { name: "feature-x" }),
          toolUse("toolu-wt-exit", "ExitWorktree", { action: "keep" }),
          toolUse("toolu-plan-exit", "ExitPlanMode", {}),
        ],
      }),
      sdkSuccessResult("claude-sess-mode", "done"),
    ], { postResultDrainMs: 10 });

    expect(events).toEqual(
      expect.arrayContaining([
        modeState("plan", true, "tool_use", { toolUseId: "toolu-plan-enter" }),
        modeState("worktree", true, "tool_use", {
          toolUseId: "toolu-wt-enter",
          worktreeName: "feature-x",
        }),
        modeState("worktree", false, "tool_use", {
          toolUseId: "toolu-wt-exit",
          worktreeAction: "keep",
        }),
        modeState("plan", false, "tool_use", { toolUseId: "toolu-plan-exit" }),
      ]),
    );
  });

  it("loads workspace mcp_config.json unless useMcp is false", async () => {
    await withTempDir("claude-mcp-", async (workspaceDir) => {
      writeMcpServers(workspaceDir, "mcp_config.json", {
        soulstream: { type: "sse", url: "http://localhost:3105/cogito-mcp/sse" },
      });
      const { captured, query } = capturingQuery("claude-sess-mcp");
      const client = createClient({ query, postResultDrainMs: 10 });

      await collect(runClient(client, { workspaceDir }));
      await collect(runClient(client, { workspaceDir, useMcp: false }));

      expect(captured[0]?.options?.mcpServers).toEqual({
        soulstream: { type: "sse", url: "http://localhost:3105/cogito-mcp/sse" },
      });
      expect(captured[0]?.options).not.toHaveProperty("strictMcpConfig");
      expect(captured[1]?.options).not.toHaveProperty("mcpServers");
      expect(captured[1]?.options).not.toHaveProperty("strictMcpConfig");
    });
  });

  it("uses only resolved profile MCP servers in strict mode", async () => {
    await withTempDir("claude-mcp-profile-", async (workspaceDir) => {
      writeMcpServers(workspaceDir, ".mcp.json", {
        projectOnly: {
          type: "http",
          url: "https://project.example.invalid/mcp",
        },
      });
      const { captured, query } = capturingQuery("claude-sess-mcp");
      const client = createClient({ query, postResultDrainMs: 10 });

      await collect(runClient(client, {
        workspaceDir,
        agentSessionId: "parent-sess-profile",
        internalMcpUrl: "http://127.0.0.1:3106/mcp/internal",
        resolvedMcpServers: [
          {
            type: "streamable_http",
            name: "soulstream",
            url: "http://127.0.0.1:3105/mcp",
            headers: { authorization: "Bearer secret" },
          },
          {
            type: "sse",
            name: "outline",
            url: "http://127.0.0.1:3103/sse",
          },
        ],
      }));
      await collect(runClient(client, { workspaceDir, useMcp: false, resolvedMcpServers: [] }));

      expect(captured[0]?.options?.strictMcpConfig).toBe(true);
      expect(captured[0]?.options?.mcpServers).toEqual({
        soulstream: {
          type: "http",
          url: "http://127.0.0.1:3106/mcp/internal",
          headers: {
            authorization: "Bearer secret",
            "x-soulstream-agent-session-id": "parent-sess-profile",
          },
        },
        outline: {
          type: "sse",
          url: "http://127.0.0.1:3103/sse",
        },
      });
      expect(captured[0]?.options?.mcpServers).not.toHaveProperty("projectOnly");
      expect(captured[1]?.options).toMatchObject({
        mcpServers: {},
        strictMcpConfig: true,
      });
    });
  });

  it("loads workspace .mcp.json and adds current agent session id header to soulstream MCP servers only", async () => {
    await withTempDir("claude-mcp-json-session-", async (workspaceDir) => {
      writeMcpServers(workspaceDir, ".mcp.json", {
        soulstream: {
          type: "http",
          url: "http://127.0.0.1:3105/mcp",
        },
        atom: {
          type: "http",
          url: "http://localhost:4200/mcp",
        },
        trello: {
          type: "sse",
          url: "http://localhost:8001/sse",
        },
      });

      const mcpServers = await resolveWorkspaceMcpServers(workspaceDir);

      expect(mcpServers.soulstream?.url).toBe(
        "http://127.0.0.1:3106/mcp/internal",
      );
      expect(mcpServers.soulstream?.headers).toEqual({
        "x-soulstream-agent-session-id": "parent-sess-1",
      });
      expect(mcpServers.atom?.headers).toBeUndefined();
      expect(mcpServers.trello?.headers).toBeUndefined();
    });
  });

  it("adds current agent session id header to legacy soulstream HTTP MCP servers", async () => {
    await withTempDir("claude-mcp-session-", async (workspaceDir) => {
      writeMcpServers(workspaceDir, "mcp_config.json", {
        soulstream: {
          type: "sse",
          url: "http://localhost:3105/cogito-mcp/sse",
          headers: {
            authorization: "Bearer secret",
            "x-soulstream-agent-session-id": "stale-session",
          },
        },
        "soulstream-cogito": {
          type: "streamable_http",
          url: "http://localhost:3105/mcp",
          headers: {
            "x-other": "kept",
          },
        },
        localStdio: {
          type: "stdio",
          command: "node",
          args: ["server.js"],
        },
        externalHttp: {
          type: "http",
          url: "https://example.invalid/mcp",
        },
      });

      const mcpServers = await resolveWorkspaceMcpServers(workspaceDir);

      expect(mcpServers.soulstream?.url).toBe(
        "http://localhost:3105/cogito-mcp/sse",
      );
      expect(mcpServers.soulstream?.headers).toEqual({
        authorization: "Bearer secret",
        "x-soulstream-agent-session-id": "parent-sess-1",
      });
      expect(mcpServers["soulstream-cogito"]?.headers).toEqual({
        "x-other": "kept",
        "x-soulstream-agent-session-id": "parent-sess-1",
      });
      expect(mcpServers["soulstream-cogito"]?.url).toBe(
        "http://127.0.0.1:3106/mcp/internal",
      );
      expect(mcpServers.localStdio?.headers).toBeUndefined();
      expect(mcpServers.externalHttp?.headers).toBeUndefined();
    });
  });

  it("replaces workspace soulstream HTTP authorization with the session token", async () => {
    const sessionToken = "ssf1.session-token.signature";
    await withTempDir("claude-mcp-json-ssf1-", async (workspaceDir) => {
      writeMcpServers(workspaceDir, ".mcp.json", {
        soulstream: {
          type: "http",
          url: "http://localhost:3105/mcp",
          headers: {
            authorization: "Bearer host-service-token",
            "X-Keep": "kept",
            "x-soulstream-agent-session-id": "stale-session",
          },
        },
        " soulstream-cogito ": {
          type: "streamable_http",
          url: "http://localhost:3105/cogito",
          headers: { Authorization: "Bearer host-service-token" },
        },
        atom: {
          type: "http",
          url: "http://localhost:4200/mcp",
          headers: { authorization: "Bearer atom-secret" },
        },
      });

      const mcpServers = await resolveWorkspaceMcpServers(workspaceDir, { AUTH_BEARER_TOKEN: sessionToken });

      expect(mcpServers.soulstream?.url).toBe(
        "http://127.0.0.1:3106/mcp/internal",
      );
      expect(mcpServers.soulstream?.headers).toEqual({
        "X-Keep": "kept",
        Authorization: `Bearer ${sessionToken}`,
        "x-soulstream-agent-session-id": "parent-sess-1",
      });
      expect(mcpServers[" soulstream-cogito "]?.url).toBe(
        "http://127.0.0.1:3106/mcp/internal",
      );
      expect(mcpServers[" soulstream-cogito "]?.headers).toEqual({
        Authorization: `Bearer ${sessionToken}`,
        "x-soulstream-agent-session-id": "parent-sess-1",
      });
      expect(mcpServers.atom).toEqual({
        type: "http",
        url: "http://localhost:4200/mcp",
        headers: { authorization: "Bearer atom-secret" },
      });
      expect(JSON.stringify(mcpServers)).not.toContain("host-service-token");
      expect(mcpServers.soulstream?.headers).not.toHaveProperty("authorization");
    });
  });

  it("drops workspace soulstream HTTP authorization when the session has no token", async () => {
    await withTempDir("claude-mcp-json-no-token-", async (workspaceDir) => {
      writeMcpServers(workspaceDir, ".mcp.json", {
        soulstream: {
          type: "http",
          url: "http://localhost:3105/mcp",
          headers: {
            authorization: "Bearer host-service-token",
            "X-Keep": "kept",
          },
        },
      });

      const mcpServers = await resolveWorkspaceMcpServers(workspaceDir);

      expect(mcpServers.soulstream?.headers).toEqual({
        "X-Keep": "kept",
        "x-soulstream-agent-session-id": "parent-sess-1",
      });
      expect(JSON.stringify(mcpServers)).not.toContain("host-service-token");
    });
  });

  it("maps SDK task_progress and hook_progress system messages to progress events", async () => {
    const events = await runSdkClientMessages([
      sdkTopLevelBash("toolu-progress", "claude-sess-progress"),
      sdkSystem("claude-sess-progress", "task_progress", {
        task_id: "task-1",
        tool_use_id: "toolu-progress",
        description: "Analyzing files",
        usage: { total_tokens: 10, tool_uses: 1, duration_ms: 1000 },
      }),
      sdkSystem("claude-sess-progress", "hook_progress", {
        hook_id: "hook-1",
        hook_name: "Stop",
        hook_event: "Stop",
        stdout: "hook stdout",
        stderr: "",
        output: "hook output",
        uuid: "hook-progress-1",
      }),
    ]);

    expect(events).toEqual([
      expect.objectContaining({ type: "tool_start", toolUseId: "toolu-progress" }),
      { type: "progress", text: "Analyzing files" },
      {
        type: "claude_runtime_task_progress",
        taskId: "task-1",
        toolUseId: "toolu-progress",
        sessionId: "claude-sess-progress",
        description: "Analyzing files",
        usage: { total_tokens: 10, tool_uses: 1, duration_ms: 1000 },
      },
      { type: "progress", text: "hook output" },
      {
        type: "error",
        fatal: true,
        errorCode: "claude_runtime_ended_before_idle",
        message: "Claude SDK stream ended while runtime work was still pending.",
      },
    ]);
  });

  it("maps SDK api_retry system messages to a progress event", async () => {
    const events = await runSdkClientMessages([
      sdkSystemInit("claude-sess-retry"),
      sdkSystem("claude-sess-retry", "api_retry", {
        attempt: 1,
        max_retries: 3,
        retry_delay_ms: 30_000,
        error_status: 429,
        error: "rate_limit",
        uuid: "api-retry-1",
      }),
      sdkSuccessResult("claude-sess-retry", "done"),
    ]);

    expect(events[0]).toEqual({ type: "session", sessionId: "claude-sess-retry" });
    expect(events[1]).toEqual({
      type: "progress",
      text: "API 요청 재시도 중 (1/3, HTTP 429, 30초 후)",
    });
    expect(events.at(-1)).toMatchObject({ type: "complete", result: "done" });
  });

  it("omits SDK model and executable options when caller does not provide them", async () => {
    const { captured, query } = capturingQuery("claude-sess-2");
    const client = createClient({ resolveClaudeExecutablePath: () => undefined, query });

    await collect(runClient(client));

    expect(captured[0]?.options).not.toHaveProperty("model");
    expect(captured[0]?.options).not.toHaveProperty("pathToClaudeCodeExecutable");
  });

  it("emits complete as soon as SDK result arrives and closes the streaming query", async () => {
    const { ref, query } = trackedQuery(async function* () {
      yield sdkSuccessResult("claude-sess-done", "done");
      await new Promise<never>(() => {});
    });
    const client = createClient({ query, postResultDrainMs: 10 });

    const events = await collect(runClient(client));

    expect(eventTypes(events)).toEqual(["result", "context_usage", "complete"]);
    expect(ref.current?.close).toHaveBeenCalledTimes(1);
  });

  it("bridges AskUserQuestion canUseTool to input_request and returns updatedInput after delivery", async () => {
    const permissionResults: PermissionResult[] = [];
    const client = createClient({
      query: scriptedQuery(async function* (params) {
        const permission = await askPermission(
          params,
          "AskUserQuestion",
          {
            questions: [
              {
                question: "진행할까요?",
                header: "확인",
                options: [{ label: "진행", description: "continue" }],
              },
            ],
          },
          "toolu_ask",
        );
        if (permission) permissionResults.push(permission);
        yield sdkSuccessResult("claude-sess-3", "answered");
      }),
      inputRequestTimeoutMs: 1_000,
    });

    const iter = runClient(client)[Symbol.asyncIterator]();

    const first = await iter.next();
    expect(first.value).toMatchObject({
      type: "input_request",
      toolUseId: "toolu_ask",
      questions: [{ question: "진행할까요?" }],
    });
    expect(
      client.sendControlFrame(inputResponseControlFrame(
        (first.value as Extract<ClaudeClientEvent, { type: "input_request" }>).requestId,
        { "진행할까요?": "진행" },
      )),
    ).toBe(true);

    const remaining = await collectIterator(iter);
    expect(eventTypes(remaining)).toEqual(["result", "context_usage", "complete"]);
    expect(permissionResults).toEqual([
      {
        behavior: "allow",
        updatedInput: expect.objectContaining({
          answers: { "진행할까요?": "진행" },
        }),
        toolUseID: "toolu_ask",
      },
    ]);
  });

  it("installs a non-mutating Agent PreToolUse hook that records run_in_background intent", async () => {
    const captured: ClaudeSdkQueryParams[] = [];
    let hookResult: unknown;
    const client = createClient({
      query: (params) => {
        captured.push(params);
        return makeQuery(
          (async function* () {
            hookResult = await invokeHook(
              params,
              "PreToolUse",
              {
                tool_name: "Agent",
                tool_use_id: "toolu-agent-pretool",
                tool_input: {
                  prompt: "review",
                  run_in_background: true,
                },
                session_id: "claude-sess-hooks",
                transcript_path: "/tmp/transcript.jsonl",
                cwd: "/tmp/claude-work",
              },
              "pretool-agent-bg",
            );
            yield sdkSuccessResult("claude-sess-hooks", "done");
          })(),
        );
      },
    });

    await collect(runClient(client));

    expect(captured[0]?.options?.hooks?.PreToolUse).toMatchObject([
      { matcher: "Agent", hooks: [expect.any(Function)] },
      { matcher: "Bash", hooks: [expect.any(Function)] },
    ]);
    expect(hookResult).toEqual({});
  });

  it("marks background Agent tasks without emitting foreground subagent events", async () => {
    const events = await runSdkClientMessages([
      sdkBackgroundAgentCall("claude-sess-agent-bg", "assistant-agent-bg", "toolu-agent-bg"),
      sdkAgentTaskStarted("claude-sess-agent-bg", "agent-task-1", "toolu-agent-bg"),
      sdkAgentTaskCompleted("claude-sess-agent-bg", "agent-task-1", "toolu-agent-bg"),
      sdkSuccessResult("claude-sess-agent-bg", "done"),
    ]);

    expect(eventTypes(events)).not.toContain("subagent_start");
    expect(eventTypes(events)).not.toContain("subagent_stop");
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_start",
          toolName: "Agent",
          toolInput: expect.objectContaining({ run_in_background: true }),
          toolUseId: "toolu-agent-bg",
        }),
        expect.objectContaining({
          type: "claude_runtime_task_started",
          taskId: "agent-task-1",
          toolUseId: "toolu-agent-bg",
          taskType: "agent",
        }),
        expect.objectContaining({
          type: "claude_runtime_task_updated",
          taskId: "agent-task-1",
          patch: expect.objectContaining({
            status: "running",
            is_backgrounded: true,
            task_type: "agent",
            tool_use_id: "toolu-agent-bg",
          }),
        }),
      ]),
    );
  });

  it("emits Claude SDK TaskCreated and TaskCompleted hook lifecycle events", async () => {
    const events = await runSdkClientScript(async function* (params) {
      await invokeHook(
        params,
        "TaskCreated",
        {
          task_id: "sdk-task-1",
          task_subject: "Investigate queue",
          task_description: "Check pending queue",
          teammate_name: "analyst",
          team_name: "runtime",
          session_id: "claude-sess-task-hook",
        },
        "task-hook-created",
      );
      await invokeHook(
        params,
        "TaskCompleted",
        {
          task_id: "sdk-task-1",
          task_subject: "Investigate queue",
          task_description: "Check pending queue",
          teammate_name: "analyst",
          team_name: "runtime",
          session_id: "claude-sess-task-hook",
        },
        "task-hook-completed",
      );
      yield sdkSuccessResult("claude-sess-task-hook", "done");
    });

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "claude_runtime_task_created",
          taskId: "sdk-task-1",
          subject: "Investigate queue",
          description: "Check pending queue",
          teammateName: "analyst",
          teamName: "runtime",
        }),
        expect.objectContaining({
          type: "claude_runtime_task_completed",
          taskId: "sdk-task-1",
          subject: "Investigate queue",
          description: "Check pending queue",
          teammateName: "analyst",
          teamName: "runtime",
        }),
      ]),
    );
  });

  it("keeps post-result drain open until delayed SDK TaskCompleted hook settles TaskCreated", async () => {
    const resultDraining = deferred<void>();
    const allowTaskComplete = deferred<void>();
    const { ref, query } = trackedQuery(async function* (params) {
      await invokeHook(
        params,
        "TaskCreated",
        {
          task_id: "sdk-task-delayed",
          task_subject: "Delayed task",
          session_id: "claude-sess-task-delayed",
        },
        "task-hook-created",
      );
      yield sdkSuccessResult("claude-sess-task-delayed", "done");
      resultDraining.resolve();
      await allowTaskComplete.promise;
      await invokeHook(
        params,
        "TaskCompleted",
        {
          task_id: "sdk-task-delayed",
          task_subject: "Delayed task",
          session_id: "claude-sess-task-delayed",
        },
        "task-hook-completed",
      );
    });
    const client = createClient({
      query,
      postResultDrainMs: 5,
      runtimeDrainMaxMs: 250,
    });

    const eventsPromise = collect(runClient(client));

    await resultDraining.promise;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ref.current?.close).not.toHaveBeenCalled();

    allowTaskComplete.resolve();
    const events = await eventsPromise;
    expect(eventTypes(events)).toEqual([
      "claude_runtime_task_created",
      "claude_runtime_task_completed",
      "result",
      "context_usage",
      "complete",
    ]);
    expect(ref.current?.close).toHaveBeenCalledTimes(1);
  });

  it("suppresses SDK SubagentStart and SubagentStop hooks for run_in_background Agent tasks", async () => {
    const events = await runSdkClientScript(async function* (params) {
      yield sdkBackgroundAgentCall(
        "claude-sess-agent-hook-bg",
        "assistant-agent-hook-bg",
        "toolu-agent-hook-bg",
      );
      yield sdkAgentTaskStarted(
        "claude-sess-agent-hook-bg",
        "agent-task-hook-bg",
        "toolu-agent-hook-bg",
      );
      await invokeHook(
        params,
        "SubagentStart",
        {
          agent_id: "agent-task-hook-bg",
          agent_type: "agent",
        },
        "subagent-start-bg",
      );
      yield sdkSuccessResult("claude-sess-agent-hook-bg", "done");
      await invokeHook(
        params,
        "SubagentStop",
        {
          stop_hook_active: false,
          agent_id: "agent-task-hook-bg",
          agent_transcript_path: "/tmp/agent-task-hook-bg.jsonl",
          agent_type: "agent",
        },
        "subagent-stop-bg",
      );
      yield sdkAgentTaskCompleted(
        "claude-sess-agent-hook-bg",
        "agent-task-hook-bg",
        "toolu-agent-hook-bg",
      );
    }, { postResultDrainMs: 5, runtimeDrainMaxMs: 200 });

    expect(eventTypes(events)).toEqual([
      "tool_start",
      "claude_runtime_task_started",
      "claude_runtime_task_updated",
      "claude_runtime_task_notification",
      "result",
      "context_usage",
      "complete",
    ]);
    expect(eventTypes(events)).not.toContain("subagent_start");
    expect(eventTypes(events)).not.toContain("subagent_stop");
    expect(events[2]).toMatchObject({
      type: "claude_runtime_task_updated",
      taskId: "agent-task-hook-bg",
      patch: expect.objectContaining({ is_backgrounded: true }),
    });
  });

  it("suppresses background Agent subagent hooks even when SubagentStart arrives before task_started", async () => {
    const events = await runSdkClientScript(async function* (params) {
      await invokeHook(
        params,
        "PreToolUse",
        {
          tool_name: "Agent",
          tool_use_id: "toolu-agent-reverse-bg",
          tool_input: {
            prompt: "review the diff",
            description: "Review diff",
            run_in_background: true,
          },
          session_id: "claude-sess-agent-reverse-bg",
          transcript_path: "/tmp/transcript.jsonl",
          cwd: "/tmp/claude-work",
        },
        "pretool-agent-reverse-bg",
      );
      await invokeHook(
        params,
        "SubagentStart",
        {
          agent_id: "toolu-agent-reverse-bg",
          agent_type: "agent",
        },
        "subagent-start-reverse-bg",
      );
      yield sdkBackgroundAgentCall(
        "claude-sess-agent-reverse-bg",
        "assistant-agent-reverse-bg",
        "toolu-agent-reverse-bg",
      );
      yield sdkAgentTaskStarted(
        "claude-sess-agent-reverse-bg",
        "agent-task-reverse-bg",
        "toolu-agent-reverse-bg",
      );
      yield sdkSuccessResult("claude-sess-agent-reverse-bg", "done");
      await invokeHook(
        params,
        "SubagentStop",
        {
          stop_hook_active: false,
          agent_id: "toolu-agent-reverse-bg",
          agent_transcript_path: "/tmp/agent-task-reverse-bg.jsonl",
          agent_type: "agent",
        },
        "subagent-stop-reverse-bg",
      );
      yield sdkAgentTaskCompleted(
        "claude-sess-agent-reverse-bg",
        "agent-task-reverse-bg",
        "toolu-agent-reverse-bg",
      );
    }, { postResultDrainMs: 5, runtimeDrainMaxMs: 200 });

    expect(eventTypes(events)).toEqual([
      "tool_start",
      "claude_runtime_task_started",
      "claude_runtime_task_updated",
      "claude_runtime_task_notification",
      "result",
      "context_usage",
      "complete",
    ]);
    expect(eventTypes(events)).not.toContain("subagent_start");
    expect(eventTypes(events)).not.toContain("subagent_stop");
  });

  it("Notification hook emits Python DebugEvent-compatible client event", async () => {
    const events = await runSdkClientScript(async function* (params) {
      await invokeHook(params, "Notification", {
        title: "Input needed",
        message: "Approve tool use",
        notification_type: "permission",
      });
      yield sdkSuccessResult("claude-sess-notify-hook", "done");
    });

    expect(events[0]).toEqual({
      type: "debug",
      message: "[permission] Input needed: Approve tool use",
    });
  });

  it("PreCompact records started but only compact_boundary emits compact_completed", async () => {
    const events = await runSdkClientScript(async function* (params) {
      await invokeHook(params, "PreCompact", {
        trigger: "auto",
        custom_instructions: null,
      });
      yield sdkCompactBoundary("claude-sess-precompact", "compact-boundary-from-sdk");
      yield sdkSuccessResult("claude-sess-precompact", "done");
    });

    expect(events.filter((event) => event.type === "compact_completed")).toEqual([
      {
        type: "compact_completed",
        trigger: "auto",
        message: "Claude session compacted (auto)",
      },
    ]);
  });

  it("SessionStart compact hook adds model-visible system context before the same SDK continuation answers", async () => {
    const hookOutputs: unknown[] = [];
    const client = createClient({
      query: scriptedQuery(async function* (params) {
        hookOutputs.push(
          await invokeHook(params, "SessionStart", {
            source: "compact",
            model: "claude-opus-4-6",
          }),
        );
        yield sdkCompactBoundary("claude-sess-postcompact", "compact-boundary-post-hook");
        yield sdkText(
          "claude-sess-postcompact",
          "assistant-after-postcompact",
          "after compact",
        );
        yield sdkSuccessResult("claude-sess-postcompact", "final");
      }),
      postResultDrainMs: 200,
    });

    const events = await collect(runClient(client, {
      systemPrompt: "STABLE SYSTEM PROMPT\n\n키키 페르소나를 유지한다.",
    }));

    const hookOutput = hookOutputs[0] as {
      systemMessage?: string;
      hookSpecificOutput?: {
        hookEventName?: string;
        additionalContext?: string;
      };
    };
    expect(hookOutput.systemMessage).toBeUndefined();
    expect(hookOutput.hookSpecificOutput).toMatchObject({
      hookEventName: "SessionStart",
    });
    expect(hookOutput.hookSpecificOutput?.additionalContext).toContain(
      "Conversation compaction just occurred.",
    );
    expect(hookOutput.hookSpecificOutput?.additionalContext).toContain("STABLE SYSTEM PROMPT");
    expect(hookOutput.hookSpecificOutput?.additionalContext).toContain("키키 페르소나를 유지한다.");
    expect(hookOutput.hookSpecificOutput?.additionalContext).not.toContain(
      SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
    );
    expect(eventTypes(events)).toEqual([
      "compact_completed",
      "text",
      "result",
      "context_usage",
      "complete",
    ]);
    expect(events[1]).toMatchObject({ type: "text", text: "after compact" });
    expect(events[2]).toMatchObject({ type: "result", output: "final" });
  });

  it("does not register compact system reminder hook when no system prompt exists", async () => {
    const { captured, query } = capturingQuery("claude-sess-no-system");
    const client = createClient({ query });

    await collect(runClient(client));

    expect(captured[0]?.options?.hooks).not.toHaveProperty("SessionStart");
  });

  it("interruptActiveTurnForSteer calls query.interrupt and lets aborted_streaming success complete", async () => {
    const streamedMessages: SDKUserMessage[] = [];
    const interrupt = vi.fn().mockResolvedValue(undefined);
    const release = deferred<void>();
    const client = createClient({
      query: (params) => {
        return makeQuery(
          (async function* () {
            const input = params.prompt as AsyncIterable<SDKUserMessage>;
            const iterator = input[Symbol.asyncIterator]();
            const first = await iterator.next();
            if (!first.done) streamedMessages.push(first.value);
            yield sdkSystemInit("claude-sess-stream");

            await release.promise;
            yield sdkText("claude-sess-stream", "assistant-stream", "partial before interrupt");
            yield sdkSuccessResult("claude-sess-stream", "partial before interrupt", {
              stop_reason: null,
              terminal_reason: "aborted_streaming",
            });
          })(),
          { interrupt },
        );
      },
      postResultDrainMs: 10,
    });

    const iterator = runClient(client, { prompt: "first" })[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toMatchObject({
      value: { type: "session", sessionId: "claude-sess-stream" },
    });
    await expect(client.interruptActiveTurnForSteer()).resolves.toBe(true);
    expect(interrupt).toHaveBeenCalledTimes(1);
    release.resolve();
    const events = await collectIterator(iterator);

    expect(streamedMessages.map((message) => message.message.content)).toEqual([
      "first",
    ]);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "text", text: "partial before interrupt" }),
        expect.objectContaining({
          type: "result",
          stopReason: null,
          terminalReason: "aborted_streaming",
        }),
        expect.objectContaining({ type: "complete", result: "partial before interrupt" }),
      ]),
    );
  });

  it("maps ede diagnostic user-terminal errors as recoverable so queued steer can drain", async () => {
    const client = createClient({
      query: edeDiagnosticQuery("claude-sess-user-result", null),
      postResultDrainMs: 10,
    });

    const iterator = runClient(client, { prompt: "first" })[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toMatchObject({
      value: { type: "session", sessionId: "claude-sess-user-result" },
    });
    const events = await collectIterator(iterator);

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "result", success: false, stopReason: null }),
        expect.objectContaining({
          type: "error",
          fatal: false,
          errorCode: "error_during_execution",
        }),
      ]),
    );
  });

  it("maps ede diagnostic tool_use execution errors as recoverable", async () => {
    const client = createClient({
      query: edeDiagnosticQuery("claude-sess-tool-use-diagnostic", "tool_use"),
      postResultDrainMs: 10,
    });

    const events = await collect(runClient(client, { prompt: "first" }));

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "result",
          success: false,
          stopReason: "tool_use",
        }),
        expect.objectContaining({
          type: "error",
          fatal: false,
          errorCode: "error_during_execution",
        }),
      ]),
    );
  });

  it("keeps non-ede execution diagnostic and max-turn results fatal", async () => {
    for (const resultMessage of [
      sdkErrorResult(
        "claude-sess-non-ede",
        "error_during_execution",
        "tool failed without diagnostic",
        "tool_use",
      ),
      sdkErrorResult("claude-sess-max-turns", "error_max_turns", "maximum turns reached", null),
    ]) {
      const client = createClient({
        query: () => makeQuery(sdkMessages([resultMessage])),
        postResultDrainMs: 10,
      });

      const events = await collect(runClient(client, { prompt: "first" }));

      expect(findEvent(events, "error")).toMatchObject({
        type: "error",
        fatal: true,
      });
    }
  });

  it("maps prompt_too_long to the dedicated recoverable error", () => {
    const mapper = createMapper();

    const events = mapper.mapSdkMessage({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: ["Prompt is too long"],
      terminal_reason: "prompt_too_long",
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      modelUsage: {},
      permission_denials: [],
      session_id: "claude-over-limit",
    } as unknown as SDKMessage);

    expect(events.at(-1)).toMatchObject({
      type: "error",
      fatal: false,
      errorCode: "claude_prompt_too_long",
    });
  });

  it("keeps tool_result continuation output-only with no live input stream", async () => {
    const promptKinds: string[] = [];
    const client = createClient({
      query: (params) => {
        promptKinds.push(typeof params.prompt);
        return makeQuery(
          sdkMessages([
            sdkAssistant("claude-sess-query-only", "assistant-tool-query-only", {
              content: [
                toolUse("toolu-query-only", "Bash", { command: "true" }),
              ],
            }),
            sdkSuccessResult("claude-sess-query-only", "", { stop_reason: "tool_use" }),
            sdkUser("claude-sess-query-only", "user-tool-query-only", [
              toolResult("toolu-query-only", "done", { is_error: false }),
            ]),
            sdkText("claude-sess-query-only", "assistant-after-query-only", "continued safely"),
            sdkSuccessResult("claude-sess-query-only", "done"),
          ]),
        );
      },
    });

    const events = await collect(runClient(client, { prompt: "first" }));

    expect(promptKinds).toEqual(["object"]);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "tool_result", toolUseId: "toolu-query-only" }),
        expect.objectContaining({ type: "text", text: "continued safely" }),
        expect.objectContaining({ type: "complete", result: "done" }),
      ]),
    );
    expect(events).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "error" }),
      ]),
    );
  });

  it("keeps image attachment input open during the turn and closes it after result", async () => {
    await withTempDir("claude-query-image-", async (dir) => {
      const imagePath = join(dir, "sample.webp");
      const bytes = Buffer.from([0x52, 0x49, 0x46, 0x46]);
      writeFileSync(imagePath, bytes);
      let firstInput: SDKUserMessage | undefined;
      let inputIterator: AsyncIterator<SDKUserMessage> | undefined;
      const client = createClient({
        query: scriptedQuery(async function* (params) {
          const input = params.prompt as AsyncIterable<SDKUserMessage>;
          inputIterator = input[Symbol.asyncIterator]();
          const first = await inputIterator.next();
          firstInput = first.value;
          yield sdkSuccessResult("claude-sess-img-query", "done");
        }),
      });

      await collect(runClient(client, { prompt: "describe image", imageAttachmentPaths: [imagePath] }));

      expect(firstInput?.message.content).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "text", text: "describe image" }),
          expect.objectContaining({ type: "image" }),
        ]),
      );
      await expect(inputIterator?.next()).resolves.toMatchObject({ done: true });
    });
  });

  it("compact resumes the last run context and sends /compact through the SDK", async () => {
    const captured: ClaudeSdkQueryParams[] = [];
    const client = createClient({
      query: (params) => {
        captured.push(params);
        return makeQuery(sdkMessages(captured.length === 1
          ? [sdkSuccessResult("claude-sess-5", "done")]
          : [
              sdkCompactBoundary("claude-sess-5", "manual-compact-boundary", "manual", 180_000),
              sdkSuccessResult("claude-sess-5", "compacted"),
            ]));
      },
    });

    await collect(
      client.run(
        {
          prompt: "hi",
          workspaceDir: "/tmp/claude-work",
          env: { CLAUDE_CODE_OAUTH_TOKEN: "task-token" },
          systemPrompt: "system instructions",
          systemPromptBlocks: [
            "system instructions",
            SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
            "folder prompt",
          ],
        },
        new AbortController().signal,
      ),
    );
    await client.compact("claude-sess-5");

    expect(captured).toHaveLength(2);
    expect(captured[1]?.options).toMatchObject({
      cwd: "/tmp/claude-work",
      env: { CLAUDE_CODE_OAUTH_TOKEN: "task-token" },
      resume: "claude-sess-5",
      systemPrompt: [
        "system instructions",
        SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
        "folder prompt",
      ],
    });
    expect(captured[1]?.prompt).toBe(`/compact ${CLAUDE_COMPACT_INSTRUCTIONS}`);
  });

  it("compact rejects a result that has no compact boundary", async () => {
    const client = createClient({
      query: () => makeQuery(sdkMessages([sdkSuccessResult("claude-sess-5", "done")])),
    });

    await collect(runClient(client));

    await expect(client.compact("claude-sess-5")).rejects.toThrow(
      "without compact_boundary",
    );
  });

  it("drains a prompt_suggestion that arrives after the result message (Python receive_loop._drain_after_result parity)", async () => {
    // SDK 0.2.x typedef: "prompt_suggestion arrives after the result message. Consumers
    // must keep iterating the stream after result to receive it."
    // Legacy drain contract drains 1 message for PROMPT_SUGGESTION_DRAIN_TIMEOUT (2s).
    const events = await runSdkClientScript(async function* () {
      yield sdkSystemInit("claude-sess-drain");
      yield sdkSuccessResult("claude-sess-drain", "done");
      yield {
        type: "prompt_suggestion",
        suggestion: "Try this next?",
        uuid: "suggestion-drain",
        session_id: "claude-sess-drain",
      } as unknown as SDKMessage;
      // SDK normally closes after suggestion. Simulate that by ending the generator.
    }, { postResultDrainMs: 200 });

    expect(eventTypes(events)).toEqual([
      "session",
      "result",
      "context_usage",
      "complete",
      "prompt_suggestion",
    ]);
    expect(events[4]).toEqual({
      type: "prompt_suggestion",
      text: "Try this next?",
    });
  });

  it("post-result drain times out and finishes cleanly when no late prompt_suggestion arrives", async () => {
    const { ref, query } = trackedQuery(async function* () {
      yield sdkSuccessResult("claude-sess-no-drain", "done");
      await new Promise<never>(() => {});
    });
    const client = createClient({ query, postResultDrainMs: 30 });

    const events = await collect(runClient(client));

    expect(eventTypes(events)).toEqual(["result", "context_usage", "complete"]);
    expect(ref.current?.close).toHaveBeenCalledTimes(1);
  });

  it("keeps the query open after result until Claude runtime reaches idle and no task is pending", async () => {
    const { ref, query } = trackedQuery(async function* () {
      yield sdkSessionState("claude-sess-runtime", "runtime-running", "running");
      yield sdkTopLevelBash("toolu-bg", "claude-sess-runtime");
      yield sdkTaskStarted("claude-sess-runtime", "task-bg-1", "toolu-bg", {
        description: "sleep in background",
        task_type: "bash",
        uuid: "task-started",
      });
      yield sdkSuccessResult("claude-sess-runtime", "done");
      yield sdkTaskNotification("claude-sess-runtime", "task-bg-1", "toolu-bg", {
        output_file: "/tmp/task.out",
        summary: "background complete",
        uuid: "task-notification",
      });
      yield sdkSessionState("claude-sess-runtime", "runtime-idle", "idle");
    });
    const client = createClient({
      query,
      postResultDrainMs: 10,
      runtimeDrainMaxMs: 200,
    });

    const events = await collect(runClient(client));

    expect(events.splice(1, 1)).toEqual([
      expect.objectContaining({ type: "tool_start", toolUseId: "toolu-bg" }),
    ]);
    expect(eventTypes(events)).toEqual([
      "claude_runtime_session_state",
      "subagent_start",
      "claude_runtime_task_started",
      "subagent_stop",
      "claude_runtime_task_notification",
      "claude_runtime_session_state",
      "result",
      "context_usage",
      "complete",
    ]);
    expect(events[0]).toMatchObject({ type: "claude_runtime_session_state", state: "running" });
    expect(events[5]).toMatchObject({ type: "claude_runtime_session_state", state: "idle" });
    expect(events[4]).toMatchObject({
      type: "claude_runtime_task_notification",
      taskId: "task-bg-1",
      status: "completed",
    });
    expect(ref.current?.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      label: "stringified BashOutput content",
      content: JSON.stringify({
        backgroundTaskId: "bg-task-1",
        rawOutputPath: "/tmp/bg-task-1.out",
      }),
      taskId: "bg-task-1",
      outputFile: "/tmp/bg-task-1.out",
    },
    {
      label: "content block list",
      content: [
        {
          type: "text",
          text: JSON.stringify({
            backgroundTaskId: "bg-task-2",
            rawOutputPath: "/tmp/bg-task-2.out",
          }),
        },
      ],
      taskId: "bg-task-2",
      outputFile: "/tmp/bg-task-2.out",
    },
    {
      label: "top-level tool_use_result",
      content: "Background task started",
      toolUseResult: {
        stdout: "",
        stderr: "",
        interrupted: false,
        backgroundTaskId: "bg-task-3",
        rawOutputPath: "/tmp/bg-task-3.out",
      },
      taskId: "bg-task-3",
      outputFile: "/tmp/bg-task-3.out",
    },
  ])(
    "extracts BashOutput backgroundTaskId from $label into Claude runtime task wire",
    async ({ content, outputFile, taskId, toolUseResult }) => {
    const events = await runSdkClientMessages([
      sdkSystemInit("claude-sess-bg"),
      sdkAssistant("claude-sess-bg", "assistant-bg", {
        content: [
          toolUse("toolu-bash", "Bash", { command: "sleep 30 &" }),
        ],
      }),
      sdkUser(
        "claude-sess-bg",
        "user-bg",
        [
          toolResult("toolu-bash", content, { is_error: false }),
        ],
        {
          parent_tool_use_id: null,
          ...(toolUseResult ? { tool_use_result: toolUseResult } : {}),
        },
      ),
      sdkSuccessResult("claude-sess-bg", "done"),
    ]);

    expect(eventTypes(events)).toContain("claude_runtime_task_started");
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "claude_runtime_task_started",
          taskId,
          toolUseId: "toolu-bash",
          taskType: "bash",
        }),
        expect.objectContaining({
          type: "claude_runtime_task_updated",
          taskId,
          patch: expect.objectContaining({
            status: "running",
            is_backgrounded: true,
            task_type: "bash",
            tool_use_id: "toolu-bash",
            output_file: outputFile,
          }),
        }),
      ]),
    );
  },
  );

  it("propagates Query.backgroundTasks false as no_match", async () => {
    const readyForBackground = deferred<void>();
    const finishRun = deferred<void>();
    const backgroundTasks = vi.fn(async () => false);
    const client = createClient({
      query: () =>
        makeQuery(
          (async function* () {
            readyForBackground.resolve();
            await finishRun.promise;
            yield sdkSuccessResult("claude-sess-bg-no-match", "done");
          })(),
          { backgroundTasks },
        ),
    });

    const eventsPromise = collect(runClient(client));
    await readyForBackground.promise;

    await expect(client.backgroundClaudeRuntimeTasks("toolu-missing")).resolves.toMatchObject({
      status: "no_match",
      message: expect.stringContaining("toolu-missing"),
    });
    expect(backgroundTasks).toHaveBeenCalledWith("toolu-missing");

    finishRun.resolve();
    await eventsPromise;
  });

  it("uses a bounded runtime drain when Claude never reports idle", async () => {
    const { ref, query } = trackedQuery(async function* () {
      yield sdkSessionState("claude-sess-timeout", "runtime-running", "running");
      yield sdkTopLevelBash("toolu-timeout", "claude-sess-timeout");
      yield sdkTaskStarted("claude-sess-timeout", "task-bg-timeout", "toolu-timeout", {
        description: "never settles",
        task_type: "bash",
        uuid: "task-started-timeout",
      });
      yield sdkSuccessResult("claude-sess-timeout", "done");
      await new Promise<never>(() => {});
    });
    const client = createClient({
      query,
      postResultDrainMs: 10,
      runtimeDrainMaxMs: 30,
    });

    const events = await collect(runClient(client));

    expect(events.splice(1, 1)).toEqual([
      expect.objectContaining({ type: "tool_start", toolUseId: "toolu-timeout" }),
    ]);
    expect(eventTypes(events)).toEqual([
      "claude_runtime_session_state",
      "subagent_start",
      "claude_runtime_task_started",
      "debug",
      "claude_runtime_task_notification",
      "claude_runtime_session_state",
      "error",
    ]);
    expect(events[3]).toMatchObject({
      type: "debug",
      message: "Claude runtime drain timed out after 30ms; closing query.",
    });
    expect(events[4]).toMatchObject({
      type: "claude_runtime_task_notification",
      taskId: "task-bg-timeout",
      status: "failed",
    });
    expect(events[5]).toMatchObject({
      type: "claude_runtime_session_state",
      state: "idle",
    });
    expect(events[6]).toMatchObject({
      type: "error",
      fatal: true,
      errorCode: "claude_runtime_timeout",
    });
    expect(ref.current?.close).toHaveBeenCalledTimes(1);
  });

  it("drains runtime idle after a tool_use continuation result before emitting terminal events", async () => {
    const events = await runSdkClientScript(async function* () {
      yield sdkSuccessResult("claude-sess-tool-runtime", "", {
        stop_reason: "tool_use",
      });
      yield sdkSessionState(
        "claude-sess-tool-runtime",
        "runtime-running-after-tool",
        "running",
      );
      yield sdkSuccessResult("claude-sess-tool-runtime", "final");
      yield sdkSessionState("claude-sess-tool-runtime", "runtime-idle-after-tool", "idle");
    }, { postResultDrainMs: 10, runtimeDrainMaxMs: 200 });

    expect(eventTypes(events)).toEqual([
      "claude_runtime_session_state",
      "claude_runtime_session_state",
      "result",
      "context_usage",
      "complete",
    ]);
    expect(events[0]).toMatchObject({ type: "claude_runtime_session_state", state: "running" });
    expect(events[1]).toMatchObject({ type: "claude_runtime_session_state", state: "idle" });
    expect(events[2]).toMatchObject({ type: "result", output: "final" });
  });

  it("emits a fatal error when the SDK stream ends before pending runtime work reaches idle", async () => {
    const events = await runSdkClientMessages([
      sdkSessionState("claude-sess-eos", "runtime-running", "running"),
    ]);

    expect(eventTypes(events)).toEqual([
      "claude_runtime_session_state",
      "error",
    ]);
    expect(events[1]).toMatchObject({
      type: "error",
      fatal: true,
      errorCode: "claude_runtime_ended_before_idle",
    });
  });

  it("emits a fatal error when the legacy SDK stream ends without a Result", async () => {
    const events = await runSdkClientMessages([]);

    expect(events).toContainEqual(expect.objectContaining({
      type: "error",
      fatal: true,
      errorCode: "claude_runtime_ended_before_idle",
    }));
  });

  it("post-result drain ignores non prompt_suggestion messages (Python drain phase narrowing)", async () => {
    const events = await runSdkClientScript(async function* () {
      yield sdkSuccessResult("claude-sess-narrow", "done");
      yield sdkText("claude-sess-narrow", "assistant-stray", "stray");
    }, { postResultDrainMs: 200 });

    expect(eventTypes(events)).toEqual(["result", "context_usage", "complete"]);
  });

  it("post-result drain treats compact_boundary after an empty result as compact retry", async () => {
    const events = await runSdkClientScript(async function* () {
      yield sdkSuccessResult("claude-sess-compact-retry", "");
      yield sdkCompactBoundary("claude-sess-compact-retry", "compact-boundary-1");
      yield sdkText("claude-sess-compact-retry", "assistant-after-compact", "after compact");
      yield sdkSuccessResult("claude-sess-compact-retry", "final");
    }, { postResultDrainMs: 200 });

    expect(eventTypes(events)).toEqual([
      "compact_completed",
      "text",
      "result",
      "context_usage",
      "complete",
    ]);
    expect(events[0]).toMatchObject({
      type: "compact_completed",
      trigger: "auto",
      message: "Claude session compacted (auto)",
    });
    expect(events[1]).toMatchObject({ type: "text", text: "after compact" });
    expect(events[2]).toMatchObject({ type: "result", output: "final" });
  });

  it("re-enters the receive loop when PreCompact fires but the SDK pass ends without a result", async () => {
    let receiveLoopEntries = 0;
    const client = createClient({
      query: (params) =>
        makeReenterableQuery([
          () =>
            (async function* () {
              receiveLoopEntries += 1;
              await invokeHook(params, "PreCompact", {
                trigger: "auto",
                custom_instructions: null,
              });
            })(),
          () =>
            (async function* () {
              receiveLoopEntries += 1;
              yield sdkText(
                "claude-sess-no-result-compact",
                "assistant-after-no-result-compact",
                "after compact retry",
              );
              yield sdkSuccessResult("claude-sess-no-result-compact", "final");
            })(),
        ]),
      postResultDrainMs: 200,
    });

    const events = await collect(runClient(client));

    expect(receiveLoopEntries).toBe(2);
    expect(eventTypes(events)).toEqual([
      "text",
      "result",
      "context_usage",
      "complete",
    ]);
    expect(events[0]).toMatchObject({ type: "text", text: "after compact retry" });
    expect(events[1]).toMatchObject({ type: "result", output: "final" });
  });

  it("continues after an empty tool_use result when the SDK emits another message", async () => {
    const events = await runSdkClientScript(async function* () {
      yield sdkSuccessResult("claude-sess-tool-use", "", { stop_reason: "tool_use" });
      yield sdkSystemInit("claude-sess-tool-use");
      yield sdkText("claude-sess-tool-use", "assistant-after-ask", "after ask");
      yield sdkSuccessResult("claude-sess-tool-use", "final");
    }, { postResultDrainMs: 200 });

    expect(eventTypes(events)).toEqual([
      "session",
      "text",
      "result",
      "context_usage",
      "complete",
    ]);
    expect(events[2]).toMatchObject({ type: "result", output: "final" });
    expect(events[4]).toMatchObject({ type: "complete", result: "final" });
  });

  it("continues after a non-empty tool_use result instead of completing the turn", async () => {
    const events = await runSdkClientScript(async function* () {
      yield sdkText(
        "claude-sess-nonempty-tool-use",
        "assistant-before-ask",
        "500 에러가 나서 재시도합니다.",
      );
      yield sdkSuccessResult("claude-sess-nonempty-tool-use", "500 에러가 나서 재시도합니다.", {
        stop_reason: "tool_use",
        permission_denials: ["AskUserQuestion:toolu_ask"],
      });
      yield sdkSystemInit("claude-sess-nonempty-tool-use");
      yield sdkText("claude-sess-nonempty-tool-use", "assistant-after-ask", "after ask");
      yield sdkSuccessResult("claude-sess-nonempty-tool-use", "final");
    }, { postResultDrainMs: 200 });

    expect(eventTypes(events)).toEqual([
      "text",
      "session",
      "text",
      "result",
      "context_usage",
      "complete",
    ]);
    expect(events[0]).toMatchObject({ type: "text", text: "500 에러가 나서 재시도합니다." });
    expect(events[2]).toMatchObject({ type: "text", text: "after ask" });
    expect(events[3]).toMatchObject({ type: "result", output: "final" });
    expect(events[5]).toMatchObject({ type: "complete", result: "final" });
  });

  it("does not count empty tool_use continuations against compact retry limit", async () => {
    const events = await runSdkClientScript(async function* () {
      for (let i = 0; i < 3; i += 1) {
        yield sdkSuccessResult("claude-sess-tool-use-then-compact", "", {
          stop_reason: "tool_use",
        });
        yield sdkSystemInit("claude-sess-tool-use-then-compact");
        yield sdkText(
          "claude-sess-tool-use-then-compact",
          `assistant-after-ask-${i + 1}`,
          `after ask ${i + 1}`,
        );
      }
      yield sdkSuccessResult("claude-sess-tool-use-then-compact", "");
      yield sdkCompactBoundary(
        "claude-sess-tool-use-then-compact",
        "compact-after-tool-use",
        "auto",
        123,
      );
      yield sdkText(
        "claude-sess-tool-use-then-compact",
        "assistant-after-compact-after-tool-use",
        "after compact",
      );
      yield sdkSuccessResult("claude-sess-tool-use-then-compact", "final");
    }, { postResultDrainMs: 200 });

    expect(eventTypes(events)).toEqual([
      "session",
      "text",
      "session",
      "text",
      "session",
      "text",
      "compact_completed",
      "text",
      "result",
      "context_usage",
      "complete",
    ]);
    expect(events[6]).toMatchObject({ type: "compact_completed", trigger: "auto" });
    expect(events[8]).toMatchObject({ type: "result", output: "final" });
  });

  it("does not treat an empty end_turn result as continuation without an explicit signal", async () => {
    const events = await runSdkClientScript(async function* () {
      yield sdkSuccessResult("claude-sess-empty-end", "");
      yield sdkSystemInit("claude-sess-empty-end");
      yield sdkText("claude-sess-empty-end", "assistant-after-empty-end", "should be ignored");
    }, { postResultDrainMs: 200 });

    expect(eventTypes(events)).toEqual(["result", "context_usage", "complete"]);
    expect(events[0]).toMatchObject({ type: "result", output: "", stopReason: "end_turn" });
  });

  it("does not use subtype=success as the fatal error code when the result is marked is_error", async () => {
    const events = await runSdkClientMessages([
      sdkSuccessResult("claude-sess-result-error", "API Error: 400 invalid JSON", {
        is_error: true,
        stop_reason: "stop_sequence",
      }),
    ]);

    const result = findEvent(events, "result");
    const error = findEvent(events, "error");
    expect(result).toMatchObject({
      type: "result",
      success: false,
      error: "API Error: 400 invalid JSON",
      stopReason: "stop_sequence",
    });
    expect(error).toMatchObject({
      type: "error",
      fatal: true,
      errorCode: "claude_sdk_result_error",
      message: "API Error: 400 invalid JSON",
    });
  });

  it("marks post-result drain iterator errors as fatal instead of completing the turn", async () => {
    const events = await runSdkClientScript(async function* () {
      yield sdkSuccessResult("claude-sess-drain-error", "done");
      throw new Error("drain exploded");
    }, { postResultDrainMs: 200 });

    expect(events).toEqual([
      expect.objectContaining({
        type: "error",
        fatal: true,
        errorCode: "claude_sdk_drain_error",
        message: "Claude SDK post-result drain failed: drain exploded",
      }),
    ]);
  });

  it("maps ede diagnostic post-result drain errors as recoverable", async () => {
    const events = await runSdkClientScript(async function* () {
      yield sdkSuccessResult("claude-sess-ede-drain-error", "done");
      throw new Error(
        "Claude Code returned an error result: [ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use",
      );
    }, { postResultDrainMs: 200 });

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "complete",
          result: "done",
        }),
        expect.objectContaining({
          type: "error",
          fatal: false,
          errorCode: "claude_sdk_drain_error",
          message: expect.stringContaining("[ede_diagnostic]"),
        }),
      ]),
    );
  });

  it("SystemMessage subtype=notification emits debug event even without hook callback execution", async () => {
    const events = await runSdkClientMessages([
      sdkSystem("claude-sess-notification", "notification", {
        key: "permission",
        text: "Approval needed",
        priority: "high",
        uuid: "notification-1",
      }),
      sdkSuccessResult("claude-sess-notification", "done"),
    ]);

    expect(events[0]).toEqual({
      type: "debug",
      message: "[high:permission] Approval needed",
    });
  });

  it("AssistantMessage.error field emits a distinct assistant_error (not generic error{fatal:false}) for dashboard classification", async () => {
    const events = await runSdkClientMessages([
      sdkAssistant(
        "claude-sess-err",
        "assistant-auth-fail",
        {
          id: "msg_01_auth",
          model: "claude-sonnet-4-5",
          content: [],
        },
        { parent_tool_use_id: null, error: "authentication_failed" },
      ),
      sdkSuccessResult("claude-sess-err", "done"),
    ]);

    const errEvent = findEvent(events, "assistant_error");
    expect(errEvent).toMatchObject({
      type: "assistant_error",
      errorType: "authentication_failed",
      model: "claude-sonnet-4-5",
      messageId: "msg_01_auth",
    });
    expect(events.filter((e) => e.type === "error")).toHaveLength(0);
  });

  it("SystemMessage subtype=away_summary emits away_summary event (Python AwaySummaryEngineEvent parity)", async () => {
    const events = await runSdkClientMessages([
      sdkSystem(
        "claude-sess-away",
        "away_summary",
        { data: { content: "이전 세션에서 X 작업을 진행했습니다." } },
      ),
      sdkSuccessResult("claude-sess-away", "done"),
    ]);

    expect(findEvent(events, "away_summary")).toEqual({
      type: "away_summary",
      content: "이전 세션에서 X 작업을 진행했습니다.",
    });
  });

  it.each([
    ["rate_limit defensive parser accepts camelCase keys + epoch seconds → ISO", {
      sessionId: "claude-sess-rl",
      uuid: "rl-1",
      info: {
        status: "allowed_warning",
        resetsAt: 1779264000,
        rateLimitType: "five_hour",
        utilization: 0.92,
      },
      expected: {
        type: "rate_limit",
        status: "allowed_warning",
        resetsAt: "2026-05-20T08:00:00.000Z",
        rateLimitType: "five_hour",
        utilization: 0.92,
      },
    }],
    ["rate_limit defensive parser accepts snake_case keys (Python wire fallback)", {
      sessionId: "claude-sess-rl-snake",
      uuid: "rl-snake-1",
      info: {
        status: "rejected",
        resets_at: 1779264000,
        rate_limit_type: "seven_day",
        utilization: 1.0,
      },
      expected: {
        type: "rate_limit",
        status: "rejected",
        resetsAt: "2026-05-20T08:00:00.000Z",
        rateLimitType: "seven_day",
        utilization: 1.0,
      },
    }],
  ])("%s", async (_name, { sessionId, uuid, info, expected }) => {
    expect(await runRateLimitEvent(sessionId, uuid, info)).toEqual(expected);
  });

  it.each([
    ["rate_limit defensive parser accepts epoch milliseconds", {
      sessionId: "claude-sess-rl-ms",
      uuid: "rl-ms-1",
      info: { status: "allowed", resetsAt: 1779264000000, rateLimitType: "overage" },
      resetsAt: "2026-05-20T08:00:00.000Z",
    }],
    ["rate_limit defensive parser passes ISO string resetsAt through unchanged", {
      sessionId: "claude-sess-rl-iso",
      uuid: "rl-iso-1",
      info: { status: "allowed", resetsAt: "2026-05-20T00:00:00Z", rateLimitType: "five_hour" },
      resetsAt: "2026-05-20T00:00:00Z",
    }],
  ])("%s", async (_name, { sessionId, uuid, info, resetsAt }) => {
    const event = await runRateLimitEvent(sessionId, uuid, info);

    expect((event as { resetsAt?: string }).resetsAt).toBe(resetsAt);
  });

  it("wraps Claude executable startup failures with an explicit operator-facing error", async () => {
    const client = createClient({
      query: scriptedQuery(async function* () {
        throw Object.assign(new Error("spawn /missing/claude ENOENT"), {
          code: "ENOENT",
          syscall: "spawn /missing/claude",
        });
      }),
    });

    await expect(
      collect(runClient(client, { env: { CLAUDE_CODE_EXECPATH: "/missing/claude" } })),
    ).rejects.toThrow(
      "Claude Code executable failed to start at CLAUDE_CODE_EXECPATH: spawn /missing/claude ENOENT",
    );
  });

  it("preserves non-spawn errors that contain not found", async () => {
    const client = createClient({
      query: scriptedQuery(async function* () {
        throw new Error("profile not found");
      }),
    });

    await expect(
      collect(runClient(client, { env: { CLAUDE_CODE_EXECPATH: "/missing/claude" } })),
    ).rejects.toMatchObject({ message: "profile not found" });
  });
});

async function collectIterator(
  iterator: AsyncIterator<ClaudeClientEvent>,
): Promise<ClaudeClientEvent[]> {
  const events: ClaudeClientEvent[] = [];
  for (;;) {
    const next = await iterator.next();
    if (next.done) return events;
    events.push(next.value);
  }
}

async function* sdkMessages(messages: unknown[]): AsyncGenerator<SDKMessage> {
  for (const message of messages) {
    yield message as SDKMessage;
  }
}

function mapZeroTokenAssistant(
  mapper: ClaudeSdkEventMapper,
  uuid: string,
  model?: string,
): void {
  mapper.mapSdkMessage(sdkAssistant("claude-sess-transcript", uuid, {
    role: "assistant",
    content: [{ type: "text", text: uuid }],
    ...(model === undefined ? {} : { model }),
    usage: { input_tokens: 0, output_tokens: 0 },
  }));
}

function makeQuery(
  generator: AsyncGenerator<SDKMessage>,
  overrides: Partial<ClaudeSdkQuery> = {},
): ClaudeSdkQuery {
  return Object.assign(generator, {
    interrupt: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(),
    ...overrides,
  }) as unknown as ClaudeSdkQuery;
}

function makeReenterableQuery(
  factories: Array<() => AsyncGenerator<SDKMessage>>,
  overrides: Partial<ClaudeSdkQuery> = {},
): ClaudeSdkQuery {
  let iteratorIndex = 0;
  return {
    interrupt: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(),
    next: vi.fn(async () => ({ done: true as const, value: undefined as unknown as SDKMessage })),
    return: vi.fn(async () => ({ done: true as const, value: undefined })),
    throw: vi.fn(async (err?: unknown) => {
      throw err;
    }),
    [Symbol.asyncIterator]() {
      const factory = factories[Math.min(iteratorIndex, factories.length - 1)];
      iteratorIndex += 1;
      return factory!();
    },
    ...overrides,
  } as unknown as ClaudeSdkQuery;
}

function sdkSystemInit(sessionId: string): SDKMessage {
  return {
    type: "system",
    subtype: "init",
    session_id: sessionId,
  } as unknown as SDKMessage;
}

function sdkSuccessResult(
  sessionId: string,
  result: string,
  overrides: Record<string, unknown> = {},
): SDKMessage {
  return {
    type: "result",
    subtype: "success",
    is_error: false,
    result,
    session_id: sessionId,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      iterations: [{ type: "message", input_tokens: 1, output_tokens: 1 }],
    },
    total_cost_usd: 0.01,
    stop_reason: "end_turn",
    modelUsage: {
      "claude-test-model": {
        inputTokens: 1,
        outputTokens: 1,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        webSearchRequests: 0,
        costUSD: 0.01,
        contextWindow: 200_000,
        maxOutputTokens: 8_192,
      },
    },
    permission_denials: [],
    ...overrides,
  } as unknown as SDKMessage;
}
