import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { ClaudeAccountSessionActivity } from "../../src/claude_accounts/session_activity.js";
import { ClaudeSessionClientRegistry } from "../../src/engine/claude_session_client_registry.js";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import {
  buildClaudeAccountPoolEnvironment,
  assertClaudeAccountPoolOverrides,
  type ClaudeAccountPoolTurn,
} from "../../src/engine/claude_account_pool.js";
import { CENTRAL_ACCOUNT_MARKER_FILENAME } from "../../src/claude_accounts/central_credentials_file.js";
import {
  ClaudeEngineAdapter,
  type ClaudeClient,
  type ClaudeRunOptions,
} from "../../src/engine/claude_adapter.js";

describe("Claude account pool environment", () => {
  it("uses the selected profile and removes inherited credentials", () => {
    const env = buildClaudeAccountPoolEnvironment({
      ANTHROPIC_API_KEY: "inherited-key",
      CLAUDE_CODE_OAUTH_TOKEN: "inherited-oauth",
      ANTHROPIC_AUTH_TOKEN: "inherited-auth",
      CLAUDE_AUTH_TOKEN_PATH: "/tmp/legacy-token",
      PATH: "/usr/bin",
    }, { account_id: "account-a", config_dir: "/accounts/a", available_count: 1 });

    expect(env).toEqual({ PATH: "/usr/bin", CLAUDE_CONFIG_DIR: "/accounts/a" });
  });

  it("writes the central turn's token to its profile instead of the environment", () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-pool-central-"));
    try {
      const env = buildClaudeAccountPoolEnvironment({
        ANTHROPIC_API_KEY: "inherited-key",
        CLAUDE_CODE_OAUTH_TOKEN: "inherited-oauth",
        ANTHROPIC_AUTH_TOKEN: "inherited-auth",
        CLAUDE_AUTH_TOKEN_PATH: "/tmp/legacy-token",
        PATH: "/usr/bin",
      }, {
        account_id: "account-b",
        config_dir: configDir,
        available_count: 2,
        source: "central",
        credential: {
          kind: "access-token",
          access_token: "selected-token-b",
          expires_at: "2026-12-11T04:28:13.000Z",
        },
      });

      expect(env).toEqual({ PATH: "/usr/bin", CLAUDE_CONFIG_DIR: configDir });
      const credentialsPath = path.join(configDir, ".credentials.json");
      const oauth = JSON.parse(fs.readFileSync(credentialsPath, "utf8")).claudeAiOauth;
      expect(oauth.accessToken).toBe("selected-token-b");
      expect(oauth.expiresAt).toBe(Date.parse("2026-12-11T04:28:13.000Z"));
      expect(oauth.scopes).toContain("user:inference");
      expect(oauth).not.toHaveProperty("refreshToken");
      expect(fs.statSync(credentialsPath).mode & 0o777).toBe(0o600);
      const markerPath = path.join(configDir, CENTRAL_ACCOUNT_MARKER_FILENAME);
      expect(fs.readFileSync(markerPath, "utf8").trim()).toBe("account-b");
      expect(fs.statSync(markerPath).mode & 0o777).toBe(0o600);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  it("hands a local restricted turn only the selected account's access token", () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-pool-local-"));
    try {
      const markerPath = path.join(configDir, CENTRAL_ACCOUNT_MARKER_FILENAME);
      fs.writeFileSync(markerPath, "account-a\n", { mode: 0o600 });
      const env = buildClaudeAccountPoolEnvironment({
        ANTHROPIC_API_KEY: "inherited-key",
        CLAUDE_CODE_OAUTH_TOKEN: "inherited-oauth",
        ANTHROPIC_AUTH_TOKEN: "inherited-auth",
        CLAUDE_AUTH_TOKEN_PATH: "/tmp/legacy-token",
        PATH: "/usr/bin",
      }, {
        account_id: "account-b",
        config_dir: configDir,
        available_count: 2,
        credential: { kind: "access-token", access_token: "selected-token-b" },
      });

      expect(env).toEqual({
        PATH: "/usr/bin",
        CLAUDE_CONFIG_DIR: configDir,
        CLAUDE_CODE_OAUTH_TOKEN: "selected-token-b",
      });
      expect(fs.existsSync(path.join(configDir, ".credentials.json"))).toBe(false);
      expect(fs.existsSync(markerPath)).toBe(false);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  it("rejects explicit authentication and base URL overrides for an official model", () => {
    for (const key of [
      "ANTHROPIC_BASE_URL",
      "ANTHROPIC_AUTH_TOKEN",
      "CLAUDE_AUTH_TOKEN_PATH",
      "CLAUDE_CODE_OAUTH_TOKEN",
    ]) {
      expect(() => assertClaudeAccountPoolOverrides({ [key]: "override" })).toThrow(
        `Claude account pool does not allow ${key}`,
      );
    }
  });

  it("accepts a resolved account selection as the turn binding", () => {
    const binding: ClaudeAccountPoolTurn = {
      account_id: "account-a",
      config_dir: "/accounts/a",
      available_count: 1,
    };
    expect(buildClaudeAccountPoolEnvironment({}, binding).CLAUDE_CONFIG_DIR)
      .toBe("/accounts/a");
  });
});

describe("Claude account pool without a model", () => {
  it.each([
    ["needs_relogin", "claude_accounts_need_relogin"],
    ["rate_limited", "claude_rate_limit_stop_failure"],
    ["no_permitted_account", "claude_account_unavailable"],
    ["account_unavailable", "claude_account_unavailable"],
  ] as const)("preserves %s on start, switch and compact", async (reason, code) => {
    const reset = reason === "rate_limited" ? "2027-01-01T00:00:00.000Z" : null;
    const select = vi.fn().mockResolvedValue({ pool_exhausted: true, available_count: 0, reason, earliest_available_at: reset });
    const client: ClaudeClient = {
      async *runPersistent(options, signal) {
        await options.onAccountRateLimit!({ info: {}, inputUuid: "t", inputDelivery: "not_sent" }, signal);
        yield { type: "complete", result: "unexpected" };
      },
      async close() {},
    };
    const engine = () => new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work", client, processEnv: {}, claudeAccountPoolEnabled: true,
      claudeAccountTurnPort: { select, reject: vi.fn(), release: vi.fn(), reportAuthFailure: vi.fn() },
      persistentSessionRegistry: { acquire: () => client, release: vi.fn(), reserve: vi.fn(), close: vi.fn() } as never,
    }, pino({ level: "silent" }));
    const params = { agentSessionId: "s", prompt: "hello", inputUuid: "t", claudeAccountPoolTarget: true };
    for (const switching of [false, true]) {
      if (switching) select.mockResolvedValueOnce({ account_id: "a", config_dir: "/accounts/a", available_count: 1 });
      const events: unknown[] = [];
      await expect((async () => {
        for await (const event of engine().execute(params)) events.push(event);
      })()).rejects.toThrow();
      if (!reset) expect(events).not.toContainEqual(expect.objectContaining({ resets_at: expect.anything() }));
      expect(events).toContainEqual(expect.objectContaining({ error_code: code, ...(reset ? { resets_at: reset } : {}) }));
      if (switching) {
        expect(events).not.toContainEqual(expect.objectContaining({ account_input_not_sent: true }));
      } else {
        expect(events).toContainEqual(expect.objectContaining({ account_input_not_sent: true }));
      }
    }
    await expect(engine().compact("backend", params)).rejects.toMatchObject({ reason, error_code: code, resets_at: reset });
  });

  it.each([
    ["ko", "사용 권한이 있는 Claude 계정 중 이 컴퓨터에 연결되어 켜진 계정이 없습니다."],
    [undefined, "None of the Claude accounts you can use are connected and turned on on this computer."],
  ] as const)("saves and throws the same permission message (%s)", async (replyLanguage, message) => {
    const select = vi.fn().mockResolvedValue({ pool_exhausted: true, reason: "no_permitted_account",
      available_count: 0, earliest_available_at: null, replyLanguage });
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work", processEnv: {}, claudeAccountPoolEnabled: true,
      claudeAccountTurnPort: { select, reject: vi.fn(), release: vi.fn(), reportAuthFailure: vi.fn() },
    }, pino({ level: "silent" }));
    const events: unknown[] = [];
    await expect((async () => {
      for await (const event of engine.execute({ agentSessionId: "s", prompt: "hello", claudeAccountPoolTarget: true })) events.push(event);
    })()).rejects.toMatchObject({ message });
    expect(events).toContainEqual(expect.objectContaining({ message, account_reason: "no_permitted_account" }));
  });

  it.each([false, true])("keeps the successor counted after an account change (revoked=%s)", async revoked => {
    const activity = new ClaudeAccountSessionActivity();
    const closes: string[] = [];
    const counts: Array<[string, number]> = [];
    const registry = new ClaudeSessionClientRegistry(() => ({
      async *runPersistent(options) {
        const id = options.account!.id;
        if (id === "b" && revoked) expect(closes).toEqual(["s"]);
        counts.push([id, activity.activeSessions(id)]);
        yield { type: "complete", result: "done" };
      },
      async close() {},
      persistentRuntimeActivity: () => null,
    }), {
      idleTtlMs: 60_000, maxEntries: 4,
      onClientClosed(session_id) {
        closes.push(session_id);
        activity.release({ session_id, clear_all: true });
      },
    });
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work", processEnv: {}, claudeAccountPoolEnabled: true,
      persistentSessionRegistry: registry,
      claudeAccountTurnPort: {
        async select({ session_id, turn_id }) {
          const id = turn_id === "first" ? "a" : "b";
          activity.assign(session_id, id, turn_id);
          return { account_id: id, config_dir: "/accounts/" + id, available_count: 1 };
        },
        async release(input) { activity.release(input); },
        reject: vi.fn(), reportAuthFailure: vi.fn(),
      },
    }, pino({ level: "silent" }));
    for (const inputUuid of ["first", "second"]) {
      for await (const _ of engine.execute({ agentSessionId: "s", prompt: "hello", inputUuid,
        claudeAccountPoolTarget: true,
        ...(revoked && inputUuid === "second"
          ? { claudeAccountScope: { kind: "accounts" as const, accountIds: ["b"] } } : {}),
      })) { /* drain */ }
    }
    await registry.close("s");
    expect(counts).toEqual([["a", 1], ["b", 1]]);
    expect(activity.activeSessions("b")).toBe(0);
  });

  it("switches through the host on a limit and discards revoked clients before compact and execution", async () => {
    const seen: string[] = [];
    let current = 0;
    const acquire = () => {
      const clientId = current;
      const client: ClaudeClient = {
        async *runPersistent(options, signal) {
          seen.push("run-" + clientId + "-" + options.account?.id);
          if (options.account?.id === "a") {
            const result = await options.onAccountRateLimit!({ info: {}, inputUuid: "t", inputDelivery: "not_sent" }, signal);
            if (result.kind === "switch") seen.push("switch-" + result.options.account?.id);
          }
          yield { type: "complete", result: "done" };
        },
        async compact(_, options) {
          seen.push("compact-" + clientId + "-" + options?.account?.id);
          return undefined;
        },
        async close() {},
      };
      return client;
    };
    const allowed = ["a", "b", "c", "d"];
    const select = vi.fn(async () => {
      const id = allowed.shift()!;
      return { account_id: id, config_dir: "/accounts/" + id, available_count: 2 };
    });
    const engine = new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work", processEnv: {}, claudeAccountPoolEnabled: true,
      claudeAccountTurnPort: { select, reject: vi.fn(), release: vi.fn(), reportAuthFailure: vi.fn() },
      persistentSessionRegistry: { acquire, close: async () => { current++; }, release: vi.fn(), reserve: vi.fn() } as never,
    }, pino({ level: "silent" }));
    const params = { agentSessionId: "s", prompt: "hello", claudeAccountPoolTarget: true };
    for await (const _ of engine.execute({ ...params, inputUuid: "t" })) { /* drain */ }
    await engine.compact("history", { ...params, compactAccountScope: { kind: "accounts", accountIds: ["c"] } });
    for await (const _ of engine.execute({ ...params, inputUuid: "next" })) { /* drain */ }
    expect(seen).toEqual(["run-0-a", "switch-b", "compact-1-c", "run-2-d"]);
  });

  it("selects an account for the turn and compact and passes no model to the SDK", async () => {
    const captured: Array<ClaudeRunOptions | undefined> = [];
    async function* complete(options: ClaudeRunOptions) {
      captured.push(options);
      yield { type: "complete" as const, result: "done" };
    }
    const client: ClaudeClient = {
      runPersistent: complete,
      async compact(_sessionId, options) {
        captured.push(options);
        return undefined;
      },
      async close() {},
    };
    const accountPort = {
      select: vi.fn(async () => ({ account_id: "account-a", config_dir: "/accounts/a", available_count: 1 })),
      reject: vi.fn(async () => undefined),
      reportAuthFailure: vi.fn(async () => undefined),
      release: vi.fn(async () => undefined),
    };
    const createEngine = () => new ClaudeEngineAdapter({
      workspaceDir: "/tmp/claude-work",
      client,
      processEnv: {},
      claudeAccountPoolEnabled: true,
      claudeAccountTurnPort: accountPort,
      persistentSessionRegistry: { acquire: () => client, close: vi.fn(), release: vi.fn(), reserve: vi.fn() } as never,
    }, pino({ level: "silent" }));
    const params = { agentSessionId: "session-a", prompt: "hello", claudeAccountPoolTarget: true };

    for await (const _ of createEngine().execute({ ...params, inputUuid: "turn-a" })) {
      // drain
    }
    await createEngine().compact("backend-session", { ...params, inputUuid: "turn-b" });

    expect(accountPort.select.mock.calls).toEqual([
      [{ session_id: "session-a", turn_id: "turn-a", exclude_ids: [] }],
      [{ session_id: "session-a", turn_id: "turn-b", exclude_ids: [] }],
    ]);
    expect(captured).toHaveLength(2);
    for (const options of captured) {
      expect(options).not.toHaveProperty("model");
      expect(options?.env?.CLAUDE_CONFIG_DIR).toBe("/accounts/a");
    }
  });
});
