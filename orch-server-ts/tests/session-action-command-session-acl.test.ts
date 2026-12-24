import { describe, expect, it, vi } from "vitest";
import type { FastifyRequest } from "fastify";

import { SERVICE_CALLER, isServiceCaller, type ServiceCaller } from "../src/auth/service_caller.js";
import {
  buildProductionRouteOptions,
  createApp,
  createSessionResourceAccessProvider,
  executeSessionIntervention,
  parseOrchServerConfig,
  type LiveOrchestratorProviderBundle,
  type SessionResourceAccessProvider,
} from "../src/index.js";
import type { NodeCredentialResolver } from "../src/node_credentials/types.js";
import { createSessionCommandAudit } from "../src/audit/session_command_audit.js";

const config = parseOrchServerConfig({
  environment: "test",
  databaseUrl: "postgres://soulstream_test@localhost/soulstream_test",
  authBearerToken: "test-token",
});

const RESTRICTED_COOKIE = "soul_dashboard_auth=restricted-account";
const SERVICE_AUTHORIZATION = "Bearer test-token";

function createAclFixture() {
  const policy = {
    resolveAccess: async (request: FastifyRequest | ServiceCaller) =>
      !isServiceCaller(request)
        && request.headers.cookie?.includes("restricted-account") === true
        ? { restricted: true, allowedFolderIds: ["folder-allowed"] }
        : { restricted: false, allowedFolderIds: [] },
  };
  const repository = {
    getSessionAccessRecord: async (sessionId: string) => ({
      sessionId,
      folderId: sessionId === "sess-allowed" ? "folder-allowed" : "folder-other",
    }),
    listFoldersForAccess: async () => [
      { id: "folder-allowed", parentFolderId: null },
      { id: "folder-other", parentFolderId: null },
    ],
  };
  const accessProvider = createSessionResourceAccessProvider({
    accessProvider: policy,
    repository,
  });
  const routed = { node: { nodeId: "node-1" }, command: { requestId: "req-1" } };
  const routeExistingSessionPendingCommand = vi.fn(async () => routed);
  const respond = vi.fn(async () => routed);
  const sendPendingCommand = vi.fn(async () => ({
    type: "intervene_ack",
    status: "ok",
  }));
  const router = { routeExistingSessionPendingCommand, respond } as never;
  const bridge = { sendPendingCommand } as never;
  return {
    accessProvider,
    router,
    bridge,
    routeExistingSessionPendingCommand,
    respond,
    sendPendingCommand,
  };
}

function createAclApp() {
  const fixture = createAclFixture();
  const app = createApp({
    config,
    sessionActionCommandRoutes: {
      router: fixture.router,
      bridge: fixture.bridge,
      accessProvider: fixture.accessProvider,
    },
    sessionBackgroundScheduleRoutes: {
      router: fixture.router,
      bridge: fixture.bridge,
      accessProvider: fixture.accessProvider,
    },
    sessionCommandRoutes: {
      router: fixture.router,
      bridge: fixture.bridge,
      nodeCredentials: null,
      accessProvider: fixture.accessProvider,
    },
  });
  return { app, ...fixture };
}

const DENIED_ACTION_REQUESTS = [
  ["POST", "/api/sessions/sess-denied/intervene"],
  ["POST", "/api/sessions/sess-denied/message"],
  ["POST", "/api/sessions/sess-denied/interrupt"],
  ["POST", "/api/sessions/sess-denied/review/acknowledge"],
  ["POST", "/api/sessions/sess-denied/tool-approvals/approval-1/approve"],
  ["POST", "/api/sessions/sess-denied/tool-approvals/approval-1/reject"],
  ["POST", "/api/sessions/sess-denied/realtime/call"],
  ["POST", "/api/sessions/sess-denied/realtime/events"],
  ["POST", "/api/sessions/sess-denied/realtime/tool-approvals/approval-1/resolve"],
  ["GET", "/api/sessions/sess-denied/background-tasks"],
  ["GET", "/api/sessions/sess-denied/background-tasks/bg-1/output"],
  ["POST", "/api/sessions/sess-denied/background-tasks/bg-1/stop"],
  ["POST", "/api/sessions/sess-denied/background-tasks/background"],
  ["GET", "/api/sessions/sess-denied/schedules"],
  ["DELETE", "/api/sessions/sess-denied/schedules/sched-1"],
  ["POST", "/api/sessions/sess-denied/respond"],
] as const;

