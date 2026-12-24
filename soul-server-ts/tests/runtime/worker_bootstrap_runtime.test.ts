import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseEnv } from "../../src/config.js";
import {
  AGENT_COMMON_FILES_DIR_ENV,
  SCRATCH_WORKSPACE_DIR_ENV,
  SOULSTREAM_AGENT_ID_ENV,
  withScratchWorkspaceEnv,
} from "../../src/engine/scratch_workspace_env.js";
import { buildConfigReflection } from "../../src/mcp/reflection/config_reflection.js";
import {
  applyCentralWorkerRuntimeConfig,
  validateEffectiveWorkerEnv,
} from "../../src/runtime/worker_runtime_config_merge.js";
import {
  WorkerRuntimeConfigSource,
} from "../../src/runtime/worker_runtime_config_source.js";
import type { ResolvedWorkerRuntimeConfig } from "../../src/runtime/worker_runtime_config_types.js";
import {
  buildRunnerChildProcessEnv,
  buildWorkerProcessEnv,
} from "../../src/runtime/worker_process_env.js";

const bootstrapRaw = {
  SOULSTREAM_NODE_ID: "node-a",
  SOULSTREAM_UPSTREAM_URL: "wss://orch.example.test/ws/node",
  AUTH_BEARER_TOKEN: "bootstrap-token",
  HOST: "127.0.0.1",
  PORT: "4205",
  ENVIRONMENT: "production",
  MCP_INTERNAL_PORT: "4206",
  EVENT_OUTBOX_DIR: "/tmp/soulstream-worker-outbox",
  AGENT_PROFILE_CACHE_PATH: "/tmp/soulstream-worker-cache/agent-profiles.json",
};

