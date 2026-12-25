import { sampleModelCatalog } from "../../helpers/model_catalog.js";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";
import pino, { type Logger } from "pino";

import {
  AppServerRpcError,
  CodexAppServerEngineAdapter,
  type CodexAppServerClientPort,
} from "../../../src/engine/codex_app_server/index.js";
import type {
  AppServerNotification,
  AppServerResponseError,
  AppServerServerRequest,
  AppServerTurn,
  HooksListParams,
  HooksListResponse,
  InitializeParams,
  InitializeResponse,
  ThreadResumeParams,
  ThreadResumeResponse,
  ThreadStartParams,
  ThreadStartResponse,
  TurnInterruptParams,
  TurnInterruptResponse,
  TurnStartParams,
  TurnStartResponse,
  TurnSteerParams,
  TurnSteerResponse,
} from "../../../src/engine/codex_app_server/protocol.js";
import type { SSEEventPayload } from "../../../src/engine/protocol.js";
import { installCodexShellHook } from "../../../src/engine/codex_app_server/shell_hook.js";
import {
  buildThreadResumeParams,
  buildThreadStartParams,
} from "../../../src/engine/codex_app_server/params.js";
import { codexShellPolicy } from "../../../src/engine/shell_rules/codex_shell_policy.js";
import { makeTempDirSync } from "../../helpers/temp_dir.js";

const MATERIALIZED_IMAGE_PATH = join(
  tmpdir(),
  "soulstream-attachment-model-input-boundary-245",
  "session-1",
  "assets",
  "asset-image",
  "screen.png",
);

class FakeClient implements CodexAppServerClientPort {
  public readonly initialize = vi.fn(
    async (_params: InitializeParams): Promise<InitializeResponse> =>
      initializeResponse(),
  );
  public readonly startThread = vi.fn(
    async (_params: ThreadStartParams): Promise<ThreadStartResponse> =>
      threadResponse("thread-1"),
  );
  public readonly resumeThread = vi.fn(
    async (_params: ThreadResumeParams): Promise<ThreadResumeResponse> =>
      threadResponse("thread-existing"),
  );
  public readonly startTurn = vi.fn(
    async (_params: TurnStartParams): Promise<TurnStartResponse> => ({
      turn: turn("turn-1"),
    }),
  );
  public readonly readAccountRateLimits = vi.fn(async () => ({
    rateLimits: {
      limitId: "codex",
      primary: {
        usedPercent: 100,
        windowDurationMins: 10080,
        resetsAt: Math.floor(Date.now() / 1000) + 3600,
      },
      secondary: null,
    },
    rateLimitsByLimitId: null,
  }));
  public readonly steerTurn = vi.fn(
    async (_params: TurnSteerParams): Promise<TurnSteerResponse> => ({
      turnId: "turn-1",
    }),
  );
  public readonly interruptTurn = vi.fn(
    async (_params: TurnInterruptParams): Promise<TurnInterruptResponse> => ({}),
  );
  public readonly resolveServerRequest = vi.fn(
    async (_requestId: string | number, _result: unknown): Promise<void> => {},
  );
  public readonly rejectServerRequest = vi.fn(
    async (_requestId: string | number, _error: AppServerResponseError): Promise<void> => {},
  );
  public readonly close = vi.fn(async () => {});
  public readonly listHooks = vi.fn(
    async (_params: HooksListParams): Promise<HooksListResponse> => ({ data: [] }),
  );

  private notificationHandlers = new Set<(notification: AppServerNotification) => void>();
  private serverRequestHandlers = new Set<(request: AppServerServerRequest) => void>();
  private errorHandlers = new Set<(error: Error) => void>();
  private closeHandlers = new Set<(error?: Error) => void>();

  onNotification(handler: (notification: AppServerNotification) => void): () => void {
    this.notificationHandlers.add(handler);
    return () => this.notificationHandlers.delete(handler);
  }

  onServerRequest(handler: (request: AppServerServerRequest) => void): () => void {
    this.serverRequestHandlers.add(handler);
    return () => this.serverRequestHandlers.delete(handler);
  }

  onError(handler: (error: Error) => void): () => void {
    this.errorHandlers.add(handler);
    return () => this.errorHandlers.delete(handler);
  }

  onClose(handler: (error?: Error) => void): () => void {
    this.closeHandlers.add(handler);
    return () => this.closeHandlers.delete(handler);
  }

  emit(notification: AppServerNotification): void {
    for (const handler of this.notificationHandlers) handler(notification);
  }

  emitServerRequest(request: AppServerServerRequest): void {
    for (const handler of this.serverRequestHandlers) handler(request);
  }

  fail(error: Error): void {
    for (const handler of this.errorHandlers) handler(error);
  }

  closeWith(error?: Error): void {
    for (const handler of this.closeHandlers) handler(error);
  }
}

function turn(
  id: string,
  status: AppServerTurn["status"] = "inProgress",
): AppServerTurn {
  return {
    id,
    items: [],
    itemsView: { kind: "full" },
    status,
    error: null,
    startedAt: 1,
    completedAt: status === "inProgress" ? null : 2,
    durationMs: status === "inProgress" ? null : 1000,
  };
}

function threadResponse(threadId: string): ThreadStartResponse {
  return {
    thread: { id: threadId },
    model: "gpt-5.5",
    modelProvider: "openai",
    serviceTier: null,
    cwd: "/work",
    runtimeWorkspaceRoots: ["/work"],
    instructionSources: [],
    approvalPolicy: "never",
    approvalsReviewer: "client",
    sandbox: { mode: "danger-full-access" },
    activePermissionProfile: null,
    reasoningEffort: "xhigh",
  };
}

