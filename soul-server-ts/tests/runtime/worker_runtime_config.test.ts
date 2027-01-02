import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseEnv, parseWorkerBootstrapEnv } from "../../src/config.js";
import { resolveNodeServicesObservation } from "../../src/mcp/node_services_observation_config.js";
import { observeNodeServices } from "../../src/mcp/tools/node_services_observation.js";
import {
  applyCentralWorkerRuntimeConfig,
  validateEffectiveWorkerEnv,
} from "../../src/runtime/worker_runtime_config_merge.js";
import { extractWorkerSeedPayloadFromEnv } from "../../src/runtime/worker_seed_payload.js";
import { WorkerRuntimeConfigSource } from "../../src/runtime/worker_runtime_config_source.js";
import { workerRuntimeNodeConfigSchema, type ResolvedWorkerRuntimeConfig } from "../../src/runtime/worker_runtime_config_types.js";
import {
  deriveInternalMcpHealthUrl,
  verifyReleaseHealth,
} from "../../scripts/verify-release-health.mjs";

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
      unitFolderSweepEnabled: true,
      maxConcurrentSessions: null,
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("WorkerRuntimeConfigSource", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "worker-runtime-config-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("defaults missing unit folder sweep settings to enabled and preserves false", () => {
    const { unitFolderSweepEnabled: _enabled, ...node } = centralConfig().node;
    expect(workerRuntimeNodeConfigSchema.parse(node).unitFolderSweepEnabled).toBe(true);
    expect(workerRuntimeNodeConfigSchema.parse({ ...node, unitFolderSweepEnabled: false }).unitFolderSweepEnabled).toBe(false);
  });

  it("starts a new node with GET 404 missing row, POST, and GET, seeding only env-present keys", async () => {
    const cachePath = join(directory, "worker-runtime-config.json");
    const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    let online = true;
    let nodeSeeded = false;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push({
        method,
        url,
        ...(typeof init?.body === "string"
          ? { body: JSON.parse(init.body) as Record<string, unknown> }
          : {}),
      });
      if (!online) throw new Error("orchestrator offline");
      if (method === "POST" && url.endsWith("/api/worker-config/seed")) {
        nodeSeeded = true;
        return jsonResponse({ nodeId: "node-a", seeded: true });
      }
      if (method === "GET" && url.endsWith("/api/worker-config/runtime?node_id=node-a")) {
        if (!nodeSeeded) {
          return jsonResponse(
            { detail: { error: { code: "RUNTIME_CONFIG_NODE_NOT_FOUND", message: "missing" } } },
            404,
          );
        }
        return jsonResponse({
          version: 3,
          centralVersion: 2,
          nodeConfigsVersion: 3,
          nodeId: "node-a",
          config: centralConfig(),
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const options = {
      nodeId: "node-a",
      runtimeUrl: "http://127.0.0.1:4900/api/worker-config/runtime",
      seedUrl: "http://127.0.0.1:4900/api/worker-config/seed",
      cachePath,
      headers: { authorization: "Bearer node-token", "x-soulstream-node-id": "node-a" },
      logger: pino({ level: "silent" }),
      fetchImpl,
      seedPayload: () => extractWorkerSeedPayloadFromEnv(
        parseEnv(bootstrapRaw, { deferNonBootstrapValidation: true }),
        { ...bootstrapRaw, SOULSTREAM_BACKENDS: "" },
        { presentOnly: true },
      ),
    };

    const source = new WorkerRuntimeConfigSource(options);
    await source.start();

    expect(calls.map((call) => call.method)).toEqual(["GET", "POST", "GET"]);
    const postBody = calls[1]?.body ?? {};
    expect(postBody.workerDefaults ?? {}).not.toHaveProperty("mcpEnabled");
    expect(postBody.workerDefaults ?? {}).not.toHaveProperty("logLevel");
    expect(postBody.atom ?? {}).not.toHaveProperty("enabled");
    expect(postBody.nodeConfig ?? {}).not.toHaveProperty("soulstreamBackends");
    expect(source.get()).toEqual(centralConfig());
    expect((await stat(cachePath)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(cachePath, "utf8"))).toMatchObject({
      schema_version: 1,
      nodeId: "node-a",
      config: centralConfig(),
    });

    online = false;
    await source.refresh();
    expect(source.get()).toEqual(centralConfig());
    source.stop();

    const offline = new WorkerRuntimeConfigSource(options);
    await offline.start();
    expect(offline.get()).toEqual(centralConfig());
    offline.stop();
  });

  it("does not POST when the node row exists and uses central values over differing env", async () => {
    const cachePath = join(directory, "worker-runtime-config.json");
    const calls: string[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push(`${init?.method ?? "GET"} ${url}`);
      return jsonResponse({
        version: 3,
        centralVersion: 2,
        nodeConfigsVersion: 3,
        nodeId: "node-a",
        config: centralConfig(),
      });
    }) as typeof fetch;
    const source = new WorkerRuntimeConfigSource({
      nodeId: "node-a",
      runtimeUrl: "http://127.0.0.1:4900/api/worker-config/runtime",
      seedUrl: "http://127.0.0.1:4900/api/worker-config/seed",
      cachePath,
      logger: pino({ level: "silent" }),
      fetchImpl,
      seedPayload: () => {
        throw new Error("seed must not be built when the node row exists");
      },
    });

    await source.start();

    expect(calls).toEqual([
      "GET http://127.0.0.1:4900/api/worker-config/runtime?node_id=node-a",
    ]);
    const rawEnv = { ...bootstrapRaw, MCP_ENABLED: "false", LOG_LEVEL: "warn" };
    const effective = validateEffectiveWorkerEnv(applyCentralWorkerRuntimeConfig(
      parseWorkerBootstrapEnv(rawEnv),
      source.get(),
      rawEnv,
    ));
    expect(effective.MCP_ENABLED).toBe(true);
    expect(effective.LOG_LEVEL).toBe("debug");
    source.stop();
  });

  it("keeps the cached config when GET fails with 4xx or an unreadable body", async () => {
    const cachePath = join(directory, "worker-runtime-config.json");
    await writeFile(cachePath, JSON.stringify({
      schema_version: 1,
      fetched_at: "2026-01-01T00:00:00.000Z",
      nodeId: "node-a",
      config: centralConfig(),
    }));
    for (const respond of [
      () => new Response("bad request", { status: 400 }),
      () => new Response("not json", { status: 200 }),
    ]) {
      let calls = 0;
      const source = new WorkerRuntimeConfigSource({
        nodeId: "node-a",
        runtimeUrl: "http://127.0.0.1:4900/api/worker-config/runtime",
        seedUrl: "http://127.0.0.1:4900/api/worker-config/seed",
        cachePath,
        logger: pino({ level: "silent" }),
        fetchImpl: (async () => {
          calls += 1;
          return respond();
        }) as typeof fetch,
        retryIntervalMs: 5,
      });
      await source.start();
      expect(source.get()).toEqual(centralConfig());
      expect(calls).toBe(1);
      source.stop();
    }
  });

  it("retries POST on the next attempt after a 4xx seed failure", async () => {
    const cachePath = join(directory, "worker-runtime-config.json");
    const calls: string[] = [];
    let posts = 0;
    let seeded = false;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push(method);
      if (method === "POST" && url.endsWith("/api/worker-config/seed")) {
        posts += 1;
        if (posts === 1) return new Response("bad seed", { status: 400 });
        seeded = true;
        return jsonResponse({ nodeId: "node-a", seeded: true });
      }
      if (method === "GET" && url.endsWith("/api/worker-config/runtime?node_id=node-a")) {
        if (!seeded) {
          return jsonResponse({ detail: { error: { code: "RUNTIME_CONFIG_NODE_NOT_FOUND" } } }, 404);
        }
        return jsonResponse({
          version: 3,
          centralVersion: 2,
          nodeConfigsVersion: 3,
          nodeId: "node-a",
          config: centralConfig(),
        });
      }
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

    expect(posts).toBe(2);
    expect(calls).toEqual(["GET", "POST", "GET", "POST", "GET"]);
    expect(source.get()).toEqual(centralConfig());
    source.stop();
  });

  it("does not POST when a 404 carries a code other than missing row", async () => {
    const cachePath = join(directory, "worker-runtime-config.json");
    await writeFile(cachePath, JSON.stringify({
      schema_version: 1,
      fetched_at: "2026-01-01T00:00:00.000Z",
      nodeId: "node-a",
      config: centralConfig(),
    }));
    const calls: string[] = [];
    const source = new WorkerRuntimeConfigSource({
      nodeId: "node-a",
      runtimeUrl: "http://127.0.0.1:4900/api/worker-config/runtime",
      seedUrl: "http://127.0.0.1:4900/api/worker-config/seed",
      cachePath,
      logger: pino({ level: "silent" }),
      fetchImpl: (async (_input: string | URL | Request, init?: RequestInit) => {
        calls.push(init?.method ?? "GET");
        return jsonResponse(
          { detail: { error: { code: "RUNTIME_CONFIG_VERSION_CONFLICT", message: "other" } } },
          404,
        );
      }) as typeof fetch,
      seedPayload: () => {
        throw new Error("seed must not run for a different 404 code");
      },
      retryIntervalMs: 5,
    });

    await source.start();

    expect(calls).toEqual(["GET"]);
    expect(source.get()).toEqual(centralConfig());
    source.stop();
  });

  it("keeps the current config without POST when the row disappears during a periodic refresh", async () => {
    const cachePath = join(directory, "worker-runtime-config.json");
    const calls: string[] = [];
    let rowMissing = false;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push(method);
      if (method === "GET" && url.endsWith("/api/worker-config/runtime?node_id=node-a")) {
        if (rowMissing) {
          return jsonResponse(
            { detail: { error: { code: "RUNTIME_CONFIG_NODE_NOT_FOUND", message: "missing" } } },
            404,
          );
        }
        return jsonResponse({
          version: 3,
          centralVersion: 2,
          nodeConfigsVersion: 3,
          nodeId: "node-a",
          config: centralConfig(),
        });
      }
      return jsonResponse({ nodeId: "node-a", seeded: true });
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
    expect(calls).toEqual(["GET"]);
    rowMissing = true;
    await source.refresh();

    expect(calls).toEqual(["GET", "GET"]);
    expect(source.get()).toEqual(centralConfig());
    source.stop();
  });

  it("logs the invalid key and keeps the cached config when the seed env cannot be parsed", async () => {
    const cachePath = join(directory, "worker-runtime-config.json");
    await writeFile(cachePath, JSON.stringify({
      schema_version: 1,
      fetched_at: "2026-01-01T00:00:00.000Z",
      nodeId: "node-a",
      config: centralConfig(),
    }));
    const calls: string[] = [];
    const warn = vi.fn();
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    try {
      const { parseWorkerSeedEnv } = await import("../../src/runtime/worker_seed_payload.js") as unknown as {
        parseWorkerSeedEnv?: (raw: Record<string, string>) => ReturnType<typeof parseEnv>;
      };
      if (!parseWorkerSeedEnv) throw new Error("parseWorkerSeedEnv is not exported");
      const invalidRaw = { ...bootstrapRaw, MCP_ENABLED: "yes" };
      const source = new WorkerRuntimeConfigSource({
        nodeId: "node-a",
        runtimeUrl: "http://127.0.0.1:4900/api/worker-config/runtime",
        seedUrl: "http://127.0.0.1:4900/api/worker-config/seed",
        cachePath,
        logger: { info: vi.fn(), warn } as never,
        fetchImpl: (async (_input: string | URL | Request, init?: RequestInit) => {
          calls.push(init?.method ?? "GET");
          return jsonResponse(
            { detail: { error: { code: "RUNTIME_CONFIG_NODE_NOT_FOUND", message: "missing" } } },
            404,
          );
        }) as typeof fetch,
        seedPayload: () => extractWorkerSeedPayloadFromEnv(
          parseWorkerSeedEnv(invalidRaw),
          invalidRaw,
          { presentOnly: true },
        ),
        retryIntervalMs: 5,
      });

      await source.start();

      expect(exitSpy).not.toHaveBeenCalled();
      expect(calls).toEqual(["GET"]);
      expect(source.get()).toEqual(centralConfig());
      expect(JSON.stringify(warn.mock.calls)).toContain("MCP_ENABLED");
      source.stop();
    } finally {
      exitSpy.mockRestore();
    }
  });
});

