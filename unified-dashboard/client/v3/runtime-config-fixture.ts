import { isRecord } from "../../../packages/wire-schema/src/json_record";
import { deletePath, getPath, hasPath, setPath } from "../components/runtime-config/runtimeConfigPaths";

type JsonRecord = Record<string, unknown>;

function clone<T>(value: T): T {
  return structuredClone(value);
}

function merge(base: JsonRecord, input: unknown): JsonRecord {
  if (!isRecord(input)) return clone(base);
  const result = clone(base);
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    result[key] = isRecord(result[key]) && isRecord(value) ? merge(result[key] as JsonRecord, value) : clone(value);
  }
  return result;
}

const CENTRAL_SECRETS: ReadonlyArray<readonly [string, string]> = [
  ["authBoundary.jwtSecret", "authBoundary.jwtSecretConfigured"],
  ["authBoundary.systemBearerToken", "authBoundary.systemBearerTokenConfigured"],
  ["authBoundary.dashboardAdminPassword", "authBoundary.dashboardAdminPasswordConfigured"],
  ["externalIngress.bearerToken", "externalIngress.bearerTokenConfigured"],
  ["integrations.typesafeApiKey", "integrations.typesafeApiKeyConfigured"],
  ["integrations.turnSummaryOpenaiKey", "integrations.turnSummaryOpenaiKeyConfigured"],
  ["integrations.llmOpenaiApiKey", "integrations.llmOpenaiApiKeyConfigured"],
  ["integrations.llmAnthropicApiKey", "integrations.llmAnthropicApiKeyConfigured"],
  ["integrations.codexApiKey", "integrations.codexApiKeyConfigured"],
  ["integrations.hanielOrchToken", "integrations.hanielOrchTokenConfigured"],
  ["workerDefaults.sessionIsolationTestDatabaseUrl", "workerDefaults.sessionIsolationTestDatabaseUrlConfigured"],
];

const NODE_SECRETS: ReadonlyArray<readonly [string, string]> = [
  ["hanielDashboardToken", "hanielDashboardTokenConfigured"],
  ["overrides.hanielOrchToken", "overrides.hanielOrchTokenConfigured"],
  ["overrides.workerDefaults.sessionIsolationTestDatabaseUrl", "overrides.workerDefaults.sessionIsolationTestDatabaseUrlConfigured"],
];

function applyMaskedInput(base: JsonRecord, input: unknown, secrets: ReadonlyArray<readonly [string, string]>): JsonRecord {
  const cleaned = isRecord(input) ? clone(input) : {};
  const flags: Array<[string, boolean]> = [];
  for (const [secretPath, flagPath] of secrets) {
    if (!hasPath(cleaned, secretPath)) continue;
    const value = getPath(cleaned, secretPath);
    flags.push([flagPath, typeof value === "string" && value.length > 0]);
    deletePath(cleaned, secretPath);
  }
  const result = merge(base, cleaned);
  for (const [flagPath, configured] of flags) setPath(result, flagPath, configured);
  return result;
}