function initializeResponse(): InitializeResponse {
  return {
    userAgent: "codex-cli/0.133.0",
    codexHome: "/home/user/.codex",
    platformFamily: "unix",
    platformOs: "linux",
  };
}

const PRODUCTION_USAGE_LIMIT_NOTIFICATION: Extract<
  AppServerNotification,
  { method: "error" }
> = {
  method: "error",
  params: {
    threadId: "01a0c607-e635-71d1-905a-f0aac395a1ec",
    turnId: "01a0c6d7-a8bd-7971-9376-a32a110b3bb3",
    willRetry: false,
    error: {
      message:
        "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Sep 26th, 2026 5:23 PM.",
      codexErrorInfo: "usageLimitExceeded",
      additionalDetails: null,
    },
  },
};

function rateLimitsResponse(resetsAt: number) {
  return {
    rateLimits: {
      limitId: "codex",
      primary: {
        usedPercent: 100,
        windowDurationMins: 10080,
        resetsAt,
      },
      secondary: null,
    },
    rateLimitsByLimitId: null,
  };
}

const MODEL_CATALOG = sampleModelCatalog();

function makeAdapter(
  client = new FakeClient(),
  getModelCatalog?: () => typeof MODEL_CATALOG,
) {
  const adapter = new CodexAppServerEngineAdapter(
    {
      workspaceDir: "/work",
      internalMcpUrl: "http://127.0.0.1:3106/mcp/internal",
      client,
      ...(getModelCatalog ? { getModelCatalog } : {}),
    },
    pino({ level: "silent" }),
  );
  return { adapter, client };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

async function drain(
  iterable: AsyncIterable<SSEEventPayload>,
): Promise<SSEEventPayload[]> {
  const out: SSEEventPayload[] = [];
  for await (const event of iterable) {
    out.push(event);
  }
  return out;
}

async function drainFailure(
  iterable: AsyncIterable<SSEEventPayload>,
): Promise<{ events: SSEEventPayload[]; error: unknown }> {
  const events: SSEEventPayload[] = [];
  try {
    for await (const event of iterable) {
      events.push(event);
    }
    return { events, error: undefined };
  } catch (error) {
    return { events, error };
  }
}

describe("CodexAppServerEngineAdapter", () => {
  it("forwards the materialized cache path as a localImage startTurn input", async () => {
    const { adapter, client } = makeAdapter();
    const execution = drain(adapter.execute({
      prompt: "Inspect this image",
      imageAttachmentPaths: [MATERIALIZED_IMAGE_PATH],
    }));

    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledOnce());

    expect(client.startTurn.mock.calls[0]?.[0].input).toEqual([
      { type: "text", text: "Inspect this image", text_elements: [] },
      { type: "localImage", path: MATERIALIZED_IMAGE_PATH },
    ]);
    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: turn("turn-1") },
    });
    await execution;
  });

  it("emits one ordered usage-limit stop pair and throws the fatal message", async () => {
    const client = new FakeClient();
    const threadId = "01a0c607-e635-71d1-905a-f0aac395a1ec";
    const turnId = "01a0c6d7-a8bd-7971-9376-a32a110b3bb3";
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    client.startThread.mockResolvedValueOnce(threadResponse(threadId));
    client.startTurn.mockResolvedValueOnce({ turn: turn(turnId) });
    client.readAccountRateLimits.mockResolvedValueOnce(rateLimitsResponse(resetsAt));
    const { adapter } = makeAdapter(client);
    const execution = drainFailure(adapter.execute({ prompt: "hello" }));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));

    client.emit(PRODUCTION_USAGE_LIMIT_NOTIFICATION);
    const failedTurn = turn(turnId, "failed");
    failedTurn.error = {
      message: "You've hit your usage limit.",
      codexErrorInfo: "usageLimitExceeded",
      additionalDetails: null,
    };
    client.emit({
      method: "turn/completed",
      params: { threadId, turn: failedTurn },
    });

    const { events, error } = await execution;
    const stopEvents = events.filter((event) => {
      const value = event as unknown as Record<string, unknown>;
      return value.type === "credential_alert" ||
        value.error_code === "codex_usage_limit_exceeded";
    });
    expect(stopEvents).toHaveLength(2);
    expect(stopEvents).toEqual([
      expect.objectContaining({
        type: "credential_alert",
        status: "rejected",
        rate_limit_type: "seven_day",
        resets_at: new Date(resetsAt * 1000).toISOString(),
      }),
      expect.objectContaining({
        type: "error",
        fatal: true,
        will_retry: false,
        error_code: "codex_usage_limit_exceeded",
        rate_limit_type: "seven_day",
        resets_at: new Date(resetsAt * 1000).toISOString(),
      }),
    ]);
    expect(stopEvents[0]).not.toHaveProperty("message");
    expect(client.readAccountRateLimits).toHaveBeenCalledOnce();
    expect(error).toEqual(new Error(PRODUCTION_USAGE_LIMIT_NOTIFICATION.params.error.message));
  });

  it("keeps the usage-limit stop pair when reading reset metadata fails", async () => {
    const client = new FakeClient();
    const threadId = "01a0c607-e635-71d1-905a-f0aac395a1ec";
    const turnId = "01a0c6d7-a8bd-7971-9376-a32a110b3bb3";
    client.startThread.mockResolvedValueOnce(threadResponse(threadId));
    client.startTurn.mockResolvedValueOnce({ turn: turn(turnId) });
    client.readAccountRateLimits.mockRejectedValueOnce(new Error("rate read failed"));
    const { adapter } = makeAdapter(client);
    const execution = drainFailure(adapter.execute({ prompt: "hello" }));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));

    client.emit(PRODUCTION_USAGE_LIMIT_NOTIFICATION);

    const { events, error } = await execution;
    const stopEvents = events.filter((event) => {
      const value = event as unknown as Record<string, unknown>;
      return value.type === "credential_alert" ||
        value.error_code === "codex_usage_limit_exceeded";
    });
    expect(stopEvents).toHaveLength(2);
    expect(stopEvents[0]).not.toHaveProperty("rate_limit_type");
    expect(stopEvents[0]).not.toHaveProperty("resets_at");
    expect(stopEvents[1]).toMatchObject({
      type: "error",
      fatal: true,
      error_code: "codex_usage_limit_exceeded",
    });
    expect(stopEvents[1]).not.toHaveProperty("rate_limit_type");
    expect(stopEvents[1]).not.toHaveProperty("resets_at");
    expect(client.readAccountRateLimits).toHaveBeenCalledOnce();
    expect(error).toEqual(new Error(PRODUCTION_USAGE_LIMIT_NOTIFICATION.params.error.message));
  });

  it("observes a root command completion after the foreground subscription ends", async () => {
    const { adapter, client } = makeAdapter();
    const eventsPromise = drain(adapter.execute({ prompt: "yield command" }));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));
    client.emit({
      method: "item/started",
      params: {
        threadId: "thread-1", turnId: "turn-1",
        item: {
          type: "commandExecution", id: "command-late",
          command: "sleep 45", status: "inProgress",
        },
      },
    });
    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: turn("turn-1", "completed") },
    });
    await eventsPromise;

    await expect(adapter.codexDetachedCommandActivity()).resolves.toMatchObject({
      activeForegroundCount: 0,
      detachedRunningCount: 1,
      retainedTerminalResultCount: 0,
    });

    client.resumeThread.mockResolvedValueOnce(threadResponse("thread-1"));
    client.startTurn.mockRejectedValueOnce(new Error("successor start failed"));
    const failedSuccessor = await drainFailure(
      adapter.execute({ prompt: "successor", resumeSessionId: "thread-1" }),
    );
    expect(failedSuccessor.error).toEqual(new Error("successor start failed"));
    await expect(adapter.codexDetachedCommandActivity()).resolves.toMatchObject({
      activeForegroundCount: 0,
      detachedRunningCount: 1,
      retainedTerminalResultCount: 0,
    });

    client.emit({
      method: "item/completed",
      params: {
        threadId: "thread-1", turnId: "turn-1",
        item: {
          type: "commandExecution", id: "command-late",
          command: "sleep 45", status: "completed", exitCode: 0,
        },
      },
    });
    await expect(adapter.codexDetachedCommandActivity()).resolves.toMatchObject({
      detachedRunningCount: 0,
      retainedTerminalResultCount: 1,
    });
    expect("codexDetachedCommandRuntime" in adapter).toBe(false);

    await adapter.close();
    await expect(adapter.codexDetachedCommandActivity()).resolves.toMatchObject({
      detachedRunningCount: 0,
      retainedTerminalResultCount: 0,
    });
  });

  it("logs each SSE MCP server excluded from the Codex backend", () => {
    const warn = vi.fn();
    const logger = { warn } as unknown as Logger;

    new CodexAppServerEngineAdapter(
      {
        workspaceDir: "/work",
        internalMcpUrl: "http://127.0.0.1:3106/mcp/internal",
        agentId: "writer-agent-s-codex",
        client: new FakeClient(),
        resolvedMcpServers: [
          {
            type: "sse",
            name: "example-sse-server",
            url: "http://127.0.0.1:3300/sse",
          },
          {
            type: "streamable_http",
            name: "soulstream",
            url: "http://127.0.0.1:3105/mcp",
          },
        ],
      },
      logger,
    );

    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      {
        agentId: "writer-agent-s-codex",
        serverName: "example-sse-server",
        transport: "sse",
        reason:
          "Codex app-server supports stdio and streamable_http MCP transports only",
      },
      "Skipping unsupported MCP server for Codex backend",
    );
  });

  it("starts thread and turn, yields mapped events, and stores active turn for live steer", async () => {
    const { adapter, client } = makeAdapter();
    const eventsPromise = drain(adapter.execute({ prompt: "hello", model: "gpt-5.5" }));

    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));
    expect(client.initialize).toHaveBeenCalledWith({
      clientInfo: { name: "soul-server-ts", version: "0.0.1" },
      capabilities: { experimentalApi: true },
    });
    expect(client.startThread).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: "/work",
        runtimeWorkspaceRoots: ["/work"],
        approvalPolicy: "never",
        sandbox: "danger-full-access",
        sessionStartSource: "startup",
        threadSource: "user",
        experimentalRawEvents: false,
        persistExtendedHistory: false,
      }),
    );
    expect(client.startTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: "thread-1",
        input: [{ type: "text", text: "hello", text_elements: [] }],
        model: "gpt-5.5",
        cwd: "/work",
        runtimeWorkspaceRoots: ["/work"],
        approvalPolicy: "never",
        sandboxPolicy: { type: "dangerFullAccess" },
      }),
    );

    await expect(
      adapter.intervene({ prompt: "steer now" }),
    ).resolves.toEqual({ status: "delivered", mechanism: "active_turn" });
    expect(client.steerTurn).toHaveBeenCalledWith({
      threadId: "thread-1",
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "steer now", text_elements: [] }],
    });

    client.emit({
      method: "item/started",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        startedAtMs: 1000,
        item: {
          type: "agentMessage",
          id: "item-1",
          text: "",
          phase: null,
          memoryCitation: null,
        },
      },
    });
    client.emit({
      method: "item/agentMessage/delta",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        itemId: "item-1",
        delta: "answer",
      },
    });
    client.emit({
      method: "item/completed",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        completedAtMs: 2000,
        item: {
          type: "agentMessage",
          id: "item-1",
          text: "answer",
          phase: null,
          memoryCitation: null,
        },
      },
    });
    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: turn("turn-1", "completed") },
    });

    const events = await eventsPromise;
    expect(events.map((event) => (event as { type: string }).type)).toEqual([
      "session",
      "text_start",
      "text_delta",
      "assistant_message",
      "text_end",
      "complete",
    ]);
    expect(events[3]).toMatchObject({
      type: "assistant_message",
      content: "answer",
      _final_for_live_stream: true,
    });
    await expect(adapter.intervene({ prompt: "late" })).resolves.toEqual({
      status: "not_delivered",
      mechanism: "active_turn",
      reason: "no_active_turn",
      message: "No active Codex app-server turn",
    });
  });

  it("emits V6 context usage immediately before complete", async () => {
    const { adapter, client } = makeAdapter(new FakeClient(), () => MODEL_CATALOG);
    const framesPromise = (async () => {
      const frames = [];
      for await (const frame of adapter.executeFrames({ prompt: "hello", model: "codex-model-c" })) {
        frames.push(frame);
      }
      return frames;
    })();
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));

    client.emit({
      method: "turn/started",
      params: { threadId: "thread-1", turn: turn("turn-1") },
    });
    client.emit({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        tokenUsage: {
          total: {
            totalTokens: 14_129,
            inputTokens: 14_124,
            cachedInputTokens: 12_288,
            cacheWriteInputTokens: 0,
            outputTokens: 5,
            reasoningOutputTokens: 0,
          },
          last: {
            totalTokens: 14_129,
            inputTokens: 14_124,
            cachedInputTokens: 12_288,
            cacheWriteInputTokens: 0,
            outputTokens: 5,
            reasoningOutputTokens: 0,
          },
          modelContextWindow: 258_400,
        },
      },
    } as never);
    client.emit({
      method: "turn/completed",
      params: {
        threadId: "thread-1",
        turn: {
          ...turn("turn-1", "completed"),
          items: [{ type: "agentMessage", id: "msg-final", text: "OK" }],
        },
      },
    });

    const frames = await framesPromise;
    const events = frames
      .filter((frame) => frame.kind === "engine_event")
      .map((frame) => frame.payload as SSEEventPayload);
    const usageIndex = events.findIndex((event) => event.type === "context_usage");
    const completeIndex = events.findIndex((event) => event.type === "complete");
    expect(usageIndex).toBeGreaterThanOrEqual(0);
    expect(completeIndex).toBe(usageIndex + 1);
    expect(events[usageIndex]).toMatchObject({
      type: "context_usage",
      used_tokens: 14_129,
      max_tokens: 258_400,
      percent: 5.5,
    });
    expect(events[completeIndex]).toMatchObject({
      type: "complete",
      usage: {
        input_tokens: 14_124,
        cached_input_tokens: 12_288,
        output_tokens: 5,
        reasoning_output_tokens: 0,
      },
      model: "codex-model-c",
      turn_cost_usd: 0.00799,
    });
  });

  it("keeps two child threads outside the root stream until the root turn completes", async () => {
    const { adapter, client } = makeAdapter();
    const eventsPromise = drain(adapter.execute({ prompt: "root work" }));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));

    client.emit({
      method: "turn/started",
      params: { threadId: "child-a", turn: turn("child-a-turn") },
    });
    client.emit({
      method: "item/completed",
      params: {
        threadId: "child-a",
        turnId: "child-a-turn",
        item: { type: "agentMessage", id: "child-answer", text: "child final" },
      },
    });
    client.emit({
      method: "turn/started",
      params: { threadId: "child-b", turn: turn("child-b-turn") },
    });
    client.emit({
      method: "error",
      params: {
        threadId: "child-b",
        turnId: "child-b-turn",
        willRetry: false,
        error: { message: "child failed" },
      },
    });
    client.emit({
      method: "turn/completed",
      params: { threadId: "child-a", turn: turn("child-a-turn", "completed") },
    });

    await expect(adapter.intervene({ prompt: "continue root" })).resolves.toEqual({
      status: "delivered",
      mechanism: "active_turn",
    });
    expect(client.steerTurn).toHaveBeenLastCalledWith({
      threadId: "thread-1",
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "continue root", text_elements: [] }],
    });

    client.emit({
      method: "item/started",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        item: {
          type: "commandExecution",
          id: "root-command",
          command: "verify root",
          status: "inProgress",
        },
      },
    });
    client.emit({
      method: "item/completed",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        item: {
          type: "commandExecution",
          id: "root-command",
          command: "verify root",
          status: "completed",
          aggregatedOutput: "root tool result",
          exitCode: 0,
        },
      },
    });
    client.emit({
      method: "item/started",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        item: { type: "agentMessage", id: "root-answer", text: "" },
      },
    });
    client.emit({
      method: "item/completed",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        item: { type: "agentMessage", id: "root-answer", text: "root final" },
      },
    });
    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: turn("turn-1", "completed") },
    });

    const events = await eventsPromise;
    expect(events.map((event) => (event as { type: string }).type)).toEqual([
      "session",
      "tool_start",
      "tool_result",
      "text_start",
      "assistant_message",
      "text_end",
      "complete",
    ]);
    expect(events.some((event) => (
      (event as { thread_id?: string }).thread_id?.startsWith("child-") ?? false
    ))).toBe(false);
    expect(events.filter((event) => (event as { type?: string }).type === "complete"))
      .toHaveLength(1);
  });

  it("waits for authoritative thread responses and resets scope between execute and resume", async () => {
    const client = new FakeClient();
    const startedThread = deferred<ThreadStartResponse>();
    const startedTurn = deferred<TurnStartResponse>();
    client.startThread.mockReturnValueOnce(startedThread.promise);
    client.startTurn.mockReturnValueOnce(startedTurn.promise);
    const { adapter } = makeAdapter(client);

    const firstEventsPromise = drain(adapter.execute({ prompt: "first" }));
    await vi.waitFor(() => expect(client.startThread).toHaveBeenCalledTimes(1));
    client.emit({ method: "thread/started", params: { thread: { id: "child-before-root" } } });
    client.emit({
      method: "turn/completed",
      params: {
        threadId: "child-before-root",
        turn: turn("child-before-root-turn", "completed"),
      },
    });

    startedThread.resolve(threadResponse("thread-1"));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));
    client.emit({
      method: "turn/started",
      params: { threadId: "thread-1", turn: turn("turn-1") },
    });
    await expect(adapter.intervene({ prompt: "during first" })).resolves.toEqual({
      status: "delivered",
      mechanism: "active_turn",
    });
    startedTurn.resolve({ turn: turn("turn-1") });
    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: turn("turn-1", "completed") },
    });
    await expect(firstEventsPromise).resolves.toEqual([
      expect.objectContaining({ type: "session", session_id: "thread-1" }),
      expect.objectContaining({ type: "progress", thread_id: "thread-1", turn_id: "turn-1" }),
      expect.objectContaining({ type: "complete", thread_id: "thread-1", turn_id: "turn-1" }),
    ]);

    const resumedThread = deferred<ThreadResumeResponse>();
    client.resumeThread.mockReturnValueOnce(resumedThread.promise);
    client.startTurn.mockResolvedValueOnce({ turn: turn("turn-2") });
    client.steerTurn.mockResolvedValueOnce({ turnId: "turn-2" });
    const resumedEventsPromise = drain(
      adapter.execute({ prompt: "second", resumeSessionId: "thread-1" }),
    );
    await vi.waitFor(() => expect(client.resumeThread).toHaveBeenCalledTimes(1));

    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: turn("turn-1", "completed") },
    });
    client.emit({
      method: "error",
      params: {
        threadId: "child-before-resume",
        willRetry: false,
        error: { message: "foreign before resume response" },
      },
    });
    resumedThread.resolve(threadResponse("thread-1"));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(2));

    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: turn("turn-1", "completed") },
    });
    await expect(adapter.intervene({ prompt: "during second" })).resolves.toEqual({
      status: "delivered",
      mechanism: "active_turn",
    });
    expect(client.steerTurn).toHaveBeenLastCalledWith({
      threadId: "thread-1",
      expectedTurnId: "turn-2",
      input: [{ type: "text", text: "during second", text_elements: [] }],
    });
    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: turn("turn-2", "completed") },
    });

    await expect(resumedEventsPromise).resolves.toEqual([
      expect.objectContaining({ type: "complete", thread_id: "thread-1", turn_id: "turn-2" }),
    ]);
  });

  it("does not reopen intervention when root terminal beats the turn/start response", async () => {
    const client = new FakeClient();
    const startedTurn = deferred<TurnStartResponse>();
    client.startTurn.mockReturnValueOnce(startedTurn.promise);
    const { adapter } = makeAdapter(client);
    const iterator = adapter.execute({ prompt: "terminal before response" })[
      Symbol.asyncIterator
    ]();
    const firstEventPromise = iterator.next();

    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));
    client.emit({
      method: "turn/started",
      params: { threadId: "thread-1", turn: turn("turn-1") },
    });
    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: turn("turn-1", "completed") },
    });

    startedTurn.resolve({ turn: turn("turn-1") });
    const firstEvent = await firstEventPromise;
    expect(firstEvent).toEqual({
      done: false,
      value: expect.objectContaining({ type: "session", session_id: "thread-1" }),
    });
    await expect(adapter.intervene({ prompt: "too late" })).resolves.toEqual({
      status: "not_delivered",
      mechanism: "active_turn",
      reason: "no_active_turn",
      message: "No active Codex app-server turn",
    });

    const remaining: SSEEventPayload[] = [];
    for (;;) {
      const result = await iterator.next();
      if (result.done) break;
      remaining.push(result.value);
    }
    expect(remaining).toEqual([
      expect.objectContaining({ type: "progress", thread_id: "thread-1", turn_id: "turn-1" }),
      expect.objectContaining({ type: "complete", thread_id: "thread-1", turn_id: "turn-1" }),
    ]);
    expect(client.steerTurn).not.toHaveBeenCalled();

    client.resumeThread.mockResolvedValueOnce(threadResponse("thread-1"));
    client.startTurn.mockResolvedValueOnce({ turn: turn("turn-2") });
    client.steerTurn.mockResolvedValueOnce({ turnId: "turn-2" });
    const resumedEventsPromise = drain(
      adapter.execute({ prompt: "next", resumeSessionId: "thread-1" }),
    );
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(2));
    await expect(adapter.intervene({ prompt: "during next" })).resolves.toEqual({
      status: "delivered",
      mechanism: "active_turn",
    });
    expect(client.steerTurn).toHaveBeenLastCalledWith({
      threadId: "thread-1",
      expectedTurnId: "turn-2",
      input: [{ type: "text", text: "during next", text_elements: [] }],
    });
    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: turn("turn-2", "completed") },
    });
    await expect(resumedEventsPromise).resolves.toEqual([
      expect.objectContaining({ type: "complete", thread_id: "thread-1", turn_id: "turn-2" }),
    ]);
  });

  it("keeps a Codex turn open for hours after turn/start acknowledges it", async () => {
    vi.useFakeTimers();
    try {
      const { adapter, client } = makeAdapter();
      const eventsPromise = drain(adapter.execute({ prompt: "overnight work" }));
      await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));

      await vi.advanceTimersByTimeAsync(12 * 60 * 60_000);
      expect(client.interruptTurn).not.toHaveBeenCalled();

      client.emit({
        method: "turn/completed",
        params: { threadId: "thread-1", turn: turn("turn-1", "completed") },
      });
      await expect(eventsPromise).resolves.toContainEqual(
        expect.objectContaining({ type: "complete" }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects known and future server requests without leaving Codex waiting", async () => {
    const { adapter, client } = makeAdapter();
    const eventsPromise = drain(adapter.execute({ prompt: "hello" }));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));

    client.emitServerRequest({
      id: "srv-user-input",
      method: "item/tool/requestUserInput",
      params: { prompt: "continue?" },
    });
    client.emitServerRequest({
      id: "srv-future",
      method: "future/server/request",
      params: {},
    });

    await vi.waitFor(() => expect(client.rejectServerRequest).toHaveBeenCalledTimes(2));
    expect(client.rejectServerRequest).toHaveBeenNthCalledWith(1, "srv-user-input", {
      code: -32000,
      message:
        "Unsupported Codex app-server server request: item/tool/requestUserInput",
    });
    expect(client.rejectServerRequest).toHaveBeenNthCalledWith(2, "srv-future", {
      code: -32000,
      message: "Unsupported Codex app-server server request: future/server/request",
    });

    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: turn("turn-1", "completed") },
    });
    const events = await eventsPromise;
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "debug",
          message:
            "Rejected Codex app-server server request: item/tool/requestUserInput",
          raw_event_type: "item/tool/requestUserInput",
        }),
        expect.objectContaining({
          type: "debug",
          message:
            "Rejected Codex app-server server request: future/server/request",
          raw_event_type: "future/server/request",
        }),
      ]),
    );
  });

  it("surfaces server-request rejection send failures as fatal engine errors", async () => {
    const client = new FakeClient();
    client.rejectServerRequest.mockRejectedValueOnce(new Error("response write failed"));
    const { adapter } = makeAdapter(client);
    const executionPromise = drainFailure(adapter.execute({ prompt: "hello" }));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));

    client.emitServerRequest({
      id: "srv-failed-response",
      method: "future/server/request",
      params: {},
    });

    const { events, error } = await executionPromise;
    expect(events.at(-1)).toMatchObject({
      type: "error",
      message: "response write failed",
      fatal: true,
    });
    expect(error).toEqual(new Error("response write failed"));
    await expect(adapter.codexDetachedCommandActivity()).resolves.toMatchObject({
      activeForegroundCount: 0,
    });
  });

  it("yields initialization failures once, then throws them to recovery", async () => {
    const client = new FakeClient();
    client.initialize.mockRejectedValueOnce(new Error("initialize failed"));
    const { adapter } = makeAdapter(client);

    const { events, error } = await drainFailure(adapter.execute({ prompt: "hello" }));

    expect(events).toEqual([
      expect.objectContaining({
        type: "error",
        message: "initialize failed",
        fatal: true,
      }),
    ]);
    expect(error).toEqual(new Error("initialize failed"));
  });

  it("clears provisional foreground ownership when turn/start rejects", async () => {
    const client = new FakeClient();
    client.startTurn.mockRejectedValueOnce(new Error("turn start failed"));
    const { adapter } = makeAdapter(client);

    const { error } = await drainFailure(adapter.execute({ prompt: "hello" }));

    expect(error).toEqual(new Error("turn start failed"));
    await expect(adapter.codexDetachedCommandActivity()).resolves.toMatchObject({
      activeForegroundCount: 0,
      detachedRunningCount: 0,
      retainedTerminalResultCount: 0,
    });
  });

  it("yields client transport errors once, then throws them to recovery", async () => {
    const { adapter, client } = makeAdapter();
    const executionPromise = drainFailure(adapter.execute({ prompt: "hello" }));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));

    client.emit({
      method: "item/started",
      params: {
        threadId: "thread-1", turnId: "turn-1",
        item: {
          type: "commandExecution", id: "command-before-error",
          command: "sleep 45", status: "inProgress",
        },
      },
    });

    client.fail(new Error("transport failed"));

    const { events, error } = await executionPromise;
    expect(events.at(-1)).toMatchObject({
      type: "error",
      message: "transport failed",
      fatal: true,
    });
    expect(error).toEqual(new Error("transport failed"));
    await expect(adapter.codexDetachedCommandActivity()).resolves.toMatchObject({
      activeForegroundCount: 0,
      detachedRunningCount: 1,
    });
  });

  it("resumes existing thread without emitting a duplicate session event", async () => {
    const { adapter, client } = makeAdapter();
    const eventsPromise = drain(
      adapter.execute({ prompt: "resume", resumeSessionId: "thread-existing" }),
    );

    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));
    expect(client.startThread).not.toHaveBeenCalled();
    expect(client.resumeThread).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: "thread-existing",
        cwd: "/work",
        runtimeWorkspaceRoots: ["/work"],
        persistExtendedHistory: false,
      }),
    );
    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-existing", turn: turn("turn-1", "completed") },
    });

    const events = await eventsPromise;
    expect(events.map((event) => (event as { type: string }).type)).toEqual([
      "complete",
    ]);
  });

  it("reports the writer lock when another Codex app has the thread open", async () => {
    const client = new FakeClient();
    client.resumeThread.mockRejectedValueOnce(new AppServerRpcError(
      "thread/resume failed: thread already has an active writer",
      { code: -32600, requestId: "req-resume" },
    ));
    const { adapter } = makeAdapter(client);
    const events = adapter.execute({ prompt: "resume", resumeSessionId: "thread-locked" })
      [Symbol.asyncIterator]();
    const first = await events.next();
    expect(first.value).toMatchObject({
      type: "error",
      fatal: true,
      error_code: "codex_active_writer",
      message: expect.stringContaining("Another Codex process or app"),
    });
    await expect(events.next()).rejects.toThrow("holds its writer lock");
    expect(client.startTurn).not.toHaveBeenCalled();
  });

  it("resume no-rollout RPC error ends gracefully without yielding a fatal error event", async () => {
    const client = new FakeClient();
    client.resumeThread.mockRejectedValueOnce(
      new AppServerRpcError(
        "thread/resume failed: no rollout found for thread id thread-missing (code -32600)",
        { code: -32600, requestId: "req-resume" },
      ),
    );
    const { adapter } = makeAdapter(client);

    const events = await drain(
      adapter.execute({ prompt: "resume", resumeSessionId: "thread-missing" }),
    );

    expect(client.resumeThread).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: "thread-missing" }),
    );
    expect(client.startTurn).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("intervene returns no_active_turn before execute and failed on RPC error", async () => {
    const client = new FakeClient();
    client.steerTurn.mockRejectedValueOnce(
      new AppServerRpcError("transport closed", {
        code: -32000,
        requestId: "req-1",
      }),
    );
    const { adapter } = makeAdapter(client);

    await expect(adapter.intervene({ prompt: "before" })).resolves.toEqual({
      status: "not_delivered",
      mechanism: "active_turn",
      reason: "no_active_turn",
      message: "No active Codex app-server turn",
    });

    const eventsPromise = drain(adapter.execute({ prompt: "hello" }));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));
    await expect(adapter.intervene({ prompt: "during" })).resolves.toEqual({
      status: "not_delivered",
      mechanism: "active_turn",
      reason: "failed",
      message: "transport closed",
    });
    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: turn("turn-1", "completed") },
    });
    await eventsPromise;
  });

  it("interrupt delegates to app-server turn/interrupt only when a turn is active", async () => {
    const { adapter, client } = makeAdapter();
    await expect(adapter.interrupt()).resolves.toBe(false);

    const eventsPromise = drain(adapter.execute({ prompt: "hello" }));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));

    await expect(adapter.interrupt()).resolves.toBe(true);
    expect(client.interruptTurn).toHaveBeenCalledWith({
      threadId: "thread-1",
      turnId: "turn-1",
    });

    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: turn("turn-1", "interrupted") },
    });
    await eventsPromise;
  });

  it("sends an interrupt requested during turn/start as soon as the turn is known", async () => {
    const { adapter, client } = makeAdapter();
    const turnStarted = deferred<TurnStartResponse>();
    client.startTurn.mockReturnValueOnce(turnStarted.promise);
    const eventsPromise = drain(adapter.execute({ prompt: "interrupt during startup" }));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledOnce());

    await expect(adapter.interrupt()).resolves.toBe(true);
    expect(client.interruptTurn).not.toHaveBeenCalled();

    turnStarted.resolve({ turn: turn("turn-1") });
    await vi.waitFor(() => expect(client.interruptTurn).toHaveBeenCalledOnce());
    expect(client.interruptTurn).toHaveBeenCalledWith({
      threadId: "thread-1",
      turnId: "turn-1",
    });
    client.emit({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: turn("turn-1", "interrupted") },
    });
    await eventsPromise;
  });

  it("transport close during execute yields fatal error and close() is idempotent", async () => {
    const { adapter, client } = makeAdapter();
    const executionPromise = drainFailure(adapter.execute({ prompt: "hello" }));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));

    client.emit({
      method: "item/started",
      params: {
        threadId: "thread-1", turnId: "turn-1",
        item: {
          type: "commandExecution", id: "command-before-close",
          command: "sleep 45", status: "inProgress",
        },
      },
    });

    client.closeWith(new Error("process exited"));

    const { events, error } = await executionPromise;
    expect(events.at(-1)).toMatchObject({
      type: "error",
      message: "process exited",
      fatal: true,
    });
    expect(error).toEqual(new Error("process exited"));
    await expect(adapter.codexDetachedCommandActivity()).resolves.toMatchObject({
      activeForegroundCount: 0,
      detachedRunningCount: 0,
      retainedTerminalResultCount: 0,
    });

    await adapter.close();
    await adapter.close();
    expect(client.close).toHaveBeenCalledTimes(1);
  });

  it("adapter close during execute ends the active queue without adding a fatal error", async () => {
    const { adapter, client } = makeAdapter();
    const eventsPromise = drain(adapter.execute({ prompt: "hello" }));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));

    await adapter.close();

    const events = await eventsPromise;
    expect(events.map((event) => (event as { type: string }).type)).toEqual(["session"]);
    expect(events.some((event) => (event as { type: string }).type === "error")).toBe(false);
    expect(client.close).toHaveBeenCalledTimes(1);
    await expect(adapter.intervene({ prompt: "late" })).resolves.toEqual({
      status: "not_delivered",
      mechanism: "active_turn",
      reason: "no_active_turn",
      message: "No active Codex app-server turn",
    });
  });

  it("close during initialize prevents follow-up thread and turn RPCs", async () => {
    const client = new FakeClient();
    const initialized = deferred<InitializeResponse>();
    client.initialize.mockReturnValueOnce(initialized.promise);
    const { adapter } = makeAdapter(client);

    const eventsPromise = drain(adapter.execute({ prompt: "hello" }));
    await vi.waitFor(() => expect(client.initialize).toHaveBeenCalledTimes(1));

    await adapter.close();
    initialized.resolve(initializeResponse());

    const events = await eventsPromise;
    expect(events).toEqual([]);
    expect(client.startThread).not.toHaveBeenCalled();
    expect(client.resumeThread).not.toHaveBeenCalled();
    expect(client.startTurn).not.toHaveBeenCalled();
  });

  it("close during thread start prevents the turn RPC", async () => {
    const client = new FakeClient();
    const startedThread = deferred<ThreadStartResponse>();
    client.startThread.mockReturnValueOnce(startedThread.promise);
    const { adapter } = makeAdapter(client);

    const eventsPromise = drain(adapter.execute({ prompt: "hello" }));
    await vi.waitFor(() => expect(client.startThread).toHaveBeenCalledTimes(1));

    await adapter.close();
    startedThread.resolve(threadResponse("thread-1"));

    const events = await eventsPromise;
    expect(events).toEqual([]);
    expect(client.startTurn).not.toHaveBeenCalled();
  });

  it("close during turn start suppresses close-induced RPC errors", async () => {
    const client = new FakeClient();
    const startedTurn = deferred<TurnStartResponse>();
    client.startTurn.mockReturnValueOnce(startedTurn.promise);
    const { adapter } = makeAdapter(client);

    const eventsPromise = drain(adapter.execute({ prompt: "hello" }));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(1));

    await adapter.close();
    startedTurn.reject(new Error("transport closed"));

    const events = await eventsPromise;
    expect(events.map((event) => (event as { type: string }).type)).toEqual(["session"]);
    expect(events.some((event) => (event as { type: string }).type === "error")).toBe(false);
  });
});