type RouterFixture = ReturnType<typeof createAclFixture>;

const RUNTIME_STUB = {
  routeOptions: { pageYjsRoutes: {} },
  sessionBroadcaster: {},
  registry: {},
  sessionBridge: {},
} as never;

function createProductionProviders(
  accessProvider: SessionResourceAccessProvider,
  fixture: Pick<RouterFixture, "router" | "bridge">,
): LiveOrchestratorProviderBundle {
  return {
    runtime: {
      sessionActionCommandRoutes: { router: fixture.router, bridge: fixture.bridge },
      sessionBackgroundScheduleRoutes: { router: fixture.router, bridge: fixture.bridge },
      sessionCommandRoutes: { router: fixture.router, bridge: fixture.bridge, nodeCredentials: null },
      flatFolderContentRoutes: { host: {} },
      routeOptions: {},
      sessionBridge: {},
      registry: {},
    },
    sessionCatalogRoutes: { accessProvider, provider: {} },
    authRoutes: { resolveTokenAccess: async () => ({ ok: true as const }) },
    authenticatedUserResolvers: { resolveOAuthAccess: async () => null },
    usageSummaryRoutes: { service: {}, viewer: async () => null },
    modelPresetAvailability: {},
    modelCatalog: {},
    nodeAgentProfileRoutes: { provider: {} },
    adminUsersRoutes: { provider: { currentEmail: () => null, isAdminEmail: () => false } },
    folderRoutes: { accessProvider: {}, provider: {} },
    configProviders: { publicStatusRoutes: { configProvider: {} } },
  } as unknown as LiveOrchestratorProviderBundle;
}

// Exercise production worker authentication with a member who cannot see the target.
function createEmailAclApp(cardServiceProvider?: () => Promise<unknown>, legacyServiceAccess: "on" | "off" = "off") {
  const appConfig = { ...config, legacyServiceAccess, systemBearerToken: "system" };
  const policy = {
    resolveAccess: async (request: FastifyRequest | ServiceCaller, context?: { accessEmail?: string | null }) => {
      if (isServiceCaller(request)) return { restricted: true, allowedFolderIds: context?.accessEmail === "member@example.com" ? ["folder-allowed"] : [] };
      const email = callerInfoEmail(request);
      if (email === "allowed@example.com") {
        return { restricted: true, allowedFolderIds: ["folder-allowed"] };
      }
      if (email !== null) return { restricted: true, allowedFolderIds: [] };
      return { restricted: false, allowedFolderIds: [] };
    },
  };
  const repository = {
    getSessionAccessRecord: async (sessionId: string) => ({
      sessionId,
      folderId: "folder-other",
    }),
    listFoldersForAccess: async () => [
      { id: "folder-allowed", parentFolderId: null },
      { id: "folder-other", parentFolderId: null },
    ],
  };
  const accessProvider = createSessionResourceAccessProvider({
    accessProvider: policy,
    repository,
  });
  const routed = { node: { nodeId: "node-1" }, command: { requestId: "req-1" } };
  const routeExistingSessionPendingCommand = vi.fn(async () => routed);
  const respond = vi.fn(async () => routed);
  const sendPendingCommand = vi.fn(async () => ({
    type: "intervene_ack",
    status: "ok",
  }));
  const register = vi.fn(async () => ({ conflict: false }));
  const nodeCredentials: NodeCredentialResolver = {
    resolve: (token) => (token === "node-token"
      ? { credential_id: "credential-1", node_id: "node-1", company_pc: false }
      : null),
    onRevoked: () => () => {},
  };
  const providers = createProductionProviders(accessProvider, {
    router: { routeExistingSessionPendingCommand, respond } as never,
    bridge: { sendPendingCommand } as never,
  });
  const executeNew = vi.fn(async () => ({ body: "created" }));
  const executeResume = vi.fn(async () => ({ body: "resumed" }));
  const options = buildProductionRouteOptions({
    config: appConfig,
    runtime: RUNTIME_STUB,
    providers: {
      ...providers,
      executeProxyRoutes: { provider: { executeNew, executeResume } },
      authenticatedUserResolvers: {
        ...providers.authenticatedUserResolvers,
        resolveUserOrOAuthEmail: async request =>
          isServiceCaller(request) || request.headers.cookie !== RESTRICTED_COOKIE
            ? null : { email: "allowed@example.com" },
      },
      adminUsersRoutes: { ...providers.adminUsersRoutes, provider: {
        ...providers.adminUsersRoutes.provider,
        isAdminEmail: async email => email === "admin@example.com",
      } },
      agentProfileRoutes: { repository: { get: async (id: string) => ({
        allow_host_and_knowledge: id === "allow-listed",
      }) } } as never,
    },
    resolveMcpSessionOwner: async id => id === "member" || id === "admin"
      ? { ownerEmail: `${id}@example.com`, callerInfo: {} } : null,
    persistenceRepositoryProvider: async () => ({
      sessionReads: { getSession: async (id: string) => ({ session_id: id, node_id: "node-1", folder_id: "folder-other", created_by_user_id: "owner", agent_id: id === "member" ? "allow-listed" : "default" }) },
      persistentReports: { acceptReply: async () => ({ action: "none" }) },
      deliveries: { register },
    }) as never,
    usageSummary: {} as never,
    nodeCredentials,
    cardServiceProvider: cardServiceProvider as never,
    defaultExecutionNodeId: () => "node-a",
  });
  const app = createApp({
    config: appConfig,
    productionAuth: options.productionAuth,
    sessionActionCommandRoutes: options.sessionActionCommandRoutes,
    sessionBackgroundScheduleRoutes: options.sessionBackgroundScheduleRoutes,
    sessionCommandRoutes: options.sessionCommandRoutes,
    executeProxyRoutes: options.executeProxyRoutes,
  });
  return { app, routeExistingSessionPendingCommand, respond, options, register, executeNew, executeResume };
}