function createCentralConfig(long: boolean): JsonRecord {
  return {
    atom: {
      enabled: true,
      serverUrl: long
        ? "https://atom-runtime-configuration-service-for-layout-verification-with-a-very-long-hostname.example.test:8443/api/v1/public/runtime-configuration/endpoint?source=soulstream"
        : "https://atom.example.test",
      publicUrl: long
        ? "https://soulstream-runtime-configuration-public-endpoint-for-layout-verification.example.test/shared/atom/public/runtime-configuration"
        : "https://atom.example.test",
      rootNodeId: "root-node",
      ruleRootIds: long
        ? ["root-node-with-a-long-identifier-for-layout-verification", "rules-root-node-with-another-long-identifier"]
        : ["root-node", "rules-root"],
    },
    authBoundary: {
      allowedEmail: "sample-user@example.test",
      corsAllowedOrigins: ["https://soulstream.example.test"],
      soulstreamPublicUrl: long
        ? "https://soulstream-runtime-configuration-public-endpoint-for-layout-verification.example.test/runtime/configuration"
        : "https://soulstream.example.test",
      legacyServiceAccess: "off",
      jwtSecretConfigured: true,
      systemBearerTokenConfigured: false,
      dashboardAdminPasswordConfigured: true,
      tailscaleAuthEnabled: false,
      tailscaleAllowedLogin: "",
    },
    externalIngress: {
      enabled: true,
      path: "/ingress/slack",
      source: "slack",
      displayName: "Slack ingress",
      bearerTokenConfigured: true,
      nodeName: "sample-node",
      mcpAllowedHosts: ["localhost", "127.0.0.1", "mcp.example.test"],
      eventsStateFile: "/var/lib/soulstream/events.jsonl",
    },
    claudeOauth: {
      clientId: "claude-oauth-client",
      callbackUrl: long
        ? "https://soulstream-runtime-configuration-public-endpoint-for-layout-verification.example.test/oauth/callback?source=soulstream&redirect=runtime-configuration&scope=profile"
        : "https://soulstream.example.test/oauth/callback",
    },
    integrations: {
      typesafeApiKeyConfigured: true,
      turnSummaryOpenaiKeyConfigured: false,
      llmOpenaiApiKeyConfigured: true,
      llmAnthropicApiKeyConfigured: false,
      codexApiKeyConfigured: false,
      hanielOrchUrl: long
        ? "https://haniel-orchestrator-with-a-very-long-hostname-for-layout-verification.example.test:9443/orchestrator/runtime/api"
        : "https://haniel.example.test",
      hanielOrchTokenConfigured: true,
    },
    usageSummary: {
      pollIntervalSeconds: 300,
      sharedAccounts: [
        ["claude", "sample-node", "sample-usage-node"],
        ["codex", "sample-node", "sample-usage-node"],
      ],
    },
    orchestrator: {
      dashboardDir: long
        ? "/srv/soulstream/runtime/very/long/directory/name/for/layout/verification/without/break/opportunities/dashboard-root"
        : "/srv/soulstream/dashboard",
      agentCharactersDir: null,
      portableNodeReleasesDir: "/srv/soulstream/releases",
      agyCliPath: null,
      codexCliPath: "/usr/local/bin/codex",
      defaultPasAgentId: "sample-pas",
      persistentSessionBootstrap: true,
      installLanguage: "ko",
      soulRunnerProcessEnabled: true,
      soulRunnerLeaseTimeoutMs: 1_800_000,
    },
    workerDefaults: {
      logLevel: "info",
      dashUserName: "sample-user",
      mcpEnabled: true,
      mcpPath: "/mcp",
      mcpRequireAuth: false,
      mcpAllowedHosts: ["localhost", "127.0.0.1"],
      claudeAccountPoolEnabled: true,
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
      sessionIsolationLocalMcp: long
        ? "local-mcp-server-configuration-value-with-a-very-long-name-for-wrapping-verification-without-break-points"
        : null,
      sessionIsolationTestDatabaseUrlConfigured: false,
    },
  };
}

function createDefaultNodeConfig(): JsonRecord {
  return {
    soulstreamBackends: null,
    modelCatalogGroups: [],
    worktreeMcpEnabled: false,
    worktreeCreateTimeoutMs: 120_000,
    unitFolderSweepEnabled: true,
    maxConcurrentSessions: null,
    soulRunnerProcessEnabled: false,
    sessionIsolationMode: "off",
    agentsConfigPath: null,
    agentCommonFilesDir: null,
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
    sessionIsolationPastaPath: null,
    sessionIsolationTestDatabase: null,
    hanielDashboardUrl: null,
    hanielDashboardTokenConfigured: false,
  };
}

