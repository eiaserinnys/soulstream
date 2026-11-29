import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import pino from "pino";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import { composeSessionIsolation } from
  "../../src/runtime/session_isolation_composition.js";
import type { Env } from "../../src/config.js";
import {
  createRunnerProcessRuntimeFactory,
  spawnInputFromConfig,
} from "../../src/runner/runner_process_runtime_factory.js";
import type { PreparedRunnerIsolation, RunnerIsolationHost } from
  "../../src/runner/runner_process_isolation.js";
import {
  type RunnerChildConfig,
  type SpawnRunnerProcessInput,
  parseRunnerChildConfig,
} from "../../src/runner/runner_process_spawn.js";
import { verifyFullSessionMcpToken } from "../../src/security/restricted_mcp_auth.js";
import type { SessionIsolationSpec } from
  "../../src/security/session_isolation_contract.js";
import type { Task } from "../../src/task/task_models.js";
import { hostReadkitRg } from "../../src/readkit/rg_path.js";

// 호스트 준비는 실제 bwrap/pasta/FS를 건드리지 않는다. 포트와 계획만 가짜로 둔다.
const isolationModuleMocks = vi.hoisted(() => ({
  prepareIsolationPlan: vi.fn(async (input: Record<string, unknown>, _ports: unknown) => ({
    spec: { sessionId: input.sessionId },
    sanitizedServers: [],
    env: { AUTH_BEARER_TOKEN: "ssr1-test-credential" },
    resolvConfPath: "/run/systemd/resolve/stub-resolv.conf",
    contextNotice: "격리 세션 안내",
  })),
  createIsolationHostPorts: vi.fn(() => ({
    resolveGitCommonDir: async (repositoryPath: string) => `/git-common${repositoryPath}`,
    detectWsl: async () => false,
  })),
}));
vi.mock("../../src/runner/session_filesystem_plan.js", () => ({
  prepareIsolationPlan: isolationModuleMocks.prepareIsolationPlan,
}));
vi.mock("../../src/runner/session_isolation_host_ports.js", () => ({
  createIsolationHostPorts: isolationModuleMocks.createIsolationHostPorts,
}));

const HOST_BEARER = "host-full-bearer-secret";
const HOST_DATABASE_URL = "postgres://host-db-secret";
const HOST_SSH_SOCK = "/run/host-agent-secret.sock";
const RESTRICTED_CREDENTIAL = "ssr1-restricted-credential";
const RESTRICTED_GH_TOKEN = "ghs-restricted-grant";

const agent = {
  id: "claude-restricted",
  name: "Restricted Agent",
  backend: "claude",
  workspace_dir: "/workspace/restricted",
} as AgentProfile;

function runnerEnv() {
  return {
    SOUL_RUNNER_STATE_DIR: "/runner",
    SOUL_RUNNER_ARTIFACT_DIR: "/artifacts",
    SOUL_RUNNER_RELEASES_DIR: "/releases",
    SOUL_RUNNER_TERMINAL_RETENTION_MS: 60_000,
    SOUL_RUNNER_LEASE_TIMEOUT_MS: 90_000,
    INCOMING_FILE_DIR: "/incoming",
    SOULSTREAM_NODE_ID: "node-test",
    CODEX_ADAPTER_MODE: "sdk" as const,
    CLAUDE_SESSION_RUNTIME_V2_ENABLED: true,
    CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS: 300_000,
    CLAUDE_SESSION_RUNTIME_MAX_ENTRIES: 16,
    CLAUDE_SESSION_RUNTIME_TURN_TIMEOUT_MS: 1_800_000,
    CODEX_DETACHED_RESULT_RETENTION_MS: 120_000,
    CODEX_APP_SERVER_REQUEST_TIMEOUT_MS: 45_000,
    CODEX_APP_SERVER_STARTUP_TIMEOUT_MS: 135_000,
    MCP_INTERNAL_PORT: 4308,
    MCP_PATH: "/mcp",
    AUTH_BEARER_TOKEN: HOST_BEARER,
    OPENCODE_CLI_PATH: undefined,
  };
}

function makeSpec(): SessionIsolationSpec {
  return {
    version: 1,
    enabled: true,
    sessionId: "session-restricted",
    backend: "claude",
    workspaceDir: "/workspace/restricted",
    scratchWorkspaceDir: "/workspace/restricted",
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
  };
}

