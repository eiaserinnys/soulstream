import { describe, expect, it } from "vitest";

import {
  buildRuntimeRouteRegistry,
  createApp,
  loadContractFixtures,
  parseOrchServerConfig,
  pythonRoutePathToFastifyPath,
  routeCoverageOwners,
  tsOnlyRouteKeys,
  validateRouteCoverageCompleteness,
  type CreateAppOptions,
  type RouteRegistry,
  type RouteRegistryEntry,
} from "../src/index.js";

const config = parseOrchServerConfig({
  environment: "test",
  databaseUrl: "postgres://soulstream_test@localhost/soulstream_test",
  authBearerToken: "test-token",
});

describe("route coverage completeness gate", () => {
  const fixtures = loadContractFixtures();
  const registry = buildRuntimeRouteRegistry(fixtures.routeInventory);
  const browserRouteKeys = [
    "GET /api/pages",
    "GET /api/pages/search",
    "GET /api/pages/{pageId}",
    "GET /api/pages/{pageId}/backlinks",
    "GET /api/pages/{pageId}/session-defaults",
    "POST /api/pages/block-transfers",
    "POST /api/pages/{pageId}/operations",
    "PATCH /api/pages/{pageId}/starred",
    "GET /api/planner/today",
    "GET /api/planner/starred-folders",
    "PATCH /api/planner/starred-folders/order",
    "GET /api/planner/folders/{folder_id}",
    "GET /api/planner/folders/{folder_id}/subfolders",
    "GET /api/planner/folders/{folder_id}/sessions",
  ];
  const reviewRouteKey = "POST /api/sessions/{session_id}/review/acknowledge";
  const folderCreateRouteKey = "POST /api/folders";

  it("covers every Python fixture route with opt-in TS registration and auth metadata", async () => {
    const registeredRouteKeys = await collectRegisteredRouteKeys(registry);
    const result = validateRouteCoverageCompleteness({
      registry,
      registeredRouteKeys,
      owners: routeCoverageOwners,
      additionalExpectedRouteKeys: tsOnlyRouteKeys,
    });

    expect(result).toMatchObject({
      valid: true,
      missingRegisteredRouteKeys: [],
      missingRouteOwnerKeys: [],
      missingAuthRequirementKeys: [],
      authRequiredMismatches: [],
      duplicateRouteOwners: [],
      duplicateAuthRequirementOwners: [],
      unknownRouteOwnerKeys: [],
      unknownAuthRequirementKeys: [],
    });
    expect(registeredRouteKeys).toHaveLength(registry.entries.length + tsOnlyRouteKeys.length);
    expect(registeredRouteKeys).toContain("POST /api/attachments/agent-register");
    expect(registeredRouteKeys).toContain("POST /api/schedules/host/{operation}");
    expect(registeredRouteKeys).toContain("POST /api/attachments/agent-output/validate");
    expect(registeredRouteKeys).toContain(
      "GET /api/attachments/worker/{attachment_id}/metadata",
    );
    expect(registeredRouteKeys).toContain(
      "GET /api/attachments/worker/{attachment_id}/content",
    );
    expect(registry.entries.map((entry) => entry.key)).toEqual(
      expect.arrayContaining([...browserRouteKeys, reviewRouteKey, folderCreateRouteKey]),
    );
    expect(registeredRouteKeys).toEqual(
      expect.arrayContaining([...browserRouteKeys, reviewRouteKey, folderCreateRouteKey]),
    );
  });

  it("reports missing registrations, auth mismatches, duplicate owners, and unknown entries", () => {
    const registeredRouteKeys = registry.entries
      .map((entry) => entry.key)
      .filter((key) => key !== "GET /api/health");
    const result = validateRouteCoverageCompleteness({
      registry,
      registeredRouteKeys,
      additionalExpectedRouteKeys: tsOnlyRouteKeys,
      owners: [
        ...routeCoverageOwners,
        {
          owner: "duplicate-health",
          authRequirements: {
            "GET /api/health": true,
            "GET /api/not-real": false,
          },
        },
      ],
    });

    expect(result.valid).toBe(false);
    expect(result.missingRegisteredRouteKeys).toContain("GET /api/health");
    expect(result.duplicateRouteOwners).toContainEqual({
      key: "GET /api/health",
      owners: ["duplicate-health", "public.status"],
    });
    expect(result.duplicateAuthRequirementOwners).toContainEqual({
      key: "GET /api/health",
      owners: ["duplicate-health", "public.status"],
    });
    expect(result.authRequiredMismatches).toContainEqual({
      key: "GET /api/health",
      owner: "duplicate-health",
      expected: false,
      actual: true,
    });
    expect(result.unknownRouteOwnerKeys).toContainEqual({
      key: "GET /api/not-real",
      owners: ["duplicate-health"],
    });
    expect(result.unknownAuthRequirementKeys).toContainEqual({
      key: "GET /api/not-real",
      owners: ["duplicate-health"],
    });
  });
});

