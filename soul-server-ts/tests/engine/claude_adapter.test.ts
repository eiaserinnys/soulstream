import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import pino from "pino";

import {
  CLAUDE_MAX_RETRIES_ENV,
  CLAUDE_OAUTH_TOKEN_ENV,
  CLAUDE_PROMPT_SUGGESTION_ENV,
  ClaudeEngineAdapter,
  buildClaudeEnvironment,
  normalizeClaudeModel,
  type ClaudeClient,
  type ClaudeClientEvent,
  type ClaudeRunOptions,
} from "../../src/engine/claude_adapter.js";
import {
  DEFAULT_CLAUDE_TRANSIENT_429_MAX_RETRIES,
  TRANSIENT_429_CONTINUATION_PROMPT,
  isTransientClaude429ErrorMessage,
  parseTransient429RetryDelayMs,
} from "../../src/engine/claude_transient_rate_limit_retry.js";
import { ClaudeSessionClientRegistry } from "../../src/engine/claude_session_client_registry.js";
import {
  AGENT_COMMON_FILES_DIR_ENV,
  SCRATCH_WORKSPACE_DIR_ENV,
  SOULSTREAM_AGENT_ID_ENV,
} from "../../src/engine/scratch_workspace_env.js";
import type { SSEEventPayload } from "../../src/engine/protocol.js";
import { makeStopFailureError } from "../../src/engine/claude_sdk_rate_limit_stop_failure.js";
import { isUsageLimitStopErrorCode } from "../../src/engine/usage_limit_stop.js";
import {
  RUNNER_FRAME_PROTOCOL_VERSION,
  runnerRequestFrame,
  type RunnerEventFrame,
} from "../../src/runner/frame_protocol.js";
import { InProcessRunnerFrameChannel } from "../../src/runner/in_process_frame_channel.js";

const silentLogger = pino({ level: "silent" });
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

async function withProcessEnvValue(
  key: string,
  value: string | undefined,
  fn: () => Promise<void> | void,
): Promise<void> {
  const previous = process.env[key];
  try {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
    await fn();
  } finally {
    if (previous === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = previous;
    }
  }
}

async function* clientEvents(events: ClaudeClientEvent[]): AsyncGenerator<ClaudeClientEvent> {
  for (const event of events) {
    yield event;
  }
}

function makeClient(events: ClaudeClientEvent[], captured: ClaudeRunOptions[]): ClaudeClient {
  return {
    async *run(options: ClaudeRunOptions): AsyncIterable<ClaudeClientEvent> {
      captured.push(options);
      yield* clientEvents(events);
    },
    async interrupt() {
      return true;
    },
    async close() {
      // no-op
    },
  };
}

const TRANSIENT_429_OVERLOADED_TEXT =
  "API Error: Request rejected (429) · Upstream request failed: [overloaded] the server is overloaded; retry shortly";

function transient429FailureEvents(sessionId: string): ClaudeClientEvent[] {
  return [
    { type: "session", sessionId },
    { type: "assistant_error", errorType: "rate_limit", model: "<synthetic>" },
    { type: "text", text: TRANSIENT_429_OVERLOADED_TEXT },
    // 실제 SDK 스트림에서는 StopFailure 훅 이벤트가 합성 실패와 terminal 오류
    // 사이에 끼어든다. 이 이벤트가 합성 실패 버퍼를 조기 방출하면 안 된다.
    { type: "claude_runtime_hook_event", hookEventName: "StopFailure", hookInput: {} },
    {
      type: "result",
      success: false,
      output: TRANSIENT_429_OVERLOADED_TEXT,
      error: TRANSIENT_429_OVERLOADED_TEXT,
    },
    { type: "context_usage", usedTokens: 10, maxTokens: 100, percent: 10 },
    { type: "error", fatal: true, message: TRANSIENT_429_OVERLOADED_TEXT },
  ];
}

function makeAttemptClient(
  attempts: Array<() => ClaudeClientEvent[]>,
  captured: ClaudeRunOptions[],
): ClaudeClient {
  let attemptIndex = 0;
  return {
    async *run(options: ClaudeRunOptions): AsyncIterable<ClaudeClientEvent> {
      captured.push(options);
      const build = attempts[Math.min(attemptIndex, attempts.length - 1)];
      attemptIndex += 1;
      yield* clientEvents(build!());
    },
    async interrupt() {
      return true;
    },
    async close() {
      // no-op
    },
  };
}

