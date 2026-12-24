import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseEnv } from "../../src/config.js";
import { resolveNodeServicesObservation } from "../../src/mcp/node_services_observation_config.js";
import { observeNodeServices } from "../../src/mcp/tools/node_services_observation.js";
import {
  applyCentralWorkerRuntimeConfig,
  validateEffectiveWorkerEnv,
} from "../../src/runtime/worker_runtime_config_merge.js";
import {
  extractWorkerSeedPayloadFromEnv,
  WorkerRuntimeConfigSource,
} from "../../src/runtime/worker_runtime_config_source.js";
import type { ResolvedWorkerRuntimeConfig } from "../../src/runtime/worker_runtime_config_types.js";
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

describe("WorkerRuntimeConfigSource", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "worker-runtime-config-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("seeds once, fetches runtime config, writes a 0600 cache, and falls back to it offline", async () => {
    const cachePath = join(directory, "worker-runtime-config.json");
    const calls: Array<{ method: string; url: string }> = [];
    let online = true;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push({ method, url });
      if (!online) throw new Error("orchestrator offline");
      if (method === "POST" && url.endsWith("/api/worker-config/seed")) {
        return jsonResponse({ nodeId: "node-a", seeded: true });
      }
      if (method === "GET" && url.endsWith("/api/worker-config/runtime?node_id=node-a")) {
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
      seedPayload: { nodeId: "node-a" },
    };

    const source = new WorkerRuntimeConfigSource(options);
    await source.start();

    expect(calls).toEqual([
      { method: "POST", url: "http://127.0.0.1:4900/api/worker-config/seed" },
      { method: "GET", url: "http://127.0.0.1:4900/api/worker-config/runtime?node_id=node-a" },
    ]);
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

  it("keeps the raw env keys when no central config is available", () => {
    const bootstrapEnv = parseEnv(bootstrapRaw, { deferNonBootstrapValidation: true });
    const effective = applyCentralWorkerRuntimeConfig(bootstrapEnv, null, {
      OPENCODE_GO_API_KEY: "env-opencode-key",
      AGENT_COMMON_FILES_DIR: "/env/agent-common-files",
    });
    expect(effective.opencodeGoApiKey).toBe("env-opencode-key");
    expect(effective.agentCommonFilesDir).toBe("/env/agent-common-files");
  });

  it("still rejects production cross-rule violations after the merge", () => {
    const bootstrapEnv = parseEnv(bootstrapRaw, { deferNonBootstrapValidation: true });
    const effective = applyCentralWorkerRuntimeConfig(bootstrapEnv, centralConfig(), bootstrapRaw);
    expect(() => validateEffectiveWorkerEnv({ ...effective, MCP_REQUIRE_AUTH: false }))
      .toThrow(/MCP_REQUIRE_AUTH/);
  });

  it("keeps env Haniel sources when the central pair is incomplete", () => {
    const envRaw = {
      ...bootstrapRaw,
      HANIEL_DASHBOARD_URL: "http://127.0.0.1:9300",
      HANIEL_DASHBOARD_TOKEN_FILE: "/srv/haniel/dashboard-token",
      HANIEL_ORCH_URL: "http://127.0.0.1:9400",
      HANIEL_ORCH_VAULT_ENV_FILE: "/srv/haniel/orch-vault.env",
      HANIEL_ORCH_VAULT_SECRET_PATH: "secret/data/orch",
      HANIEL_ORCH_VAULT_SECRET_KEY: "token",
    };
    const bootstrapEnv = parseEnv(envRaw, { deferNonBootstrapValidation: true });
    const central = centralConfig();
    central.integrations.hanielOrchUrl = "http://127.0.0.1:9400";
    central.integrations.hanielOrchToken = "";
    central.node.hanielDashboardUrl = "http://127.0.0.1:9300";
    central.node.hanielDashboardToken = "";

    const effective = applyCentralWorkerRuntimeConfig(bootstrapEnv, central, envRaw);
    expect(() => validateEffectiveWorkerEnv(effective)).not.toThrow();
    expect(effective.HANIEL_ORCH_URL).toBe("http://127.0.0.1:9400");
    expect(effective.HANIEL_ORCH_VAULT_ENV_FILE).toBe("/srv/haniel/orch-vault.env");
    expect(effective.HANIEL_ORCH_VAULT_SECRET_PATH).toBe("secret/data/orch");
    expect(effective.HANIEL_ORCH_VAULT_SECRET_KEY).toBe("token");
    expect(effective.HANIEL_ORCH_TOKEN_FILE).toBeUndefined();
    expect(effective.HANIEL_DASHBOARD_URL).toBe("http://127.0.0.1:9300");
    expect(effective.HANIEL_DASHBOARD_TOKEN_FILE).toBe("/srv/haniel/dashboard-token");
    expect(effective.hanielOrchToken).toBeUndefined();
    expect(effective.hanielDashboardToken).toBeUndefined();

    const bareBootstrap = parseEnv(bootstrapRaw, { deferNonBootstrapValidation: true });
    const unconfigured = applyCentralWorkerRuntimeConfig(bareBootstrap, central, bootstrapRaw);
    expect(unconfigured.HANIEL_ORCH_URL).toBeUndefined();
    expect(unconfigured.HANIEL_ORCH_TOKEN_FILE).toBeUndefined();
    expect(unconfigured.HANIEL_ORCH_VAULT_ENV_FILE).toBeUndefined();
    expect(unconfigured.HANIEL_DASHBOARD_URL).toBeUndefined();
    expect(unconfigured.HANIEL_DASHBOARD_TOKEN_FILE).toBeUndefined();
    expect(() => validateEffectiveWorkerEnv(unconfigured)).not.toThrow();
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
    const readFileImpl = vi.fn(async () => {
      throw new Error("readFile must not be called for direct tokens");
    });
    const config = resolveNodeServicesObservation({
      HANIEL_DASHBOARD_URL: "http://127.0.0.1:9300",
      hanielDashboardToken: "dashboard-token",
      HANIEL_ORCH_URL: "http://127.0.0.1:9400",
      hanielOrchToken: "orch-token",
    });

    const result = await observeNodeServices(
      { nodeServicesObservation: { ...config, fetchImpl, readFileImpl } },
      {},
    );

    expect(result.isError).toBeUndefined();
    expect(readFileImpl).not.toHaveBeenCalled();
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