describe("applyCentralWorkerRuntimeConfig and validateEffectiveWorkerEnv", () => {
  it("merges the central config over stale env and passes production cross validation", () => {
    const bootstrapEnv = parseEnv(bootstrapRaw, { deferNonBootstrapValidation: true });
    const staleRaw = {
      ...bootstrapRaw,
      LOG_LEVEL: "info",
      JWT_SECRET: "stale-jwt-secret",
      MCP_ENABLED: "true",
      MCP_REQUIRE_AUTH: "false",
      MCP_ALLOWED_HOSTS: "stale.example.test",
      CLAUDE_ACCOUNT_POOL_ENABLED: "true",
      CLAUDE_ACCOUNTS_DIR: "/stale/claude-accounts",
      SESSION_ISOLATION_MODE: "off",
      ATOM_ENABLED: "true",
      ATOM_RULE_ROOT_IDS: "11111111-1111-4111-8111-111111111111",
      WORKTREE_MCP_ENABLED: "true",
      MODEL_CATALOG_GROUPS: "stale-group",
      LLM_OPENAI_API_KEY: "stale-openai-key",
      HANIEL_DASHBOARD_TOKEN_FILE: "/stale/dashboard-token",
      HANIEL_ORCH_TOKEN_FILE: "/stale/orch-token",
      HANIEL_ORCH_URL: "http://stale.example.test",
      OPENCODE_GO_API_KEY: "stale-opencode-key",
      AGENT_COMMON_FILES_DIR: "/stale/agent-common-files",
    };

    const effective = applyCentralWorkerRuntimeConfig(
      bootstrapEnv,
      centralConfig(),
      staleRaw,
    );
    expect(() => validateEffectiveWorkerEnv(effective)).not.toThrow();

    expect(effective.SOULSTREAM_NODE_ID).toBe("node-a");
    expect(effective.PORT).toBe(4205);
    expect(effective.MCP_INTERNAL_PORT).toBe(4206);
    expect(effective.LOG_LEVEL).toBe("debug");
    expect(effective.JWT_SECRET).toBe("central-jwt-secret");
    expect(effective.MCP_ENABLED).toBe(true);
    expect(effective.MCP_REQUIRE_AUTH).toBe(true);
    expect(effective.MCP_ALLOWED_HOSTS).toEqual([]);
    expect(effective.CLAUDE_ACCOUNT_POOL_ENABLED).toBe(false);
    expect(effective.CLAUDE_ACCOUNTS_DIR).toBeUndefined();
    expect(effective.SESSION_ISOLATION_MODE).toBe("enforce");
    expect(effective.SESSION_ISOLATION_PASTA_PATH).toBe("/usr/bin/pasta");
    expect(effective.ATOM_ENABLED).toBe(false);
    expect(effective.ATOM_RULE_ROOT_IDS).toEqual([]);
    expect(effective.WORKTREE_MCP_ENABLED).toBe(false);
    expect(effective.MODEL_CATALOG_GROUPS).toBe("");
    expect(effective.LLM_OPENAI_API_KEY).toBe("");
    expect(effective.HANIEL_DASHBOARD_URL).toBe("http://127.0.0.1:9300");
    expect(effective.HANIEL_DASHBOARD_TOKEN_FILE).toBeUndefined();
    expect(effective.HANIEL_ORCH_TOKEN_FILE).toBeUndefined();
    expect(effective.hanielDashboardToken).toBe("central-dashboard-token");
    expect(effective.hanielOrchToken).toBe("central-orch-token");
    expect(effective.opencodeGoApiKey).toBe("central-opencode-key");
    expect(effective.agentCommonFilesDir).toBe("/central/agent-common-files");
  });

  it("ignores invalid legacy env keys when a central row exists", () => {
    const rawEnv = { ...bootstrapRaw, MCP_ENABLED: "yes", ATOM_ENABLED: "yes" };
    const effective = validateEffectiveWorkerEnv(applyCentralWorkerRuntimeConfig(
      parseWorkerBootstrapEnv(rawEnv),
      centralConfig(),
      rawEnv,
    ));
    expect(effective.MCP_ENABLED).toBe(true);
    expect(effective.ATOM_ENABLED).toBe(false);
  });

  it("still rejects production cross-rule violations after the merge", () => {
    const bootstrapEnv = parseEnv(bootstrapRaw, { deferNonBootstrapValidation: true });
    const effective = applyCentralWorkerRuntimeConfig(bootstrapEnv, centralConfig(), bootstrapRaw);
    expect(() => validateEffectiveWorkerEnv({ ...effective, MCP_REQUIRE_AUTH: false }))
      .toThrow(/MCP_REQUIRE_AUTH/);
  });

  it("accepts a central isolation test database URL when the node has isolation off", () => {
    const central = centralConfig();
    central.node.sessionIsolationMode = "off";
    central.node.sessionIsolationTestDatabase = null;
    central.workerDefaults.sessionIsolationTestDatabaseUrl =
      "postgres://tester@127.0.0.1:15432/soulstream_test";
    const effective = applyCentralWorkerRuntimeConfig(
      parseEnv(bootstrapRaw, { deferNonBootstrapValidation: true }),
      central,
      bootstrapRaw,
    );
    expect(() => validateEffectiveWorkerEnv(effective)).not.toThrow();
  });

  it("rejects a lone isolation test database URL when isolation is enforced", () => {
    const central = centralConfig();
    central.node.sessionIsolationMode = "enforce";
    central.node.sessionIsolationTestDatabase = null;
    central.workerDefaults.sessionIsolationTestDatabaseUrl =
      "postgres://tester@127.0.0.1:15432/soulstream_test";
    const effective = applyCentralWorkerRuntimeConfig(
      parseEnv(bootstrapRaw, { deferNonBootstrapValidation: true }),
      central,
      bootstrapRaw,
    );
    expect(() => validateEffectiveWorkerEnv(effective)).toThrow(/must be set together/);
  });

  it("rejects a lone isolation test database port pair when isolation is enforced", () => {
    const central = centralConfig();
    central.node.sessionIsolationMode = "enforce";
    central.node.sessionIsolationTestDatabase = "15432:15433";
    central.workerDefaults.sessionIsolationTestDatabaseUrl = "";
    const effective = applyCentralWorkerRuntimeConfig(
      parseEnv(bootstrapRaw, { deferNonBootstrapValidation: true }),
      central,
      bootstrapRaw,
    );
    expect(() => validateEffectiveWorkerEnv(effective)).toThrow(/must be set together/);
  });

  it("lets the launcher env beat central paths on portable nodes and omits them from the seed", () => {
    const runtimeRaw = {
      ...bootstrapRaw,
      SOUL_RUNNER_ARTIFACT_DIR: "/new/runner-artifact",
      CODEX_CLI_PATH: "/new/codex",
      AGENTS_CONFIG_PATH: "/new/agents.yaml",
      SOULSTREAM_PORTABLE_NODE: "1",
      PORTABLE_LOCAL_MCP_AUTHORIZATION: "Bearer node-token",
    };
    const bootstrapEnv = parseEnv(runtimeRaw, { deferNonBootstrapValidation: true });
    const central = centralConfig();
    central.node.soulRunnerArtifactDir = "/old/runner-artifact";
    central.node.codexCliPath = "/old/codex";
    central.node.agentsConfigPath = "/old/agents.yaml";

    const effective = applyCentralWorkerRuntimeConfig(
      bootstrapEnv,
      central,
      runtimeRaw,
      { portable: true },
    );
    expect(() => validateEffectiveWorkerEnv(effective)).not.toThrow();
    expect(effective.SOUL_RUNNER_ARTIFACT_DIR).toBe("/new/runner-artifact");
    expect(effective.CODEX_CLI_PATH).toBe("/new/codex");
    expect(effective.AGENTS_CONFIG_PATH).toBe("/new/agents.yaml");

    const seed = extractWorkerSeedPayloadFromEnv(bootstrapEnv, runtimeRaw, { portable: true });
    expect(seed.nodeConfig).not.toHaveProperty("soulRunnerArtifactDir");
    expect(seed.nodeConfig).not.toHaveProperty("codexCliPath");
    expect(seed.nodeConfig).not.toHaveProperty("agentsConfigPath");
  });

  it("merges maxConcurrentSessions from central node config, lets portable env override it, and seeds a present value", () => {
    const central = centralConfig();
    central.node.maxConcurrentSessions = 5;
    const bootstrapEnv = parseEnv(bootstrapRaw, { deferNonBootstrapValidation: true });
    const effective = applyCentralWorkerRuntimeConfig(
      bootstrapEnv,
      central,
      { ...bootstrapRaw, MAX_CONCURRENT_SESSIONS: "9" },
    );
    expect(effective.MAX_CONCURRENT_SESSIONS).toBe(5);
    expect(() => validateEffectiveWorkerEnv(effective)).not.toThrow();

    const portableRaw = {
      ...bootstrapRaw,
      MAX_CONCURRENT_SESSIONS: "2",
      SOULSTREAM_PORTABLE_NODE: "1",
      PORTABLE_LOCAL_MCP_AUTHORIZATION: "Bearer node-token",
    };
    const portableEffective = applyCentralWorkerRuntimeConfig(
      parseEnv(portableRaw, { deferNonBootstrapValidation: true }),
      central,
      portableRaw,
      { portable: true },
    );
    expect(portableEffective.MAX_CONCURRENT_SESSIONS).toBe(2);

    const seedRaw = { ...bootstrapRaw, MAX_CONCURRENT_SESSIONS: "7" };
    const seed = extractWorkerSeedPayloadFromEnv(
      parseEnv(seedRaw, { deferNonBootstrapValidation: true }),
      seedRaw,
      { presentOnly: true },
    );
    expect(seed.nodeConfig?.maxConcurrentSessions).toBe(7);

    const absentSeed = extractWorkerSeedPayloadFromEnv(
      parseEnv(bootstrapRaw, { deferNonBootstrapValidation: true }),
      bootstrapRaw,
      { presentOnly: true },
    );
    expect(absentSeed.nodeConfig).not.toHaveProperty("maxConcurrentSessions");
  });

  it("keeps SESSION_WORKLOAD_MEMORY_MAX from the process env on a non-portable node", () => {
    const rawEnv = { ...bootstrapRaw, SESSION_WORKLOAD_MEMORY_MAX: "13G" };
    const effective = applyCentralWorkerRuntimeConfig(
      parseEnv(rawEnv, { deferNonBootstrapValidation: true }),
      centralConfig(),
      rawEnv,
    );
    expect(effective.SESSION_WORKLOAD_MEMORY_MAX).toBe("13G");
  });
});