describe("ClaudeEngineAdapter options parity", () => {
  it("persistent Claude client의 detached runtime activity를 그대로 노출한다", async () => {
    const activity = {
      foregroundPhase: "completed" as const,
      queryLifecycle: "background_active" as const,
      backgroundTaskCount: 2,
      pendingInputRequestCount: 0,
      pendingRuntimeSignalCount: 1,
    };
    const client: ClaudeClient = {
      ...makeClient([], []),
      persistentRuntimeActivity: () => activity as unknown as NonNullable<ReturnType<NonNullable<ClaudeClient["persistentRuntimeActivity"]>>>,
    };
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client,
        processEnv: {},
        persistentSessionRegistry: {
          acquire: () => client,
          close: async () => true,
          release: () => undefined,
          reserve: () => true,
        },
      },
      silentLogger,
    );

    expect(engine.detachedClaudeRuntime).toBe(true);
    expect(await engine.detachedClaudeRuntimeActivity()).toEqual(activity);
  });

  it("model이 undefined/null/빈 문자열이면 client options에서 model을 생략한다", async () => {
    expect(normalizeClaudeModel(undefined)).toBeUndefined();
    expect(normalizeClaudeModel(null)).toBeUndefined();
    expect(normalizeClaudeModel("")).toBeUndefined();
    expect(normalizeClaudeModel("   ")).toBeUndefined();

    for (const model of [undefined, null, ""] as const) {
      const captured: ClaudeRunOptions[] = [];
      const engine = new ClaudeEngineAdapter(
        {
          workspaceDir: "/tmp/claude-work",
          client: makeClient([], captured),
          processEnv: {},
        },
        silentLogger,
      );
      for await (const _ of engine.execute({ prompt: "hi", model })) {
        // drain
      }
      expect(captured[0]).not.toHaveProperty("model");
    }
  });

  it("model이 있으면 정규화한 값을 client options에 전달한다", async () => {
    const captured: ClaudeRunOptions[] = [];
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client: makeClient([], captured),
        processEnv: {},
      },
      silentLogger,
    );

    for await (const _ of engine.execute({ prompt: "hi", model: " claude-sonnet-4.5 " })) {
      // drain
    }

    expect(captured[0]).toMatchObject({
      model: "claude-sonnet-4.5",
      workspaceDir: "/tmp/claude-work",
    });
  });

  it("sessionDirectory를 run options의 mcpConfigDirectory로 넘긴다", async () => {
    const sessionDirectory = mkdtempSync(join(tmpdir(), "claude-mcp-config-adapter-"));
    roots.push(sessionDirectory);
    const captured: ClaudeRunOptions[] = [];
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client: makeClient([], captured),
        processEnv: {},
        sessionDirectory,
      },
      silentLogger,
    );

    for await (const _ of engine.execute({ prompt: "hi" })) {
      // drain
    }

    expect(captured[0]?.mcpConfigDirectory).toBe(sessionDirectory);
  });

  it("official pool turn selects an account, sanitizes the final env, and releases the turn", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "claude-pool-adapter-"));
    roots.push(configDir);
    mkdirSync(join(configDir, "projects"));
    const captured: ClaudeRunOptions[] = [];
    const client: ClaudeClient = {
      ...makeClient([], captured),
      async *runPersistent(options) {
        captured.push(options);
      },
    };
    const accountTurnPort = {
      select: vi.fn().mockResolvedValue({
        account_id: "account-a",
        config_dir: configDir,
        available_count: 1,
      }),
      reject: vi.fn(),
      reportAuthFailure: vi.fn(async () => undefined),
      release: vi.fn().mockResolvedValue(undefined),
    };
    const state = {
      read: () => null,
      write: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined),
    };
    const registry = {
      acquire: () => client,
      close: vi.fn().mockResolvedValue(true),
      release: vi.fn(),
      reserve: vi.fn(),
    };
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work",
      client,
      processEnv: {
        PATH: "/usr/bin",
        ANTHROPIC_API_KEY: "inherited-key",
        CLAUDE_CODE_OAUTH_TOKEN: "inherited-oauth",
        ANTHROPIC_AUTH_TOKEN: "inherited-auth",
        CLAUDE_AUTH_TOKEN_PATH: "/tmp/legacy-token",
      },
      claudeAccountPoolEnabled: true,
      trackChildExit: true,
      claudeAccountTurnPort: accountTurnPort,
      claudeAccountTurnState: state,
      persistentSessionRegistry: registry,
    }, silentLogger);

    for await (const _ of engine.execute({
      agentSessionId: "session-a",
      prompt: "hello",
      inputUuid: "turn-a",
      model: "claude-sonnet-4.5",
      claudeAccountPoolTarget: true,
    })) {
      // drain
    }

    expect(accountTurnPort.select).toHaveBeenCalledWith({
      session_id: "session-a",
      turn_id: "turn-a",
      model: "claude-sonnet-4.5",
      exclude_ids: [],
    });
    expect(captured[0]?.env).toMatchObject({
      PATH: "/usr/bin",
      CLAUDE_CONFIG_DIR: configDir,
    });
    expect(captured[0]).toMatchObject({
      prompt: "hello",
      inputUuid: "turn-a",
    });
    expect(captured[0]?.resumeSessionId).toBeUndefined();
    for (const key of [
      "ANTHROPIC_API_KEY",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "ANTHROPIC_AUTH_TOKEN",
      "CLAUDE_AUTH_TOKEN_PATH",
    ]) {
      expect(captured[0]?.env).not.toHaveProperty(key);
    }
    expect(captured[0]?.trackChildExit).toBe(true);
    expect(state.write).toHaveBeenCalledWith({
      turn_id: "turn-a",
      account_id: "account-a",
      attempted_ids: [],
      continuation_uuid: null,
      continuation_sent: false,
    });
    expect(accountTurnPort.release).toHaveBeenCalledWith({
      session_id: "session-a",
      account_id: "account-a",
      turn_id: "turn-a",
    });
    expect(state.clear).toHaveBeenCalledWith("turn-a");
  });

  it("reports an authentication failure against the selected pool account", async () => {
    const captured: ClaudeRunOptions[] = [];
    const client: ClaudeClient = {
      ...makeClient([], captured),
      async *runPersistent(options) {
        captured.push(options);
        yield { type: "assistant_error", errorType: "authentication_failed" };
      },
    };
    const accountTurnPort = {
      select: vi.fn().mockResolvedValue({
        account_id: "account-a",
        config_dir: "/accounts/account-a",
        available_count: 1,
      }),
      reject: vi.fn(),
      reportAuthFailure: vi.fn(async (_input: {
        account_id: string;
        session_id: string;
        observed_at: string;
      }) => undefined),
      release: vi.fn().mockResolvedValue(undefined),
    };
    const registry = {
      acquire: () => client,
      close: vi.fn().mockResolvedValue(true),
      release: vi.fn(),
      reserve: vi.fn(),
    };
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work",
      processEnv: {},
      claudeAccountPoolEnabled: true,
      trackChildExit: true,
      claudeAccountTurnPort: accountTurnPort,
      persistentSessionRegistry: registry,
    }, silentLogger);

    for await (const _ of engine.execute({
      agentSessionId: "session-auth-failure",
      prompt: "hello",
      inputUuid: "turn-auth-failure",
      model: "claude-sonnet-4.5",
      claudeAccountPoolTarget: true,
    })) {
      // drain
    }

    expect(accountTurnPort.reportAuthFailure).toHaveBeenCalledOnce();
    expect(accountTurnPort.reportAuthFailure).toHaveBeenCalledWith(expect.objectContaining({
      account_id: "account-a",
      session_id: "session-auth-failure",
    }));
    expect(typeof accountTurnPort.reportAuthFailure.mock.calls[0]![0].observed_at).toBe("string");
  });

  it("does not fail the turn when reporting an authentication failure rejects", async () => {
    const captured: ClaudeRunOptions[] = [];
    const client: ClaudeClient = {
      ...makeClient([], captured),
      async *runPersistent(options) {
        captured.push(options);
        yield { type: "assistant_error", errorType: "authentication_failed" };
        yield { type: "complete", result: "done" };
      },
    };
    const accountTurnPort = {
      select: vi.fn().mockResolvedValue({
        account_id: "account-a",
        config_dir: "/accounts/account-a",
        available_count: 1,
      }),
      reject: vi.fn(),
      reportAuthFailure: vi.fn().mockRejectedValue(new Error("account service unavailable")),
      release: vi.fn().mockResolvedValue(undefined),
    };
    const registry = {
      acquire: () => client,
      close: vi.fn().mockResolvedValue(true),
      release: vi.fn(),
      reserve: vi.fn(),
    };
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work",
      processEnv: {},
      claudeAccountPoolEnabled: true,
      trackChildExit: true,
      claudeAccountTurnPort: accountTurnPort,
      persistentSessionRegistry: registry,
    }, silentLogger);

    for await (const _ of engine.execute({
      agentSessionId: "session-auth-failure-warn",
      prompt: "hello",
      inputUuid: "turn-auth-failure-warn",
      model: "claude-sonnet-4.5",
      claudeAccountPoolTarget: true,
    })) {
      // drain — 보고 실패가 턴을 중단시키지 않는지 확인한다
    }

    expect(accountTurnPort.reportAuthFailure).toHaveBeenCalledOnce();
  });

  it("waits for an old registry close before selecting a successor account", async () => {
    const events: string[] = [];
    let finishOldChild!: () => void;
    const oldChildExit = new Promise<void>((resolve) => {
      finishOldChild = resolve;
    });
    let clientNumber = 0;
    const accountTurnPort = {
      select: vi.fn(async () => {
        events.push("select");
        return { account_id: "account-a", config_dir: "/accounts/account-a", available_count: 1 };
      }),
      reject: vi.fn(),
      reportAuthFailure: vi.fn(async () => undefined),
      release: vi.fn(async (input: { session_id: string; clear_all?: boolean }) => {
        if (input.clear_all) events.push("previous-close-release");
      }),
    };
    const registry = new ClaudeSessionClientRegistry(
      (): ClaudeClient => {
        const current = clientNumber++;
        return {
          async *run() {},
          async *runPersistent() {
            events.push("successor-run");
          },
          close: async () => {
            if (current === 0) await oldChildExit;
          },
          persistentRuntimeActivity: () => null,
        };
      },
      {
        idleTtlMs: 60_000,
        maxEntries: 4,
        onClientClosed: async (sessionId) => {
          await accountTurnPort.release({ session_id: sessionId, clear_all: true });
        },
      },
    );
    registry.acquire("session-reentry");
    const oldClosing = registry.close("session-reentry");
    await vi.waitFor(() => expect(clientNumber).toBe(1));

    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work",
      processEnv: {},
      claudeAccountPoolEnabled: true,
      trackChildExit: true,
      claudeAccountTurnPort: accountTurnPort,
      claudeAccountTurnState: {
        read: () => null,
        write: vi.fn().mockResolvedValue(undefined),
        clear: vi.fn().mockResolvedValue(undefined),
      },
      persistentSessionRegistry: registry,
    }, silentLogger);
    const execution = (async () => {
      for await (const _ of engine.execute({
        agentSessionId: "session-reentry",
        prompt: "successor",
        inputUuid: "turn-reentry",
        model: "claude-sonnet-4.5",
        claudeAccountPoolTarget: true,
      })) {
        // drain
      }
    })();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(accountTurnPort.select).not.toHaveBeenCalled();

    finishOldChild();
    await Promise.all([oldClosing, execution]);
    expect(events.indexOf("previous-close-release")).toBeLessThan(events.indexOf("select"));
    expect(events.indexOf("select")).toBeLessThan(events.indexOf("successor-run"));
    await registry.shutdown();
  });

  it("does not release the same account twice when a foreground Query closes fatally", async () => {
    const client: ClaudeClient = {
      async *run() {},
      async *runPersistent(options) {
        options.onAccountQueryStarted?.();
        await options.onAccountQueryClosed?.();
        yield { type: "error", message: "query failed", fatal: true };
      },
      async close() {},
    };
    const accountPort = {
      select: vi.fn(async () => ({ account_id: "account-a", config_dir: "/accounts/a", available_count: 1 })),
      reject: vi.fn(),
      reportAuthFailure: vi.fn(async () => undefined),
      release: vi.fn(async () => undefined),
    };
    const state = { read: () => null, write: vi.fn(async () => undefined), clear: vi.fn(async () => undefined) };
    const registry = {
      acquire: () => client, close: vi.fn().mockResolvedValue(true), release: vi.fn(), reserve: vi.fn(),
    };
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work", processEnv: {}, claudeAccountPoolEnabled: true,
      trackChildExit: true, claudeAccountTurnPort: accountPort, claudeAccountTurnState: state,
      persistentSessionRegistry: registry,
    }, silentLogger);
    const execution = async () => {
      for await (const _ of engine.execute({
        agentSessionId: "session-a", inputUuid: "turn-a", prompt: "hello",
        model: "claude-sonnet-4.5", claudeAccountPoolTarget: true,
      })) { /* drain */ }
    };
    await expect(execution()).rejects.toThrow("query failed");
    expect(accountPort.release).toHaveBeenCalledOnce();
    expect(accountPort.release).toHaveBeenCalledWith({ session_id: "session-a", account_id: "account-a", turn_id: "turn-a" });
    expect(state.clear).toHaveBeenCalledOnce();
  });

  it("caps same-turn account attempts, records continuations, and emits one exhaustion terminal", async () => {
    const resetTimes = [
      "2026-10-28T12:00:00.000Z",
      "2026-10-28T20:00:00.000Z",
      "2026-10-28T15:00:00.000Z",
    ];
    const earliestAvailableAt = "2026-10-28T09:00:00.000Z";
    const rateLimitTypes = ["five_hour", "seven_day_scoped", "seven_day_scoped"];
    const accountIds = ["account-a", "account-b", "account-c"];
    const attempts: ClaudeRunOptions[] = [];
    const finalClientEvents: ClaudeClientEvent[] = [];
    const client: ClaudeClient = {
      async *run() {},
      async *runPersistent(initialOptions, signal) {
        let options = initialOptions;
        for (let index = 0; index < accountIds.length; index += 1) {
          attempts.push(options);
          options.onAccountQueryStarted?.();
          await options.onAccountQueryClosed?.("account_switch");
          const decision = await options.onAccountRateLimit!({
            info: { rateLimitType: rateLimitTypes[index], resetsAt: resetTimes[index] },
            sessionId: "same-claude-session",
            inputUuid: "p5-turn",
            inputDelivery: "delivered",
          }, signal);
          if (decision.kind === "switch") {
            options = { ...options, ...decision.options };
            continue;
          }
          if (decision.kind !== "exhausted") throw new Error("unexpected cancelled account switch");
          const terminal: ClaudeClientEvent = makeStopFailureError({
            rateLimitType: rateLimitTypes[index],
            ...(decision.resetsAt ? { resetsAt: decision.resetsAt } : {}),
          });
          finalClientEvents.push(terminal);
          yield terminal;
          return;
        }
      },
      async close() {},
    };
    const accountTurnPort = {
      select: vi.fn(async (input: { exclude_ids: string[] }) => {
        const accountId = accountIds.find((id) => !input.exclude_ids.includes(id));
        if (!accountId) {
          return {
            pool_exhausted: true as const,
            available_count: 0 as const,
            earliest_available_at: earliestAvailableAt,
          };
        }
        const account = {
          account_id: accountId,
          config_dir: `/accounts/${accountId}`,
          available_count: accountIds.filter((id) => !input.exclude_ids.includes(id)).length,
          scope_key: "model-a",
        };
        return account;
      }),
      reject: vi.fn(async (_input: Parameters<import("../../src/engine/claude_account_pool.js").ClaudeAccountTurnPort["reject"]>[0]) => undefined),
      reportAuthFailure: vi.fn(async () => undefined),
      release: vi.fn(async () => undefined),
    };
    let persistedState: {
      turn_id: string;
      account_id: string;
      attempted_ids: string[];
      continuation_uuid: string | null;
      continuation_sent: boolean;
    } | null = null;
    const state = {
      read: () => persistedState,
      write: vi.fn(async (next: NonNullable<typeof persistedState>) => {
        persistedState = { ...next, attempted_ids: [...next.attempted_ids] };
      }),
      clear: vi.fn(async () => { persistedState = null; }),
    };
    const registry = {
      acquire: () => client,
      close: vi.fn().mockResolvedValue(true),
      release: vi.fn(),
      reserve: vi.fn(),
    };
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work",
      processEnv: { PATH: "/usr/bin" },
      claudeAccountPoolEnabled: true,
      trackChildExit: true,
      claudeAccountTurnPort: accountTurnPort as unknown as import("../../src/engine/claude_account_pool.js").ClaudeAccountTurnPort,
      claudeAccountTurnState: state,
      persistentSessionRegistry: registry,
    }, silentLogger);
    const frames: import("../../src/runner/frame_protocol.js").RunnerEventFrame[] = [];
    let executionError: unknown;
    try {
      for await (const frame of engine.executeFrames({
        agentSessionId: "account-session",
        inputUuid: "p5-turn",
        prompt: "original user input",
        model: "model-a",
        claudeAccountPoolTarget: true,
      })) frames.push(frame);
    } catch (error) {
      executionError = error;
    }

    expect(executionError).toBeDefined();
    expect(frames.filter((frame) => frame.kind === "engine_event"
      && (frame.payload as { type?: string }).type === "error")).toHaveLength(1);
    expect(finalClientEvents).toHaveLength(1);
    expect(accountTurnPort.select.mock.calls.map(([input]) => input.exclude_ids)).toEqual([
      [], ["account-a"], ["account-a", "account-b"], ["account-a", "account-b", "account-c"],
    ]);
    expect(accountTurnPort.reject.mock.calls.map(([input]) => [input.account_id, input.scope]))
      .toEqual([["account-a", "all"], ["account-b", "model-a"], ["account-c", "model-a"]]);
    expect(accountTurnPort.reject.mock.calls.map(([input]) => input.resets_at)).toEqual(resetTimes);
    expect(attempts.map((attempt) => attempt.prompt)).toEqual([
      "original user input",
      "계정 한도로 직전 응답이 끊겼습니다. 이미 끝낸 도구 작업은 반복하지 말고 남은 작업을 이어서 하세요.",
      "계정 한도로 직전 응답이 끊겼습니다. 이미 끝낸 도구 작업은 반복하지 말고 남은 작업을 이어서 하세요.",
    ]);
    expect(attempts[0]?.inputUuid).toBe("p5-turn");
    expect(attempts[1]?.inputUuid).not.toBe("p5-turn");
    expect(attempts[2]?.inputUuid).not.toBe(attempts[1]?.inputUuid);
    expect(attempts.map((attempt) => attempt.resumeSessionId)).toEqual([
      undefined, "same-claude-session", "same-claude-session",
    ]);
    expect(state.write.mock.calls.filter(([next]) => next.continuation_sent)).toHaveLength(2);
    expect(finalClientEvents[0]).toMatchObject({
      rateLimitType: "seven_day_scoped",
      resetsAt: earliestAvailableAt,
    });
    expect(accountTurnPort.release).toHaveBeenCalledOnce();
    expect(state.clear).toHaveBeenCalledWith("p5-turn");
  });

  it("switches to a successor account with only its access token after a rate limit", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "claude-pool-switch-"));
    roots.push(configDir);
    mkdirSync(join(configDir, "projects"));
    const accounts = [
      {
        account_id: "account-a",
        config_dir: configDir,
        available_count: 2,
        credential: { kind: "access-token" as const, access_token: "token-a" },
      },
      {
        account_id: "account-b",
        config_dir: configDir,
        available_count: 2,
        credential: { kind: "access-token" as const, access_token: "token-b" },
      },
    ];
    const attempts: ClaudeRunOptions[] = [];
    const client: ClaudeClient = {
      async *run() {},
      async *runPersistent(initialOptions, signal) {
        let options = initialOptions;
        for (let index = 0; index < accounts.length; index += 1) {
          attempts.push(options);
          options.onAccountQueryStarted?.();
          if (index > 0) {
            await options.onAccountQueryClosed?.("registry_ttl");
            return;
          }
          await options.onAccountQueryClosed?.("account_switch");
          const decision = await options.onAccountRateLimit!({
            info: { rateLimitType: "five_hour", resetsAt: "2026-11-10T05:00:00.000Z" },
            sessionId: "switch-session",
            inputUuid: "switch-turn",
            inputDelivery: "delivered",
          }, signal);
          if (decision.kind !== "switch") throw new Error("unexpected account switch decision");
          options = { ...options, ...decision.options };
        }
      },
      async close() {},
    };
    const accountTurnPort = {
      select: vi.fn(async (input: { exclude_ids: string[] }) =>
        accounts.find((account) => !input.exclude_ids.includes(account.account_id))!),
      reject: vi.fn(async () => undefined),
      reportAuthFailure: vi.fn(async () => undefined),
      release: vi.fn(async () => undefined),
    };
    const writes: unknown[] = [];
    const state = {
      read: () => null,
      write: vi.fn(async (next: unknown) => { writes.push(structuredClone(next)); }),
      clear: vi.fn(async () => undefined),
    };
    const registry = {
      acquire: () => client,
      close: vi.fn().mockResolvedValue(true),
      release: vi.fn(),
      reserve: vi.fn(),
    };
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work",
      processEnv: { PATH: "/usr/bin", CLAUDE_CODE_OAUTH_TOKEN: "inherited-oauth" },
      claudeAccountPoolEnabled: true,
      trackChildExit: true,
      claudeAccountTurnPort: accountTurnPort as never,
      claudeAccountTurnState: state,
      persistentSessionRegistry: registry,
    }, silentLogger);

    for await (const _ of engine.execute({
      agentSessionId: "switch-session",
      inputUuid: "switch-turn",
      prompt: "original user input",
      model: "claude-sonnet-4.5",
      claudeAccountPoolTarget: true,
    })) {
      // drain
    }

    expect(accountTurnPort.select.mock.calls.map(([input]) => input.exclude_ids)).toEqual([
      [],
      ["account-a"],
    ]);
    expect(accountTurnPort.reject).toHaveBeenCalledWith(expect.objectContaining({
      account_id: "account-a",
      scope: "all",
    }));
    expect(attempts.map((attempt) => attempt.env?.CLAUDE_CODE_OAUTH_TOKEN))
      .toEqual(["token-a", "token-b"]);
    for (const attempt of attempts) {
      expect(attempt.env).not.toHaveProperty("ANTHROPIC_API_KEY");
      expect(attempt.env?.CLAUDE_CONFIG_DIR).toBe(configDir);
    }
    expect(attempts[1]?.resumeSessionId).toBe("switch-session");
    expect(JSON.stringify(writes)).not.toContain("token-a");
    expect(JSON.stringify(writes)).not.toContain("token-b");
    expect(state.clear).toHaveBeenCalledWith("switch-turn");
  });

  it("returns the pool exhaustion code and recovery time when no account is initially available", async () => {
    const client: ClaudeClient = {
      run: vi.fn(async function* () {}),
      runPersistent: vi.fn(async function* () {}),
      close: vi.fn(async () => undefined),
    };
    const accountTurnPort = {
      select: vi.fn(async () => ({
        pool_exhausted: true as const,
        available_count: 0 as const,
        earliest_available_at: "2026-10-28T09:00:00.000Z",
      })),
      reject: vi.fn(),
      reportAuthFailure: vi.fn(async () => undefined),
      release: vi.fn(async () => undefined),
    };
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work",
      client,
      processEnv: { PATH: "/usr/bin" },
      claudeAccountPoolEnabled: true,
      claudeAccountTurnPort: accountTurnPort,
    }, silentLogger);
    const frames: import("../../src/runner/frame_protocol.js").RunnerEventFrame[] = [];
    let executionError: unknown;
    try {
      for await (const frame of engine.executeFrames({
        agentSessionId: "account-session",
        inputUuid: "p5-turn",
        prompt: "original user input",
        model: "claude-sonnet-4.5",
        claudeAccountPoolTarget: true,
      })) frames.push(frame);
    } catch (error) {
      executionError = error;
    }

    expect(executionError).toBeDefined();
    expect(accountTurnPort.select).toHaveBeenCalledOnce();
    expect(client.runPersistent).not.toHaveBeenCalled();
    expect(frames.filter((frame) => frame.kind === "engine_event").map((frame) => frame.payload))
      .toContainEqual(expect.objectContaining({
        type: "error",
        error_code: "claude_rate_limit_stop_failure",
        resets_at: "2026-10-28T09:00:00.000Z",
      }));
  });

  it("keeps the pool exhaustion code but asks for relogin when every account needs it", async () => {
    const client: ClaudeClient = {
      run: vi.fn(async function* () {}),
      runPersistent: vi.fn(async function* () {}),
      close: vi.fn(async () => undefined),
    };
    const accountTurnPort = {
      select: vi.fn(async () => ({
        pool_exhausted: true as const,
        available_count: 0 as const,
        earliest_available_at: null,
        reason: "needs_relogin" as const,
      })),
      reject: vi.fn(),
      reportAuthFailure: vi.fn(async () => undefined),
      release: vi.fn(async () => undefined),
    };
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work",
      client,
      processEnv: { PATH: "/usr/bin" },
      claudeAccountPoolEnabled: true,
      claudeAccountTurnPort: accountTurnPort,
    }, silentLogger);
    const frames: import("../../src/runner/frame_protocol.js").RunnerEventFrame[] = [];
    try {
      for await (const frame of engine.executeFrames({
        agentSessionId: "account-session",
        inputUuid: "p5-turn",
        prompt: "original user input",
        model: "claude-sonnet-4.5",
        claudeAccountPoolTarget: true,
      })) frames.push(frame);
    } catch {
      // The fatal error event ends the turn.
    }

    expect(accountTurnPort.select).toHaveBeenCalledOnce();
    expect(client.runPersistent).not.toHaveBeenCalled();
    expect(frames.filter((frame) => frame.kind === "engine_event").map((frame) => frame.payload))
      .toContainEqual(expect.objectContaining({
        type: "error",
        error_code: "claude_rate_limit_stop_failure",
        message: expect.stringContaining("sign in again"),
      }));
  });

  it.each(["not_sent", "ambiguous"] as const)(
    "handles a first turn without a Claude session ID when input delivery is %s",
    async (inputDelivery) => {
      const attempts: ClaudeRunOptions[] = [];
      const decisions: import("../../src/engine/claude_adapter.js").ClaudeAccountRateLimitSwitchDecision[] = [];
      const client: ClaudeClient = {
        async *run() {},
        async *runPersistent(initialOptions, signal) {
          attempts.push(initialOptions);
          initialOptions.onAccountQueryStarted?.();
          await initialOptions.onAccountQueryClosed?.("account_switch");
          const decision = await initialOptions.onAccountRateLimit!({
            info: { rateLimitType: "seven_day", resetsAt: "2026-10-28T12:00:00.000Z" },
            inputUuid: "first-turn",
            inputDelivery,
          }, signal);
          decisions.push(decision);
          if (decision.kind === "switch") {
            const next = { ...initialOptions, ...decision.options };
            attempts.push(next);
            next.onAccountQueryStarted?.();
            await next.onAccountQueryClosed?.();
            yield { type: "complete", result: "finished" };
            return;
          }
          yield {
            type: "error",
            fatal: true,
            errorCode: "claude_rate_limit_stop_failure",
            message: "Claude account pool exhausted",
            rateLimitType: "seven_day",
            resetsAt: decision.kind === "exhausted" ? decision.resetsAt ?? undefined : undefined,
          };
        },
        async close() {},
      };
      let persistedState: {
        turn_id: string;
        account_id: string;
        attempted_ids: string[];
        continuation_uuid: string | null;
        continuation_sent: boolean;
      } | null = null;
      const state = {
        read: () => persistedState,
        write: vi.fn(async (next: NonNullable<typeof persistedState>) => {
          persistedState = { ...next, attempted_ids: [...next.attempted_ids] };
        }),
        clear: vi.fn(async () => { persistedState = null; }),
      };
      const accountTurnPort = {
        select: vi.fn(async (input: { exclude_ids: string[] }) => {
          const accountId = input.exclude_ids.includes("account-a") ? "account-b" : "account-a";
          return {
            account_id: accountId,
            config_dir: `/accounts/${accountId}`,
            available_count: input.exclude_ids.length === 0 ? 2 : 1,
          };
        }),
        reject: vi.fn(async () => undefined),
        reportAuthFailure: vi.fn(async () => undefined),
        release: vi.fn(async () => undefined),
      };
      const registry = {
        acquire: () => client,
        close: vi.fn().mockResolvedValue(true),
        release: vi.fn(),
        reserve: vi.fn(),
      };
      const engine = new ClaudeEngineAdapter({
        workspaceDir: "/tmp/claude-work",
        processEnv: { PATH: "/usr/bin" },
        claudeAccountPoolEnabled: true,
        trackChildExit: true,
        claudeAccountTurnPort: accountTurnPort as unknown as import("../../src/engine/claude_account_pool.js").ClaudeAccountTurnPort,
        claudeAccountTurnState: state,
        persistentSessionRegistry: registry,
      }, silentLogger);
      const frames: import("../../src/runner/frame_protocol.js").RunnerEventFrame[] = [];
      let executionError: unknown;
      try {
        for await (const frame of engine.executeFrames({
          agentSessionId: "account-session",
          inputUuid: "first-turn",
          prompt: "original first-turn input",
          model: "claude-sonnet-4.5",
          claudeAccountPoolTarget: true,
        })) frames.push(frame);
      } catch (error) {
        executionError = error;
      }

      expect(accountTurnPort.reject).toHaveBeenCalledWith(expect.objectContaining({
        account_id: "account-a",
        scope: "all",
      }));
      if (inputDelivery === "not_sent") {
        expect(executionError).toBeUndefined();
        expect(decisions[0]?.kind).toBe("switch");
        expect(attempts).toHaveLength(2);
        expect(attempts[1]?.prompt).toBe("original first-turn input");
        expect(attempts[1]?.inputUuid).toBe("first-turn");
        expect(attempts[1]).not.toHaveProperty("resumeSessionId");
        expect(attempts[1]?.env?.CLAUDE_CONFIG_DIR).toBe("/accounts/account-b");
        expect(state.write.mock.calls.at(-1)?.[0]).toMatchObject({
          account_id: "account-b",
          attempted_ids: ["account-a"],
          continuation_uuid: null,
          continuation_sent: false,
        });
        expect(accountTurnPort.select).toHaveBeenCalledTimes(2);
      } else {
        expect(executionError).toBeDefined();
        expect(decisions[0]).toMatchObject({ kind: "exhausted", resetsAt: "2026-10-28T12:00:00.000Z" });
        expect(attempts).toHaveLength(1);
        expect(accountTurnPort.select).toHaveBeenCalledOnce();
        expect(frames.filter((frame) => frame.kind === "engine_event"
          && (frame.payload as { type?: string }).type === "error")).toHaveLength(1);
      }
    },
  );

  it("does not resend a durable continuation already marked sent before restart", async () => {
    const client: ClaudeClient = {
      run: vi.fn(async function* () {}),
      runPersistent: vi.fn(async function* () {}),
      close: vi.fn(async () => undefined),
    };
    const accountTurnPort = {
      select: vi.fn(),
      reject: vi.fn(),
      reportAuthFailure: vi.fn(async () => undefined),
      release: vi.fn(async () => undefined),
    };
    const state = {
      read: () => ({
        turn_id: "turn-restart",
        account_id: "account-b",
        attempted_ids: ["account-a"],
        continuation_uuid: "continuation-already-sent",
        continuation_sent: true,
      }),
      write: vi.fn(async () => undefined),
      clear: vi.fn(async () => undefined),
    };
    const registry = {
      acquire: () => client,
      close: vi.fn().mockResolvedValue(true),
      release: vi.fn(),
      reserve: vi.fn(),
    };
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work",
      processEnv: { PATH: "/usr/bin" },
      claudeAccountPoolEnabled: true,
      claudeAccountTurnPort: accountTurnPort,
      claudeAccountTurnState: state,
      persistentSessionRegistry: registry,
    }, silentLogger);

    let executionError: unknown;
    try {
      for await (const _frame of engine.executeFrames({
        agentSessionId: "account-session",
        inputUuid: "turn-restart",
        prompt: "original input",
        model: "claude-sonnet-4.5",
        claudeAccountPoolTarget: true,
      })) {
        // drain the fail-safe error frame
      }
    } catch (error) {
      executionError = error;
    }

    expect(executionError).toBeDefined();
    expect(accountTurnPort.select).not.toHaveBeenCalled();
    expect(client.runPersistent).not.toHaveBeenCalled();
    expect(state.write).not.toHaveBeenCalled();
  });

  it("retains account occupancy after foreground completion while the Query remains open", async () => {
    const activity = {
      foregroundPhase: "idle" as const,
      queryLifecycle: "open" as "open" | "closed",
      backgroundTaskCount: 1 as number,
      pendingInputRequestCount: 0,
      pendingRuntimeSignalCount: 0,
    };
    let closeQueryBinding: (() => Promise<void>) | undefined;
    const client: ClaudeClient = {
      async *run() {},
      async *runPersistent(options) {
        options.onAccountQueryStarted?.();
        closeQueryBinding = options.onAccountQueryClosed;
      },
      persistentRuntimeActivity: () => activity,
      close: vi.fn(async () => {
        activity.queryLifecycle = "closed";
        activity.backgroundTaskCount = 0;
        await closeQueryBinding?.();
      }),
    };
    const accountTurnPort = {
      select: vi.fn().mockResolvedValue({
        account_id: "account-a",
        config_dir: "/accounts/account-a",
        available_count: 1,
      }),
      reject: vi.fn(),
      reportAuthFailure: vi.fn(async () => undefined),
      release: vi.fn().mockResolvedValue(undefined),
    };
    const state = {
      read: () => ({
        turn_id: "turn-live",
        account_id: "account-a",
        attempted_ids: [],
        continuation_uuid: null,
        continuation_sent: false,
      }),
      write: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined),
    };
    const registry = new ClaudeSessionClientRegistry(
      () => client,
      {
        idleTtlMs: 60_000,
        maxEntries: 4,
        onClientClosed: async (sessionId) => {
          await accountTurnPort.release({ session_id: sessionId, clear_all: true });
        },
      },
    );
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work",
      processEnv: { PATH: "/usr/bin" },
      claudeAccountPoolEnabled: true,
      trackChildExit: true,
      claudeAccountTurnPort: accountTurnPort,
      claudeAccountTurnState: state,
      persistentSessionRegistry: registry,
    }, silentLogger);

    for await (const _ of engine.execute({
      agentSessionId: "session-live",
      prompt: "foreground done",
      inputUuid: "turn-live",
      model: "claude-sonnet-4.5",
      claudeAccountPoolTarget: true,
    })) {
      // drain
    }

    expect(accountTurnPort.release).toHaveBeenCalledWith({
      session_id: "session-live",
      account_id: "account-a",
      turn_id: "turn-live",
      keep_query_active: true,
    });
    expect(state.clear).not.toHaveBeenCalled();
    expect(registry.has("session-live")).toBe(true);

    await engine.close();
    expect(accountTurnPort.release).toHaveBeenLastCalledWith({
      session_id: "session-live",
      clear_all: true,
    });
    expect(state.clear).toHaveBeenCalledWith("turn-live");
  });

  it("does not acquire a Claude client when close aborts a pending account selection", async () => {
    let resolveSelection!: (value: {
      account_id: string;
      config_dir: string;
      available_count: number;
    }) => void;
    const selection = new Promise<{
      account_id: string;
      config_dir: string;
      available_count: number;
    }>((resolve) => {
      resolveSelection = resolve;
    });
    const captured: ClaudeRunOptions[] = [];
    const compact = vi.fn(async () => undefined);
    const client: ClaudeClient = {
      ...makeClient([], captured),
      async *runPersistent(options) { captured.push(options); },
      compact,
    };
    const accountTurnPort = {
      select: vi.fn(() => selection),
      reject: vi.fn(),
      reportAuthFailure: vi.fn(async () => undefined),
      release: vi.fn().mockResolvedValue(undefined),
    };
    const state = {
      read: () => null,
      write: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined),
    };
    const registry = {
      acquire: vi.fn(() => client),
      close: vi.fn().mockResolvedValue(true),
      release: vi.fn(),
      reserve: vi.fn(),
    };
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work",
      client,
      processEnv: { PATH: "/usr/bin" },
      claudeAccountPoolEnabled: true,
      claudeAccountTurnPort: accountTurnPort,
      claudeAccountTurnState: state,
      persistentSessionRegistry: registry,
    }, silentLogger);
    const execution = (async () => {
      for await (const _ of engine.execute({
        agentSessionId: "session-a",
        prompt: "hello",
        inputUuid: "turn-a",
        model: "claude-sonnet-4.5",
        claudeAccountPoolTarget: true,
      })) {
        // drain
      }
    })();
    await vi.waitFor(() => expect(accountTurnPort.select).toHaveBeenCalledOnce());

    const closing = engine.close();
    resolveSelection({ account_id: "account-a", config_dir: "/accounts/account-a", available_count: 1 });
    await Promise.all([execution, closing]);

    expect(registry.acquire).toHaveBeenCalledOnce();
    expect(captured).toHaveLength(0);
    expect(state.write).not.toHaveBeenCalled();
    expect(accountTurnPort.release).toHaveBeenCalledWith({
      session_id: "session-a",
      account_id: "account-a",
      turn_id: "turn-a",
    });
    expect(state.clear).toHaveBeenCalledWith("turn-a");
  });

  it("rejects even an empty inherited Anthropic base URL for an official pool turn", async () => {
    const select = vi.fn();
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work",
      client: makeClient([], []),
      processEnv: { ANTHROPIC_BASE_URL: "" },
      claudeAccountPoolEnabled: true,
      claudeAccountTurnPort: {
        select,
        reject: vi.fn(),
        reportAuthFailure: vi.fn(async () => undefined),
        release: vi.fn(),
      },
    }, silentLogger);

    await expect((async () => {
      for await (const _ of engine.execute({
        agentSessionId: "session-a",
        prompt: "hello",
        model: "claude-sonnet-4.5",
        claudeAccountPoolTarget: true,
      })) {
        // drain
      }
    })()).rejects.toThrow("Claude account pool does not allow ANTHROPIC_BASE_URL");
    expect(select).not.toHaveBeenCalled();
  });

  it("leaves Kimi and flag-off turns on their existing environment path", async () => {
    const captured: ClaudeRunOptions[] = [];
    const compact = vi.fn(async () => undefined);
    const client: ClaudeClient = {
      ...makeClient([], captured),
      async *runPersistent(options) { captured.push(options); },
      compact,
    };
    const select = vi.fn();
    const registry = {
      acquire: () => client,
      close: vi.fn().mockResolvedValue(true),
      release: vi.fn(),
      reserve: vi.fn(),
    };
    const base = {
      workspaceDir: "/tmp/claude-work",
      client,
      processEnv: {
        PATH: "/usr/bin",
        ANTHROPIC_API_KEY: "legacy-key",
        CLAUDE_CODE_OAUTH_TOKEN: "legacy-oauth",
      },
      claudeAccountTurnPort: {
        select,
        reject: vi.fn(),
        reportAuthFailure: vi.fn(async () => undefined),
        release: vi.fn(),
      },
      persistentSessionRegistry: registry,
    };
    const engine = new ClaudeEngineAdapter({ ...base, claudeAccountPoolEnabled: true }, silentLogger);
    for await (const _ of engine.execute({
      agentSessionId: "session-a",
      prompt: "kimi",
      inputUuid: "turn-kimi",
      model: "kimi-for-coding",
      claudeAccountPoolTarget: false,
    })) {
      // drain
    }
    const legacy = new ClaudeEngineAdapter(base, silentLogger);
    for await (const _ of legacy.execute({
      agentSessionId: "session-b",
      prompt: "official but pool disabled",
      inputUuid: "turn-legacy",
      model: "claude-sonnet-4.5",
      claudeAccountPoolTarget: true,
    })) {
      // drain
    }
    await legacy.compact("session-b");

    expect(select).not.toHaveBeenCalled();
    expect(compact).toHaveBeenCalledWith("session-b");
    expect(captured[0]?.env).toMatchObject({
      ANTHROPIC_API_KEY: "legacy-key",
      CLAUDE_CODE_OAUTH_TOKEN: "legacy-oauth",
    });
    expect(captured[1]?.env).toMatchObject({
      ANTHROPIC_API_KEY: "legacy-key",
      CLAUDE_CODE_OAUTH_TOKEN: "legacy-oauth",
    });
    expect(captured[0]?.trackChildExit).toBeUndefined();
    expect(captured[1]?.trackChildExit).toBeUndefined();
  });

  it("claudeAutoMemoryEnabled를 client options의 autoMemoryEnabled로 전달하고 없으면 생략한다", async () => {
    const captured: ClaudeRunOptions[] = [];
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client: makeClient([], captured),
        processEnv: {},
      },
      silentLogger,
    );

    for await (const _ of engine.execute({ prompt: "hi", claudeAutoMemoryEnabled: false })) {
      // drain
    }
    for await (const _ of engine.execute({ prompt: "hi" })) {
      // drain
    }

    expect(captured[0]?.autoMemoryEnabled).toBe(false);
    expect(captured[1]).not.toHaveProperty("autoMemoryEnabled");
  });

  it("resolved MCP profile servers를 Claude client options로 전달한다", async () => {
    const captured: ClaudeRunOptions[] = [];
    const resolvedMcpServers = [
      {
        type: "streamable_http" as const,
        name: "soulstream",
        url: "http://127.0.0.1:3105/mcp",
      },
    ];
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client: makeClient([], captured),
        processEnv: {},
        resolvedMcpServers,
      },
      silentLogger,
    );

    for await (const _ of engine.execute({ prompt: "hi" })) {
      // drain
    }

    expect(captured[0]?.resolvedMcpServers).toBe(resolvedMcpServers);
  });

  it("imageAttachmentPaths를 Claude client run options로 전달한다", async () => {
    const captured: ClaudeRunOptions[] = [];
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client: makeClient([], captured),
        processEnv: {},
      },
      silentLogger,
    );

    for await (const _ of engine.execute({
      prompt: "이미지 확인",
      imageAttachmentPaths: ["/tmp/a.png", "/tmp/b.webp"],
    })) {
      // drain
    }

    expect(captured[0]).toMatchObject({
      prompt: "이미지 확인",
      imageAttachmentPaths: ["/tmp/a.png", "/tmp/b.webp"],
    });
  });

  it("delivery-bound inputUuid를 Claude client run options로 전달한다", async () => {
    const captured: ClaudeRunOptions[] = [];
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client: makeClient([], captured),
        processEnv: {},
      },
      silentLogger,
    );
    const inputUuid = "33333333-3333-5333-8333-333333333333";

    for await (const _ of engine.execute({
      prompt: "durable delivery",
      inputUuid,
    })) {
      // drain
    }

    expect(captured[0]).toMatchObject({ inputUuid });
  });

  it("Claude subprocess env는 부모 process env를 보존하고 prompt suggestion 기본값을 더한다", () => {
    const env = buildClaudeEnvironment({
      processEnv: {
        HOME: "/home/test",
        PATH: "/usr/local/bin:/usr/bin",
        USER: "soul",
        LANG: "C.UTF-8",
        SHELL: "/bin/bash",
        LOGNAME: "soul",
        [CLAUDE_OAUTH_TOKEN_ENV]: "env-token",
      },
    });

    expect(env).toMatchObject({
      HOME: "/home/test",
      PATH: "/usr/local/bin:/usr/bin",
      USER: "soul",
      LANG: "C.UTF-8",
      SHELL: "/bin/bash",
      LOGNAME: "soul",
      [CLAUDE_OAUTH_TOKEN_ENV]: "env-token",
      [CLAUDE_PROMPT_SUGGESTION_ENV]: "1",
    });
  });

  it("부모 process env의 prompt suggestion 명시값을 보존한다", () => {
    const env = buildClaudeEnvironment({
      processEnv: {
        HOME: "/home/test",
        [CLAUDE_PROMPT_SUGGESTION_ENV]: "0",
      },
    });

    expect(env).toMatchObject({
      HOME: "/home/test",
      [CLAUDE_PROMPT_SUGGESTION_ENV]: "0",
    });
  });

  it("task extraEnv가 부모 env와 prompt suggestion 기본값을 override한다", () => {
    const env = buildClaudeEnvironment({
      processEnv: {
        HOME: "/home/test",
        PATH: "/usr/bin",
        [CLAUDE_OAUTH_TOKEN_ENV]: "process-token",
      },
      extraEnv: {
        [CLAUDE_OAUTH_TOKEN_ENV]: "task-token",
        [CLAUDE_PROMPT_SUGGESTION_ENV]: "0",
        OMITTED: undefined,
      },
    });

    expect(env).toMatchObject({
      HOME: "/home/test",
      PATH: "/usr/bin",
      [CLAUDE_OAUTH_TOKEN_ENV]: "task-token",
      [CLAUDE_PROMPT_SUGGESTION_ENV]: "0",
    });
    expect(env).not.toHaveProperty("OMITTED");
  });

  it("processEnv와 extraEnv가 모두 없으면 SDK 기본 env 동작을 보존한다", () => {
    expect(buildClaudeEnvironment()).toBeUndefined();
  });

  it("ANTHROPIC_BASE_URL이 있으면 CLAUDE_CODE_MAX_RETRIES 기본값을 1로 제한한다", () => {
    const env = buildClaudeEnvironment({
      processEnv: {
        HOME: "/home/test",
        ANTHROPIC_BASE_URL: "https://opencode.example.test/go",
      },
    });

    expect(env).toMatchObject({
      ANTHROPIC_BASE_URL: "https://opencode.example.test/go",
      [CLAUDE_MAX_RETRIES_ENV]: "1",
    });
  });

  it("명시된 CLAUDE_CODE_MAX_RETRIES는 보존한다", () => {
    const fromProcessEnv = buildClaudeEnvironment({
      processEnv: {
        ANTHROPIC_BASE_URL: "https://opencode.example.test/go",
        [CLAUDE_MAX_RETRIES_ENV]: "5",
      },
    });
    expect(fromProcessEnv?.[CLAUDE_MAX_RETRIES_ENV]).toBe("5");

    const fromExtraEnv = buildClaudeEnvironment({
      processEnv: { ANTHROPIC_BASE_URL: "https://opencode.example.test/go" },
      extraEnv: { [CLAUDE_MAX_RETRIES_ENV]: "7" },
    });
    expect(fromExtraEnv?.[CLAUDE_MAX_RETRIES_ENV]).toBe("7");
  });

  it("ANTHROPIC_BASE_URL이 없으면 CLAUDE_CODE_MAX_RETRIES를 주입하지 않는다", () => {
    const env = buildClaudeEnvironment({ processEnv: { HOME: "/home/test" } });

    expect(env).not.toHaveProperty(CLAUDE_MAX_RETRIES_ENV);
  });

  it("어댑터가 SCRATCH_WORKSPACE_DIR를 extraEnv보다 마지막에 덮어쓴다", async () => {
    await withProcessEnvValue(AGENT_COMMON_FILES_DIR_ENV, "/srv/agent-common", async () => {
      const captured: ClaudeRunOptions[] = [];
      const engine = new ClaudeEngineAdapter(
        {
          workspaceDir: "/tmp/right-claude-work",
          agentId: "claude-agent",
          client: makeClient([], captured),
          processEnv: {},
        },
        silentLogger,
      );

      for await (const _ of engine.execute({
        prompt: "hi",
        extraEnv: {
          [SCRATCH_WORKSPACE_DIR_ENV]: "/tmp/wrong-claude-work",
          [SOULSTREAM_AGENT_ID_ENV]: "wrong-agent",
          [AGENT_COMMON_FILES_DIR_ENV]: "/tmp/wrong-common",
        },
      })) {
        // drain
      }

      expect(captured[0]!.env).toMatchObject({
        [SCRATCH_WORKSPACE_DIR_ENV]: "/tmp/right-claude-work",
        [SOULSTREAM_AGENT_ID_ENV]: "claude-agent",
        [AGENT_COMMON_FILES_DIR_ENV]: "/srv/agent-common",
      });
    });
  });

});