async function withoutProcessEnvKeys<T>(keys: readonly string[], fn: () => Promise<T>): Promise<T> {
  const saved = keys.map((key) => [key, process.env[key]] as const);
  for (const key of keys) delete process.env[key];
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function centralConfig(): ResolvedWorkerRuntimeConfig {
  return {
    nodeId: "node-a",
    atom: {
      enabled: false,
      serverUrl: "https://atom.example.test",
      publicUrl: null,
      rootNodeId: null,
      ruleRootIds: [],
    },
    authBoundary: { jwtSecret: "central-jwt-secret" },
    integrations: {
      typesafeApiKey: "",
      turnSummaryOpenaiKey: "",
      llmOpenaiApiKey: "",
      llmAnthropicApiKey: "central-anthropic-key",
      codexApiKey: "central-codex-key",
      hanielOrchUrl: "http://127.0.0.1:9400",
      hanielOrchToken: "central-orch-token",
      opencodeGoApiKey: "central-opencode-key",
    },
    workerDefaults: {
      logLevel: "debug",
      dashUserName: "테스터",
      mcpEnabled: true,
      mcpPath: "/mcp",
      mcpRequireAuth: true,
      mcpAllowedHosts: [],
      claudeAccountPoolEnabled: false,
      claudeSessionRuntimeV2Enabled: true,
      claudeSessionRuntimeIdleTtlMs: 300_000,
      claudeSessionRuntimeMaxEntries: 16,
      claudeSessionRuntimeTurnTimeoutMs: 1_200_000,
      claudeBackgroundFollowupDeadlineMs: 120_000,
      claudeBackgroundRetentionCapMs: 3_600_000,
      codexAppServerRequestTimeoutMs: null,
      codexAppServerStartupTimeoutMs: null,
      codexDetachedResultRetentionMs: 1_800_000,
      soulRunnerLeaseTimeoutMs: 1_800_000,
      soulRunnerReaperIntervalMs: 15_000,
      soulRunnerTerminalRetentionMs: 86_400_000,
      sessionIsolationLocalMcp: null,
      sessionIsolationTestDatabaseUrl: "",
    },
    node: {
      soulstreamBackends: null,
      modelCatalogGroups: [],
      worktreeMcpEnabled: false,
      worktreeCreateTimeoutMs: 120_000,
      soulRunnerProcessEnabled: false,
      sessionIsolationMode: "enforce",
      agentsConfigPath: null,
      agentCommonFilesDir: "/central/agent-common-files",
      agyCliPath: null,
      codexCliPath: null,
      claudeAccountsDir: null,
      claudeAuthTokenPath: null,
      claudeSharedHomeDir: null,
      dashUserPortrait: "",
      incomingFileDir: null,
      soulRunnerStateDir: null,
      soulRunnerArtifactDir: null,
      soulRunnerReleasesDir: null,
      worktreeProjectsRoot: null,
      sessionIsolationPastaPath: "/usr/bin/pasta",
      sessionIsolationTestDatabase: null,
      hanielDashboardUrl: "http://127.0.0.1:9300",
      hanielDashboardToken: "central-dashboard-token",
    },
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("WorkerRuntimeConfigSource waiting without a cache", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "worker-runtime-config-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("waits with warnings and retries seed and fetch without a cache until central recovers", async () => {
    const cachePath = join(directory, "worker-runtime-config.json");
    const warnings: string[] = [];
    const logger = {
      info: vi.fn(),
      warn: vi.fn((details: unknown, message?: string) => {
        warnings.push(message ?? String(details));
      }),
    } as never;
    let releaseSecondGet!: () => void;
    const secondGetGate = new Promise<void>((resolve) => {
      releaseSecondGet = resolve;
    });
    let seedPosts = 0;
    let gets = 0;
    const runtimeBody = {
      version: 3,
      centralVersion: 2,
      nodeConfigsVersion: 3,
      nodeId: "node-a",
      config: centralConfig(),
    };
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (method === "POST" && url.endsWith("/api/worker-config/seed")) {
        seedPosts += 1;
        if (seedPosts === 1) {
          throw new DOMException("the operation was aborted due to timeout", "TimeoutError");
        }
        return jsonResponse({ nodeId: "node-a", seeded: true });
      }
      if (method === "GET" && url.endsWith("/api/worker-config/runtime?node_id=node-a")) {
        gets += 1;
        if (gets === 1) return new Response("busy", { status: 503 });
        if (gets === 2) await secondGetGate;
        return jsonResponse(runtimeBody);
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const source = new WorkerRuntimeConfigSource({
      nodeId: "node-a",
      runtimeUrl: "http://127.0.0.1:4900/api/worker-config/runtime",
      seedUrl: "http://127.0.0.1:4900/api/worker-config/seed",
      cachePath,
      logger,
      fetchImpl,
      seedPayload: { nodeId: "node-a" },
      retryIntervalMs: 5,
    });
    let settled = false;
    const startPromise = source.start().then(() => {
      settled = true;
    });
    try {
      const deadline = Date.now() + 2_000;
      while (!settled && gets < 2 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(gets).toBeGreaterThanOrEqual(2);
      expect(seedPosts).toBeGreaterThanOrEqual(2);
      expect(settled).toBe(false);
      expect(source.get()).toBeNull();
      expect(warnings.some((message) => /waiting|retry/i.test(message))).toBe(true);
      releaseSecondGet();
      await startPromise;
      expect(settled).toBe(true);
      expect(source.get()).toEqual(centralConfig());
    } finally {
      releaseSecondGet();
      await startPromise;
      source.stop();
    }
  });

  it("keeps the immediate no-wait 404 behavior without retrying", async () => {
    const cachePath = join(directory, "worker-runtime-config.json");
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const source = new WorkerRuntimeConfigSource({
      nodeId: "node-a",
      runtimeUrl: "http://127.0.0.1:4900/api/worker-config/runtime",
      seedUrl: "http://127.0.0.1:4900/api/worker-config/seed",
      cachePath,
      logger: pino({ level: "silent" }),
      fetchImpl,
      seedPayload: { nodeId: "node-a" },
      retryIntervalMs: 5,
    });
    await source.start();
    expect(calls).toBe(2);
    expect(source.get()).toBeNull();
    source.stop();
  });
});

describe("bootstrap-only effective worker env", () => {
  it("keeps effective settings, child env, tool env and reflection when only bootstrap keys remain", async () => {
    await withoutProcessEnvKeys([
      AGENT_COMMON_FILES_DIR_ENV,
      "ATOM_SERVER_URL",
      "SESSION_ISOLATION_TEST_DATABASE_URL",
      "LOG_LEVEL",
      "MCP_ENABLED",
      "MCP_REQUIRE_AUTH",
      "MCP_PATH",
      "MCP_INTERNAL_PORT",
      "MCP_ALLOWED_HOSTS",
      "WORKTREE_MCP_ENABLED",
      "WORKTREE_CREATE_TIMEOUT_MS",
      "WORKTREE_PROJECTS_ROOT",
      "CLAUDE_SESSION_RUNTIME_V2_ENABLED",
      "SOULSTREAM_UPSTREAM_URL",
    ], async () => {
      const central = centralConfig();
      central.workerDefaults.logLevel = "debug";
      central.workerDefaults.mcpEnabled = true;
      central.workerDefaults.mcpRequireAuth = true;
      central.workerDefaults.mcpPath = "/mcp";
      central.workerDefaults.mcpAllowedHosts = ["localhost", "127.0.0.1"];
      central.workerDefaults.sessionIsolationTestDatabaseUrl =
        "postgres://tester@127.0.0.1:15432/soulstream_test";
      central.node.sessionIsolationTestDatabase = "15432:15432";
      central.integrations.codexApiKey = "central-codex-key";
      central.atom.serverUrl = "https://atom.example.test";
      central.node.agentCommonFilesDir = "/central/agent-common-files";
      central.node.agyCliPath = "/central/agy";
      central.node.codexCliPath = "/central/codex";

      const databaseUrl = "postgres://worker@127.0.0.1:5432/soulstream";
      const bootstrapOnlyRaw = { ...bootstrapRaw, DATABASE_URL: databaseUrl };
      const fullRaw = {
        ...bootstrapOnlyRaw,
        LOG_LEVEL: "warn",
        JWT_SECRET: "declared-jwt-secret",
        LLM_OPENAI_API_KEY: "declared-openai-key",
        LLM_ANTHROPIC_API_KEY: "declared-anthropic-key",
        CODEX_API_KEY: "declared-codex-key",
        CODEX_CLI_PATH: "/declared/codex",
        AGY_CLI_PATH: "/declared/agy",
        MCP_ENABLED: "false",
        MCP_REQUIRE_AUTH: "false",
        MCP_PATH: "/declared-mcp",
        MCP_ALLOWED_HOSTS: "declared.example.test",
        AGENTS_CONFIG_PATH: "/declared/agents.yaml",
        AGENT_COMMON_FILES_DIR: "/declared/agent-common-files",
        ATOM_ENABLED: "true",
        ATOM_SERVER_URL: "https://declared.atom.test",
        SESSION_ISOLATION_MODE: "off",
        SESSION_ISOLATION_TEST_DATABASE: "15432:15432",
        SESSION_ISOLATION_TEST_DATABASE_URL: "postgres://declared@127.0.0.1:15432/soulstream_test",
        OPENCODE_GO_API_KEY: "declared-opencode-key",
        HANIEL_DASHBOARD_URL: "http://declared-dashboard.example.test",
        HANIEL_ORCH_URL: "http://declared-orch.example.test",
      };
      const rawBootstrap = { PATH: "/usr/bin", ...bootstrapOnlyRaw };
      const rawFull = { PATH: "/usr/bin", ...fullRaw };
      const effectiveBootstrap = validateEffectiveWorkerEnv(applyCentralWorkerRuntimeConfig(
        parseEnv(bootstrapOnlyRaw, { deferNonBootstrapValidation: true }),
        central,
        rawBootstrap,
      ));
      const effectiveFull = validateEffectiveWorkerEnv(applyCentralWorkerRuntimeConfig(
        parseEnv(fullRaw, { deferNonBootstrapValidation: true }),
        central,
        rawFull,
      ));

      expect(effectiveFull).toEqual(effectiveBootstrap);
      expect(effectiveBootstrap.LOG_LEVEL).toBe("debug");
      expect(effectiveBootstrap.CODEX_API_KEY).toBe("central-codex-key");
      expect(effectiveBootstrap.AGY_CLI_PATH).toBe("/central/agy");
      expect(effectiveBootstrap.CODEX_CLI_PATH).toBe("/central/codex");
      expect(effectiveBootstrap.ATOM_SERVER_URL).toBe("https://atom.example.test");
      expect(effectiveBootstrap.SESSION_ISOLATION_TEST_DATABASE_URL)
        .toBe("postgres://tester@127.0.0.1:15432/soulstream_test");
      expect(effectiveBootstrap.agentCommonFilesDir).toBe("/central/agent-common-files");

      const workerBootstrap = buildWorkerProcessEnv(effectiveBootstrap, rawBootstrap);
      const workerFull = buildWorkerProcessEnv(effectiveFull, rawFull);
      for (const worker of [workerBootstrap, workerFull]) {
        expect(worker.AGENT_COMMON_FILES_DIR).toBe("/central/agent-common-files");
        expect(worker.ATOM_SERVER_URL).toBe("https://atom.example.test");
        expect(worker.SESSION_ISOLATION_TEST_DATABASE_URL)
          .toBe("postgres://tester@127.0.0.1:15432/soulstream_test");
      }
      expect(process.env.AGENT_COMMON_FILES_DIR).toBeUndefined();
      expect(process.env.ATOM_SERVER_URL).toBeUndefined();
      expect(process.env.SESSION_ISOLATION_TEST_DATABASE_URL).toBeUndefined();

      const runnerBaseBootstrap = { PATH: "/usr/bin", HOME: "/home/user", ...bootstrapOnlyRaw };
      const runnerBaseFull = { PATH: "/usr/bin", HOME: "/home/user", ...fullRaw };
      const childBootstrap = buildRunnerChildProcessEnv(runnerBaseBootstrap, effectiveBootstrap);
      const childFull = buildRunnerChildProcessEnv(runnerBaseFull, effectiveFull);
      for (const child of [childBootstrap, childFull]) {
        expect(child.LOG_LEVEL).toBe("debug");
        expect(child.CODEX_API_KEY).toBe("central-codex-key");
      }
      expect(childFull.LOG_LEVEL).toBe(childBootstrap.LOG_LEVEL);
      expect(childFull.CODEX_API_KEY).toBe(childBootstrap.CODEX_API_KEY);

      const scratchParams = { workspaceDir: "/scratch/tool", agentId: "agent-a" };
      const toolBootstrap = withScratchWorkspaceEnv(workerBootstrap as Record<string, string>, {
        ...scratchParams,
        agentCommonFilesDir: effectiveBootstrap.agentCommonFilesDir,
      });
      const toolFull = withScratchWorkspaceEnv(workerFull as Record<string, string>, {
        ...scratchParams,
        agentCommonFilesDir: effectiveFull.agentCommonFilesDir,
      });
      const projected = (env: Record<string, string | undefined>) => ({
        AGENT_COMMON_FILES_DIR: env[AGENT_COMMON_FILES_DIR_ENV],
        ATOM_SERVER_URL: env.ATOM_SERVER_URL,
        SESSION_ISOLATION_TEST_DATABASE_URL: env.SESSION_ISOLATION_TEST_DATABASE_URL,
        TEST_DATABASE_URL: env.TEST_DATABASE_URL,
        SCRATCH_WORKSPACE_DIR: env[SCRATCH_WORKSPACE_DIR_ENV],
        SOULSTREAM_AGENT_ID: env[SOULSTREAM_AGENT_ID_ENV],
      });
      expect(projected(toolFull)).toEqual(projected(toolBootstrap));
      expect(projected(toolBootstrap)).toEqual({
        AGENT_COMMON_FILES_DIR: "/central/agent-common-files",
        ATOM_SERVER_URL: "https://atom.example.test",
        SESSION_ISOLATION_TEST_DATABASE_URL: "postgres://tester@127.0.0.1:15432/soulstream_test",
        TEST_DATABASE_URL: "postgres://tester@127.0.0.1:15432/soulstream_test",
        SCRATCH_WORKSPACE_DIR: "/scratch/tool",
        SOULSTREAM_AGENT_ID: "agent-a",
      });

      const emptyCentral = centralConfig();
      emptyCentral.integrations.codexApiKey = "";
      const emptyEffective = validateEffectiveWorkerEnv(applyCentralWorkerRuntimeConfig(
        parseEnv(bootstrapOnlyRaw, { deferNonBootstrapValidation: true }),
        emptyCentral,
        rawBootstrap,
      ));
      const emptyChild = buildRunnerChildProcessEnv(
        { ...runnerBaseBootstrap, CODEX_API_KEY: "stale-key" },
        emptyEffective,
      );
      expect(emptyChild).not.toHaveProperty("CODEX_API_KEY");
      expect(emptyChild.LOG_LEVEL).toBe("debug");

      const reflection = buildConfigReflection({
        nodeId: "node-a",
        agentsConfigPath: "/agents.yaml",
        effectiveEnv: effectiveBootstrap,
      } as never);
      const entry = (key: string) => reflection.find((item) => item.key === key);
      expect(entry("MCP_ENABLED")).toMatchObject({ status: "present", value: true });
      expect(entry("MCP_REQUIRE_AUTH")).toMatchObject({ status: "present", value: true });
      expect(entry("MCP_PATH")).toMatchObject({ status: "present", value: "/mcp" });
      expect(entry("CLAUDE_SESSION_RUNTIME_V2_ENABLED"))
        .toMatchObject({ status: "present", value: true });
      expect(entry("WORKTREE_MCP_ENABLED")).toMatchObject({ status: "present", value: false });
      expect(entry("WORKTREE_CREATE_TIMEOUT_MS"))
        .toMatchObject({ status: "present", value: 120000 });
      expect(entry("WORKTREE_PROJECTS_ROOT")).toMatchObject({ status: "not_configured" });
      expect(entry("MCP_INTERNAL_PORT")).toMatchObject({ status: "present", value: 4206 });
      expect(entry("SOULSTREAM_UPSTREAM_URL")).toMatchObject({
        status: "present",
        value: "wss://orch.example.test/ws/node",
      });
    });
  });
});