describe("CodexAppServerEngineAdapter shell hook", () => {
  async function runTurn(
    adapter: CodexAppServerEngineAdapter,
    client: FakeClient,
    resumeSessionId?: string,
  ): Promise<void> {
    const turns = client.startTurn.mock.calls.length;
    const execution = drain(adapter.execute({
      prompt: "run",
      ...(resumeSessionId ? { resumeSessionId } : {}),
    }));
    await vi.waitFor(() => expect(client.startTurn).toHaveBeenCalledTimes(turns + 1));
    client.emit({
      method: "turn/completed",
      params: { threadId: resumeSessionId ?? "thread-1", turn: turn("turn-1", "completed") },
    });
    await execution;
  }

  it("keeps the thread requests unchanged for an agent without shell rules", async () => {
    const { adapter, client } = makeAdapter();
    client.resumeThread.mockResolvedValueOnce(threadResponse("thread-1"));

    await runTurn(adapter, client);
    await runTurn(adapter, client, "thread-1");

    expect(client.listHooks).not.toHaveBeenCalled();
    expect(client.startThread.mock.calls[0]?.[0]).toStrictEqual(
      buildThreadStartParams({ prompt: "run" }, "/work", undefined, "http://127.0.0.1:3106/mcp/internal"),
    );
    expect(client.resumeThread.mock.calls[0]?.[0]).toStrictEqual(buildThreadResumeParams(
      { prompt: "run", resumeSessionId: "thread-1" }, "/work", undefined, "http://127.0.0.1:3106/mcp/internal",
    ));
  });

  it("trusts its own PreToolUse hook on thread start and resume", async () => {
    const policy = codexShellPolicy({ disallowed_tools: ["Bash(gh pr merge:*)"] })!;
    const shellHook = { policy, directory: makeTempDirSync("codex-adapter-hook-") };
    const { command } = installCodexShellHook(shellHook);
    const client = new FakeClient();
    const entry = {
      key: "/<session-flags>/config.toml:pre_tool_use:0:0",
      eventName: "preToolUse",
      command,
      source: "sessionFlags",
      currentHash: "sha256:current",
      enabled: true,
      trustStatus: "untrusted",
    };
    client.listHooks.mockResolvedValue({
      data: [{ cwd: "/work", hooks: [{ ...entry, key: "user:0", source: "user" }, entry] }],
    });
    client.resumeThread.mockResolvedValueOnce(threadResponse("thread-1"));
    const adapter = new CodexAppServerEngineAdapter(
      { workspaceDir: "/work", internalMcpUrl: "http://127.0.0.1:3106/mcp/internal", client, shellHook },
      pino({ level: "silent" }),
    );

    await runTurn(adapter, client);
    await runTurn(adapter, client, "thread-1");

    const state = { [entry.key]: { enabled: true, trusted_hash: "sha256:current" } };
    expect(client.listHooks).toHaveBeenCalledWith({ cwds: ["/work"] });
    expect(client.startThread.mock.calls[0]?.[0].config).toMatchObject({ "hooks.state": state });
    expect(client.resumeThread.mock.calls[0]?.[0].config).toMatchObject({ "hooks.state": state });
    expect(client.startThread.mock.calls[0]?.[0].config).not.toHaveProperty("hooks");
  });
});
