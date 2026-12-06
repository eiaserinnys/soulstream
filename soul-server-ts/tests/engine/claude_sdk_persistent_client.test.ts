import type {
  Options as ClaudeSdkOptions,
  Query as ClaudeSdkQuery,
  SDKMessage,
  SessionMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import {
  ClaudeEngineAdapter,
  ClaudeSdkClient,
} from "../../src/engine/claude_adapter.js";
import { ClaudeSessionClientRegistry } from "../../src/engine/claude_session_client_registry.js";
import { ClaudeAccountService } from "../../src/claude_accounts/index.js";
import type { ClaudeAccountTurnState } from "../../src/engine/claude_account_pool.js";
import type { ClaudeSdkQueryParams } from "../../src/engine/claude_sdk_client.js";
import type { ClaudeSdkClientConfig } from "../../src/engine/claude_sdk_client_config.js";
import { findClaudeDeliveryTranscriptReceipt } from
  "../../src/engine/claude_delivery_transcript_receipt.js";
import { readClaudeResultReceiptMetadata } from
  "../../src/engine/claude_result_receipt_metadata.js";
import { buildDeliveryInputUuid } from "@soulstream/wire-schema/delivery";
import { createSilentLogger, deferred } from "../helpers/claude_runner_test_helpers.js";
import {
  abortSignal,
  collect,
  collectRemaining,
  collectSse,
  makeHarness,
  runOptions,
  sdkAssistantText,
  sdkCommandLifecycle,
  sdkInit,
  sdkInterruptedResult,
  sdkResult,
  sdkTaskNotificationInput,
  sdkTaskNotificationResult,
} from "./claude_sdk_persistent_test_harness.js";
import contextUsageFixture from "./claude_context_usage_after_compact.fixture.json" with { type: "json" };

const silentLogger = createSilentLogger();
const CONTINUATION_PROMPT =
  "계정 한도로 직전 응답이 끊겼습니다. 이미 끝낸 도구 작업은 반복하지 말고 남은 작업을 이어서 하세요.";
const DELAYED_EXIT_CHILD_SCRIPT =
  "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 100)); setInterval(() => {}, 1000);";
const SIGUSR1_EXIT_CHILD_SCRIPT =
  "process.on('SIGTERM', () => {}); process.on('SIGUSR1', () => process.exit(0)); require('node:fs').writeFileSync(process.env.CHILD_READY_FILE, 'ready'); setInterval(() => {}, 1000);";
const NO_ACTIVE_TURN = {
  status: "not_delivered",
  mechanism: "interrupt_then_next_turn",
  reason: "no_active_turn",
} as const;

type Harness = ReturnType<typeof makeHarness>;
type TurnOptions = Parameters<ClaudeSdkClient["runPersistent"]>[0];
type AccountRateLimitRequest = {
  sessionId?: string;
  inputUuid: string;
  inputDelivery: "not_sent" | "ambiguous" | "delivered";
};

function setup(
  config: ClaudeSdkClientConfig = {},
  harnessOptions: Parameters<typeof makeHarness>[0] = {},
) {
  const harness = makeHarness(harnessOptions);
  const client = new ClaudeSdkClient(
    { query: harness.queryFn, detachedEventSink: harness.detached, ...config },
    silentLogger,
  );
  return { harness, client };
}

function countingClient(
  harness: Harness,
  config: ClaudeSdkClientConfig = {},
  logger = silentLogger,
) {
  let calls = 0;
  const client = new ClaudeSdkClient({
    query: (params) => {
      calls += 1;
      return harness.queryFn(params);
    },
    ...config,
  }, logger);
  return { client, queryCalls: () => calls };
}

function sequencedClient(harnesses: Harness[], config: ClaudeSdkClientConfig = {}) {
  let calls = 0;
  const client = new ClaudeSdkClient({
    query: (params) => harnesses[calls++]!.queryFn(params),
    ...config,
  }, silentLogger);
  return { client, queryCalls: () => calls };
}

function fatalBlockingClient() {
  const harnesses = [makeHarness(), makeHarness()];
  const fatalBlocked = deferred();
  const fatalSeen = deferred();
  const { client, queryCalls } = sequencedClient(harnesses, {
    detachedEventSink: async (event) => {
      if (event.type === "error" && event.errorCode === "claude_persistent_query_failed") {
        fatalSeen.resolve();
        await fatalBlocked.promise;
      }
    },
  });
  return {
    harnesses,
    client,
    queryCalls,
    fatalSeen: fatalSeen.promise,
    unblockFatal: () => fatalBlocked.resolve(),
  };
}

function trackedOptions(
  prompt: string,
  env: Record<string, string> = { CLAUDE_CONFIG_DIR: "/accounts/a" },
) {
  return {
    ...runOptions(prompt),
    model: "claude-sonnet-4.5",
    trackChildExit: true,
    env,
  };
}

function followupOptions(prompt: string, id?: string) {
  return {
    ...runOptions(prompt),
    turnOrigin: { kind: "runtime_followup" as const, ...(id === undefined ? {} : { id }) },
  };
}

async function startTurn(client: ClaudeSdkClient, harness: Harness, options: TurnOptions) {
  const turn = collect(client.runPersistent(options, abortSignal()));
  const input = await harness.nextInput();
  return { turn, input };
}

async function completeTurn(
  client: ClaudeSdkClient,
  harness: Harness,
  options: TurnOptions,
  result: string,
) {
  const { turn, input } = await startTurn(client, harness, options);
  harness.push(sdkResult("sdk-session", input.uuid, result));
  await turn;
  return input;
}

function turnTimeoutError() {
  return expect.objectContaining({
    type: "error",
    fatal: true,
    errorCode: "claude_persistent_turn_timeout",
  });
}

function completeEvent(result: string) {
  return expect.objectContaining({ type: "complete", result });
}

async function expectCompletedTurn(
  client: ClaudeSdkClient,
  harness: Harness,
  options: TurnOptions,
  result: string,
) {
  const { turn, input } = await startTurn(client, harness, options);
  harness.push(sdkResult("sdk-session", input.uuid, result));
  await expect(turn).resolves.toContainEqual(completeEvent(result));
}

async function expectSuccessorTurn(
  client: ClaudeSdkClient,
  harness: Harness,
  prompt: string,
  inputUuid: string,
) {
  const { turn, input } = await startTurn(client, harness, { ...runOptions(prompt), inputUuid });
  expect(input.uuid).toBe(inputUuid);
  harness.push(sdkResult("sdk-session", input.uuid, "successor done"));
  await expect(turn).resolves.toContainEqual(completeEvent("successor done"));
}

async function startEchoedFollowup(
  prompt: string,
  id: string | undefined,
  config: ClaudeSdkClientConfig,
) {
  const { harness, client } = setup(config);
  const { turn, input } = await startTurn(client, harness, followupOptions(prompt, id));
  harness.push(input as SDKMessage);
  return { harness, client, turn, input };
}

async function startForegroundAgentTurn(prompt: string, inactivityTimeoutMs: number) {
  const { harness, client } = setup({
    persistentTurnInactivityTimeoutMs: inactivityTimeoutMs,
  });
  const { turn, input } = await startTurn(client, harness, runOptions(prompt));
  harness.push(input as SDKMessage);
  harness.push(sdkForegroundAgentToolStart("agent-start", "toolu-agent"));
  harness.push(sdkTaskStarted("task-agent", "toolu-agent"));
  await vi.advanceTimersByTimeAsync(0);
  return { harness, client, turn, input };
}

function persistentRegistry(
  client: ClaudeSdkClient,
  limits = { idleTtlMs: 300_000, maxEntries: 16 },
) {
  const registry = new ClaudeSessionClientRegistry(() => client, limits);
  const createEngine = () => new ClaudeEngineAdapter(
    {
      workspaceDir: "/tmp/claude-persistent",
      persistentSessionRegistry: registry,
      processEnv: {},
    },
    silentLogger,
  );
  return { registry, createEngine };
}

function executeSse(
  engine: ClaudeEngineAdapter,
  prompt: string,
  turnOrigin?: Parameters<ClaudeEngineAdapter["execute"]>[0]["turnOrigin"],
) {
  return collectSse(engine.execute({
    agentSessionId: "agent-session",
    prompt,
    ...(turnOrigin ? { turnOrigin } : {}),
  }));
}

function spawnTestChild(
  params: ClaudeSdkQueryParams,
  script: string,
  env: Record<string, string | undefined> = process.env,
): ChildProcess {
  const spawnHook = (params.options as ClaudeSdkOptions).spawnClaudeCodeProcess;
  if (!spawnHook) throw new Error("pool mode did not install the Claude process hook");
  return spawnHook({
    command: process.execPath,
    args: ["-e", script],
    cwd: process.cwd(),
    env,
    signal: new AbortController().signal,
  }) as unknown as ChildProcess;
}

function queryWithClose(query: ClaudeSdkQuery, close: () => void): ClaudeSdkQuery {
  return {
    close,
    interrupt: () => query.interrupt(),
    backgroundTasks: (toolUseId?: string) => query.backgroundTasks(toolUseId),
    stopTask: (taskId: string) => query.stopTask(taskId),
    [Symbol.asyncIterator]: () => query[Symbol.asyncIterator](),
  } as unknown as ClaudeSdkQuery;
}

function switchWithContinuation(continuationUuid: string) {
  return vi.fn(async (request: AccountRateLimitRequest) => ({
    kind: "switch" as const,
    options: {
      env: { CLAUDE_CONFIG_DIR: "/accounts/b" },
      inputUuid: continuationUuid,
      prompt: CONTINUATION_PROMPT,
      resumeSessionId: request.sessionId,
    },
  }));
}

async function runStopFailureHook(harness: Harness, sessionId?: string) {
  const stopFailureHook = harness.captured[0]?.options?.hooks?.StopFailure?.[0]?.hooks[0];
  await stopFailureHook?.(
    {
      hook_event_name: "StopFailure",
      ...(sessionId === undefined ? {} : { session_id: sessionId }),
      error: "rate_limit",
    } as never,
    undefined,
    { signal: new AbortController().signal },
  );
}

function sdkRejectedRateLimit(
  uuid: string,
  sessionId: string | undefined,
  info: Record<string, unknown>,
): SDKMessage {
  return {
    type: "rate_limit_event",
    uuid,
    ...(sessionId === undefined ? {} : { session_id: sessionId }),
    rate_limit_info: { status: "rejected", ...info },
  } as unknown as SDKMessage;
}

function sdkResultWith(
  sessionId: string,
  userMessageUuid: string | undefined,
  result: string,
  overrides: Record<string, unknown>,
): SDKMessage {
  return {
    ...sdkResult(sessionId, userMessageUuid, result),
    ...overrides,
  } as unknown as SDKMessage;
}

function sdkSonnetAssistantText(uuid: string, text: string): SDKMessage {
  const message = sdkAssistantText(uuid, text) as unknown as Record<string, unknown>;
  (message.message as Record<string, unknown>).model = "claude-sonnet-4.5";
  return message as unknown as SDKMessage;
}

function sdkCompactBoundary(uuid: string): SDKMessage {
  return {
    type: "system",
    subtype: "compact_boundary",
    compact_metadata: { trigger: "manual" },
    uuid,
    session_id: "sdk-session",
  } as unknown as SDKMessage;
}

function warnSpyLogger() {
  const logger = createSilentLogger();
  return { logger, warn: vi.spyOn(logger, "warn") };
}

async function withFakeTimers(run: () => Promise<void>) {
  vi.useFakeTimers();
  try {
    await run();
  } finally {
    vi.useRealTimers();
  }
}

async function expectOnlyPostResultDrain(harness: Harness) {
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(11);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(30 * 60_000);
  expect(harness.interrupt).not.toHaveBeenCalled();
}

async function runPersistentCompact(
  getContextUsage?: () => Promise<unknown>,
  logger = silentLogger,
) {
  const harness = makeHarness(
    getContextUsage === undefined ? {} : { getContextUsage },
  );
  const { client, queryCalls } = countingClient(
    harness,
    { detachedEventSink: harness.detached },
    logger,
  );
  await completeTurn(client, harness, runOptions("first turn"), "first done");

  const compact = client.compact("sdk-session");
  const compactInput = await Promise.race([
    harness.nextInput(),
    compact.then(() => null),
  ]);
  if (compactInput === null) {
    throw new Error("Persistent compact finished before consuming /compact input");
  }
  harness.push(sdkCompactBoundary("persistent-compact-boundary"));
  harness.push(sdkResult("sdk-session", compactInput.uuid, "compacted"));

  return {
    client,
    compactedUsage: await compact,
    queryCalls: queryCalls(),
  };
}

describe("ClaudeSdkClient persistent runtime", () => {
  it("does not create the initial Query when a tracked turn is already aborted", async () => {
    const query = vi.fn(() => {
      throw new Error("aborted pool turn created a Claude Query");
    });
    const client = new ClaudeSdkClient({ query }, silentLogger);
    const controller = new AbortController();
    const iterator = client.runPersistent({
      ...runOptions("aborted before query"),
      model: "claude-sonnet-4.5",
      trackChildExit: true,
      env: { CLAUDE_CONFIG_DIR: "/accounts/a" },
    }, controller.signal)[Symbol.asyncIterator]();

    const pending = iterator.next();
    controller.abort();
    await expect(pending).resolves.toEqual({ done: true, value: undefined });
    expect(query).not.toHaveBeenCalled();
    await client.close();
  });

  it("waits for the previous CLI close before spawning for a different account", async () => {
    const events: string[] = [];
    const harnesses = [makeHarness(), makeHarness()];
    let queryIndex = 0;
    const client = new ClaudeSdkClient({
      query: (params) => {
        const index = queryIndex++;
        events.push(`query-${index + 1}`);
        const child = spawnTestChild(params, DELAYED_EXIT_CHILD_SCRIPT);
        child.once("close", () => events.push(`close-${index + 1}`));
        const query = harnesses[index]!.queryFn(params);
        return queryWithClose(query, () => {
          child.kill("SIGTERM");
          query.close();
        });
      },
    }, silentLogger);

    await completeTurn(client, harnesses[0]!, trackedOptions("first"), "first done");

    const { turn: second, input: secondInput } = await startTurn(
      client,
      harnesses[1]!,
      trackedOptions("second", { CLAUDE_CONFIG_DIR: "/accounts/b" }),
    );
    expect(events.indexOf("close-1")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("close-1")).toBeLessThan(events.indexOf("query-2"));
    harnesses[1]!.push(sdkResult("sdk-session", secondInput.uuid, "second done"));
    await second;
    await client.close();
  });

  it("restarts the persistent Query when only the access token changes between turns", async () => {
    const harnesses = [makeHarness(), makeHarness()];
    const { client } = sequencedClient(harnesses);
    const tokenOptions = (prompt: string, token: string) => trackedOptions(prompt, {
      CLAUDE_CONFIG_DIR: "/sandbox/claude-config",
      CLAUDE_CODE_OAUTH_TOKEN: token,
    });

    await completeTurn(client, harnesses[0]!, tokenOptions("first", "token-a"), "first done");

    const second = collect(
      client.runPersistent(tokenOptions("second", "token-b"), abortSignal()),
    );
    await vi.waitFor(() => expect(harnesses[1]!.captured).toHaveLength(1));
    const secondInput = await harnesses[1]!.nextInput();
    expect(harnesses[0]!.close).toHaveBeenCalledOnce();
    expect(harnesses[1]!.captured[0]?.options?.env).toMatchObject({
      CLAUDE_CONFIG_DIR: "/sandbox/claude-config",
      CLAUDE_CODE_OAUTH_TOKEN: "token-b",
    });
    harnesses[1]!.push(sdkResult("sdk-session", secondInput.uuid, "second done"));
    await second;
    await client.close();
  });

  it.each<[string, Record<string, string>]>([
    [
      "reuses the persistent Query when the access token is unchanged between turns",
      { CLAUDE_CONFIG_DIR: "/sandbox/claude-config", CLAUDE_CODE_OAUTH_TOKEN: "token-a" },
    ],
    [
      "reuses the persistent Query across turns with no credential (full path)",
      { CLAUDE_CONFIG_DIR: "/accounts/a" },
    ],
  ])("%s", async (_name, env) => {
    const harness = makeHarness();
    const { client, queryCalls } = countingClient(harness);

    await completeTurn(client, harness, trackedOptions("first", env), "first done");

    const { turn: second, input: secondInput } = await startTurn(
      client,
      harness,
      trackedOptions("second", { ...env }),
    );
    expect(queryCalls()).toBe(1);
    expect(harness.close).not.toHaveBeenCalled();
    harness.push(sdkResult("sdk-session", secondInput.uuid, "second done"));
    await second;
    await client.close();
  });

  it("reuses the Query and carries second-turn usage across a paired rate-limit account switch", async () => {
    const lifecycle: string[] = [];
    const runtimeEvents: import("../../src/engine/claude_client_event.js").ClaudeClientEvent[] = [];
    const harnesses = [makeHarness({ deferQueryClose: true }), makeHarness()];
    let queryIndex = 0;
    const firstQueryCloseRequested = deferred();
    const continuationUuid = "continuation-b";
    const client = new ClaudeSdkClient({
      runtimeEventSink: async (event) => {
        runtimeEvents.push(event);
        return true;
      },
      query: (params) => {
        const index = queryIndex++;
        lifecycle.push(`query-${index + 1}`);
        const child = spawnTestChild(params, DELAYED_EXIT_CHILD_SCRIPT);
        child.once("close", () => lifecycle.push(`child-close-${index + 1}`));
        const query = harnesses[index]!.queryFn(params);
        return queryWithClose(query, () => {
          lifecycle.push(`query-close-${index + 1}`);
          if (index === 0) firstQueryCloseRequested.resolve();
          child.kill("SIGTERM");
          query.close();
        });
      },
    }, silentLogger);
    const onAccountRateLimit = switchWithContinuation(continuationUuid);

    const { turn: firstTurn, input: firstInput } = await startTurn(client, harnesses[0]!, {
      ...trackedOptions("first successful turn"),
      inputUuid: "first-successful-turn",
      onAccountRateLimit,
    });
    expect(firstInput.message.content).toBe("first successful turn");
    harnesses[0]!.push(sdkInit("same-claude-session"));
    harnesses[0]!.push(sdkResultWith("same-claude-session", firstInput.uuid, "first done", {
      usage: { input_tokens: 5, output_tokens: 1 },
    }));
    await firstTurn;
    expect(queryIndex).toBe(1);

    const { turn: output, input: originalInput } = await startTurn(client, harnesses[0]!, {
      ...trackedOptions("original user input"),
      turnOrigin: { kind: "runtime_followup", id: "native-task-1" },
      onAccountRateLimit,
    });
    expect(originalInput.message.content).toBe("original user input");
    harnesses[0]!.push(sdkCommandLifecycle(originalInput.uuid!, "started"));
    harnesses[0]!.push(sdkRejectedRateLimit("rate-limit-switch", "same-claude-session", {
      rateLimitType: "five_hour",
      resets_at: "2026-10-28T12:00:00.000Z",
    }));
    await runStopFailureHook(harnesses[0]!, "same-claude-session");

    await firstQueryCloseRequested.promise;
    expect(queryIndex).toBe(1);
    harnesses[0]!.push(sdkResultWith("same-claude-session", originalInput.uuid, "partial", {
      usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 30 },
    }));
    harnesses[0]!.releaseClosedQueries();
    const continuationInput = await harnesses[1]!.nextInput();
    expect(lifecycle.indexOf("child-close-1")).toBeGreaterThanOrEqual(0);
    expect(lifecycle.indexOf("child-close-1")).toBeLessThan(lifecycle.indexOf("query-2"));
    expect(harnesses[1]!.captured[0]?.options?.resume).toBe("same-claude-session");
    expect(continuationInput.uuid).toBe(continuationUuid);
    expect(continuationInput.message.content).toBe(CONTINUATION_PROMPT);
    harnesses[1]!.push(sdkInit("same-claude-session"));
    harnesses[1]!.push(sdkResultWith("same-claude-session", continuationInput.uuid, "finished", {
      usage: { input_tokens: 200, output_tokens: 20, cache_read_input_tokens: 60 },
    }));

    const events = await output;
    expect(onAccountRateLimit).toHaveBeenCalledOnce();
    expect(onAccountRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "same-claude-session",
        inputUuid: originalInput.uuid,
        inputDelivery: "delivered",
      }),
      expect.any(AbortSignal),
    );
    expect(events.filter((event) => event.type === "complete")).toHaveLength(1);
    expect(events.filter((event) => event.type === "result")).toHaveLength(1);
    expect(events.find((event) => event.type === "result")).toMatchObject({
      usage: {
        input_tokens: 300,
        output_tokens: 30,
        cache_read_input_tokens: 90,
      },
    });
    expect(events.some((event) => event.type === "rate_limit" || event.type === "error"))
      .toBe(false);
    expect(runtimeEvents.some((event) => event.type === "rate_limit"
      || event.type === "claude_runtime_hook_event" && event.hookEventName === "StopFailure"))
      .toBe(false);
    await client.close();
  });

  it("uses the same account continuation for one-shot queries", async () => {
    const harnesses = [makeHarness(), makeHarness()];
    let queryIndex = 0;
    const firstCloseRequested = deferred();
    const client = new ClaudeSdkClient({
      query: (params) => {
        const index = queryIndex++;
        const query = harnesses[index]!.queryFn(params);
        if (index !== 0) return query;
        let closeCalls = 0;
        return queryWithClose(query, () => {
          closeCalls += 1;
          if (closeCalls === 1) {
            firstCloseRequested.resolve();
            return;
          }
          query.close();
        });
      },
      postResultDrainMs: 10,
    }, silentLogger);
    const continuationUuid = "one-shot-continuation";
    const onAccountRateLimit = switchWithContinuation(continuationUuid);
    const onAccountQueryClosed = vi.fn(async (_reason?: import("../../src/engine/claude_session_runtime.js").ClaudeRuntimeCloseReason) => undefined);
    const output = collect(client.run({
      ...runOptions("one-shot original"),
      inputUuid: "one-shot-original-id",
      model: "claude-sonnet-4.5",
      env: { CLAUDE_CONFIG_DIR: "/accounts/a" },
      onAccountRateLimit,
      onAccountQueryClosed,
    }, abortSignal()));

    const originalInput = await harnesses[0]!.nextInput();
    expect(originalInput.uuid).toBe("one-shot-original-id");
    expect(originalInput.message.content).toBe("one-shot original");
    harnesses[0]!.push(sdkInit("one-shot-session"));
    harnesses[0]!.push(sdkRejectedRateLimit("one-shot-rate-limit", "one-shot-session", {
      rateLimitType: "seven_day",
    }));
    await runStopFailureHook(harnesses[0]!, "one-shot-session");

    await firstCloseRequested.promise;
    harnesses[0]!.push(sdkSonnetAssistantText("partial-assistant", "partial"));
    harnesses[0]!.push(sdkResultWith("one-shot-session", originalInput.uuid, "partial usage", {
      usage: { input_tokens: 10, output_tokens: 2 },
      total_cost_usd: 0.001,
    }));

    const continuationInput = await harnesses[1]!.nextInput();
    expect(harnesses[1]!.captured[0]?.options?.resume).toBe("one-shot-session");
    expect(continuationInput.uuid).toBe(continuationUuid);
    expect(continuationInput.message.content).toBe(CONTINUATION_PROMPT);
    harnesses[1]!.push(sdkInit("one-shot-session"));
    harnesses[1]!.push(sdkSonnetAssistantText("final-assistant", "finished"));
    harnesses[1]!.push(sdkResult("one-shot-session", continuationUuid, "finished"));

    const events = await output;
    expect(onAccountRateLimit).toHaveBeenCalledOnce();
    expect(onAccountRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "one-shot-session",
        inputUuid: "one-shot-original-id",
        inputDelivery: "ambiguous",
      }),
      expect.any(AbortSignal),
    );
    expect(onAccountQueryClosed.mock.calls[0]?.[0]).toBe("account_switch");
    expect(events.filter((event) => event.type === "complete")).toHaveLength(1);
    expect(events.filter((event) => event.type === "result")).toHaveLength(1);
    expect(events.some((event) => event.type === "rate_limit" || event.type === "error"))
      .toBe(false);
    expect(events.find((event) => event.type === "result")).toMatchObject({
      usage: { input_tokens: 11, output_tokens: 3 },
    });
    await client.close();
  });

  it("sends the original input once when an ID-less one-shot prompt was not consumed", async () => {
    const harnesses = [makeHarness(), makeHarness()];
    const { client } = sequencedClient(harnesses, { postResultDrainMs: 10 });
    const onAccountRateLimit = vi.fn(async (_request: AccountRateLimitRequest) => ({
      kind: "switch" as const,
      options: { env: { CLAUDE_CONFIG_DIR: "/accounts/b" } },
    }));
    const output = collect(client.run({
      ...runOptions("original undelivered input"),
      model: "claude-sonnet-4.5",
      env: { CLAUDE_CONFIG_DIR: "/accounts/a" },
      onAccountRateLimit,
    }, abortSignal()));

    harnesses[0]!.push(sdkRejectedRateLimit("undelivered-rate-limit", undefined, {
      rateLimitType: "five_hour",
    }));
    await runStopFailureHook(harnesses[0]!);

    const replayedOriginal = await harnesses[1]!.nextInput();
    const originalInputUuid = onAccountRateLimit.mock.calls[0]![0].inputUuid;
    expect(originalInputUuid).toBeTruthy();
    expect(replayedOriginal.uuid).toBe(originalInputUuid);
    expect(replayedOriginal.message.content).toBe("original undelivered input");
    expect(harnesses[1]!.captured[0]?.options?.resume).toBeUndefined();
    harnesses[1]!.push(sdkInit("new-session-after-first-input"));
    harnesses[1]!.push(sdkResult(
      "new-session-after-first-input",
      originalInputUuid,
      "finished",
    ));

    const events = await output;
    expect(onAccountRateLimit).toHaveBeenCalledOnce();
    expect(onAccountRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        inputUuid: originalInputUuid,
        inputDelivery: "not_sent",
      }),
      expect.any(AbortSignal),
    );
    expect(events.filter((event) => event.type === "complete")).toHaveLength(1);
    expect(events.some((event) => event.type === "rate_limit" || event.type === "error"))
      .toBe(false);
    await client.close();
  });

  it.each(["cancel", "shutdown"] as const)(
    "does not launch a replacement Query when %s arrives during account selection",
    async (stopKind) => {
      const harnesses = [makeHarness(), makeHarness()];
      const { client, queryCalls } = sequencedClient(harnesses);
      const switchStarted = deferred();
      const selection = deferred();
      const onAccountRateLimit = vi.fn(async () => {
        switchStarted.resolve();
        await selection.promise;
        return {
          kind: "switch" as const,
          options: { env: { CLAUDE_CONFIG_DIR: "/accounts/b" } },
        };
      });
      const controller = new AbortController();
      const output = collect(client.runPersistent({
        ...runOptions("cancel during account switch"),
        env: { CLAUDE_CONFIG_DIR: "/accounts/a" },
        onAccountRateLimit,
      }, controller.signal));
      await harnesses[0]!.nextInput();
      harnesses[0]!.push(sdkInit("same-claude-session"));
      harnesses[0]!.push(sdkRejectedRateLimit(`rate-limit-${stopKind}`, "same-claude-session", {
        rateLimitType: "five_hour",
      }));
      await runStopFailureHook(harnesses[0]!, "same-claude-session");
      await switchStarted.promise;

      if (stopKind === "cancel") controller.abort();
      else await client.close();
      selection.resolve();
      await output;

      expect(queryCalls()).toBe(1);
      expect(harnesses[1]!.captured).toHaveLength(0);
      expect(onAccountRateLimit).toHaveBeenCalledOnce();
      await client.close();
    },
  );

  it("waits for a failed persistent CLI to close before compact fallback spawns", async () => {
    const events: string[] = [];
    const readyPath = join(tmpdir(), `claude-child-ready-${randomUUID()}`);
    const harnesses = [makeHarness(), makeHarness()];
    const children: ChildProcess[] = [];
    let queryIndex = 0;
    let compactPromise: Promise<unknown> | null = null;
    const client = new ClaudeSdkClient({
      query: (params) => {
        const index = queryIndex++;
        events.push(`query-${index + 1}`);
        const child = spawnTestChild(params, SIGUSR1_EXIT_CHILD_SCRIPT, {
          ...process.env,
          CHILD_READY_FILE: readyPath,
        });
        children.push(child);
        child.once("close", () => events.push(`child-close-${index + 1}`));
        const query = harnesses[index]!.queryFn(params);
        return queryWithClose(query, () => {
          events.push(`query-close-${index + 1}`);
          child.kill("SIGTERM");
          query.close();
        });
      },
    }, silentLogger);

    try {
      await completeTurn(client, harnesses[0]!, trackedOptions("first"), "first done");
      await vi.waitFor(() => expect(existsSync(readyPath)).toBe(true));

      harnesses[0]!.end();
      await vi.waitFor(() => expect(events).toContain("query-close-1"));
      compactPromise = client.compact("sdk-session");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(events).not.toContain("query-2");
      children[0]!.kill("SIGUSR1");
      await vi.waitFor(() => expect(events).toContain("query-2"));
      expect(events.indexOf("child-close-1")).toBeLessThan(events.indexOf("query-2"));

      harnesses[1]!.push(sdkCompactBoundary("fallback-compact-boundary"));
      harnesses[1]!.push(sdkResult("sdk-session", undefined, "compacted"));
      harnesses[1]!.end();
      children[1]!.kill("SIGTERM");
      children[1]!.kill("SIGUSR1");
      await compactPromise;
      compactPromise = null;
    } finally {
      for (const child of children) {
        child.kill("SIGUSR1");
        child.kill("SIGTERM");
      }
      for (const harness of harnesses) harness.end();
      await compactPromise?.catch(() => undefined);
      rmSync(readyPath, { force: true });
      await client.close().catch(() => undefined);
    }
  });

  it("warns when maxTurns is ignored by the persistent runtime", async () => {
    const harness = makeHarness();
    const { logger, warn } = warnSpyLogger();
    const client = new ClaudeSdkClient({ query: harness.queryFn }, logger);
    const turn = collect(client.runPersistent(
      { ...runOptions("foreground"), maxTurns: 3 },
      abortSignal(),
    ));
    await harness.nextInput();

    harness.end();
    await turn;

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ maxTurns: 3 }),
      expect.stringContaining("maxTurns"),
    );
    await client.close();
  });

  it("emits a fatal terminal event to the foreground when the Query ends normally", async () => {
    const { harness, client } = setup();
    const { turn } = await startTurn(client, harness, runOptions("foreground"));

    harness.end();
    const events = await turn;

    expect(events).toContainEqual(expect.objectContaining({
      type: "error",
      fatal: true,
      errorCode: "claude_persistent_query_ended",
    }));
    expect(harness.detached).not.toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "claude_persistent_query_ended" }),
    );
    await client.close();
  });

  it("keeps the account Query occupied after fatal Query end until its child exits", async () => {
    const harness = makeHarness();
    const readyPath = join(tmpdir(), `claude-fatal-child-ready-${randomUUID()}`);
    const events: string[] = [];
    let child: ChildProcess | undefined;
    const client = new ClaudeSdkClient({
      query: (params) => {
        child = spawnTestChild(params, SIGUSR1_EXIT_CHILD_SCRIPT, {
          ...process.env,
          CHILD_READY_FILE: readyPath,
        });
        child.once("close", () => events.push("child-close"));
        const query = harness.queryFn(params);
        return queryWithClose(query, () => {
          events.push("query-close");
          child!.kill("SIGTERM");
          query.close();
        });
      },
    }, silentLogger);
    let turnSettled = false;
    let sawFatalEvent = false;
    const turn = (async () => {
      for await (const event of client.runPersistent({
        ...trackedOptions("foreground"),
        onAccountQueryClosed: async () => { events.push("account-release"); },
      }, abortSignal())) {
        if (event.type === "error" && event.fatal) {
          sawFatalEvent = true;
          throw new Error("adapter stopped on fatal Query event");
        }
      }
    })().finally(() => {
      turnSettled = true;
    });

    try {
      await harness.nextInput();
      await vi.waitFor(() => expect(existsSync(readyPath)).toBe(true));
      harness.end();
      await vi.waitFor(() => expect(events).toContain("query-close"));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(turnSettled).toBe(false);
      expect(events).not.toContain("account-release");
      expect(sawFatalEvent).toBe(true);

      child!.kill("SIGUSR1");
      await expect(turn).rejects.toThrow("adapter stopped on fatal Query event");
      expect(events.indexOf("child-close")).toBeLessThan(events.indexOf("account-release"));
      expect(events).toContain("account-release");
      await client.close();
      expect(events.filter((event) => event === "account-release")).toHaveLength(1);
    } finally {
      child?.kill("SIGUSR1");
      child?.kill("SIGTERM");
      harness.end();
      await turn.catch(() => undefined);
      rmSync(readyPath, { force: true });
      await client.close().catch(() => undefined);
    }
  });

  it("releases a completed foreground's account once its later fatal Query and child both end", async () => {
    const harness = makeHarness();
    const readyPath = join(tmpdir(), `claude-idle-fatal-ready-${randomUUID()}`);
    let child: ChildProcess | undefined;
    const client = new ClaudeSdkClient({
      query: (params) => {
        child = spawnTestChild(params, SIGUSR1_EXIT_CHILD_SCRIPT, {
          PATH: process.env.PATH ?? "/usr/bin",
          CHILD_READY_FILE: readyPath,
        });
        const query = harness.queryFn(params);
        return queryWithClose(query, () => {
          child!.kill("SIGTERM");
          query.close();
        });
      },
      detachedEventSink: harness.detached,
    }, silentLogger);
    const accountPort = {
      select: vi.fn(async () => ({ account_id: "account-a", config_dir: "/accounts/a", available_count: 1 })),
      reject: vi.fn(),
      reportAuthFailure: vi.fn(async () => undefined),
      release: vi.fn(async () => undefined),
    };
    const state = {
      read: () => null,
      write: vi.fn(async () => undefined),
      clear: vi.fn(async () => undefined),
    };
    const registry = new ClaudeSessionClientRegistry(() => client, {
      idleTtlMs: 60_000,
      maxEntries: 4,
    });
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-persistent",
      processEnv: {},
      claudeAccountPoolEnabled: true,
      trackChildExit: true,
      claudeAccountTurnPort: accountPort,
      claudeAccountTurnState: state,
      persistentSessionRegistry: registry,
    }, silentLogger);
    const turn = collectSse(engine.execute({
      agentSessionId: "session-idle-fatal",
      inputUuid: "turn-idle-fatal",
      prompt: "finish foreground",
      model: "claude-sonnet-4.5",
      claudeAccountPoolTarget: true,
    }));
    try {
      const input = await harness.nextInput();
      await vi.waitFor(() => expect(existsSync(readyPath)).toBe(true));
      harness.push(sdkResult("sdk-session", input.uuid, "done"));
      await turn;
      expect(accountPort.release).toHaveBeenCalledWith({
        session_id: "session-idle-fatal", account_id: "account-a", turn_id: "turn-idle-fatal", keep_query_active: true,
      });
      expect(state.clear).not.toHaveBeenCalled();

      harness.fail(new Error("idle query failed"));
      await vi.waitFor(() => expect(harness.detached).toHaveBeenCalledWith(
        expect.objectContaining({ errorCode: "claude_persistent_query_failed" }),
      ));
      expect(state.clear).not.toHaveBeenCalled();
      expect(accountPort.release).toHaveBeenCalledTimes(1);

      child!.kill("SIGUSR1");
      await vi.waitFor(() => expect(state.clear).toHaveBeenCalledWith("turn-idle-fatal"));
      expect(accountPort.release).toHaveBeenCalledTimes(2);
      expect(accountPort.release).toHaveBeenLastCalledWith({
        session_id: "session-idle-fatal", account_id: "account-a", turn_id: "turn-idle-fatal",
      });
      await client.close();
      expect(accountPort.release).toHaveBeenCalledTimes(2);
      expect(state.clear).toHaveBeenCalledTimes(1);
    } finally {
      child?.kill("SIGUSR1");
      harness.end();
      await turn.catch(() => undefined);
      await registry.shutdown();
      rmSync(readyPath, { force: true });
    }
  });

  it("waits for a failed idle Query pump before settling and starting its successor", async () => {
    const { harnesses, client, queryCalls, fatalSeen, unblockFatal } = fatalBlockingClient();
    const released = vi.fn(async () => undefined);
    const options = {
      ...runOptions("first"), trackChildExit: true,
      env: { CLAUDE_CONFIG_DIR: "/accounts/a" }, onAccountQueryClosed: released,
    };
    await completeTurn(client, harnesses[0]!, options, "done");
    harnesses[0]!.fail(new Error("idle query failed"));
    await fatalSeen;
    const second = collect(client.runPersistent({ ...options, prompt: "second" }, abortSignal()));
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(queryCalls()).toBe(1);
      expect(released).not.toHaveBeenCalled();
      unblockFatal();
      const secondInput = await harnesses[1]!.nextInput();
      expect(released).toHaveBeenCalledOnce();
      harnesses[1]!.push(sdkResult("sdk-session", secondInput.uuid, "second done"));
      await second;
    } finally {
      unblockFatal();
      for (const harness of harnesses) harness.end();
      await second.catch(() => undefined);
      await client.close();
    }
  });

  it("keeps a successor account occupied through old Query settlement and deferred deletion", async () => {
    const root = mkdtempSync(join(tmpdir(), "claude-successor-account-"));
    const accountId = "11111111-1111-4111-8111-111111111111";
    const accounts = new ClaudeAccountService({ accountsDir: join(root, "accounts"), homeDir: root });
    accounts.store.ensureBaseDirs();
    accounts.store.writeAccounts([{
      id: accountId, email: "a@example.com", plan: "max", enabled: true,
      priority: null, created_at: "2026-10-28T00:00:00Z",
    }]);
    vi.spyOn(accounts.usageCollector, "getCachedObservation").mockReturnValue({
      auth_state: "idle", stale: false, observed_at: null, lastPolledAtMs: 0,
      usage: { five_hour: null, seven_day: null, scoped: [] },
    });
    vi.spyOn(accounts.usageCollector, "collectAll").mockResolvedValue(new Map());
    const { harnesses, client, fatalSeen, unblockFatal } = fatalBlockingClient();
    const registry = new ClaudeSessionClientRegistry(() => client, { idleTtlMs: 60_000, maxEntries: 4 });
    let durable: ClaudeAccountTurnState | null = null;
    const state = {
      read: () => durable,
      write: async (value: ClaudeAccountTurnState) => { durable = value; },
      clear: async (turnId: string) => { if (durable?.turn_id === turnId) durable = null; },
    };
    const engine = new ClaudeEngineAdapter({
      workspaceDir: root, processEnv: {}, claudeAccountPoolEnabled: true, trackChildExit: true,
      claudeAccountTurnPort: accounts, claudeAccountTurnState: state, persistentSessionRegistry: registry,
    }, silentLogger);
    const execute = (turnId: string) => collectSse(engine.execute({
      agentSessionId: "session-successor", inputUuid: turnId, prompt: turnId,
      model: "claude-sonnet-4-6", claudeAccountPoolTarget: true,
    }));
    let second: Promise<unknown> | undefined;
    try {
      const first = execute("turn-old");
      const firstInput = await harnesses[0]!.nextInput();
      harnesses[0]!.push(sdkResult("sdk-session", firstInput.uuid, "done"));
      await first;
      harnesses[0]!.fail(new Error("idle Query failed"));
      await fatalSeen;
      second = execute("turn-new");
      await vi.waitFor(() => expect(state.read()?.turn_id).toBe("turn-new"));
      expect((await accounts.deleteAccount(accountId)).deferred).toBe(true);
      expect(accounts.store.readBindings()["session-successor"]).toBeUndefined();
      unblockFatal();
      const secondInput = await harnesses[1]!.nextInput();
      expect(accounts.activeSessions(accountId)).toBe(1);
      expect(accounts.profileDir(accountId)).not.toBeNull();
      expect(state.read()?.turn_id).toBe("turn-new");
      harnesses[1]!.push(sdkResult("sdk-session", secondInput.uuid, "second done"));
      await second;
      await client.close();
      expect(accounts.activeSessions(accountId)).toBe(0);
      expect(accounts.profileDir(accountId)).toBeNull();
      expect(state.read()).toBeNull();
    } finally {
      unblockFatal();
      for (const harness of harnesses) harness.end();
      await second?.catch(() => undefined);
      await registry.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("returns the post-compact CLI count as estimated through the same persistent Query", async () => {
    const getContextUsage = vi.fn().mockResolvedValue(contextUsageFixture.afterCompact);
    const result = await runPersistentCompact(getContextUsage);

    expect(result.compactedUsage).toEqual({
      usedTokens: 14223,
      maxTokens: 1000000,
      estimated: true,
    });
    expect(getContextUsage).toHaveBeenCalledOnce();
    expect(result.queryCalls).toBe(1);

    await expect(result.client.backgroundClaudeRuntimeTasks()).resolves.toMatchObject({
      status: "no_match",
    });
    await result.client.close();
  });

  it("marks post-compact usage as measured when apiUsage is present", async () => {
    const getContextUsage = vi.fn().mockResolvedValue(contextUsageFixture.withApiUsage);
    const result = await runPersistentCompact(getContextUsage);

    expect(result.compactedUsage).toEqual({
      usedTokens: 366514,
      maxTokens: 1000000,
      estimated: false,
    });
    expect(getContextUsage).toHaveBeenCalledOnce();
    await result.client.close();
  });

  it("returns undefined and warns when the post-compact usage query rejects", async () => {
    const { logger, warn } = warnSpyLogger();
    const getContextUsage = vi.fn().mockRejectedValue(new Error("usage unavailable"));
    const result = await runPersistentCompact(getContextUsage, logger);

    expect(result.compactedUsage).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "Claude context usage query after compact failed",
    );
    await result.client.close();
  });

  it("returns undefined and warns when the persistent Query has no usage getter", async () => {
    const { logger, warn } = warnSpyLogger();
    const result = await runPersistentCompact(undefined, logger);

    expect(result.compactedUsage).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    await result.client.close();
  });

  it("returns undefined when the CLI count is not positive and finite", async () => {
    const { logger, warn } = warnSpyLogger();
    const getContextUsage = vi.fn().mockResolvedValue({
      totalTokens: 0,
      rawMaxTokens: 1000000,
      apiUsage: null,
    });
    const result = await runPersistentCompact(getContextUsage, logger);

    expect(result.compactedUsage).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    await result.client.close();
  });

  it("no-ops an unproven settled retry and accepts the next distinct input", async () => {
    const { harness, client } = setup();
    const retryUuid = buildDeliveryInputUuid("delivery-no-proof");
    const { turn: first, input: foregroundInput } = await startTurn(client, harness, {
      ...runOptions("foreground"),
      inputUuid: "foreground-uuid",
    });

    expect(client.injectAtToolBoundary({
      prompt: "runtime follow-up",
      inputUuid: retryUuid,
      turnOrigin: { kind: "runtime_followup", id: "delivery-no-proof" },
    })).toBe(true);
    const injectedInput = await harness.nextInput();
    harness.push(injectedInput as unknown as SDKMessage);
    harness.push(sdkResult("sdk-session", foregroundInput.uuid, "foreground done"));
    await first;

    await expect(collect(client.runPersistent({
      ...followupOptions("runtime follow-up", "delivery-no-proof"),
      inputUuid: retryUuid,
    }, abortSignal()))).resolves.toEqual([]);

    await expectSuccessorTurn(client, harness, "distinct successor", "distinct-successor");
    await client.close();
  });

  it("returns the cached exact Result receipt without starting a retry turn", async () => {
    const { harness, client } = setup();
    const inputUuid = buildDeliveryInputUuid("delivery-cached-result");
    const options = {
      ...followupOptions("cached result follow-up", "delivery-cached-result"),
      inputUuid,
    };
    await completeTurn(client, harness, options, "cached result");

    const replay = await collect(client.runPersistent(options, abortSignal()));
    expect(replay).toHaveLength(1);
    expect(replay[0]).toMatchObject({ type: "result", success: true, output: "cached result" });
    expect(readClaudeResultReceiptMetadata(replay[0]!)).toEqual({ inputUuid });
    expect(harness.captured).toHaveLength(1);
    await client.close();
  });

  it("uses initial_prompt plus UUID for ownerless injection and its foreground retry", async () => {
    const { harness, client } = setup();
    const inputUuid = "ownerless-injection";
    const { turn: first, input: foregroundInput } = await startTurn(client, harness, {
      ...runOptions("foreground"),
      inputUuid: "ownerless-foreground",
    });
    expect(client.injectAtToolBoundary({
      prompt: "ownerless follow-up",
      inputUuid,
    })).toBe(true);
    await harness.nextInput();
    harness.push(sdkResult("sdk-session", foregroundInput.uuid, "foreground done"));
    await first;

    await expect(collect(client.runPersistent({
      ...runOptions("ownerless follow-up"),
      inputUuid,
    }, abortSignal()))).resolves.toEqual([]);
    expect(harness.captured).toHaveLength(1);
    await client.close();
  });

  it("rejects an owner conflict before activation and accepts a distinct successor", async () => {
    const { harness, client } = setup();
    const inputUuid = "owner-conflict";
    await completeTurn(client, harness, {
      ...followupOptions("same payload", "owner-a"),
      inputUuid,
    }, "first done");

    await expect(collect(client.runPersistent({
      ...followupOptions("same payload", "owner-b"),
      inputUuid,
    }, abortSignal()))).rejects.toThrow(/owner/i);
    await expectSuccessorTurn(client, harness, "successor", "after-owner-conflict");
    await client.close();
  });

  it("pushes a machine report with explicit next priority and keeps the foreground owner", async () => {
    const { harness, client } = setup();
    const { registry, createEngine } = persistentRegistry(client);
    const engine = createEngine();
    const deliveryId = "delivery-tool-boundary-next";
    const inputUuid = buildDeliveryInputUuid(deliveryId);
    const turn = executeSse(engine, "foreground tool owner");
    const foregroundInput = await harness.nextInput();

    await expect(engine.injectAtToolBoundary({
      prompt: "machine-authored completion report",
      inputUuid,
      turnOrigin: { kind: "completion_notification", id: deliveryId },
    })).resolves.toEqual({ status: "delivered", mechanism: "active_turn" });
    const injectedInput = await harness.nextInput();

    expect(injectedInput).toMatchObject({
      type: "user",
      uuid: inputUuid,
      priority: "next",
      origin: { kind: "coordinator" },
    });
    expect(harness.interrupt).not.toHaveBeenCalled();

    harness.push(sdkAssistantText("assistant-after-machine-report", "report consumed"));
    harness.push(sdkResult("sdk-session", foregroundInput.uuid, "foreground completed"));
    const events = await turn;

    expect(events.filter((event) => event.type === "error")).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({
      type: "complete",
      result: "foreground completed",
    }));
    expect(findClaudeDeliveryTranscriptReceipt(
      [
        injectedInput as unknown as SessionMessage,
        {
          type: "assistant",
          uuid: "assistant-after-machine-report",
          session_id: "sdk-session",
          message: {},
          parent_tool_use_id: null,
          parent_agent_id: null,
        } as SessionMessage,
      ],
      inputUuid,
    )).toEqual({
      kind: "completed",
      inputUuid,
      assistantMessageUuid: "assistant-after-machine-report",
    });
    await registry.shutdown();
  });

  it("omits SDK maxTurns from one persistent Query while preserving later turns", async () => {
    const { harness, client } = setup();

    await completeTurn(client, harness, { ...runOptions("bounded-1"), maxTurns: 2 }, "first done");
    await completeTurn(client, harness, { ...runOptions("bounded-2"), maxTurns: 2 }, "second done");

    expect(harness.captured).toHaveLength(1);
    expect(harness.captured[0]?.options).not.toHaveProperty("maxTurns");
    await client.close();
  });

  it("interrupts an inactive foreground turn without closing the persistent Query", async () => {
    const { harness, client } = setup({
      persistentTurnInactivityTimeoutMs: 10,
      postResultDrainMs: 1_000,
    });

    const { turn: timedOut, input: firstInput } = await startTurn(
      client,
      harness,
      runOptions("long turn"),
    );
    await vi.waitFor(() => {
      expect(harness.interrupt).toHaveBeenCalledTimes(1);
    });
    harness.push(sdkInterruptedResult("sdk-session", firstInput.uuid));

    await expect(timedOut).resolves.toContainEqual(turnTimeoutError());
    expect(harness.close).not.toHaveBeenCalled();

    await expectCompletedTurn(client, harness, runOptions("after timeout"), "recovered");
    expect(harness.captured).toHaveLength(1);
    await client.close();
  });

  it("keeps a foreground turn alive for hours while user-visible activity continues", () => withFakeTimers(async () => {
    const inactivityTimeoutMs = 10 * 60_000;
    const { harness, client } = setup({
      persistentTurnInactivityTimeoutMs: inactivityTimeoutMs,
    });

    const { turn, input } = await startTurn(client, harness, runOptions("multi-hour turn"));
    harness.push(input as SDKMessage);

    for (let index = 0; index < 20; index += 1) {
      await vi.advanceTimersByTimeAsync(9 * 60_000);
      if (index % 3 === 0) {
        harness.push(sdkAssistantText(`long-text-${index}`, `progress ${index}`));
      } else if (index % 3 === 1) {
        harness.push(sdkAssistantThinking(`long-thinking-${index}`, `thinking ${index}`));
      } else {
        harness.push(sdkToolResultInput(`long-tool-result-${index}`, "human", `tool-${index}`));
      }
      await vi.advanceTimersByTimeAsync(0);
    }

    expect(harness.interrupt).not.toHaveBeenCalled();
    harness.push(sdkResult("sdk-session", input.uuid, "finished after three hours"));
    await expect(turn).resolves.toContainEqual(completeEvent("finished after three hours"));
    await client.close();
  }));

  it("allows a silent in-flight tool for the full interval and renews on tool_result", () => withFakeTimers(async () => {
    const inactivityTimeoutMs = 10 * 60_000;
    const { harness, client } = setup({
      persistentTurnInactivityTimeoutMs: inactivityTimeoutMs,
    });

    const { turn, input } = await startTurn(client, harness, runOptions("large upload"));
    harness.push(input as SDKMessage);
    harness.push(sdkAssistantToolStart("upload-start", "upload-tool"));
    await vi.advanceTimersByTimeAsync(inactivityTimeoutMs - 1_000);
    expect(harness.interrupt).not.toHaveBeenCalled();

    harness.push(sdkToolResultInput("upload-result", "human", "upload-tool"));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(inactivityTimeoutMs - 1_000);
    expect(harness.interrupt).not.toHaveBeenCalled();

    harness.push(sdkResult("sdk-session", input.uuid, "upload complete"));
    await expect(turn).resolves.toContainEqual(completeEvent("upload complete"));
    await client.close();
  }));

  it("keeps a foreground Agent turn alive through 25 minutes of linked task progress", () => withFakeTimers(async () => {
    const inactivityTimeoutMs = 20 * 60_000;
    const { harness, client, turn, input } = await startForegroundAgentTurn(
      "long review",
      inactivityTimeoutMs,
    );

    for (let minute = 0; minute < 25; minute += 1) {
      await vi.advanceTimersByTimeAsync(60_000);
      harness.push(sdkTaskProgress("task-agent"));
      await vi.advanceTimersByTimeAsync(0);
    }

    expect(harness.interrupt).not.toHaveBeenCalled();

    harness.push(sdkToolResultInput("agent-result", "human", "toolu-agent"));
    harness.push(sdkResult("sdk-session", input.uuid, "review complete"));
    await expect(turn).resolves.toContainEqual(completeEvent("review complete"));
    await client.close();
  }));

  it("expires a foreground Agent turn exactly one interval after its last task progress", () => withFakeTimers(async () => {
    const inactivityTimeoutMs = 20 * 60_000;
    const { harness, client, turn, input } = await startForegroundAgentTurn(
      "stalled review",
      inactivityTimeoutMs,
    );

    await vi.advanceTimersByTimeAsync(15 * 60_000);
    harness.push(sdkTaskProgress("task-agent"));
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(inactivityTimeoutMs - 1_000);
    expect(harness.interrupt).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.interrupt).toHaveBeenCalledTimes(1);

    harness.push(sdkInterruptedResult("sdk-session", input.uuid));
    await expect(turn).resolves.toContainEqual(turnTimeoutError());
    await client.close();
  }));

  it("keeps a silent runtime follow-up active past no-output timeout and routes its Result", () => withFakeTimers(async () => {
    const { harness, client } = setup({
      persistentTurnInactivityTimeoutMs: 30 * 60_000,
      runtimeFollowupNoOutputTimeoutMs: 10,
      postResultDrainMs: 1_000,
    }, { receipt: { still_queued: [] } });

    const { turn, input } = await startTurn(
      client,
      harness,
      followupOptions("runtime follow-up", "delivery-runtime-1"),
    );
    await vi.advanceTimersByTimeAsync(11);

    expect(harness.interrupt).not.toHaveBeenCalled();
    expect(harness.close).not.toHaveBeenCalled();

    harness.push(sdkResult("sdk-session", input.uuid, "runtime follow-up response"));
    await expect(turn).resolves.toContainEqual(completeEvent("runtime follow-up response"));
    expect(harness.close).not.toHaveBeenCalled();
    expect(harness.captured).toHaveLength(1);
    await client.close();
  }));

  it("settles a progressed runtime follow-up promptly when intervention follows a task-notification Result", async () => {
    vi.useFakeTimers();
    const { harness, client } = setup({
      persistentTurnInactivityTimeoutMs: 30 * 60_000,
      runtimeFollowupNoOutputTimeoutMs: 30_000,
      postResultDrainMs: 10,
    }, { receipt: { still_queued: [] } });
    const { registry, createEngine } = persistentRegistry(client);
    const engine = createEngine();

    try {
      const warmup = executeSse(engine, "warm persistent query", { kind: "user_message" });
      const warmupInput = await harness.nextInput();
      harness.push(warmupInput as SDKMessage);
      harness.push(sdkResult("sdk-session", warmupInput.uuid, "warm"));
      await warmup;

      harness.push(sdkTaskNotificationInput("sdk-session"));
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.detached).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "claude_runtime_remote_trigger",
          originKind: "task-notification",
        }),
      );

      let settled = false;
      const turn = executeSse(engine, "runtime follow-up colliding with a task notification", {
        kind: "runtime_followup",
        id: "delivery-runtime-collision",
      }).then((events) => {
        settled = true;
        return events;
      });
      await harness.nextInput();

      harness.push(sdkAssistantText(
        "assistant-task-notification-progress",
        "handling the completed background task",
      ));
      await vi.advanceTimersByTimeAsync(0);
      harness.push(sdkTaskNotificationResult("sdk-session"));
      await vi.advanceTimersByTimeAsync(0);

      expect(settled).toBe(true);
      await turn;
      await expect(engine.intervene({ prompt: "user priority message" }))
        .resolves.toEqual(NO_ACTIVE_TURN);
      expect(harness.interrupt).not.toHaveBeenCalled();
    } finally {
      await registry.shutdown();
      vi.useRealTimers();
    }
  });

  it("keeps a healthy follow-up alive when a second background task finishes", async () => {
    const { harness, client, turn, input: ownInput } = await startEchoedFollowup(
      "healthy follow-up",
      "delivery-healthy",
      { runtimeFollowupNoOutputTimeoutMs: 30_000 },
    );
    harness.push(sdkAssistantText("step-one", "step one"));
    harness.push(sdkTaskNotificationInput("sdk-session"));
    harness.push(sdkTaskNotificationResult("sdk-session"));
    harness.push(sdkAssistantText("step-two", "step two"));
    harness.push(sdkResult("sdk-session", ownInput.uuid, "healthy result"));

    await expect(turn).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "text", text: "step one" }),
      expect.objectContaining({ type: "text", text: "step two" }),
      expect.objectContaining({ type: "complete", result: "healthy result" }),
    ]));
    expect(harness.close).not.toHaveBeenCalled();
    await client.close();
  });

  it("keeps follow-up output foreground when a peer trigger arrives mid-turn", async () => {
    const { harness, client, turn, input: ownInput } = await startEchoedFollowup(
      "follow-up with peer trigger",
      "delivery-peer",
      { runtimeFollowupNoOutputTimeoutMs: 30_000 },
    );
    harness.push(sdkRemoteInput("remote-peer", "peer", "peer update"));
    harness.push(sdkAssistantText("peer-progress", "working on the followup"));
    harness.push(sdkResult("sdk-session", ownInput.uuid, "peer-safe result"));

    await expect(turn).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "text", text: "working on the followup" }),
      expect.objectContaining({ type: "complete", result: "peer-safe result" }),
    ]));
    expect(harness.detached).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "text", text: "working on the followup" }),
    );
    expect(harness.interrupt).not.toHaveBeenCalled();
    await client.close();
  });

  it.each([undefined, "human"])(
    "keeps output foreground across tool_result input with origin %s",
    async (originKind) => {
      const { harness, client, turn, input: ownInput } = await startEchoedFollowup(
        "follow-up using a tool",
        "delivery-tool",
        { runtimeFollowupNoOutputTimeoutMs: 30_000 },
      );
      harness.push(sdkAssistantText("before-tool", "before tool"));
      harness.push(sdkToolResultInput("tool-result-input", originKind));
      harness.push(sdkAssistantText("after-tool", "after tool"));
      harness.push(sdkResult("sdk-session", ownInput.uuid, "tool result"));

      await expect(turn).resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ type: "text", text: "before tool" }),
        expect.objectContaining({ type: "text", text: "after tool" }),
        expect.objectContaining({ type: "complete", result: "tool result" }),
      ]));
      expect(harness.detached).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "text", text: "after tool" }),
      );
      await client.close();
    },
  );

  it("lets assistant progress disarm only the runtime-follow-up watchdog", async () => {
    const { harness, client, turn, input } = await startEchoedFollowup(
      "runtime follow-up with output",
      undefined,
      {
        persistentTurnInactivityTimeoutMs: 30 * 60_000,
        runtimeFollowupNoOutputTimeoutMs: 10,
      },
    );
    harness.push(sdkAssistantText("assistant-progress", "working"));
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(harness.interrupt).not.toHaveBeenCalled();
    harness.push(sdkResult("sdk-session", input.uuid, "done"));
    await expect(turn).resolves.toContainEqual(
      expect.objectContaining({ type: "text", text: "working" }),
    );
    await client.close();
  });

  it("keeps local progress ownership across an unrelated named Result", async () => {
    const { harness, client, turn, input } = await startEchoedFollowup(
      "runtime follow-up with a late detached Result",
      undefined,
      {
        persistentTurnInactivityTimeoutMs: 30 * 60_000,
        runtimeFollowupNoOutputTimeoutMs: 10,
      },
    );
    harness.push(sdkResult("sdk-session", "unrelated-input", "late detached"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    harness.push(sdkAssistantText("assistant-after-detached-result", "owned progress"));

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(harness.interrupt).not.toHaveBeenCalled();
    harness.push(sdkResult("sdk-session", input.uuid, "done"));
    await expect(turn).resolves.toContainEqual(
      expect.objectContaining({ type: "text", text: "owned progress" }),
    );
    await client.close();
  });

  it("creates a fresh Query after worker restart with the persisted Claude session id", async () => {
    const persistedSessionId = "claude-session-before-worker-crash";
    const { harness: restartedHarness, client: restartedClient } = setup();

    const { turn: resumed, input } = await startTurn(restartedClient, restartedHarness, {
      ...runOptions("resume pending delivery after restart"),
      resumeSessionId: persistedSessionId,
      maxTurns: 7,
    });
    restartedHarness.push(sdkInit(persistedSessionId));
    restartedHarness.push(sdkResult(persistedSessionId, input.uuid, "recovered"));

    await expect(resumed).resolves.toContainEqual(completeEvent("recovered"));
    expect(restartedHarness.captured).toHaveLength(1);
    expect(restartedHarness.captured[0]?.options).toMatchObject({
      resume: persistedSessionId,
    });
    expect(restartedHarness.captured[0]?.options).not.toHaveProperty("maxTurns");
    await restartedClient.close();
  });

  it("reuses a delivery-bound SDK input UUID after a worker restart", async () => {
    const inputUuid = "11111111-1111-5111-8111-111111111111";
    const { harness: beforeCrash, client: firstClient } = setup();
    const firstInput = await completeTurn(
      firstClient,
      beforeCrash,
      { ...runOptions("delivery before crash"), inputUuid },
      "accepted",
    );
    await firstClient.close();

    const { harness: afterCrash, client: secondClient } = setup();
    const recoveredInput = await completeTurn(
      secondClient,
      afterCrash,
      {
        ...runOptions("same durable delivery after restart"),
        inputUuid,
        resumeSessionId: "sdk-session",
      },
      "deduplicated",
    );

    expect(firstInput.uuid).toBe(inputUuid);
    expect(recoveredInput.uuid).toBe(inputUuid);
    await secondClient.close();
  });

  it("clears the foreground timeout when the Query pump fails fatally", () => withFakeTimers(async () => {
    const { harness, client } = setup({
      persistentTurnInactivityTimeoutMs: 30 * 60_000,
    });
    const { turn } = await startTurn(client, harness, runOptions("query failure"));
    harness.fail(new Error("query exploded"));

    await expect(turn).rejects.toThrow("query exploded");
    await vi.waitFor(() => {
      expect(harness.detached).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "error",
          fatal: true,
          errorCode: "claude_persistent_query_failed",
        }),
      );
    });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(30 * 60_000 + 1);
    expect(harness.interrupt).not.toHaveBeenCalled();
    await client.close();
  }));

  it("starts a successor on a fresh Query when the interrupted Query fails", async () => {
    const fatalDiagnostic = deferred();
    const detached = vi.fn(async (event: { type: string; errorCode?: string }) => {
      if (event.type === "error" && event.errorCode === "claude_persistent_query_failed") {
        await fatalDiagnostic.promise;
      }
    });
    const { harness, client } = setup({ detachedEventSink: detached as never });

    const { turn: interrupted } = await startTurn(
      client,
      harness,
      runOptions("interrupted owner"),
    );
    const interruption = client.interruptActiveTurnForSteer();
    await vi.waitFor(() => expect(harness.interrupt).toHaveBeenCalledOnce());
    harness.fail(new Error("query process exited during interrupt"));
    await expect(interrupted).rejects.toThrow("query process exited during interrupt");

    const successor = collect(client.runPersistent(
      runOptions("accepted successor"),
      abortSignal(),
    ));
    await vi.waitFor(() => expect(harness.captured).toHaveLength(2));
    const successorInput = await harness.nextInput();
    harness.push(sdkResult("sdk-session", successorInput.uuid, "successor completed"));

    await expect(successor).resolves.toContainEqual(completeEvent("successor completed"));
    fatalDiagnostic.resolve();
    await expect(interruption).resolves.toBe(false);
    await client.close();
  });

  it("clears the foreground timeout when a mapped SDK Result is fatal", () => withFakeTimers(async () => {
    const { harness, client } = setup({
      persistentTurnInactivityTimeoutMs: 30 * 60_000,
      postResultDrainMs: 10,
    });
    const { turn, input } = await startTurn(client, harness, runOptions("fatal result"));
    harness.push(sdkResultWith("sdk-session", input.uuid, "", {
      subtype: "error_max_turns",
      is_error: true,
      errors: ["turn failed fatally"],
    }));

    await expect(turn).resolves.toContainEqual(
      expect.objectContaining({
        type: "error",
        fatal: true,
      }),
    );
    // The foreground deadline is gone; only the normal post-Result drain
    // timer remains.
    await expectOnlyPostResultDrain(harness);
    await client.close();
  }));

  it("finalizes a rejected rate-limit StopFailure without waiting for the foreground timeout", () => withFakeTimers(async () => {
    const { harness, client } = setup({
      persistentTurnInactivityTimeoutMs: 30 * 60_000,
      postResultDrainMs: 10,
    });
    const { turn } = await startTurn(client, harness, runOptions("rate-limited turn"));

    harness.push(sdkRejectedRateLimit("rate-limit-rejected", "sdk-session", {
      rateLimitType: "five_hour",
      utilization: 1,
    }));
    harness.push({
      type: "assistant",
      uuid: "assistant-rate-limit",
      session_id: "sdk-session",
      error: "rate_limit",
      message: {
        id: "assistant-rate-limit",
        model: "claude",
        role: "assistant",
        content: [{ type: "text", text: "You've hit your usage limit." }],
      },
    } as unknown as SDKMessage);
    await vi.advanceTimersByTimeAsync(0);

    await runStopFailureHook(harness, "sdk-session");

    await expect(turn).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "rate_limit",
          status: "rejected",
          rateLimitType: "five_hour",
        }),
        expect.objectContaining({
          type: "assistant_error",
          errorType: "rate_limit",
        }),
        expect.objectContaining({
          type: "text",
          text: "You've hit your usage limit.",
        }),
        expect.objectContaining({
          type: "claude_runtime_hook_event",
          hookEventName: "StopFailure",
        }),
        expect.objectContaining({
          type: "error",
          fatal: true,
          errorCode: "claude_rate_limit_stop_failure",
        }),
      ]),
    );

    // Only the ordinary post-terminal drain remains. The 30-minute
    // foreground watchdog must be gone.
    await expectOnlyPostResultDrain(harness);

    await expectCompletedTurn(client, harness, runOptions("after rate limit"), "resumed");
    await client.close();
  }));

  it("keeps one Query open across Results and queues a drain-phase input without interrupt", async () => {
    const { harness, client } = setup({ postResultDrainMs: 10_000 });

    const { turn: first, input: firstInput } = await startTurn(client, harness, runOptions("first"));
    harness.push(sdkInit("sdk-session"));
    harness.push(sdkResult("sdk-session", firstInput.uuid, "first done"));
    await expect(first).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "result", success: true }),
        expect.objectContaining({ type: "complete", result: "first done" }),
      ]),
    );

    await expect(client.interruptActiveTurnForSteer()).resolves.toBe(false);
    expect(harness.interrupt).not.toHaveBeenCalled();
    expect(harness.close).not.toHaveBeenCalled();

    const { turn: second, input: secondInput } = await startTurn(
      client,
      harness,
      runOptions("second"),
    );
    expect(secondInput.priority).toBe("next");
    harness.push(sdkResult("sdk-session", secondInput.uuid, "second done"));
    await expect(second).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "complete", result: "second done" }),
      ]),
    );

    expect(harness.captured).toHaveLength(1);
    expect(harness.close).not.toHaveBeenCalled();
    await client.close();
    expect(harness.close).toHaveBeenCalledTimes(1);
  });

  it("treats the expected EDE diagnostic from an intervention as conversation", async () => {
    const { harness, client } = setup({}, { receipt: { still_queued: [] } });

    const { turn, input } = await startTurn(client, harness, runOptions("long work"));
    harness.push(sdkInit("sdk-session"));

    const interruption = client.interruptActiveTurnForSteer();
    await vi.waitFor(() => expect(harness.interrupt).toHaveBeenCalledTimes(1));
    harness.push(sdkInterruptedResult("sdk-session", input.uuid));
    await expect(interruption).resolves.toBe(true);

    const events = await turn;
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: "result", success: false }),
    );
    expect(events).not.toContainEqual(expect.objectContaining({ type: "error" }));
    expect(harness.detached).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "error" }),
    );
    await client.close();
  });

  it("routes background terminal events after foreground Result to durable detached output", async () => {
    const { harness, client } = setup();

    await completeTurn(client, harness, runOptions("background"), "foreground done");

    harness.push({
      type: "assistant",
      message: { role: "assistant", content: [{
        type: "tool_use", id: "tool-1", name: "Bash", input: { command: "true" },
      }] },
      parent_tool_use_id: null,
      uuid: "assistant-background-tool",
      session_id: "sdk-session",
    } as unknown as SDKMessage);
    harness.push({
      type: "system",
      subtype: "task_notification",
      uuid: "task-notification-1",
      session_id: "sdk-session",
      task_id: "bg-1",
      tool_use_id: "tool-1",
      status: "completed",
      summary: "background done",
    } as unknown as SDKMessage);
    await vi.waitFor(() => {
      expect(harness.detached).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "claude_runtime_task_notification",
          taskId: "bg-1",
          status: "completed",
        }),
      );
    });
    expect(harness.interrupt).not.toHaveBeenCalled();
    expect(harness.close).not.toHaveBeenCalled();
    await client.close();
  });

  it("suppresses a late duplicate Result without closing the next foreground turn", async () => {
    const { harness, client } = setup({ postResultDrainMs: 10_000 });

    const firstInput = await completeTurn(client, harness, runOptions("first"), "first done");

    const { turn: second, input: secondInput } = await startTurn(
      client,
      harness,
      runOptions("second"),
    );
    harness.push(sdkResult("sdk-session", firstInput.uuid, "late duplicate"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    harness.push(sdkResult("sdk-session", secondInput.uuid, "second done"));

    await expect(second).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "complete", result: "second done" }),
      ]),
    );
    expect(harness.detached).not.toHaveBeenCalledWith(
      expect.objectContaining({ output: "late duplicate" }),
    );
    await client.close();
  });

  it("does not bind a UUID-less late Result to the active foreground turn", async () => {
    const { harness, client } = setup({ postResultDrainMs: 10_000 });

    await completeTurn(client, harness, runOptions("first"), "first done");

    let secondSettled = false;
    const second = collect(
      client.runPersistent(runOptions("second"), abortSignal()),
    ).finally(() => {
      secondSettled = true;
    });
    const secondInput = await harness.nextInput();
    harness.push(sdkResult("sdk-session", undefined, "late uncorrelated"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(secondSettled).toBe(false);
    expect(harness.detached).not.toHaveBeenCalledWith(
      expect.objectContaining({ output: "late uncorrelated" }),
    );

    harness.push(sdkResult("sdk-session", secondInput.uuid, "second done"));
    await expect(second).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "complete", result: "second done" }),
      ]),
    );
    await client.close();
  });

  it("adapter drain-window intervention emits no error and reaches the next turn exactly once", async () => {
    const { harness, client } = setup({ postResultDrainMs: 10_000 });
    const { registry, createEngine } = persistentRegistry(client);
    const engine = createEngine();

    const firstIterator = engine.execute({
      agentSessionId: "agent-session",
      prompt: "first",
    })[Symbol.asyncIterator]();
    const firstEvent = firstIterator.next();
    const firstInput = await harness.nextInput();
    harness.push(sdkInit("sdk-session"));
    harness.push(sdkResult("sdk-session", firstInput.uuid, "first done"));
    await expect(firstEvent).resolves.toMatchObject({
      value: { type: "session" },
    });
    await expect(firstIterator.next()).resolves.toMatchObject({
      value: { type: "result", success: true },
    });

    await expect(engine.intervene({ prompt: "too late" })).resolves.toEqual(NO_ACTIVE_TURN);
    expect(harness.interrupt).not.toHaveBeenCalled();
    const firstTail = await collectRemaining(firstIterator);
    expect(firstTail.filter((event) => event.type === "error")).toEqual([]);

    const second = executeSse(engine, "drain-window intervention");
    const secondInput = await harness.nextInput();
    harness.push(sdkResult("sdk-session", secondInput.uuid, "second done"));
    const secondEvents = await second;

    expect(secondEvents.filter((event) => event.type === "error")).toEqual([]);
    expect(secondEvents.filter((event) => event.type === "complete")).toHaveLength(1);
    expect(harness.captured).toHaveLength(1);
    await registry.shutdown();
  });

  it("adapter release lets the registry reclaim the real persistent Query after idle TTL", () => withFakeTimers(async () => {
    const { harness, client } = setup({ postResultDrainMs: 1 });
    const { registry, createEngine } = persistentRegistry(client, {
      idleTtlMs: 10,
      maxEntries: 2,
    });
    const engine = createEngine();

    const turn = executeSse(engine, "finish");
    const input = await harness.nextInput();
    harness.push(sdkResult("sdk-session", input.uuid, "done"));
    await turn;
    await engine.close();

    expect(registry.has("agent-session")).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    await vi.waitFor(() => expect(registry.has("agent-session")).toBe(false));
    expect(harness.close).toHaveBeenCalledTimes(1);
  }));

  it("a late turn reacquires the same Query through a new turn-scoped adapter", async () => {
    const { harness, client } = setup({ postResultDrainMs: 10_000 });
    const { registry, createEngine } = persistentRegistry(client);
    const firstEngine = createEngine();

    const first = executeSse(firstEngine, "first");
    const firstInput = await harness.nextInput();
    harness.push(sdkResult("sdk-session", firstInput.uuid, "first done"));
    await first;
    await firstEngine.close();

    const secondEngine = createEngine();
    const second = executeSse(secondEngine, "late input");
    const secondInput = await harness.nextInput();
    harness.push(sdkResult("sdk-session", secondInput.uuid, "second done"));

    await expect(second).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "complete", result: "second done" }),
      ]),
    );
    expect(harness.captured).toHaveLength(1);
    expect(harness.close).not.toHaveBeenCalled();
    await secondEngine.close();
    await registry.shutdown();
  });
});