function makePrepared(): PreparedRunnerIsolation {
  return {
    plan: {
      spec: makeSpec(),
      sanitizedServers: [],
      env: {
        AUTH_BEARER_TOKEN: RESTRICTED_CREDENTIAL,
        GH_TOKEN: RESTRICTED_GH_TOKEN,
        CLAUDE_CODE_OAUTH_TOKEN: "claude-oauth-restricted",
      },
      resolvConfPath: "/run/systemd/resolve/stub-resolv.conf",
      contextNotice: "격리 세션 안내",
    },
    wsl: false,
    tools: {
      bwrap: "/usr/bin/bwrap",
      pasta: "/usr/bin/pasta",
      unshare: "/usr/bin/unshare",
      setpriv: "/usr/bin/setpriv",
      nft: "/usr/sbin/nft",
    },
    attachedWorktreeIds: [],
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    agentSessionId: "session-restricted",
    prompt: "start",
    status: "pending",
    executionSecurity: {
      sessionId: "session-restricted",
      tier: "restricted",
      policyVersion: 1,
      reason: "untrusted-preset",
      presetId: "deepseek-flash-4.1",
    },
    ...overrides,
  } as Task;
}

function makeFactory(options: {
  task: Task;
  isolationHost?: RunnerIsolationHost;
  childProcessEnv?: NodeJS.ProcessEnv;
  resolvedMcpServers?: readonly unknown[];
  backend?: "claude" | "codex" | "opencode" | "antigravity";
  turnAgent?: AgentProfile;
}) {
  const spawn = vi.fn(async (_input: SpawnRunnerProcessInput) => {
    throw new Error("captured isolation spawn input");
  });
  const factory = createRunnerProcessRuntimeFactory({
    env: {
      ...runnerEnv(),
      CLAUDE_ACCOUNT_POOL_ENABLED: true,
      CLAUDE_ACCOUNTS_DIR: "/worker/claude-accounts",
    },
    logger: pino({ level: "silent" }),
    pumpMux: {} as never,
    claudeAccounts: {
      select: vi.fn(),
      reject: vi.fn(),
      reportAuthFailure: vi.fn(async () => undefined),
      release: vi.fn(),
    },
    mcpConfigService: {
      resolveMcpProfile: vi.fn(() => ({
        mcp_servers: options.resolvedMcpServers ?? [],
      })),
    } as never,
    releasePool: {
      resolveCurrentRelease: vi.fn(async () => ({
        releaseId: "sha-isolation",
        releaseRoot: "/release/sha-isolation",
        runnerModuleRoot: "/release/sha-isolation/soul-server-ts",
      })),
      describe: vi.fn(),
      ensureRelease: vi.fn(async () => undefined),
    },
    buildChildProcessEnv: () => options.childProcessEnv ?? ({}),
    spawner: { adopt: vi.fn(), spawn },
    ...(options.isolationHost ? { isolationHost: options.isolationHost } : {}),
  });
  const runtime = factory(options.task, options.turnAgent ?? agent, options.backend ?? "claude");
  return { factory, runtime, spawn };
}

