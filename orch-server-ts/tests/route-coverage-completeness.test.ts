import { describe, expect, it } from "vitest";

import {
  EXPECTED_PUBLIC_ROUTE_KEYS,
  createApp,
  parseOrchServerConfig,
  routeCoverageOwners,
  validateRouteCoverage,
  type CreateAppOptions,
  type RouteCoverageOwner,
} from "../src/index.js";

const config = parseOrchServerConfig({
  environment: "test",
  databaseUrl: "postgres://soulstream_test@localhost/soulstream_test",
  authBearerToken: "test-token",
});

// Routes that authenticate themselves (OAuth, access links, hooks, host
// transports) are public to the HTTP guard. Kept apart from the owners so a
// true -> false flip in an owner cannot also move its own expectation.
const SELF_AUTHENTICATED_PUBLIC_ROUTE_KEYS = [
  "GET /.well-known/openid-configuration",
  "GET /api/oauth/userinfo",
  "GET /api/oauth/admins",
  "POST /api/audit/ingest",
  "POST /api/oauth/userinfo",
  "GET /.well-known/oauth-authorization-server",
  "GET /.well-known/oauth-protected-resource",
  "POST /api/oauth/register",
  "GET /api/oauth/authorize",
  "GET /api/oauth/authorize/{uid}",
  "GET /api/oauth/interaction/{uid}",
  "POST /api/oauth/interaction/{uid}",
  "POST /api/oauth/token",
  "POST /api/oauth/desktop/ticket",
  "GET /api/oauth/desktop/redeem",
  "POST /api/oauth/revoke",
  "GET /api/oauth/jwks",
  "POST /api/hooks/{grant_id}",
  "GET /api/hooks/{grant_id}/requests/{request_id}",
  "POST /x/{key}/hook",
  "GET /x/{key}",
  "POST /x/{key}/messages",
  "GET /x/{key}/messages/{requestId}",
  "GET /x/{key}/history",
  "POST /x/{key}/stop",
  "POST /api/auth/password-login",
  "POST /api/auth/ldap-login",
  "POST /api/node-pair/start",
  "POST /api/node-pair/poll",
  "WEBSOCKET /ws/node/control",
  "GET /api/bootstrap",
];
const EXPECTED_PUBLIC = [...EXPECTED_PUBLIC_ROUTE_KEYS, ...SELF_AUTHENTICATED_PUBLIC_ROUTE_KEYS];

const owners: RouteCoverageOwner[] = [
  { owner: "a", authRequirements: { "GET /api/health": false, "GET /api/items/{id}": true } },
  { owner: "b", authRequirements: { "POST /api/items": true, "WEBSOCKET /ws/node": false } },
];
const registered = ["GET /api/health", "HEAD /api/health", "GET /api/items/:id", "POST /api/items", "GET /ws/node"];
const publicKeys = ["GET /api/health", "WEBSOCKET /ws/node"];
const check = (overrides: { registered?: string[]; owners?: RouteCoverageOwner[]; publicKeys?: string[] } = {}) =>
  validateRouteCoverage({
    registeredRouteKeys: overrides.registered ?? registered,
    owners: overrides.owners ?? owners,
    expectedPublicRouteKeys: overrides.publicKeys ?? publicKeys,
  });

describe("route coverage gate on the real all-opt-in app", () => {
  it("registers exactly the routes the owner modules declare, with the expected public set", async () => {
    const result = validateRouteCoverage({
      registeredRouteKeys: await collectRegisteredRouteKeys(),
      owners: routeCoverageOwners,
      expectedPublicRouteKeys: EXPECTED_PUBLIC,
    });

    expect(result).toEqual({
      valid: true,
      missingRegisteredRouteKeys: [],
      undeclaredRegisteredRouteKeys: [],
      unexpectedPublicRouteKeys: [],
      missingPublicRouteKeys: [],
    });
  });
});

describe("route coverage validator", () => {
  it("accepts auto HEAD, WS upgrade as GET, and :param spelling of {param}", () => {
    expect(check().valid).toBe(true);
  });

  it("ignores parameter names merged by Fastify's printed tree", () => {
    expect(check({ registered: ["GET /api/health", "HEAD /api/health", "GET /api/items/:id|:other", "POST /api/items", "GET /ws/node"] }).valid).toBe(true);
  });

  it("reports a declared route that is not registered", () => {
    const result = check({ registered: registered.filter((key) => key !== "POST /api/items") });
    expect(result.valid).toBe(false);
    expect(result.missingRegisteredRouteKeys).toEqual(["POST /api/items"]);
  });

  it("reports a declared WebSocket route whose GET upgrade route is missing", () => {
    const result = check({ registered: registered.filter((key) => key !== "GET /ws/node") });
    expect(result.missingRegisteredRouteKeys).toEqual(["WEBSOCKET /ws/node"]);
  });

  it("reports a registered route without an auth declaration", () => {
    const result = check({ registered: [...registered, "DELETE /api/items/:id", "HEAD /api/undeclared"] });
    expect(result.valid).toBe(false);
    expect(result.undeclaredRegisteredRouteKeys).toEqual(["DELETE /api/items/{id}", "HEAD /api/undeclared"]);
  });

  it("rejects a route declared by two owners", () => {
    expect(() =>
      check({ owners: [...owners, { owner: "c", authRequirements: { "GET /api/items/:id": true } }] }),
    ).toThrow("duplicate route auth requirement: GET /api/items/{id}");
  });

  it("catches a public route flipping to authenticated and an authenticated route flipping to public", () => {
    const flippedToAuth = check({
      owners: [{ owner: "a", authRequirements: { "GET /api/health": true } }, owners[1]!],
    });
    expect(flippedToAuth.valid).toBe(false);
    expect(flippedToAuth.missingPublicRouteKeys).toEqual(["GET /api/health"]);

    const flippedToPublic = check({
      owners: [{ owner: "a", authRequirements: { "GET /api/health": false, "GET /api/items/{id}": false } }, owners[1]!],
    });
    expect(flippedToPublic.valid).toBe(false);
    expect(flippedToPublic.unexpectedPublicRouteKeys).toEqual(["GET /api/items/{id}"]);
  });
});