function sdkRemoteInput(uuid: string, originKind: string, text: string): SDKMessage {
  return {
    type: "user",
    uuid,
    session_id: "sdk-session",
    parent_tool_use_id: null,
    origin: { kind: originKind },
    message: { role: "user", content: text },
  } as unknown as SDKMessage;
}

function sdkToolResultInput(
  uuid: string,
  originKind: string | undefined,
  toolUseId = "tool-1",
): SDKMessage {
  return {
    type: "user",
    uuid,
    session_id: "sdk-session",
    parent_tool_use_id: null,
    ...(originKind ? { origin: { kind: originKind } } : {}),
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: toolUseId, content: "done" }],
    },
  } as unknown as SDKMessage;
}

function sdkAssistantThinking(uuid: string, thinking: string): SDKMessage {
  return {
    type: "assistant",
    uuid,
    session_id: "sdk-session",
    message: {
      id: uuid,
      model: "claude",
      role: "assistant",
      content: [{ type: "thinking", thinking }],
    },
  } as unknown as SDKMessage;
}

function sdkAssistantToolStart(uuid: string, toolUseId: string): SDKMessage {
  return {
    type: "assistant",
    uuid,
    session_id: "sdk-session",
    message: {
      id: uuid,
      model: "claude",
      role: "assistant",
      content: [{ type: "tool_use", id: toolUseId, name: "Upload", input: {} }],
    },
  } as unknown as SDKMessage;
}

function sdkForegroundAgentToolStart(uuid: string, toolUseId: string): SDKMessage {
  return {
    type: "assistant",
    uuid,
    session_id: "sdk-session",
    parent_tool_use_id: null,
    message: {
      id: uuid,
      model: "claude",
      role: "assistant",
      content: [{ type: "tool_use", id: toolUseId, name: "Agent", input: {} }],
    },
  } as unknown as SDKMessage;
}

function sdkTaskStarted(taskId: string, toolUseId: string): SDKMessage {
  return {
    type: "system",
    subtype: "task_started",
    uuid: `task-started-${taskId}`,
    session_id: "sdk-session",
    task_id: taskId,
    tool_use_id: toolUseId,
  } as unknown as SDKMessage;
}

function sdkTaskProgress(taskId: string): SDKMessage {
  return {
    type: "system",
    subtype: "task_progress",
    uuid: `task-progress-${taskId}`,
    session_id: "sdk-session",
    task_id: taskId,
    summary: "Running subagent",
  } as unknown as SDKMessage;
}
