import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createRunnerChildEngine } from "../../src/runner/runner_child_engine_factory.js";
import { parseRunnerChildConfig } from "../../src/runner/runner_child_config.js";
import { RunnerSqliteEventOutbox } from "../../src/runner/sqlite_event_outbox.js";
import { openRunnerSqliteReadOnlyDatabase } from
  "../../src/runner/runner_sqlite_connection.js";
import { fakeCodex } from "../helpers/fake_codex_argv.js";
import { makeTempDirSync } from "../helpers/temp_dir.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map(
    async (directory) => await rm(directory, { recursive: true, force: true }),
  ));
});

function makeChildConfig() {
  return parseRunnerChildConfig({
    schemaVersion: 1,
    sessionId: "session-a",
    backend: "claude",
    agent: {
      id: "agent-a",
      name: "Agent A",
      backend: "claude",
      workspace_dir: "/workspace/agent-a",
    },
    paths: {
      sessionDirectory: "/runner/session-a",
      databasePath: "/runner/session-a/runner.sqlite",
      socketPath: "/runner/session-a/runner.sock",
      pidPath: "/runner/session-a/runner.pid",
      lockPath: "/runner/session-a/runner.lock",
      configPath: "/runner/session-a/runner-config.json",
      logPath: "/runner/session-a/runner.log",
    },
    codeSha: "sha-a",
    snapshotPath: "/release/sha-a/soul-server-ts",
    codexAdapterMode: "sdk",
    claudeRuntimeV2Enabled: false,
    claudeRuntimeIdleTtlMs: 300_000,
    claudeRuntimeMaxEntries: 16,
    claudeRuntimeTurnTimeoutMs: 1_800_000,
    internalMcpUrl: "http://127.0.0.1:4308/mcp/internal",
    codexHome: null,
    rolloutRoot: null,
  });
}

function restrictedIsolation() {
  return {
    spec: {
      version: 1,
      enabled: true,
      sessionId: "session-a",
      backend: "claude",
      workspaceDir: "/workspace/agent-a",
      scratchWorkspaceDir: "/workspace/agent-a",
      sandboxDirectory: "/sandbox/restricted",
      sessionWorktreeRoot: "/sandbox/restricted/worktrees",
      authKind: "apikey-env",
      policyDigest: "digest-1",
      bindings: [],
      masks: [],
      heavyWorkLockBindings: [],
      hostProcLocksBinding: {
        source: "/srv/host/lock",
        destination: "/run/lock",
        writable: true,
      },
      approvedLocalMcp: [],
      approvedTestDatabase: null,
    },
    resolvConfPath: "/run/systemd/resolve/stub-resolv.conf",
    wsl: false,
    tools: {
      bwrap: "/usr/bin/bwrap",
      pasta: "/usr/bin/pasta",
      unshare: "/usr/bin/unshare",
      setpriv: "/usr/bin/setpriv",
      nft: "/usr/sbin/nft",
      netnsHelper: "/opt/netns-helper.py",
    },
    envKeys: ["AUTH_BEARER_TOKEN"],
    contextNotice: "격리 세션 안내",
    attachedWorktreeIds: [],
  };
}

describe("createRunnerChildEngine retired backend", () => {
  it("rejects the retired OpenCode backend explicitly", () => {
    const base = makeChildConfig();
    const config = parseRunnerChildConfig({ ...base, backend: "opencode" });

    expect(() => createRunnerChildEngine(config, { call: vi.fn() } as never, pino({ level: "silent" })))
      .toThrow('Agent agent-a: the OpenCode backend ("opencode") is no longer supported');
  });
});

describe("createRunnerChildEngine Codex shell hook", () => {
  it("attaches the hook when the runner backend is Codex for a Claude profile", async () => {
    const codex = fakeCodex();
    const sessionDirectory = makeTempDirSync("runner-codex-hook-");
    const base = makeChildConfig();
    const config = parseRunnerChildConfig({
      ...base,
      sessionId: "session-codex",
      backend: "codex",
      agent: {
        id: "agent-codex",
        name: "Codex Agent",
        backend: "claude",
        workspace_dir: makeTempDirSync("runner-codex-workspace-"),
        disallowed_tools: ["Bash(gh pr merge:*)"],
      },
      paths: { ...base.paths, sessionDirectory },
      codexAdapterMode: "app-server",
      codexCliPath: codex.path,
    });
    const engine = await createRunnerChildEngine(config, { call: vi.fn() } as never, pino({ level: "silent" }));

    try {
      expect(await codex.runHook("gh pr merge 1")).toContain('"permissionDecision":"deny"');
      expect(await codex.runHook("gh pr view 1")).toBe("");
      expect(await codex.hookCommand()).toContain(sessionDirectory);
    } finally {
      await engine.close?.();
    }
  });
});