function callerInfoEmail(request: FastifyRequest): string | null {
  const body = request.body as {
    caller_info?: { email?: unknown };
    callerInfo?: { email?: unknown };
  } | undefined;
  const email = body?.caller_info?.email ?? body?.callerInfo?.email;
  return typeof email === "string" ? email : null;
}

describe("session folder ACL on session action, background, and respond routes", () => {
  it("classifies admin, non-admin and ownerless turns from the stored session", async () => {
    const { app, options } = createEmailAclApp();
    try {
      const decide = options.agentProfileRoutes!.turnAccess!;
      await expect(decide("admin", "node-1")).resolves.toEqual({ nonAdminOwner: false, profileAllowListed: false, adminOwnerEmail: "admin@example.com" });
      await expect(decide("member", "node-1")).resolves.toEqual({ nonAdminOwner: true, profileAllowListed: true, requiredTier: "restricted" });
      await expect(decide("ownerless", "node-1")).resolves.toEqual({ nonAdminOwner: true, profileAllowListed: false, requiredTier: "restricted" });
      await expect(decide("admin", "other-node")).rejects.toThrow("Session unavailable for turn access");
    } finally {
      await app.close();
    }
  });

  it("attributes execute creation to the login and checks access before resume", async () => {
    const { app, options, executeNew, executeResume } = createEmailAclApp();
    try {
      const request = {
        headers: { cookie: RESTRICTED_COOKIE },
        method: "POST",
        routeOptions: { url: "/api/execute" },
        body: { caller_info: { email: "allowed@example.com" } },
      } as FastifyRequest;
      const provider = options.executeProxyRoutes!.provider;
      await provider.executeNew({
        prompt: "start", profile: "default", folderId: "folder-allowed",
        caller_info: { email: "spoofed@example.com", external_agent_id: "spoofed" },
      }, request);
      expect(executeNew).toHaveBeenCalledWith(expect.objectContaining({
        caller_info: { source: "execute-proxy", email: "allowed@example.com" },
      }), request);
      await expect(provider.executeResume({ agent_session_id: "other", prompt: "continue" }, request))
        .rejects.toMatchObject({ statusCode: 403 });
      expect(executeResume).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("preserves execute ownership metadata only for a verified service bearer", async () => {
    const { app, options, executeNew } = createEmailAclApp();
    try {
      const provider = options.executeProxyRoutes!.provider;
      const payload = {
        prompt: "start",
        profile: "default",
        caller_info: { source: "slack", email: "member@example.com", external_agent_id: "bot" },
      };
      const service = { headers: { authorization: SERVICE_AUTHORIZATION } } as FastifyRequest;
      const unverified = { headers: { authorization: "Bearer incorrect" } } as FastifyRequest;
      await provider.executeNew(payload, service);
      expect(executeNew).toHaveBeenNthCalledWith(1, payload, service);
      await provider.executeNew(payload, unverified);
      expect(executeNew).toHaveBeenNthCalledWith(2, {
        ...payload, caller_info: { source: "slack" },
      }, unverified);
    } finally {
      await app.close();
    }
  });

  it("resumes another blocked assigned card after recording a direct message", async () => {
    const current = { id: "current", version: 2, archived: false, status: "running", assignee_kind: "session", assignee_session_id: "owner" };
    const blocked = { id: "blocked", version: 7, archived: false, status: "blocked", blocked_kind: "question", assignee_kind: "session", assignee_session_id: "owner" };
    const cards = {
      getDirectInputCardId: vi.fn(async () => "current"),
      getAssignedCardContext: vi.fn(async () => ({ cards: [{ id: "current", status: "running" }, { id: "blocked", status: "blocked" }] })),
      getCard: vi.fn(async (id: string) => ({ card: id === "current" ? current : blocked })),
      addComment: vi.fn(async () => ({})),
      resumeBlockedCardOnHumanInput: vi.fn(async () => ({})),
    };
    const { app, options } = createEmailAclApp(async () => cards);
    await options.sessionActionCommandRoutes!.onHumanSessionInput!("owner", "계속", { source: "browser", user_id: "a@b" });
    expect(cards.addComment).toHaveBeenCalledOnce();
    expect(cards.resumeBlockedCardOnHumanInput).toHaveBeenCalledWith({ cardId: "blocked", expectedVersion: 7 });
    await app.close();
  });

  it("denies a restricted account outside its folders on every guarded route", async () => {
    const { app, routeExistingSessionPendingCommand, respond } = createAclApp();

    for (const [method, url] of DENIED_ACTION_REQUESTS) {
      const response = await app.inject({
        method,
        url,
        headers: { cookie: RESTRICTED_COOKIE },
        ...(method === "GET" || method === "DELETE" ? {} : { payload: { text: "hello" } }),
      });
      expect(response.statusCode, `${method} ${url}`).toBe(403);
      expect(response.json(), `${method} ${url}`).toMatchObject({
        error: { code: "SESSION_ACCESS_DENIED" },
      });
    }

    expect(routeExistingSessionPendingCommand).not.toHaveBeenCalled();
    expect(respond).not.toHaveBeenCalled();

    await app.close();
  });

  it("allows members inside their folders and limits worker turns to relays", async () => {
    const { app, routeExistingSessionPendingCommand, respond } = createAclApp();

    const intervene = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-allowed/intervene",
      headers: { cookie: RESTRICTED_COOKIE },
      payload: { text: "hello" },
    });
    const interrupt = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-allowed/interrupt",
      headers: { cookie: RESTRICTED_COOKIE },
      payload: {},
    });
    const background = await app.inject({
      method: "GET",
      url: "/api/sessions/sess-allowed/background-tasks",
      headers: { cookie: RESTRICTED_COOKIE },
    });
    const respondAllowed = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-allowed/respond",
      headers: { cookie: RESTRICTED_COOKIE },
      payload: { request_id: "input-1", answers: {} },
    });

    expect(intervene.statusCode).toBe(200);
    expect(interrupt.statusCode).toBe(200);
    expect(background.statusCode).toBe(200);
    expect(respondAllowed.statusCode).toBe(200);

    expect(routeExistingSessionPendingCommand).toHaveBeenCalledTimes(3);
    expect(respond).toHaveBeenCalledTimes(1);
    const worker = createEmailAclApp();
    const serviceIntervene = await worker.app.inject({
      method: "POST",
      url: "/api/sessions/sess-denied/intervene",
      headers: { "x-soulstream-node-id": "node-1", authorization: SERVICE_AUTHORIZATION },
      payload: { text: "hello" },
    });
    const serviceBackground = await worker.app.inject({
      method: "GET",
      url: "/api/sessions/sess-denied/schedules",
      headers: { authorization: SERVICE_AUTHORIZATION },
    });
    const serviceRespond = await worker.app.inject({
      method: "POST",
      url: "/api/sessions/sess-denied/respond",
      headers: { authorization: SERVICE_AUTHORIZATION },
      payload: { request_id: "input-1", answers: {} },
    });

    expect(serviceIntervene.statusCode).toBe(200);
    expect(serviceBackground.statusCode).toBe(200);
    expect(serviceRespond.statusCode).toBe(403);
    expect(serviceRespond.json()).toMatchObject({ error: { code: "SESSION_ACCESS_DENIED" } });
    expect(worker.routeExistingSessionPendingCommand).toHaveBeenCalledTimes(2);
    expect(worker.respond).not.toHaveBeenCalled();
    await worker.app.close();

    await app.close();
  });

  it("does not apply the folder ACL inside the shared intervention body used by MCP", async () => {
    const fixture = createAclFixture();
    const requireSessionAccess = vi.fn(fixture.accessProvider.requireSessionAccess);

    const result = await executeSessionIntervention(
      {
        router: fixture.router,
        bridge: fixture.bridge,
        accessProvider: { ...fixture.accessProvider, requireSessionAccess },
      },
      SERVICE_CALLER,
      "sess-denied",
      { text: "hello" },
    );

    expect(result.status).toBe(200);
    expect(requireSessionAccess).not.toHaveBeenCalled();
    expect(fixture.routeExistingSessionPendingCommand).toHaveBeenCalledTimes(1);
  });

  it.each([
    { user: "editor@example.test", intent: "durable_next_turn" },
    { user: "editor@example.test", intent: "completion_notification" },
    { user: null, intent: "human_live_steer" },
  ])("refuses a request without an attributable ordinary steering delivery", async ({ user, intent }) => {
    const fixture = createAclFixture();
    const register = vi.fn();
    const response = await executeSessionIntervention({
      router: fixture.router,
      bridge: fixture.bridge,
      commandAudit: createSessionCommandAudit(async () => { throw new Error("Unexpected audit write"); }, () => user),
      deliveryRepositoryProvider: async () => ({ register }),
    }, { id: "http" } as FastifyRequest, "sess-denied", { text: "continue", delivery_intent: intent });
    expect(response).toMatchObject({ status: 403, body: { error: { code: "SESSION_ACCESS_DENIED" } } });
    expect(register).not.toHaveBeenCalled();
    expect(fixture.routeExistingSessionPendingCommand).not.toHaveBeenCalled();
  });

  it("wires the service-bearer bypass wrapper into the three HTTP route option groups", () => {
    const fixture = createAclFixture();
    const runtimeAction = { router: fixture.router, bridge: fixture.bridge };
    const runtimeBackground = { router: fixture.router, bridge: fixture.bridge };
    const runtimeCommand = { router: fixture.router, bridge: fixture.bridge, nodeCredentials: null };
    const providers = {
      ...createProductionProviders(fixture.accessProvider, fixture),
      runtime: {
        sessionActionCommandRoutes: runtimeAction,
        sessionBackgroundScheduleRoutes: runtimeBackground,
        sessionCommandRoutes: runtimeCommand,
        flatFolderContentRoutes: { host: {} },
        routeOptions: {},
        sessionBridge: {},
        registry: {},
      },
    } as unknown as LiveOrchestratorProviderBundle;

    const options = buildProductionRouteOptions({
      config,
      runtime: RUNTIME_STUB,
      providers,
      persistenceRepositoryProvider: async () => ({}) as never,
      usageSummary: {} as never,
      nodeCredentials: null,
      defaultExecutionNodeId: () => "node-a",
    });

    const guard = options.sessionActionCommandRoutes?.accessProvider;
    expect(guard).toBeDefined();
    expect(guard).not.toBe(fixture.accessProvider);
    expect(options.sessionBackgroundScheduleRoutes?.accessProvider).toBe(guard);
    expect(options.sessionCommandRoutes?.accessProvider).toBe(guard);
    expect(runtimeAction).not.toHaveProperty("accessProvider");
    expect(runtimeBackground).not.toHaveProperty("accessProvider");
    expect(runtimeCommand).not.toHaveProperty("accessProvider");
  });

  it("denies headerless intervention in strict mode", async () => {
    const { app, routeExistingSessionPendingCommand } = createEmailAclApp();
    const send = (extra = {}) => app.inject({ method: "POST", url: "/api/sessions/sess-denied/intervene",
      headers: { authorization: SERVICE_AUTHORIZATION, ...extra }, payload: { text: "done" } });
    expect((await send()).statusCode).toBe(403);
    expect((await send({ "x-soulstream-agent-session-id": "agent" })).statusCode).toBe(403);
    expect(routeExistingSessionPendingCommand).not.toHaveBeenCalled();
  });

  it.each([
    { authorization: "Bearer system", mode: "off" },
    { authorization: SERVICE_AUTHORIZATION, mode: "on" },
  ] as const)("dispatches a bearer-only Haniel intervention once with switch $mode", async ({ authorization, mode }) => {
    const { app, routeExistingSessionPendingCommand } = createEmailAclApp(undefined, mode);
    const response = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-denied/intervene",
      headers: { authorization },
      payload: { text: "done" },
    });
    expect(response.statusCode).toBe(200);
    expect(routeExistingSessionPendingCommand).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("allows authenticated worker relays regardless of body email", async () => {
    const { app, routeExistingSessionPendingCommand, respond, register } = createEmailAclApp();

    const serviceIntervene = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-denied/intervene",
      headers: { "x-soulstream-node-id": "node-1", authorization: SERVICE_AUTHORIZATION },
      payload: { text: "done", caller_info: { email: "stranger@example.com" } },
    });
    const nodeIntervene = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-denied/intervene",
      headers: { "x-soulstream-node-id": "node-1", authorization: "Bearer node-token" },
      payload: { text: "done", caller_info: { email: "restricted@example.com" } },
    });
    const serviceInterrupt = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-denied/interrupt",
      headers: { authorization: SERVICE_AUTHORIZATION },
      payload: { caller_info: { email: "stranger@example.com" } },
    });
    const serviceRespond = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-denied/respond",
      headers: { authorization: SERVICE_AUTHORIZATION },
      payload: {
        request_id: "input-1",
        answers: {},
        caller_info: { email: "stranger@example.com" },
      },
    });

    expect(serviceIntervene.statusCode).toBe(200);
    expect(nodeIntervene.statusCode).toBe(200);
    expect(register).toHaveBeenCalledTimes(2);
    expect(register).toHaveBeenNthCalledWith(1, expect.anything(), true);
    expect(register).toHaveBeenNthCalledWith(2, expect.anything(), true);
    const missingNode = await app.inject({ method: "POST", url: "/api/sessions/sess-denied/intervene",
      headers: { authorization: "Bearer node-token" }, payload: { text: "done" } });
    for (const denied of [serviceInterrupt, serviceRespond, missingNode]) {
      expect(denied.statusCode).toBe(403);
      expect(denied.json()).toMatchObject({ error: { code: "SESSION_ACCESS_DENIED" } });
    }

    // The same body email without a service identity still goes through the
    // email-derived user ACL (this is the completion-notifier regression).
    const userIntervene = await app.inject({
      method: "POST",
      url: "/api/sessions/sess-denied/intervene",
      headers: { cookie: "soul_dashboard_auth=user-session" },
      payload: { text: "done", caller_info: { email: "stranger@example.com" } },
    });
    expect(userIntervene.statusCode).toBe(403);
    expect(userIntervene.json()).toMatchObject({
      error: { code: "SESSION_ACCESS_DENIED" },
    });

    expect(routeExistingSessionPendingCommand).toHaveBeenCalledTimes(2);
    expect(respond).not.toHaveBeenCalled();

    await app.close();
  });
});

it("resolves first-turn card access from the stored session owner", async () => {
  const { app, options } = createEmailAclApp();
  const access = (id: string, token: string) => options.folderRoutes!.accessProvider.resolveAccess({
    method: "GET", routeOptions: { url: "/api/cards/:id" },
    headers: { authorization: token, "x-soulstream-agent-session-id": id },
    query: { access_email: "admin@example.com" },
  } as unknown as FastifyRequest);
  for (const token of [SERVICE_AUTHORIZATION, "Bearer node-token"]) {
    await expect(access("member", token)).resolves.toMatchObject({ restricted: true, allowedFolderIds: ["folder-allowed"] });
    await expect(access("missing", token)).resolves.toMatchObject({ restricted: true, allowedFolderIds: [] });
  }
  await app.close();
});