describe("ClaudeEngineAdapter fake client flow", () => {
  it("schedule tool callback을 correlated request/control frame으로 왕복한다", async () => {
    let scheduleResult: unknown;
    const client: ClaudeClient = {
      async *run(options) {
        scheduleResult = await options.runnerRequest?.(runnerRequestFrame("sdk-request-1", {
          kind: "schedule_tool_use",
          agentSessionId: "session-1",
          toolUseId: "tool-use-1",
          toolName: "ScheduleTask",
          input: { prompt: "later" },
          now: "2026-08-10T12:00:00.000Z",
        }));
        yield { type: "complete" };
      },
    };
    const engine = new ClaudeEngineAdapter(
      { workspaceDir: "/tmp/claude-work", client, processEnv: {} },
      silentLogger,
    );
    const iterator = engine.executeFrames({
      agentSessionId: "session-1",
      prompt: "hi",
      scheduleToolUseEnabled: true,
    })[Symbol.asyncIterator]();

    const request = await iterator.next();

    expect(request.value).toMatchObject({
      kind: "request",
      request: {
        kind: "schedule_tool_use",
        agentSessionId: "session-1",
        toolUseId: "tool-use-1",
        now: "2026-08-10T12:00:00.000Z",
      },
    });
    const correlationId = request.value?.kind === "request"
      ? request.value.correlationId
      : "missing";
    await expect(engine.sendControlFrame({
      protocolVersion: RUNNER_FRAME_PROTOCOL_VERSION,
      channel: "control",
      kind: "response",
      correlationId,
      result: {
        status: "ok",
        data: { message: "scheduled", data: { scheduleId: "schedule-1" } },
      },
    })).resolves.toBe(true);

    await expect(iterator.next()).resolves.toMatchObject({
      done: false,
      value: { kind: "engine_event", payload: { type: "complete" } },
    });
    await expect(iterator.next()).resolves.toMatchObject({ done: true });
    expect(scheduleResult).toMatchObject({
      kind: "response",
      result: {
        status: "ok",
        data: { message: "scheduled", data: { scheduleId: "schedule-1" } },
      },
    });
  });

  it("fake client session/text/complete를 runner engine_event frame으로 yield한다", async () => {
    const captured: ClaudeRunOptions[] = [];
    const client = makeClient(
      [
        { type: "session", sessionId: "claude-sess-1" },
        { type: "text", text: "hello from claude" },
        { type: "complete" },
      ],
      captured,
    );
    const engine = new ClaudeEngineAdapter(
      { workspaceDir: "/tmp/claude-work", client, processEnv: {} },
      silentLogger,
    );
    const seen: SSEEventPayload[] = [];

    for await (const frame of engine.executeFrames({ prompt: "hi" })) {
      expect(frame.kind).toBe("engine_event");
      if (frame.kind === "engine_event") {
        seen.push(frame.payload as SSEEventPayload);
      }
    }

    expect(captured[0]).toMatchObject({
      prompt: "hi",
      workspaceDir: "/tmp/claude-work",
    });
    expect(seen.map((event) => event.type)).toEqual([
      "session",
      "assistant_message",
      "complete",
    ]);
    expect(seen[0]).toEqual({ type: "session", session_id: "claude-sess-1" });
    expect(seen[1]).toMatchObject({ type: "assistant_message", content: "hello from claude" });
    expect(seen[2]).toMatchObject({ type: "complete", result: "hello from claude" });
  });

  it("client error event를 fatal error SSE로 전달하고 complete를 강제하지 않는다", async () => {
    const captured: ClaudeRunOptions[] = [];
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client: makeClient([{ type: "error", message: "boom" }], captured),
        processEnv: {},
      },
      silentLogger,
    );
    const seen: SSEEventPayload[] = [];

    await expect(async () => {
      for await (const event of engine.execute({ prompt: "hi" })) {
        seen.push(event);
      }
    }).rejects.toThrow("boom");

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ type: "error", message: "boom", fatal: true });
  });

  it("client recoverable error event를 전달하되 throw하지 않는다", async () => {
    const captured: ClaudeRunOptions[] = [];
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client: makeClient(
          [
            { type: "error", message: "[ede_diagnostic] recovered", fatal: false },
            { type: "complete", result: "done" },
          ],
          captured,
        ),
        processEnv: {},
      },
      silentLogger,
    );
    const seen: SSEEventPayload[] = [];

    for await (const event of engine.execute({ prompt: "hi" })) {
      seen.push(event);
    }

    expect(seen.map((event) => event.type)).toEqual(["error", "complete"]);
    expect(seen[0]).toMatchObject({
      type: "error",
      message: "[ede_diagnostic] recovered",
      fatal: false,
    });
  });

  it("fake client의 Claude parity 이벤트를 mapper 출력 그대로 yield한다", async () => {
    const captured: ClaudeRunOptions[] = [];
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client: makeClient(
          [
            { type: "tool_start", toolName: "Read", toolInput: { file_path: "a.ts" }, toolUseId: "toolu_1", timestamp: 1 },
            { type: "tool_result", toolName: "Read", result: "content", toolUseId: "toolu_1", timestamp: 2 },
            { type: "thinking", thinking: "checking", timestamp: 3 },
            { type: "result", success: true, output: "content", timestamp: 4 },
            { type: "prompt_suggestion", text: "next?", timestamp: 5 },
            { type: "rate_limit", status: "allowed_warning", utilization: 0.91, timestamp: 6 },
            { type: "compact_completed", trigger: "auto", message: "compacted", timestamp: 7 },
            { type: "subagent_start", agentId: "sub-1", agentType: "explorer", timestamp: 8 },
            { type: "subagent_stop", agentId: "sub-1", timestamp: 9 },
            {
              type: "claude_runtime_hook_event",
              hookEventName: "PostToolUse",
              toolName: "Read",
              toolUseId: "toolu_1",
              hookInput: { file_path: "a.ts" },
              timestamp: 10,
            },
          ],
          captured,
        ),
        processEnv: {},
      },
      silentLogger,
    );
    const seen: SSEEventPayload[] = [];

    for await (const event of engine.execute({ prompt: "hi" })) {
      seen.push(event);
    }

    expect(seen.map((event) => event.type)).toEqual([
      "tool_start",
      "tool_result",
      "thinking",
      "result",
      "prompt_suggestion",
      "credential_alert",
      "compact",
      "subagent_start",
      "subagent_stop",
      "claude_runtime_hook_event",
    ]);
    expect(seen[0]).toMatchObject({
      type: "tool_start",
      tool_name: "Read",
      tool_input: { file_path: "a.ts" },
      tool_use_id: "toolu_1",
    });
    expect(seen[5]).toMatchObject({
      type: "credential_alert",
      status: "allowed_warning",
      utilization: 0.91,
    });
    expect(seen[9]).toMatchObject({
      type: "claude_runtime_hook_event",
      hook_event_name: "PostToolUse",
      tool_name: "Read",
      tool_use_id: "toolu_1",
    });
  });

  it("fake client input_request를 SSE로 yield하고 input_response control frame을 client에 전달한다", async () => {
    const delivered: unknown[] = [];
    const release = deferred<void>();
    const client: ClaudeClient = {
      async *run(): AsyncIterable<ClaudeClientEvent> {
        yield {
          type: "input_request",
          requestId: "ask-1",
          toolUseId: "toolu_ask",
          questions: [{ question: "진행할까요?", header: "확인", options: [] }],
          startedAt: 1779264000,
          timeoutSec: 300,
          timestamp: 10,
        };
        await release.promise;
        yield { type: "complete", result: "done", timestamp: 11 };
      },
      async sendControlFrame(frame) {
        delivered.push(frame);
        return true;
      },
    };
    const engine = new ClaudeEngineAdapter(
      { workspaceDir: "/tmp/claude-work", client, processEnv: {} },
      silentLogger,
    );

    const iter = engine.execute({ prompt: "hi" })[Symbol.asyncIterator]();
    const first = await iter.next();
    expect(first.value).toMatchObject({
      type: "input_request",
      request_id: "ask-1",
      tool_use_id: "toolu_ask",
    });

    await expect(
      engine.deliverInputResponse("ask-1", { "진행할까요?": "진행" }),
    ).resolves.toEqual({ status: "delivered" });
    expect(delivered).toEqual([
      expect.objectContaining({
        channel: "control",
        kind: "input_response",
        correlationId: "ask-1",
        answers: { "진행할까요?": "진행" },
      }),
    ]);

    await expect(
      engine.deliverInputResponse("ask-1", { "진행할까요?": "다시" }),
    ).resolves.toEqual({ status: "already_responded" });

    release.resolve();
    const second = await iter.next();
    expect(second.value).toMatchObject({ type: "complete", result: "done" });
    await expect(iter.next()).resolves.toMatchObject({ done: true });
  });

  it("emits AskUserQuestion as a correlated can_use_tool runner request", async () => {
    const client: ClaudeClient = {
      async *run(): AsyncIterable<ClaudeClientEvent> {
        yield {
          type: "input_request",
          requestId: "ask-frame-1",
          toolUseId: "toolu-frame-1",
          questions: [{ question: "계속할까요?", header: "확인", options: [] }],
          startedAt: 1779264000,
          timeoutSec: 300,
          timestamp: 10,
        };
        yield { type: "complete", result: "done", timestamp: 11 };
      },
    };
    const engine = new ClaudeEngineAdapter(
      { workspaceDir: "/tmp/claude-work", client, processEnv: {} },
      silentLogger,
    );
    const frames: RunnerEventFrame[] = [];

    for await (const frame of engine.executeFrames({
      agentSessionId: "session-frame-1",
      prompt: "hi",
    })) {
      frames.push(frame);
    }

    expect(frames).toEqual([
      expect.objectContaining({
        kind: "engine_event",
        payload: expect.objectContaining({
          type: "input_request",
          request_id: "ask-frame-1",
        }),
      }),
      expect.objectContaining({
        kind: "request",
        correlationId: "ask-frame-1",
        request: {
          kind: "can_use_tool",
          agentSessionId: "session-frame-1",
          toolUseId: "toolu-frame-1",
          toolName: "AskUserQuestion",
          input: {
            questions: [{ question: "계속할까요?", header: "확인", options: [] }],
          },
        },
      }),
      expect.objectContaining({
        kind: "engine_event",
        payload: expect.objectContaining({ type: "complete", result: "done" }),
      }),
    ]);
  });

  it("expired input_request 이후 late response는 delivered가 아니다", async () => {
    const client: ClaudeClient = {
      async *run(): AsyncIterable<ClaudeClientEvent> {
        yield {
          type: "input_request",
          requestId: "ask-expired",
          questions: [],
          startedAt: 1779264000,
          timeoutSec: 1,
        };
        yield { type: "input_request_expired", requestId: "ask-expired" };
      },
      async sendControlFrame() {
        throw new Error("should not be called after expired");
      },
    };
    const engine = new ClaudeEngineAdapter(
      { workspaceDir: "/tmp/claude-work", client, processEnv: {} },
      silentLogger,
    );
    for await (const _ of engine.execute({ prompt: "hi" })) {
      // drain input_request and expired
    }

    await expect(
      engine.deliverInputResponse("ask-expired", { q: "late" }),
    ).resolves.toEqual({ status: "expired" });
  });

  it("intervene interrupts once and reserves the input for a separately owned next turn", async () => {
    const release = deferred<void>();
    const captured: ClaudeRunOptions[] = [];
    const interruptActiveTurnForSteer = vi.fn().mockResolvedValue(true);
    let activeSignal: AbortSignal | null = null;
    const client: ClaudeClient = {
      async *run(options: ClaudeRunOptions, signal: AbortSignal): AsyncIterable<ClaudeClientEvent> {
        captured.push(options);
        activeSignal = signal;
        yield { type: "session", sessionId: "claude-sess-1" };
        await release.promise;
        yield { type: "complete" };
      },
      interruptActiveTurnForSteer,
    };
    const engine = new ClaudeEngineAdapter(
      { workspaceDir: "/tmp/claude-work", client, processEnv: {} },
      silentLogger,
    );
    const onIntervention = vi.fn().mockResolvedValue("legacy callback intervention");

    const channel = new InProcessRunnerFrameChannel();
    const execution = { prompt: "hi", onIntervention };
    channel.start(() => engine.executeToFrameChannel(execution, channel));
    const iterator = channel[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toMatchObject({
      value: { kind: "engine_event", payload: { type: "session" } },
    });

    let interventionSettled = false;
    const intervention = engine.intervene({ prompt: "redirect" }).then((result) => {
      interventionSettled = true;
      return result;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(interventionSettled).toBe(false);

    release.resolve();
    await expect(iterator.next()).resolves.toMatchObject({
      value: { kind: "engine_event", payload: { type: "complete" } },
    });
    await expect(iterator.next()).resolves.toMatchObject({ done: true });
    await expect(intervention).resolves.toEqual({
      status: "not_delivered",
      mechanism: "interrupt_then_next_turn",
      reason: "next_turn_required",
    });
    expect(interruptActiveTurnForSteer).toHaveBeenCalledTimes(1);
    expect((activeSignal as AbortSignal | null)?.aborted).toBe(false);
    expect(captured[0]).not.toHaveProperty("onIntervention");
    expect(onIntervention).not.toHaveBeenCalled();
  });

  it("runtime-v2 adapters reuse a session client and normal close keeps its Query owner alive", async () => {
    const runPersistent = vi.fn(
      async function* (): AsyncIterable<ClaudeClientEvent> {
        yield { type: "complete", result: "done" };
      },
    );
    const close = vi.fn().mockResolvedValue(undefined);
    const client: ClaudeClient = {
      async *run(): AsyncIterable<ClaudeClientEvent> {
        throw new Error("legacy run must remain unreachable behind runtime-v2");
      },
      runPersistent,
      close,
    };
    const registry = new ClaudeSessionClientRegistry(
      () => client,
      { idleTtlMs: 300_000, maxEntries: 16 },
    );
    const first = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client: {
          async *run(): AsyncIterable<ClaudeClientEvent> {
            throw new Error("adapter-local legacy client must remain unused");
          },
        },
        persistentSessionRegistry: registry,
        processEnv: {},
      },
      silentLogger,
    );

    for await (const _ of first.execute({
      agentSessionId: "agent-session-1",
      prompt: "first",
    })) {}
    await first.close();

    const second = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        persistentSessionRegistry: registry,
        client,
        processEnv: {},
      },
      silentLogger,
    );
    for await (const _ of second.execute({
      agentSessionId: "agent-session-1",
      prompt: "second",
    })) {}
    await second.close();

    expect(runPersistent).toHaveBeenCalledTimes(2);
    expect(registry.size()).toBe(1);
    expect(close).not.toHaveBeenCalled();
    await registry.shutdown();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("carries the newly selected account token into the next turn's SDK environment", async () => {
    const captured: ClaudeRunOptions[] = [];
    const selections = [
      {
        account_id: "account-a",
        config_dir: "/sandbox/claude-config",
        available_count: 1,
        credential: { kind: "access-token" as const, access_token: "token-a" },
      },
      {
        account_id: "account-b",
        config_dir: "/sandbox/claude-config",
        available_count: 1,
        credential: { kind: "access-token" as const, access_token: "token-b" },
      },
    ];
    let selectionIndex = 0;
    const accountPort = {
      select: vi.fn(async () => selections[Math.min(selectionIndex++, selections.length - 1)]!),
      reject: vi.fn(),
      reportAuthFailure: vi.fn(async () => undefined),
      release: vi.fn(async () => undefined),
    };
    const client: ClaudeClient = {
      async *run(): AsyncIterable<ClaudeClientEvent> {
        throw new Error("legacy run must remain unreachable behind runtime-v2");
      },
      async *runPersistent(options): AsyncIterable<ClaudeClientEvent> {
        captured.push(options);
        yield { type: "complete", result: "done" };
      },
      async close() {
        // no-op
      },
    };
    const registry = new ClaudeSessionClientRegistry(
      () => client,
      { idleTtlMs: 300_000, maxEntries: 16 },
    );
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work",
      processEnv: {},
      claudeAccountPoolEnabled: true,
      trackChildExit: true,
      claudeAccountTurnPort: accountPort,
      persistentSessionRegistry: registry,
    }, silentLogger);

    for await (const _ of engine.execute({
      agentSessionId: "session-pool-token",
      prompt: "first",
      inputUuid: "turn-pool-token-1",
      model: "claude-sonnet-4.5",
      claudeAccountPoolTarget: true,
    })) { /* drain */ }
    for await (const _ of engine.execute({
      agentSessionId: "session-pool-token",
      prompt: "second",
      inputUuid: "turn-pool-token-2",
      model: "claude-sonnet-4.5",
      claudeAccountPoolTarget: true,
    })) { /* drain */ }

    expect(accountPort.select).toHaveBeenCalledTimes(2);
    expect(captured).toHaveLength(2);
    expect(captured[0]?.env).toMatchObject({
      CLAUDE_CONFIG_DIR: "/sandbox/claude-config",
      CLAUDE_CODE_OAUTH_TOKEN: "token-a",
    });
    expect(captured[1]?.env).toMatchObject({
      CLAUDE_CONFIG_DIR: "/sandbox/claude-config",
      CLAUDE_CODE_OAUTH_TOKEN: "token-b",
    });
    await registry.shutdown();
  });

  it("runtime-v2 backend rollover closes the exhausted Query owner and acquires a fresh client", async () => {
    const closes: Array<ReturnType<typeof vi.fn>> = [];
    const captured: ClaudeRunOptions[] = [];
    let clientNumber = 0;
    const registry = new ClaudeSessionClientRegistry(
      () => {
        clientNumber += 1;
        const close = vi.fn().mockResolvedValue(undefined);
        closes.push(close);
        return {
          async *run(): AsyncIterable<ClaudeClientEvent> {
            throw new Error("legacy run must remain unreachable behind runtime-v2");
          },
          async *runPersistent(options): AsyncIterable<ClaudeClientEvent> {
            captured.push(options);
            yield { type: "session", sessionId: `backend-${clientNumber}` };
            yield { type: "complete", result: "done" };
          },
          close,
        };
      },
      { idleTtlMs: 300_000, maxEntries: 16 },
    );
    // resume 전 로컬 JSONL 확인(#1075 U3)이 실제 spawn을 막지 않도록 기록 파일을 둔다.
    const workspaceDir = mkdtempSync(join(tmpdir(), "claude-backend-rollover-"));
    roots.push(workspaceDir);
    const configDir = mkdtempSync(join(tmpdir(), "claude-backend-rollover-config-"));
    roots.push(configDir);
    const projectDir = join(
      configDir,
      "projects",
      realpathSync(workspaceDir).replace(/[^a-zA-Z0-9]/g, "-"),
    );
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(join(projectDir, "backend-old.jsonl"), "{}\n");
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir,
        client: makeClient([], []),
        persistentSessionRegistry: registry,
        processEnv: { CLAUDE_CONFIG_DIR: configDir },
      },
      silentLogger,
    );

    for await (const _ of engine.execute({
      agentSessionId: "agent-session-1",
      prompt: "first",
      resumeSessionId: "backend-old",
    })) {}
    for await (const _ of engine.execute({
      agentSessionId: "agent-session-1",
      prompt: "replay",
      backendSessionRolloverFrom: "backend-old",
    })) {}

    expect(clientNumber).toBe(2);
    expect(closes[0]).toHaveBeenCalledWith("backend_rollover");
    expect(captured[1]).not.toHaveProperty("resumeSessionId");
    await engine.close();
    await registry.shutdown();
  });

  it("ClaudeEngineAdapter.compact는 fake client compact boundary를 호출한다", async () => {
    const compactResult = { usedTokens: 14223, maxTokens: 1000000, estimated: true };
    const compact = vi.fn().mockResolvedValue(compactResult);
    const client: ClaudeClient = {
      async *run(): AsyncIterable<ClaudeClientEvent> {
        yield { type: "complete" };
      },
      compact,
    };
    const engine = new ClaudeEngineAdapter(
      { workspaceDir: "/tmp/claude-work", client, processEnv: {} },
      silentLogger,
    );

    await expect(engine.compact("claude-sess-1")).resolves.toEqual(compactResult);

    expect(compact).toHaveBeenCalledWith("claude-sess-1");
  });
});