describe("createRunnerChildEngine Claude account service bridge", () => {
  it("sends account operations to the host service for the runner session", async () => {
    const stateDirectory = await mkdtemp(join(tmpdir(), "runner-child-account-pool-"));
    directories.push(stateDirectory);
    const sessionDirectory = stateDirectory;
    await mkdir(sessionDirectory, { recursive: true });
    const account = { account_id: "account-a", config_dir: "/accounts/a", available_count: 1 };
    const hostCall = vi.fn(async (_service: string, operation: string, _args: unknown[], _options: unknown) =>
      operation === "select" ? account : null,
    );
    const config = parseRunnerChildConfig({
      schemaVersion: 1,
      sessionId: "session-a",
      backend: "claude",
      agent: {
        id: "agent-a",
        name: "Agent A",
        backend: "claude",
        workspace_dir: "/workspace/agent-a",
      },
      paths: {
        sessionDirectory,
        databasePath: join(sessionDirectory, "runner.sqlite"),
        socketPath: join(sessionDirectory, "runner.sock"),
        pidPath: join(sessionDirectory, "runner.pid"),
        lockPath: join(sessionDirectory, "runner.lock"),
        configPath: join(sessionDirectory, "runner-config.json"),
        logPath: join(sessionDirectory, "runner.log"),
      },
      codeSha: "sha-a",
      snapshotPath: "/release/sha-a/soul-server-ts",
      codexAdapterMode: "sdk",
      claudeRuntimeV2Enabled: false,
      claudeAccountPool: { enabled: true, accountsDir: "/accounts" },
      claudeRuntimeIdleTtlMs: 300_000,
      claudeRuntimeMaxEntries: 16,
      claudeRuntimeTurnTimeoutMs: 1_800_000,
      internalMcpUrl: "http://127.0.0.1:4308/mcp/internal",
      codexHome: null,
      rolloutRoot: null,
    });
    const outbox = await RunnerSqliteEventOutbox.create(config.paths.databasePath);
    outbox.close();
    const engine = await createRunnerChildEngine(config, { call: hostCall } as never, pino({ level: "silent" }));
    const accountPort = (engine as unknown as {
      claudeAccountTurnPort: {
        select(input: object): Promise<unknown>;
        reject(input: object): Promise<void>;
        reportAuthFailure(input: object): Promise<void>;
        release(input: object): Promise<void>;
      };
    }).claudeAccountTurnPort;
    const selectInput = {
      session_id: "session-a",
      turn_id: "turn-a",
      model: "claude-sonnet-4.5",
      exclude_ids: [],
    };

    try {
      await expect(accountPort.select(selectInput)).resolves.toEqual(account);
      await accountPort.reject({
        session_id: "session-a",
        account_id: "account-a",
        scope: "all",
        resets_at: null,
        observed_at: "2026-10-28T00:00:00.000Z",
      });
      await accountPort.reportAuthFailure({
        session_id: "session-a",
        account_id: "account-a",
        observed_at: "2026-10-28T00:00:00.000Z",
      });
      await accountPort.release({ session_id: "session-a" });
      const turnRelease = { session_id: "session-a", account_id: "account-a", turn_id: "turn-a" };
      await accountPort.release(turnRelease);

      expect(hostCall.mock.calls.map(([service, operation, args]) => [service, operation, args])).toEqual([
        ["claude_accounts", "select", ["session-a", selectInput]],
        ["claude_accounts", "reject", ["session-a", expect.objectContaining({ account_id: "account-a" })]],
        ["claude_accounts", "reportAuthFailure", ["session-a", expect.objectContaining({ account_id: "account-a" })]],
        ["claude_accounts", "release", ["session-a", { session_id: "session-a" }]],
        ["claude_accounts", "release", ["session-a", turnRelease]],
      ]);
    } finally {
      await engine.close?.();
    }
  });

  it("requires an access token for a restricted Claude runner", async () => {
    const stateDirectory = await mkdtemp(join(tmpdir(), "runner-child-claude-credential-"));
    directories.push(stateDirectory);
    const databasePath = join(stateDirectory, "runner.sqlite");
    const outbox = await RunnerSqliteEventOutbox.create(databasePath);
    outbox.close();
    const isolation = restrictedIsolation();
    const config = parseRunnerChildConfig({
      schemaVersion: 1,
      sessionId: "session-restricted",
      backend: "claude",
      agent: {
        id: "agent-restricted",
        name: "Restricted Agent",
        backend: "claude",
        workspace_dir: "/workspace/restricted",
      },
      paths: {
        sessionDirectory: stateDirectory,
        databasePath,
        socketPath: join(stateDirectory, "runner.sock"),
        pidPath: join(stateDirectory, "runner.pid"),
        lockPath: join(stateDirectory, "runner.lock"),
        configPath: join(stateDirectory, "runner-config.json"),
        logPath: join(stateDirectory, "runner.log"),
      },
      codeSha: "sha-restricted",
      snapshotPath: "/release/sha-restricted/soul-server-ts",
      codexAdapterMode: "sdk",
      claudeRuntimeV2Enabled: false,
      claudeAccountPool: { enabled: true, accountsDir: "/accounts" },
      claudeRuntimeIdleTtlMs: 300_000,
      claudeRuntimeMaxEntries: 16,
      claudeRuntimeTurnTimeoutMs: 1_800_000,
      internalMcpUrl: "http://127.0.0.1:4308/mcp/internal",
      codexHome: null,
      rolloutRoot: null,
      isolation: {
        ...isolation,
        spec: {
          ...isolation.spec,
          sessionId: "session-restricted",
          backend: "claude",
          workspaceDir: "/workspace/restricted",
          scratchWorkspaceDir: "/workspace/restricted",
          authKind: "claude-oauth-token",
        },
      },
    });
    const responses: unknown[] = [
      { account_id: "account-a", config_dir: "/sandbox/restricted/claude-config", available_count: 1 },
      {
        account_id: "account-a",
        config_dir: "/sandbox/restricted/claude-config",
        available_count: 1,
        credential: { kind: "access-token", access_token: "token-a" },
      },
      { pool_exhausted: true, available_count: 0, earliest_available_at: null },
    ];
    const hostCall = vi.fn(async () => responses.shift());
    const engine = await createRunnerChildEngine(
      config,
      { call: hostCall } as never,
      pino({ level: "silent" }),
    );
    const accountPort = (engine as unknown as {
      claudeAccountTurnPort: {
        select(input: object): Promise<unknown>;
        reject(input: object): Promise<void>;
        reportAuthFailure(input: object): Promise<void>;
        release(input: object): Promise<void>;
      };
    }).claudeAccountTurnPort;
    const selectInput = {
      session_id: "session-restricted",
      turn_id: "turn-a",
      model: "claude-sonnet-4.5",
      exclude_ids: [],
    };

    try {
      await expect(accountPort.select(selectInput)).rejects.toThrow(
        "restricted Claude account selection returned no access token",
      );
      await expect(accountPort.select(selectInput)).resolves.toMatchObject({
        credential: { kind: "access-token", access_token: "token-a" },
      });
      await expect(accountPort.select(selectInput)).resolves.toEqual({
        pool_exhausted: true,
        available_count: 0,
        earliest_available_at: null,
      });
    } finally {
      await engine.close?.();
    }
  });

  it("passes the invocation AbortSignal to the claude_runtime observe host call", async () => {
    const stateDirectory = await mkdtemp(join(tmpdir(), "runner-child-claude-observe-"));
    directories.push(stateDirectory);
    const databasePath = join(stateDirectory, "runner.sqlite");
    const outbox = await RunnerSqliteEventOutbox.create(databasePath);
    outbox.close();
    const hostCall = vi.fn(async () => true);
    const config = parseRunnerChildConfig({
      schemaVersion: 1,
      sessionId: "session-observe",
      backend: "claude",
      agent: {
        id: "agent-observe",
        name: "Observe Agent",
        backend: "claude",
        workspace_dir: "/workspace/observe",
      },
      paths: {
        sessionDirectory: stateDirectory,
        databasePath,
        socketPath: join(stateDirectory, "runner.sock"),
        pidPath: join(stateDirectory, "runner.pid"),
        lockPath: join(stateDirectory, "runner.lock"),
        configPath: join(stateDirectory, "runner-config.json"),
        logPath: join(stateDirectory, "runner.log"),
      },
      codeSha: "sha-observe",
      snapshotPath: "/release/sha-observe/soul-server-ts",
      codexAdapterMode: "sdk",
      claudeRuntimeV2Enabled: true,
      claudeRuntimeIdleTtlMs: 300_000,
      claudeRuntimeMaxEntries: 16,
      claudeRuntimeTurnTimeoutMs: 1_800_000,
      internalMcpUrl: "http://127.0.0.1:4308/mcp/internal",
      codexHome: null,
      rolloutRoot: null,
    });
    const engine = await createRunnerChildEngine(
      config,
      { call: hostCall } as never,
      pino({ level: "silent" }),
    );
    const internals = engine as unknown as {
      persistentSessionRegistry: {
        acquire(sessionId: string): {
          runtimeEventSink?: (
            event: unknown,
            options?: { signal?: AbortSignal },
          ) => Promise<unknown>;
        };
      };
    };

    try {
      const client = internals.persistentSessionRegistry.acquire("session-observe");
      const signal = new AbortController().signal;
      await client.runtimeEventSink!(
        { type: "text", text: "observe me" },
        { signal },
      );

      expect(hostCall).toHaveBeenCalledWith(
        "claude_runtime",
        "observe",
        ["session-observe", { type: "text", text: "observe me" }],
        expect.objectContaining({ signal }),
      );
    } finally {
      await engine.close?.();
    }
  });

  it("runs a persistent Claude registry without pool or detached host wiring when both flags are off", async () => {
    const stateDirectory = await mkdtemp(join(tmpdir(), "runner-child-legacy-claude-"));
    directories.push(stateDirectory);
    const databasePath = join(stateDirectory, "runner.sqlite");
    const outbox = await RunnerSqliteEventOutbox.create(databasePath);
    outbox.close();
    const hostCall = vi.fn(async (
      _service: string,
      _operation: string,
      _args: unknown[],
      _options: unknown,
    ) => null);
    const config = parseRunnerChildConfig({
      schemaVersion: 1,
      sessionId: "session-legacy",
      backend: "claude",
      agent: {
        id: "agent-legacy",
        name: "Legacy Agent",
        backend: "claude",
        workspace_dir: "/workspace/legacy",
      },
      paths: {
        sessionDirectory: stateDirectory,
        databasePath,
        socketPath: join(stateDirectory, "runner.sock"),
        pidPath: join(stateDirectory, "runner.pid"),
        lockPath: join(stateDirectory, "runner.lock"),
        configPath: join(stateDirectory, "runner-config.json"),
        logPath: join(stateDirectory, "runner.log"),
      },
      codeSha: "sha-legacy",
      snapshotPath: "/release/sha-legacy/soul-server-ts",
      codexAdapterMode: "sdk",
      claudeRuntimeV2Enabled: false,
      claudeRuntimeIdleTtlMs: 300_000,
      claudeRuntimeMaxEntries: 16,
      claudeRuntimeTurnTimeoutMs: 1_800_000,
      internalMcpUrl: "http://127.0.0.1:4308/mcp/internal",
      codexHome: null,
      rolloutRoot: null,
    });
    const engine = await createRunnerChildEngine(config, { call: hostCall } as never, pino({ level: "silent" }));
    const internals = engine as unknown as {
      claudeAccountPoolEnabled: boolean;
      trackChildExit: boolean;
      persistentSessionRegistry?: { acquire(sessionId: string): unknown };
      claudeAccountTurnPort?: unknown;
      claudeAccountTurnState?: unknown;
    };

    try {
      expect(internals.claudeAccountPoolEnabled).toBe(false);
      expect(internals.trackChildExit).toBe(false);
      const client = internals.persistentSessionRegistry!.acquire("session-legacy") as {
        detachedEventSink(event: unknown): Promise<void>;
        runtimeEventSink?: unknown;
      };
      await client.detachedEventSink({ type: "text", text: "detached" });
      expect(client.runtimeEventSink).toBeUndefined();
      expect(hostCall).not.toHaveBeenCalled();
      expect(internals.claudeAccountTurnPort).toBeUndefined();
      expect(internals.claudeAccountTurnState).toBeUndefined();
      const db = openRunnerSqliteReadOnlyDatabase(databasePath);
      try {
        const tables = db.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table'",
        ).all() as Array<{ name: string }>;
        expect(tables.map(({ name }) => name)).not.toContain("runner_claude_account_turn");
      } finally {
        db.close();
      }
    } finally {
      await engine.close?.();
    }
  });
});