function createNodeConfigs(long: boolean): Record<string, JsonRecord> {
  return {
    "sample-node": {
      soulstreamBackends: ["claude", "codex"],
      modelCatalogGroups: ["default"],
      worktreeMcpEnabled: true,
      worktreeCreateTimeoutMs: 120_000,
      unitFolderSweepEnabled: true,
      maxConcurrentSessions: null,
      soulRunnerProcessEnabled: false,
      sessionIsolationMode: "enforce",
      agentsConfigPath: long
        ? "/srv/soulstream/nodes/sample-node/agents/configuration/directory/with/a/very/long/path/without/break/opportunities"
        : "/srv/soulstream/agents",
      agentCommonFilesDir: null,
      agyCliPath: null,
      codexCliPath: "/usr/local/bin/codex",
      claudeAccountsDir: null,
      claudeAuthTokenPath: null,
      claudeSharedHomeDir: null,
      dashUserPortrait: "portrait-01",
      incomingFileDir: "/srv/soulstream/incoming",
      soulRunnerStateDir: null,
      soulRunnerArtifactDir: null,
      soulRunnerReleasesDir: null,
      worktreeProjectsRoot: "/srv/soulstream/projects",
      sessionIsolationPastaPath: null,
      sessionIsolationTestDatabase: null,
      hanielDashboardUrl: long
        ? "https://haniel-dashboard-with-a-very-long-hostname-for-layout-verification.example.test:9443/dashboard"
        : "https://haniel.example.test",
      hanielDashboardTokenConfigured: true,
      overrides: {
        atomEnabled: true,
        atomServerUrl: long
          ? "https://atom-runtime-configuration-service-for-layout-verification-with-a-very-long-hostname.example.test:8443/api/v1/public/runtime-configuration/override"
          : "https://atom.example.test",
        atomRuleRootIds: ["root-node"],
        hanielOrchUrl: "https://haniel.example.test",
        hanielOrchTokenConfigured: true,
        workerDefaults: {
          logLevel: "debug",
          mcpEnabled: true,
          codexAppServerRequestTimeoutMs: 5000,
          sessionIsolationTestDatabaseUrlConfigured: true,
        },
      },
    },
    "sample-usage-node": {
      ...createDefaultNodeConfig(),
      modelCatalogGroups: ["default"],
      dashUserPortrait: "",
      hanielDashboardUrl: null,
      hanielDashboardTokenConfigured: false,
    },
  };
}

const ERROR_BODIES = {
  conflict: { detail: { error: { code: "RUNTIME_CONFIG_CONFLICT", message: "Runtime configuration changed. Reload before saving." } } },
  invalid: { detail: { error: { code: "RUNTIME_CONFIG_INVALID", issues: [{ field: "externalIngress.nodeName", code: "required", relatedField: "externalIngress.enabled" }], message: "NODE_NAME is required when MCP_EXTERNAL_INGRESS_ENABLED=true" } } },
  unavailable: { detail: { error: { code: "RUNTIME_CONFIG_UNAVAILABLE", message: "Runtime configuration is unavailable" } } },
  notFound: { detail: { error: { code: "RUNTIME_CONFIG_NODE_NOT_FOUND", message: "Node runtime configuration was not found" } } },
};

export interface RuntimeConfigFixture {
  handle(path: string, method: string, body: unknown): Promise<Response> | null;
}