describe("Claude transient 429 retry", () => {
  const goMonthlyLimit = "API Error: Request rejected (429) · OpenCode Go usage limit reached (monthly)";

  it("OpenCode Go 월 한도는 일시적 429가 아니다", () => {
    expect(isTransientClaude429ErrorMessage(goMonthlyLimit, "claude_sdk_result_error")).toBe(false);
  });

  it("OpenCode Go 한도를 재시도하지 않고 한도 코드로 방출한다", async () => {
    const captured: ClaudeRunOptions[] = [];
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client: makeAttemptClient([() => [{
          type: "error", fatal: true, message: goMonthlyLimit, errorCode: "claude_sdk_result_error",
        }]], captured),
        processEnv: {},
        transient429RetryDelayMs: 0,
      },
      silentLogger,
    );
    const seen: SSEEventPayload[] = [];

    await expect(async () => {
      for await (const event of engine.execute({ prompt: "hi" })) seen.push(event);
    }).rejects.toThrow(goMonthlyLimit);

    expect(captured).toHaveLength(1);
    expect(seen.some((event) => event.type === "progress")).toBe(false);
    expect(seen.at(-1)).toMatchObject({
      type: "error", fatal: true, message: goMonthlyLimit, error_code: "claude_gateway_usage_limit",
    });
    expect(isUsageLimitStopErrorCode("claude_gateway_usage_limit")).toBe(true);
  });

  it("한도 문구가 없는 SDK 일반 오류 코드를 유지한다", async () => {
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client: makeClient([{ type: "error", fatal: true, message: "일반 오류", errorCode: "claude_sdk_result_error" }], []),
        processEnv: {},
      },
      silentLogger,
    );
    const seen: SSEEventPayload[] = [];

    await expect(async () => {
      for await (const event of engine.execute({ prompt: "hi" })) seen.push(event);
    }).rejects.toThrow("일반 오류");
    expect(seen.at(-1)).toMatchObject({ type: "error", error_code: "claude_sdk_result_error" });
  });

  it("한도 문구에 구체 오류 코드가 있으면 그 코드를 유지한다", async () => {
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client: makeClient([{ type: "error", fatal: true, message: goMonthlyLimit, errorCode: "claude_prompt_too_long" }], []),
        processEnv: {},
        transient429RetryDelayMs: 0,
      },
      silentLogger,
    );
    const seen: SSEEventPayload[] = [];

    await expect(async () => {
      for await (const event of engine.execute({ prompt: "hi" })) seen.push(event);
    }).rejects.toThrow(goMonthlyLimit);
    expect(seen.at(-1)).toMatchObject({ type: "error", error_code: "claude_prompt_too_long" });
  });

  it("일시적 429 메시지를 구독·계정 한도 소진과 구분한다", () => {
    expect(isTransientClaude429ErrorMessage(
      "API Error: Request rejected (429) · Upstream request failed: "
      + "[prefill_cap_refused] the cell is at capacity; retry shortly (after 30 s)",
    )).toBe(true);
    expect(isTransientClaude429ErrorMessage(TRANSIENT_429_OVERLOADED_TEXT)).toBe(true);
    expect(isTransientClaude429ErrorMessage("rate_limit_error")).toBe(true);

    expect(isTransientClaude429ErrorMessage(
      "You've hit your usage limit. Try again later.",
    )).toBe(false);
    expect(isTransientClaude429ErrorMessage(
      "429 rate_limit_error",
      "claude_rate_limit_stop_failure",
    )).toBe(false);
    expect(isTransientClaude429ErrorMessage(
      "429 rate_limit_error",
      "claude_usage_limit_stop",
    )).toBe(false);
    expect(isTransientClaude429ErrorMessage("400 invalid JSON")).toBe(false);
    expect(isTransientClaude429ErrorMessage(undefined)).toBe(false);
    expect(isTransientClaude429ErrorMessage(null)).toBe(false);
  });

  it("재시도 대기 시간을 메시지의 after N s에서 읽고 1~60초로 제한한다", () => {
    expect(parseTransient429RetryDelayMs("retry shortly (after 30 s)")).toBe(30_000);
    expect(parseTransient429RetryDelayMs("no hint")).toBe(15_000);
    expect(parseTransient429RetryDelayMs("retry shortly (after 999 s)")).toBe(60_000);
    expect(parseTransient429RetryDelayMs("retry shortly (after 0 s)")).toBe(1_000);
    expect(parseTransient429RetryDelayMs("no hint", 5)).toBe(5);
  });

  it("일시적 429에서 세션을 이어 재시도하고 성공하면 complete로 끝난다", async () => {
    const captured: ClaudeRunOptions[] = [];
    const client = makeAttemptClient(
      [
        () => transient429FailureEvents("claude-sess-retry"),
        () => [
          { type: "session", sessionId: "claude-sess-retry" },
          { type: "text", text: "재개 완료" },
          { type: "complete", result: "재개 완료" },
        ],
      ],
      captured,
    );
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client,
        processEnv: {},
        transient429RetryDelayMs: 0,
      },
      silentLogger,
    );
    const seen: SSEEventPayload[] = [];

    for await (const event of engine.execute({ prompt: "hi" })) {
      seen.push(event);
    }

    expect(captured).toHaveLength(2);
    expect(captured[0]?.prompt).toBe("hi");
    expect(captured[0]?.resumeSessionId).toBeUndefined();
    expect(captured[1]).toMatchObject({
      resumeSessionId: "claude-sess-retry",
      prompt: TRANSIENT_429_CONTINUATION_PROMPT,
    });
    expect(typeof captured[1]?.inputUuid).toBe("string");
    expect(captured[1]?.inputUuid).not.toBe(captured[0]?.inputUuid);

    expect(seen.map((event) => event.type)).toEqual([
      "session",
      "claude_runtime_hook_event",
      "context_usage",
      "progress",
      "session",
      "assistant_message",
      "complete",
    ]);
    expect(seen[1]).toMatchObject({
      type: "claude_runtime_hook_event",
      hook_event_name: "StopFailure",
    });
    expect(seen[3]).toMatchObject({ type: "progress" });
    expect((seen[3] as { text?: string }).text).toContain("1/3");
    expect(seen[5]).toMatchObject({ type: "assistant_message", content: "재개 완료" });
    expect(seen.some((event) => event.type === "assistant_error")).toBe(false);
    expect(seen.some((event) => event.type === "error")).toBe(false);
    expect(seen.some(
      (event) => event.type === "assistant_message" && event.content === TRANSIENT_429_OVERLOADED_TEXT,
    )).toBe(false);
    expect(seen.some((event) => event.type === "result")).toBe(false);
  });

  it("일시적 429 재시도 시 영속 세션을 닫고 새 연결로 다시 연다", async () => {
    const captured: ClaudeRunOptions[] = [];
    const closeReasons: string[] = [];
    let clientNumber = 0;
    const registry = new ClaudeSessionClientRegistry(
      () => {
        clientNumber += 1;
        const attempt = clientNumber;
        return {
          async *run(): AsyncIterable<ClaudeClientEvent> {
            throw new Error("legacy run must remain unreachable behind runtime-v2");
          },
          async *runPersistent(options): AsyncIterable<ClaudeClientEvent> {
            captured.push(options);
            if (attempt === 1) {
              yield* clientEvents(transient429FailureEvents("claude-sess-persistent"));
              return;
            }
            yield { type: "session", sessionId: "claude-sess-persistent" };
            yield { type: "complete", result: "done" };
          },
          async close(reason) {
            closeReasons.push(reason ?? "default");
          },
        };
      },
      { idleTtlMs: 300_000, maxEntries: 16 },
    );
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client: makeClient([], []),
        persistentSessionRegistry: registry,
        processEnv: {},
        transient429RetryDelayMs: 0,
      },
      silentLogger,
    );

    for await (const _ of engine.execute({
      agentSessionId: "agent-session-1",
      prompt: "hi",
    })) {
      // drain
    }

    expect(clientNumber).toBe(2);
    expect(closeReasons[0]).toBe("explicit_cancel");
    expect(captured).toHaveLength(2);
    expect(captured[1]).toMatchObject({
      resumeSessionId: "claude-sess-persistent",
      prompt: TRANSIENT_429_CONTINUATION_PROMPT,
    });

    await engine.close();
    await registry.shutdown();
  });

  it("3회 재시도를 모두 실패하면 마지막 오류를 방출하고 종료한다", async () => {
    const captured: ClaudeRunOptions[] = [];
    const client = makeAttemptClient(
      Array.from(
        { length: DEFAULT_CLAUDE_TRANSIENT_429_MAX_RETRIES + 1 },
        () => () => transient429FailureEvents("claude-sess-retry"),
      ),
      captured,
    );
    const engine = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-work",
        client,
        processEnv: {},
        transient429RetryDelayMs: 0,
      },
      silentLogger,
    );
    const seen: SSEEventPayload[] = [];

    await expect(async () => {
      for await (const event of engine.execute({ prompt: "hi" })) {
        seen.push(event);
      }
    }).rejects.toThrow(TRANSIENT_429_OVERLOADED_TEXT);

    expect(captured).toHaveLength(DEFAULT_CLAUDE_TRANSIENT_429_MAX_RETRIES + 1);
    expect(captured[3]).toMatchObject({
      resumeSessionId: "claude-sess-retry",
      prompt: TRANSIENT_429_CONTINUATION_PROMPT,
    });
    expect(seen.filter((event) => event.type === "progress")).toHaveLength(
      DEFAULT_CLAUDE_TRANSIENT_429_MAX_RETRIES,
    );
    const finalResult = seen.find((event) => event.type === "result");
    expect(finalResult).toMatchObject({ type: "result", success: false });
    expect(seen.at(-1)).toMatchObject({
      type: "error",
      fatal: true,
      message: TRANSIENT_429_OVERLOADED_TEXT,
    });
  });

  it("일반 오류와 구독 한도 오류는 429 재시도를 하지 않는다", async () => {
    const failures: Extract<ClaudeClientEvent, { type: "error" }>[] = [
      { type: "error", fatal: true, message: "400 invalid JSON" },
      { type: "error", fatal: true, message: "You've hit your usage limit. Try again later." },
      {
        type: "error",
        fatal: true,
        message: TRANSIENT_429_OVERLOADED_TEXT,
        errorCode: "claude_rate_limit_stop_failure",
      },
    ];

    for (const failure of failures) {
      const captured: ClaudeRunOptions[] = [];
      const client = makeAttemptClient([() => [failure]], captured);
      const engine = new ClaudeEngineAdapter(
        {
          workspaceDir: "/tmp/claude-work",
          client,
          processEnv: {},
          transient429RetryDelayMs: 0,
        },
        silentLogger,
      );
      const seen: SSEEventPayload[] = [];

      await expect(async () => {
        for await (const event of engine.execute({ prompt: "hi" })) {
          seen.push(event);
        }
      }).rejects.toThrow(failure.message);

      expect(captured).toHaveLength(1);
      expect(seen.some((event) => event.type === "progress")).toBe(false);
    }
  });
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