describe("Haniel observation direct tokens", () => {
  it("builds endpoints from token strings without any token file", () => {
    expect(resolveNodeServicesObservation({
      HANIEL_DASHBOARD_URL: "http://127.0.0.1:9300",
      hanielDashboardToken: "dashboard-token",
      HANIEL_ORCH_URL: "http://127.0.0.1:9400",
      hanielOrchToken: "orch-token",
    })).toEqual({
      dashboard: { baseUrl: "http://127.0.0.1:9300", token: "dashboard-token" },
      orch: { baseUrl: "http://127.0.0.1:9400", token: "orch-token" },
    });
  });

  it("sends direct tokens as bearer headers without reading files", async () => {
    const requests: Array<{ url: string; authorization: string | null }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      requests.push({ url, authorization: headers.get("authorization") });
      return jsonResponse(url.endsWith("/api/status")
        ? { running: true, services: {} }
        : { nodes: [] });
    }) as typeof fetch;
    const config = resolveNodeServicesObservation({
      HANIEL_DASHBOARD_URL: "http://127.0.0.1:9300",
      hanielDashboardToken: "dashboard-token",
      HANIEL_ORCH_URL: "http://127.0.0.1:9400",
      hanielOrchToken: "orch-token",
    });

    const result = await observeNodeServices(
      { nodeServicesObservation: { ...config, fetchImpl } },
      {},
    );

    expect(result.isError).toBeUndefined();
    expect(requests).toEqual([
      { url: "http://127.0.0.1:9300/api/status", authorization: "Bearer dashboard-token" },
      { url: "http://127.0.0.1:9400/api/orch/nodes", authorization: "Bearer orch-token" },
    ]);
  });
});