describe("runner process factory restricted wiring", () => {
  it("prepares once and replaces env, MCP servers and pool for a restricted turn", async () => {
    const prepared = makePrepared();
    // prepare가 실제로 mount한 집합. task.worktreeId 하나만 기록하면 안 된다.
    prepared.attachedWorktreeIds = ["worktree-1", "worktree-attached"];
    const prepare = vi.fn(async () => prepared);
    const task = makeTask({
      worktreeId: "worktree-1",
    });
    const { runtime, spawn } = makeFactory({
      task,
      isolationHost: { prepare },
      childProcessEnv: {
        PATH: "/usr/bin",
        AUTH_BEARER_TOKEN: HOST_BEARER,
        DATABASE_URL: HOST_DATABASE_URL,
        SSH_AUTH_SOCK: HOST_SSH_SOCK,
        SCCACHE_DIR: "/cache/sccache",
      },
      resolvedMcpServers: [{ type: "stdio" }],
    });

    await expect(runtime.dispatcher.prepareSession("session-restricted"))
      .rejects.toThrow("captured isolation spawn input");

    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledWith({
      task,
      agent,
      backend: "claude",
    });
    const input = spawn.mock.calls[0]![0];
    const childProcessEnv: NodeJS.ProcessEnv = input.childProcessEnv ?? {};
    expect(childProcessEnv.AUTH_BEARER_TOKEN).toBe(RESTRICTED_CREDENTIAL);
    expect(childProcessEnv.GH_TOKEN).toBe(RESTRICTED_GH_TOKEN);
    expect(childProcessEnv.PATH).toBe("/usr/bin");
    expect(childProcessEnv.DATABASE_URL).toBeUndefined();
    expect(childProcessEnv.SSH_AUTH_SOCK).toBeUndefined();
    expect(childProcessEnv.SCCACHE_DIR).toBeUndefined();
    expect(input.claudeAccountPool).toBeUndefined();
    expect(input.resolvedMcpServers).toEqual([...prepared.plan.sanitizedServers, {
      type: "stdio", name: "readkit", command: process.execPath,
      args: ["/release/sha-isolation/soul-server-ts/runner_entry.js", "--readkit-mcp", ...(hostReadkitRg() ? ["--rg", hostReadkitRg()] : [])],
    }]);
    const isolation = input.isolation!;
    // helper는 이 러너가 실제로 스폰될 릴리스 스냅샷 안에 있다.
    expect(input.snapshotPath).toBe("/release/sha-isolation/soul-server-ts");
    expect(isolation.tools.netnsHelper).toBe(
      join("/release/sha-isolation/soul-server-ts", "session-netns-helper.py"),
    );
    expect(isolation.spec).toEqual(prepared.plan.spec);
    expect(isolation.attachedWorktreeIds).toEqual(["worktree-1", "worktree-attached"]);
    expect(isolation.envKeys).toEqual([
      "AUTH_BEARER_TOKEN",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "GH_TOKEN",
    ]);
    expect(isolation.contextNotice).toBe(prepared.plan.contextNotice);
    // child config에는 값이 없고, 호스트 full 비밀은 childProcessEnv에도 없다.
    const serializedConfig = JSON.stringify(isolation);
    expect(serializedConfig).not.toContain(RESTRICTED_CREDENTIAL);
    expect(serializedConfig).not.toContain(RESTRICTED_GH_TOKEN);
    expect(serializedConfig).not.toContain("claude-oauth-restricted");
    expect(serializedConfig).not.toContain(HOST_BEARER);
    const serializedInput = JSON.stringify({ ...input, childProcessEnv: undefined });
    expect(serializedInput).not.toContain(HOST_BEARER);
    expect(serializedInput).not.toContain(HOST_DATABASE_URL);
    expect(serializedInput).not.toContain(HOST_SSH_SOCK);
    expect(JSON.stringify(childProcessEnv)).not.toContain(HOST_BEARER);
  });

  it("carries only the session preset reference key into the restricted child env", async () => {
    const prepared = makePrepared();
    const task = makeTask({
      modelPresetBackend: "claude",
      modelPresetEnv: { ANTHROPIC_API_KEY: "${KIMI_API_KEY}" },
    });
    const { runtime, spawn } = makeFactory({
      task,
      isolationHost: { prepare: vi.fn(async () => prepared) },
      childProcessEnv: {
        PATH: "/usr/bin",
        KIMI_API_KEY: "kimi-key",
        ATOM_API_KEY: "atom-key",
        CLAUDE_CODE_MESSAGING_TOKEN: "messaging-token",
      },
    });

    await expect(runtime.dispatcher.prepareSession("session-restricted"))
      .rejects.toThrow("captured isolation spawn input");

    const input = spawn.mock.calls[0]![0];
    const childProcessEnv: NodeJS.ProcessEnv = input.childProcessEnv ?? {};
    // preset이 ${KIMI_API_KEY}를 참조하는 그 세션에서만 풀린다.
    expect(childProcessEnv.KIMI_API_KEY).toBe("kimi-key");
    expect(childProcessEnv.PATH).toBe("/usr/bin");
    expect(childProcessEnv.ATOM_API_KEY).toBeUndefined();
    expect(childProcessEnv.CLAUDE_CODE_MESSAGING_TOKEN).toBeUndefined();
  });

  it("keeps the account pool for a restricted Claude OAuth turn", async () => {
    const prepared = makePrepared();
    prepared.plan.spec = { ...prepared.plan.spec, authKind: "claude-oauth-token" };
    const { runtime, spawn } = makeFactory({
      task: makeTask(),
      isolationHost: { prepare: vi.fn(async () => prepared) },
    });

    await expect(runtime.dispatcher.prepareSession("session-restricted"))
      .rejects.toThrow("captured isolation spawn input");

    const input = spawn.mock.calls[0]![0];
    // 이 경로만 계정 풀을 유지하고, 선택 계정의 토큰은 러너 host-call 응답으로만 간다.
    expect(input.claudeAccountPool).toEqual({
      enabled: true,
      accountsDir: "/worker/claude-accounts",
    });
    const isolation = input.isolation!;
    expect(isolation.spec.authKind).toBe("claude-oauth-token");
  });

  it.each(["claude", "codex", "antigravity"] as const)(
    "gives a full %s session its own credential and never prepares isolation",
    async (backend) => {
      const sessionId = "11111111-1111-4111-8111-111111111111";
      const prepare = vi.fn(async () => makePrepared());
      const childProcessEnv = {
        AUTH_BEARER_TOKEN: HOST_BEARER,
        PORTABLE_LOCAL_MCP_AUTHORIZATION: HOST_BEARER,
        DATABASE_URL: HOST_DATABASE_URL,
        PATH: "/usr/bin",
      };
      const mcpServers = [
        {
          name: "soulstream",
          type: "streamable_http" as const,
          url: "http://127.0.0.1:3105/mcp",
          headers: { Authorization: `Bearer ${HOST_BEARER}` },
        },
        { name: "local", type: "stdio" as const, command: "/mcp" },
      ];
      const { runtime, spawn } = makeFactory({
        task: makeTask({
          agentSessionId: sessionId,
          executionSecurity: {
            sessionId,
            tier: "full",
            policyVersion: 1,
            reason: "trusted",
            presetId: "claude-opus",
          },
        }),
        isolationHost: { prepare },
        childProcessEnv,
        resolvedMcpServers: mcpServers,
        backend,
        turnAgent: { ...agent, id: `${backend}-full`, backend },
      });

      await expect(runtime.dispatcher.prepareSession(sessionId))
        .rejects.toThrow("captured isolation spawn input");

      expect(prepare).not.toHaveBeenCalled();
      const input = spawn.mock.calls[0]![0];
      expect(input.snapshotPath).toBe("/release/sha-isolation/soul-server-ts");
      expect(input.isolation).toBeUndefined();

      const env: NodeJS.ProcessEnv = input.childProcessEnv ?? {};
      const credential = env.AUTH_BEARER_TOKEN!;
      expect(credential.startsWith("ssf1.")).toBe(true);
      expect(verifyFullSessionMcpToken(credential, HOST_BEARER))
        .toEqual({ ok: true, sessionId });
      expect(env.PORTABLE_LOCAL_MCP_AUTHORIZATION).toBe(credential);
      expect(env.DATABASE_URL).toBe(HOST_DATABASE_URL);
      expect(env.PATH).toBe("/usr/bin");

      const servers = input.resolvedMcpServers ?? [];
      expect(servers[0]?.headers).toEqual({ Authorization: `Bearer ${credential}` });
      expect(servers[1]).toEqual(mcpServers[1]);

      // spawn 입력 어디에도 서비스 토큰 원문이 남지 않는다.
      expect(JSON.stringify(input)).not.toContain(HOST_BEARER);
      if (backend === "claude") {
        expect(input.claudeAccountPool).toEqual({
          enabled: true,
          accountsDir: "/worker/claude-accounts",
        });
      } else {
        expect(input.claudeAccountPool).toBeUndefined();
      }
    },
  );

  it("fails the restricted turn instead of running full when no isolation host is wired", async () => {
    const { runtime, spawn } = makeFactory({ task: makeTask() });

    await expect(runtime.dispatcher.prepareSession("session-restricted"))
      .rejects.toThrow("SESSION_ISOLATION_UNAVAILABLE: restricted execution requires an isolation host");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("fails the restricted turn with the preparation error and never spawns", async () => {
    const prepare = vi.fn(async () => {
      throw new Error("policy read failed");
    });
    const { runtime, spawn } = makeFactory({
      task: makeTask(),
      isolationHost: { prepare },
    });

    await expect(runtime.dispatcher.prepareSession("session-restricted"))
      .rejects.toThrow("policy read failed");
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("fails the restricted turn when the prepared plan has no session credential", async () => {
    const prepared = makePrepared();
    prepared.plan.env = { GH_TOKEN: RESTRICTED_GH_TOKEN };
    const { runtime, spawn } = makeFactory({
      task: makeTask(),
      isolationHost: { prepare: vi.fn(async () => prepared) },
    });

    await expect(runtime.dispatcher.prepareSession("session-restricted")).rejects.toThrow(
      "SESSION_ISOLATION_UNAVAILABLE: prepared isolation plan is missing its restricted credential",
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it("rejects a restricted Codex sdk turn before preparation", async () => {
    const prepare = vi.fn(async () => makePrepared());
    const { runtime, spawn } = makeFactory({
      task: makeTask(),
      isolationHost: { prepare },
      backend: "codex",
    });

    await expect(runtime.dispatcher.prepareSession("session-restricted")).rejects.toThrow(
      "SESSION_ISOLATION_UNAVAILABLE: backend codex has no isolated runner path",
    );
    expect(prepare).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("advertises isolation support only when the host is wired", async () => {
    const withoutHost = makeFactory({ task: makeTask() });
    expect(withoutHost.factory.isolationSupported).toBe(false);
    await expect(withoutHost.runtime.dispatcher.prepareSession("session-restricted"))
      .rejects.toThrow("SESSION_ISOLATION_UNAVAILABLE: restricted execution requires an isolation host");

    const withHost = makeFactory({
      task: makeTask(),
      isolationHost: { prepare: vi.fn(async () => makePrepared()) },
    });
    expect(withHost.factory.isolationSupported).toBe(true);
    await expect(withHost.runtime.dispatcher.prepareSession("session-restricted"))
      .rejects.toThrow("captured isolation spawn input");
  });
});

describe("runner process factory full session recovery", () => {
  const sessionId = "11111111-1111-4111-8111-111111111111";

  function childConfig(): RunnerChildConfig {
    return parseRunnerChildConfig({
      schemaVersion: 1,
      sessionId,
      backend: "claude",
      agent: {
        id: "claude-full",
        name: "Full Agent",
        backend: "claude",
        workspace_dir: "/workspace/full",
      },
      paths: {
        sessionDirectory: `/runner/${sessionId}`,
        databasePath: `/runner/${sessionId}/runner.sqlite`,
        socketPath: `/runner/${sessionId}/runner.sock`,
        pidPath: `/runner/${sessionId}/runner.pid`,
        lockPath: `/runner/${sessionId}/runner.lock`,
        configPath: `/runner/${sessionId}/runner-config.json`,
        logPath: `/runner/${sessionId}/runner.log`,
      },
      codeSha: "sha-recover",
      snapshotPath: "/release/sha-recover/soul-server-ts",
      codexAdapterMode: "sdk",
      codexAppServerRequestTimeoutMs: 45_000,
      codexAppServerStartupTimeoutMs: 600_000,
      claudeRuntimeV2Enabled: true,
      claudeRuntimeIdleTtlMs: 300_000,
      claudeRuntimeMaxEntries: 16,
      claudeRuntimeTurnTimeoutMs: 1_800_000,
      internalMcpUrl: "http://127.0.0.1:4307/mcp/internal",
      codexHome: "/home/test/.codex",
      rolloutRoot: "/home/test/.codex/sessions",
      resolvedMcpServers: [
        {
          name: "soulstream-cogito",
          type: "streamable_http",
          url: "http://127.0.0.1:3105/mcp/cogito",
          headers: { Authorization: `Bearer ${HOST_BEARER}` },
        },
      ],
    });
  }

  it("re-spawns a recovered full session with its own credential", () => {
    const config = childConfig();
    const releasePool = {
      describe: vi.fn(() => ({
        releaseId: "sha-recover",
        releaseRoot: "/release/sha-recover",
        runnerModuleRoot: "/release/sha-recover/soul-server-ts",
      })),
      ensureRelease: vi.fn(async () => undefined),
    };
    const input = spawnInputFromConfig(
      "/runner",
      config,
      90_000,
      releasePool,
      { internalMcpUrl: config.internalMcpUrl, resolvedMcpServers: config.resolvedMcpServers },
      {
        hostBearerToken: HOST_BEARER,
        buildChildProcessEnv: () => ({
          AUTH_BEARER_TOKEN: HOST_BEARER,
          PORTABLE_LOCAL_MCP_AUTHORIZATION: HOST_BEARER,
          PATH: "/usr/bin",
        }),
      },
    );

    const env = input.childProcessEnv!;
    const credential = env.AUTH_BEARER_TOKEN!;
    expect(verifyFullSessionMcpToken(credential, HOST_BEARER))
      .toEqual({ ok: true, sessionId });
    expect(env.PORTABLE_LOCAL_MCP_AUTHORIZATION).toBe(credential);
    expect(env.PATH).toBe("/usr/bin");
    const servers = input.resolvedMcpServers as Array<Record<string, unknown>>;
    expect(servers[0]?.headers).toEqual({ Authorization: `Bearer ${credential}` });
    expect(JSON.stringify(input)).not.toContain(HOST_BEARER);
  });

  it("does not add an env or touch MCP servers when no full session transform is given", () => {
    const config = childConfig();
    const releasePool = {
      describe: vi.fn(() => ({
        releaseId: "sha-recover",
        releaseRoot: "/release/sha-recover",
        runnerModuleRoot: "/release/sha-recover/soul-server-ts",
      })),
      ensureRelease: vi.fn(async () => undefined),
    };
    const input = spawnInputFromConfig(
      "/runner",
      config,
      90_000,
      releasePool,
      { internalMcpUrl: config.internalMcpUrl, resolvedMcpServers: config.resolvedMcpServers },
    );
    expect(input.childProcessEnv).toBeUndefined();
    expect(input.resolvedMcpServers).toBe(config.resolvedMcpServers);
  });
});

describe("session isolation composition switch", () => {
  it("returns nothing for off without parsing isolation settings", () => {
    // off 분기는 설정 파서를 부르지 않으므로 불완전한 env로도 예외가 없다.
    const offEnv = { SESSION_ISOLATION_MODE: "off" } as Env;
    expect(composeSessionIsolation({
      env: offEnv,
      mcpConfigService: { resolveMcpProfile: vi.fn(() => null) } as never,
    })).toBeUndefined();
  });

  it("assembles the single runtime and host pair for enforce", () => {
    const enforceEnv = {
      SESSION_ISOLATION_MODE: "enforce",
      SESSION_ISOLATION_PASTA_PATH: "/usr/bin/pasta",
      SOULSTREAM_NODE_ID: "node-test",
    } as unknown as Env;
    const composition = composeSessionIsolation({
      env: enforceEnv,
      mcpConfigService: { resolveMcpProfile: vi.fn(() => null) } as never,
    });
    expect(composition?.runtime.mode).toBe("enforce");
    expect(composition?.host.prepare).toBeTypeOf("function");
  });

  it("rejects full turns in the host before reading any host state", async () => {
    const enforceEnv = {
      SESSION_ISOLATION_MODE: "enforce",
      SESSION_ISOLATION_PASTA_PATH: "/usr/bin/pasta",
      MCP_REQUIRE_AUTH: true,
      SOULSTREAM_NODE_ID: "node-test",
    } as unknown as Env;
    const worktreeService = { listSessionAttachments: vi.fn(async () => []) };
    const composition = composeSessionIsolation({
      env: enforceEnv,
      worktreeService: worktreeService as never,
      mcpConfigService: { resolveMcpProfile: vi.fn(() => null) } as never,
    });
    await expect(composition!.host.prepare({
      task: makeTask({
        executionSecurity: {
          sessionId: "session-restricted",
          tier: "full",
          policyVersion: 1,
          reason: "trusted",
          presetId: "claude-opus",
        },
      }),
      agent,
      backend: "claude",
    })).rejects.toThrow("SESSION_ISOLATION_UNAVAILABLE: isolation host is used only for restricted turns");
    expect(worktreeService.listSessionAttachments).not.toHaveBeenCalled();
  });
});

// 호스트 준비 경로는 가짜 포트와 가짜 계획으로만 확인한다(실행 파일·FS 없음).
describe("session isolation host preparation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function enforcementEnv(overrides: Record<string, unknown> = {}): Env {
    return {
      SESSION_ISOLATION_MODE: "enforce",
      SESSION_ISOLATION_PASTA_PATH: "/usr/bin/pasta",
      MCP_REQUIRE_AUTH: true,
      SOULSTREAM_NODE_ID: "node-test",
      SOUL_RUNNER_STATE_DIR: "/runner",
      WORKTREE_PROJECTS_ROOT: "/projects",
      INCOMING_FILE_DIR: "/incoming",
      MCP_INTERNAL_PORT: 4308,
      MCP_PATH: "/mcp",
      AUTH_BEARER_TOKEN: HOST_BEARER,
      ...overrides,
    } as unknown as Env;
  }

  function makeComposition(options: {
    env?: Env;
    worktreeService?: {
      listSessionAttachments: ReturnType<typeof vi.fn>;
      listRepositoryIds: ReturnType<typeof vi.fn>;
    };
  }) {
    const composition = composeSessionIsolation({
      env: options.env ?? enforcementEnv(),
      ...(options.worktreeService
        ? { worktreeService: options.worktreeService as never }
        : {}),
      mcpConfigService: { resolveMcpProfile: vi.fn(() => null) } as never,
    });
    expect(composition).toBeDefined();
    return composition!;
  }

  async function prepareAndCapture(
    composition: ReturnType<typeof makeComposition>,
    task: Task,
    turnAgent: AgentProfile = agent,
  ) {
    const prepared = await composition.host.prepare({
      task,
      agent: turnAgent,
      backend: "opencode",
    });
    const captured = isolationModuleMocks.prepareIsolationPlan.mock.calls[0]?.[0] as unknown as
      Record<string, unknown>;
    return { prepared, captured };
  }

  it("keeps the pre-worktree profile path as the host workspace root", async () => {
    const worktreeService = {
      listSessionAttachments: vi.fn(async () => [{
        worktreeId: "worktree-1",
        repoId: "repo-a",
        path: "/projects/repo-a--worktree",
        discoveryKind: "managed",
        dbState: "ready",
        ownerKind: "session",
        ownerId: "session-restricted",
        activeSessionId: "session-restricted",
      }]),
      listRepositoryIds: vi.fn(() => ["repo-a"]),
    };
    const composition = makeComposition({ worktreeService });
    // 워크트리 턴이면 agent는 이미 워크트리 경로로 치환된 채 들어온다.
    const worktreeAgent: AgentProfile = {
      ...agent,
      workspace_dir: "/projects/repo-a--worktree",
    };

    const { captured } = await prepareAndCapture(
      composition,
      makeTask({
        worktreeId: "worktree-1",
        profileWorkspaceDir: "/agents/claude-restricted",
      }),
      worktreeAgent,
    );

    expect(captured.hostWorkspaceRoot).toBe("/agents/claude-restricted");
    // workspaceDir와 scratch는 이번 턴의 해석 값(워크트리 경로)을 유지한다.
    expect(captured.workspaceDir).toBe("/projects/repo-a--worktree");
    expect(captured.scratchWorkspaceDir).toBe("/projects/repo-a--worktree");
  });

  it("feeds the turn gate and the child config from one mount-set collection", async () => {
    const row = (overrides: Record<string, unknown>) => ({
      worktreeId: null,
      repoId: "repo-a",
      path: "/projects/repo-a--worktree",
      discoveryKind: "managed",
      dbState: "ready",
      ownerKind: "session",
      ownerId: "session-other",
      activeSessionId: null,
      ...overrides,
    });
    const worktreeService = {
      listSessionAttachments: vi.fn(async () => [
        row({ worktreeId: "wt-owned", ownerId: "session-restricted", activeSessionId: null }),
        row({ worktreeId: "wt-attached", activeSessionId: "session-restricted" }),
        row({ worktreeId: "wt-task", repoId: "repo-b" }),
      ]),
      listRepositoryIds: vi.fn(() => ["repo-a", "repo-b"]),
    };
    const composition = makeComposition({ worktreeService });

    await expect(composition.worktreeAttachmentIds("session-restricted", "wt-task"))
      .resolves.toEqual(["wt-attached", "wt-owned", "wt-task"]);
    const { prepared } = await prepareAndCapture(
      composition,
      makeTask({ worktreeId: "wt-task" }),
    );
    expect(prepared.attachedWorktreeIds).toEqual(["wt-attached", "wt-owned", "wt-task"]);
  });

  it("passes a linked repository real path into isolation facts", async () => {
    const root = mkdtempSync(join(tmpdir(), "isolation-repo-"));
    try {
      const projects = join(root, "projects");
      const target = join(root, "repository");
      mkdirSync(projects);
      mkdirSync(target);
      symlinkSync(target, join(projects, "linked"), "dir");
      const worktreeService = { listSessionAttachments: vi.fn(async () => []), listRepositoryIds: vi.fn(() => ["linked"]) };
      const composition = makeComposition({ env: enforcementEnv({ WORKTREE_PROJECTS_ROOT: projects }), worktreeService });
      const { captured } = await prepareAndCapture(composition, makeTask());
      expect(captured.registeredRepositories).toEqual([{ repoId: "linked", canonicalPath: realpathSync(target) }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("registers every repository the node knows even on a first turn without worktrees", async () => {
    const worktreeService = {
      listSessionAttachments: vi.fn(async () => []),
      listRepositoryIds: vi.fn(() => ["repo-b", "repo-a"]),
    };
    const composition = makeComposition({ worktreeService });

    const { captured, prepared } = await prepareAndCapture(composition, makeTask());

    expect(captured.registeredRepositories).toEqual([
      { repoId: "repo-a", canonicalPath: "/projects/repo-a" },
      { repoId: "repo-b", canonicalPath: "/projects/repo-b" },
    ]);
    expect(captured.ownedWorktrees).toEqual([]);
    expect(captured.attachedWorktrees).toEqual([]);
    expect(prepared.attachedWorktreeIds).toEqual([]);
  });
});

describe("readkit isolation", () => {
  it("retains readkit and reopens only its release directory under a mask", async () => {
    const { applyRestrictedRunnerIsolation } = await import("../../src/runner/runner_process_isolation.js");
    const prepared = makePrepared();
    prepared.plan.spec.masks = [{ path: "/migration", kind: "directory" }];
    const readkit = { type: "stdio" as const, name: "readkit", command: process.execPath, args: ["/migration/releases/sha/runner_entry.js", "--readkit-mcp"] };
    const base = { backend: "claude", snapshotPath: "/migration/releases/sha", resolvedMcpServers: [{ ...readkit, env: { TOKEN: "secret" } }], childProcessEnv: {} } as unknown as SpawnRunnerProcessInput;
    const result = await applyRestrictedRunnerIsolation(base, {
      task: makeTask(), agent, isolationHost: { prepare: async () => prepared },
    });
    expect(result.resolvedMcpServers).toContainEqual(readkit);
    expect(result.isolation?.spec.bindings).toContainEqual({ source: "/migration/releases/sha", destination: "/migration/releases/sha", writable: false });
    expect(result.isolation?.spec.bindings).not.toContainEqual({ source: "/migration/releases/other", destination: "/migration/releases/other", writable: false });
  });

  it("reopens a masked rg file and preserves the argument through sanitization", async () => {
    const { applyRestrictedRunnerIsolation } = await import("../../src/runner/runner_process_isolation.js");
    for (const rg of ["/migration/vendor/rg", "/usr/bin/rg"]) {
      const prepared = makePrepared();
      prepared.plan.spec.masks = [{ path: "/migration", kind: "directory" }];
      const readkit = { type: "stdio" as const, name: "readkit", command: process.execPath, args: ["/release/sha/runner_entry.js", "--readkit-mcp", "--rg", rg] };
      const base = { backend: "claude", snapshotPath: "/release/sha", resolvedMcpServers: [{ ...readkit, env: { TOKEN: "secret" } }], childProcessEnv: {} } as unknown as SpawnRunnerProcessInput;
      const result = await applyRestrictedRunnerIsolation(base, { task: makeTask(), agent, isolationHost: { prepare: async () => prepared } });
      expect(result.resolvedMcpServers).toContainEqual(readkit);
      expect(result.isolation?.spec.bindings).toEqual(rg.startsWith("/migration/") ? [{ source: rg, destination: rg, writable: false }] : []);
    }
  });
});