async function collectRegisteredRouteKeys(registry: RouteRegistry): Promise<string[]> {
  const app = createAllOptInRouteApp();
  await app.ready();
  try {
    const fixtureRouteKeys = registry.entries
      .filter((entry) =>
        app.hasRoute({
          method: fastifyRegistrationMethod(entry),
          url: pythonRoutePathToFastifyPath(entry.path),
        }),
      )
      .map((entry) => entry.key);
    const registeredTsOnlyRouteKeys = tsOnlyRouteKeys.filter((key) => {
      const separatorIndex = key.indexOf(" ");
      if (separatorIndex <= 0) throw new Error(`invalid TS-only route key: ${key}`);
      const method = key.slice(0, separatorIndex);
      const path = key.slice(separatorIndex + 1);
      return app.hasRoute({
        method: method === "WEBSOCKET" ? "GET" : method,
        url: pythonRoutePathToFastifyPath(path),
      });
    });
    return [...fixtureRouteKeys, ...registeredTsOnlyRouteKeys];
  } finally {
    await app.close();
  }
}

function createAllOptInRouteApp() {
  const inert = {} as Record<string, unknown>;
  return createApp({
    config,
    oauthRoutes: { issuer: "https://dashboard.example.test", sql: inert as never },
    agentProfileRoutes: inert,
    agentPortraitRoutes: inert,
    agentCharacterRoutes: { directory: null },
    ownedAgentRoutes: inert,
    accessLinkRoutes: inert,
    outboundWebhookRoutes: inert,
    inboundHookRoutes: inert,
    inboundWebhookRoutes: inert,
    externalAccessPublicRoutes: inert,
    persistentSessionRoutes: { service: inert, reports: inert, requireSessionAccess: async () => undefined },
    conversationRoutes: { service: inert, resolveAccount: async () => "test-account" },
    persistentContextRoutes: { service: inert, authBearerToken: "test-token" },
    scheduleHostRoutes: { repositoryProvider: async () => inert as never, authBearerToken: "test-token", nodeCredentials: null },
    adminUsersRoutes: inert,
    r2SettingsRoutes: inert,
    mcpCentralRoutes: { service: inert as never, provider: inert as never },
    atomRoutes: inert,
    authRoutes: inert,
    attachmentRoutes: { assetRead: inert, multipart: inert },
    agentAttachmentRoutes: { authBearerToken: "test-token", environment: "test", register: inert },
    workerAttachmentRoutes: {
      authBearerToken: "test-token",
      environment: "test",
      service: { metadata: inert, content: inert },
    },
    boardAssetRoutes: inert,
    boardItemRoutes: inert,
    flatFolderContentRoutes: inert,
    cogitoRoutes: inert,
    contextBundleRoutes: inert,
    executeProxyRoutes: inert,
    ephemeralLlmRoutes: inert,
    folderRoutes: inert,
    mcpHostRoutes: { authBearerToken: "test-token", folders: { serviceProvider: async () => inert as never, authBearerToken: "test-token" } },
    persistentDefaultsRoutes: inert,
    modelCatalogRoutes: inert,
    antigravityBackendRoutes: inert,
    sessionIsolationRoutes: inert,
    defaultExecutionNodeRoutes: inert,
    installationSettingsRoutes: inert,
    summarySettingsRoutes: inert,
    cardDispatchSettingsRoutes: inert,
    cardOrchestrationRoutes: inert,
    cardOrchestrationDecisionRoutes: inert,
    markdownDocumentRoutes: inert,
    nodeAgentProfileRoutes: {
      ...inert,
      modelPresetProvider: {
        listForNode: () => [],
      },
    },
    agentContextOverviewRoutes: inert,
    skillGuidesRoutes: { ...inert, skills: inert, store: inert, recurringJobs: inert, resolveActor: async () => undefined } as never,
    nodeClaudeAuthRoutes: inert,
    nodeGitSetupRoutes: inert,
    nodeSnapshotRoutes: inert,
    nodePairRoutes: { service: inert },
    nodeReleaseRoutes: {
      authBearerToken: "test-token",
      environment: "test",
      nodeCredentials: null,
      releasesDir: null,
      currentSourceCommit: () => "dev",
    },
    nodeWsRoute: { registry: inert },
    pageYjsRoutes: {
      authBearerToken: "test-token",
      resolveBrowserUser: async () => ({ email: "user@example.com" }),
      browserReads: {
        searchBrowserPages: async () => ({ items: [] }),
        getBrowserBacklinks: async () => ({ items: [], nextCursor: null }),
      },
      plannerReads: {
        getToday: async () => null,
        getFolder: async () => null,
      },
      starredFolderOrder: { moveStarredFolder: async () => ({ pageVersion: 1, changed: false }) },
      onPageUpdated: () => undefined,
      createService: () => ({
        createPage: async () => inert,
        mutatePage: async () => inert,
        close: async () => undefined,
      } as never),
    },
    publicStatusRoutes: inert,
    pushRoutes: inert,
    recurringJobRoutes: {
      service: inert,
      resolveActor: async () => null,
    },
    sessionActionCommandRoutes: inert,
    sessionBackgroundScheduleRoutes: inert,
    sessionResumeAfterLimitRoutes: inert,
    sessionCatalogRoutes: inert,
    sessionCommandRoutes: inert,
    sessionHistoryRoutes: { provider: { readConversation: async () => null } },
    sessionWorkspaceRoutes: inert,
    deliveryRoutes: inert as never,
    sessionSnapshotRoutes: inert,
    sseReplayRoutes: inert,
    systemConfigRoutes: inert,
    userBackgroundRoutes: inert,
    userPreferencesRoutes: inert,
    usageSummaryRoutes: inert,
    sessionStatisticsRoutes: inert,
    uiEventRoutes: inert,
  } as unknown as CreateAppOptions);
}

function fastifyRegistrationMethod(entry: RouteRegistryEntry): string {
  return entry.method === "WEBSOCKET" ? "GET" : entry.method;
}