export function createRuntimeConfigFixture(search: string): RuntimeConfigFixture {
  const query = new URLSearchParams(search);
  const loadState = query.get("runtimeLoad") ?? "normal";
  const saveState = query.get("runtimeSave") ?? "success";
  const valuesState = query.get("runtimeValues") ?? "normal";
  const nodesState = query.get("runtimeNodes") ?? "normal";
  const long = valuesState === "long";

  let centralVersion = 4;
  let centralConfig = createCentralConfig(long);
  let nodesVersion = nodesState === "empty" ? 0 : 3;
  let nodes = nodesState === "empty" ? {} : createNodeConfigs(long);

  const pending = () => new Promise<Response>(() => {});
  const failureResponse = () => Response.json(ERROR_BODIES.unavailable, { status: 503 });
  const saveFailure = (): Response | null => {
    if (saveState === "conflict") return Response.json(ERROR_BODIES.conflict, { status: 409 });
    if (saveState === "failure") return Response.json(ERROR_BODIES.unavailable, { status: 503 });
    if (saveState === "invalid") return Response.json(ERROR_BODIES.invalid, { status: 422 });
    if (saveState === "badrequest") return Response.json(ERROR_BODIES.invalid, { status: 400 });
    return null;
  };

  function getCentral(): Promise<Response> | Response {
    if (loadState === "loading") return pending();
    if (loadState === "failure") return failureResponse();
    return Response.json({ version: centralVersion, exists: true, config: centralConfig });
  }

  function getNodes(): Promise<Response> | Response {
    if (loadState === "loading") return pending();
    if (loadState === "failure") return failureResponse();
    return Response.json({ version: nodesVersion, nodes });
  }

  function putCentral(body: unknown): Response {
    const forced = saveFailure();
    if (forced) return forced;
    const request = isRecord(body) ? body : {};
    const expectedVersion = request.expectedVersion;
    if (typeof expectedVersion !== "number" || expectedVersion !== centralVersion) {
      return Response.json(ERROR_BODIES.conflict, { status: 409 });
    }
    centralConfig = applyMaskedInput(centralConfig, request.config, CENTRAL_SECRETS);
    centralVersion += 1;
    return Response.json({ version: centralVersion, exists: true, config: centralConfig });
  }

  function putNode(nodeId: string, body: unknown): Response {
    const forced = saveFailure();
    if (forced) return forced;
    const request = isRecord(body) ? body : {};
    const expectedVersion = request.expectedVersion;
    if (typeof expectedVersion !== "number" || expectedVersion !== nodesVersion) {
      return Response.json(ERROR_BODIES.conflict, { status: 409 });
    }
    const base = nodes[nodeId] ?? createDefaultNodeConfig();
    const next = applyMaskedInput(base, request.config, NODE_SECRETS);
    if (Array.isArray(request.unsetOverrides)) {
      for (const name of request.unsetOverrides) {
        const path = `overrides.${name}`;
        deletePath(next, NODE_SECRETS.find(([key]) => key === path)?.[1] ?? path);
      }
    }
    nodes = { ...nodes, [nodeId]: next };
    nodesVersion += 1;
    return Response.json({ version: nodesVersion, nodeId, config: next });
  }

  function deleteNode(nodeId: string, body: unknown): Response {
    const forced = saveFailure();
    if (forced) return forced;
    const request = isRecord(body) ? body : {};
    const expectedVersion = request.expectedVersion;
    if (typeof expectedVersion !== "number" || expectedVersion !== nodesVersion) {
      return Response.json(ERROR_BODIES.conflict, { status: 409 });
    }
    if (!(nodeId in nodes)) return Response.json(ERROR_BODIES.notFound, { status: 404 });
    const { [nodeId]: _removed, ...remaining } = nodes;
    nodes = remaining;
    nodesVersion += 1;
    return Response.json({ version: nodesVersion });
  }

  return {
    handle(path, method, body) {
      if (path === "/api/admin/settings/runtime-config") {
        if (method === "GET") return Promise.resolve(getCentral());
        if (method === "PUT") return Promise.resolve(putCentral(body));
        return null;
      }
      const match = /^\/api\/admin\/settings\/node-runtime-configs(?:\/([^/]+))?$/.exec(path);
      if (!match) return null;
      if (!match[1]) {
        if (method === "GET") return Promise.resolve(getNodes());
        return null;
      }
      const nodeId = decodeURIComponent(match[1]);
      if (method === "PUT") return Promise.resolve(putNode(nodeId, body));
      if (method === "DELETE") return Promise.resolve(deleteNode(nodeId, body));
      return null;
    },
  };
}