describe("printed route tree", () => {
  it("expands nested nodes and method groups into full keys", () => {
    const tree = [
      "└── /",
      "    ├── api/items (GET, HEAD)",
      "    │   └── /",
      "    │       ├── :id (DELETE)",
      "    │       │   └── /code (POST)",
      "    │       └── * (GET, HEAD)",
      "    └── ws/node (GET, HEAD)",
      "",
    ].join("\n");
    expect(parsePrintedRoutes(tree)).toEqual([
      "GET /api/items",
      "HEAD /api/items",
      "DELETE /api/items/:id",
      "POST /api/items/:id/code",
      "GET /api/items/*",
      "HEAD /api/items/*",
      "GET /ws/node",
      "HEAD /ws/node",
    ]);
  });
});

/** Every route key Fastify registers when every route module is opted in. */
async function collectRegisteredRouteKeys(): Promise<string[]> {
  const app = createAllOptInRouteApp();
  await app.ready();
  try {
    return parsePrintedRoutes(app.printRoutes());
  } finally {
    await app.close();
  }
}

/** Expands Fastify's printed radix tree into `METHOD /full/path` keys. */
function parsePrintedRoutes(tree: string): string[] {
  const keys: string[] = [];
  const segments: string[] = [];
  for (const line of tree.split("\n")) {
    const match = /^((?:[│ ]   )*)[├└]── (.*?)(?: \(([A-Z, ]+)\))?$/.exec(line);
    if (match === null) continue;
    const depth = match[1]!.length / 4;
    segments.length = depth;
    segments[depth] = match[2]!;
    for (const method of (match[3] ?? "").split(", ").filter(Boolean)) {
      keys.push(`${method} ${segments.join("")}`);
    }
  }
  return keys;
}

function createAllOptInRouteApp() {
  const inert = {} as Record<string, unknown>;
  return createApp({
    config,
    auditRoutes: { sql: {} as never, resolvePerson: async () => null },
    summaryInvocationRoutes: { resolvePerson: async () => null, invokeSummary: async () => ({ status: 403, error: "Unavailable" }) },
    oauthRoutes: { issuer: "https://dashboard.example.test", sql: { begin: async () => {} } as never, dashboardAuth: inert as never },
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
    adminUsersRoutes: { provider: { ...inert, atomConnection: inert as never }, invitations: inert as never },
    r2SettingsRoutes: inert,
    archiveStorageRoutes: inert,
    archiveRunRoutes: inert,
    mcpCentralRoutes: { service: inert as never, provider: inert as never },
    atomRoutes: inert,
    authRoutes: { ...inert, directory: inert, oidc: { ...inert, clients: inert, resolveUser: async () => null, emails: inert, setSlackId: async () => {} }, passwordSettings: inert },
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
    teamSearch: inert,
    contextBundleRoutes: inert,
    executeProxyRoutes: inert,
    ephemeralLlmRoutes: inert,
    folderRoutes: inert,
    mcpHostRoutes: { authBearerToken: "test-token", folders: { serviceProvider: async () => inert as never, authBearerToken: "test-token" } },
    persistentDefaultsRoutes: inert,
    modelCatalogRoutes: inert,
    antigravityBackendRoutes: inert,
    backendSetupRoutes: inert,
    sessionIsolationRoutes: inert,
    defaultExecutionNodeRoutes: inert,
    installationSettingsRoutes: inert,
    summarySettingsRoutes: inert,
    librarianRoutes: inert,
    coordinatorSettingsRoutes: inert,
    cardDispatchSettingsRoutes: inert,
    automationSettingsRoutes: inert,
    cardOrchestrationRoutes: inert,
    cardOrchestrationDecisionRoutes: inert,
    markdownDocumentRoutes: inert,
    nodeAgentProfileRoutes: {
      ...inert,
      modelPresetProvider: {
        listForNode: () => [],
        isRetiredPreset: () => false,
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
    maintenanceRoutes: {
      systemBearerToken: "system",
      auth: { configuredToken: "test-token", environment: "test", nodeCredentials: null },
      provider: {
        codexProtectedThreads: async () => ({
          openCardCount: 0,
          persistentSessionCount: 0,
          protectedThreadIds: [],
        }),
        cardPruneState: async () => ({ cards: [] }),
      },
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
    bootstrapRoutes: true,
    usageSummaryRoutes: inert,
    sessionStatisticsRoutes: inert,
    uiEventRoutes: inert,
  } as unknown as CreateAppOptions);
}