describe("verify-release-health defaults", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "release-health-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("defaults MCP_ENABLED to true and MCP_PATH to /mcp when omitted", async () => {
    expect(deriveInternalMcpHealthUrl({ HOST: "127.0.0.1", PORT: "4205" }).toString())
      .toBe("http://127.0.0.1:4206/mcp/internal");
    expect(deriveInternalMcpHealthUrl({
      HOST: "127.0.0.1",
      PORT: "4205",
      MCP_PATH: "/custom/",
    }).toString()).toBe("http://127.0.0.1:4206/custom/internal");

    const mcpRead = vi.fn(async () => ({ ping: "ok", tool: "reflect_brief", folder_id: null }));
    const report = await verifyReleaseHealth({
      scope: "standalone",
      folderId: null,
      env: { HOST: "127.0.0.1", PORT: "4205", AUTH_BEARER_TOKEN: "token" },
      cwd: directory,
      fetchImpl: (async () => jsonResponse({ status: "ok" })) as typeof fetch,
      mcpRead,
    });

    expect(report.status).toBe("ok");
    expect(mcpRead).toHaveBeenCalledWith(expect.objectContaining({
      url: new URL("http://127.0.0.1:4206/mcp/internal"),
      token: "token",
    }));
  });

  it("still rejects an explicit MCP_ENABLED=false", async () => {
    await expect(verifyReleaseHealth({
      scope: "standalone",
      folderId: null,
      env: {
        HOST: "127.0.0.1",
        PORT: "4205",
        AUTH_BEARER_TOKEN: "token",
        MCP_ENABLED: "false",
      },
      cwd: directory,
      mcpRead: async () => ({ ping: "ok" }),
    })).rejects.toThrow("MCP_ENABLED must be true");
  });
});
