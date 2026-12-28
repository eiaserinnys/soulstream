import {evaluateFolders} from "../src/board/folder_policy.js";
import { SERVICE_CALLER } from "../src/auth/service_caller.js";
import type { FastifyRequest } from "fastify";
import { describe, expect, it, vi } from "vitest";

import {
  AUTH_COOKIE_NAME,
  DashboardAccessError,
  createLiveDashboardAccessProvider,
  type AuthJwtHelper,
  type DashboardUserRecord,
  type DashboardUserRepository,
  type LiveConfigProviderBoundary,
} from "../src/index.js";

describe("live dashboard DB access provider", () => {
  it("uses the stored worker identity independently of the ingress label", async () => {
    const access = { restricted: true, allowedFolderIds: ["folder-a"] };
    const resolveAgentAccess = vi.fn(async (id: string, nodeId?: string) =>
      id === "lab-session" && (nodeId === undefined || nodeId === "soulstream-lab") ? access : null);
    const provider = createLiveDashboardAccessProvider({
      nodeCredentials: { resolve: token => token === "paired-token"
        ? {credential_id: "paired", node_id: "other-worker", company_pc: false} : null,
        onRevoked: () => () => {} },
      resolveAgentAccess,
      repository: { findUserByEmail: vi.fn(async () => null) },
      jwt: { issueToken: async () => "", verifyToken: async () => null },
      configProvider: configWith({ auth_bearer_token: "service-token", environment: "production", node_name: "soulstream-lab-orch" }),
    });
    const headers = { authorization: "Bearer service-token", "x-soulstream-agent-session-id": "lab-session" };
    const request = (overrides: Record<string, string> = {}) =>
      ({ headers: {...headers, ...overrides} }) as unknown as FastifyRequest;
    await expect(provider.resolveAccess(request(), {accessEmail: "admin@example.com"})).resolves.toEqual(access);
    expect(resolveAgentAccess).toHaveBeenCalledWith("lab-session", undefined);
    await expect(provider.resolveAccess(request({"x-soulstream-node-id": "soulstream-lab"}))).resolves.toEqual(access);
    expect(resolveAgentAccess).toHaveBeenCalledWith("lab-session", "soulstream-lab");
    await expect(provider.resolveAccess(request({"x-soulstream-agent-session-id": "remote-session"})))
      .resolves.toEqual({restricted: true, allowedFolderIds: []});
    await expect(provider.resolveAccess(request({"x-soulstream-node-id": "node-remote"})))
      .resolves.toEqual({restricted: true, allowedFolderIds: []});
    await expect(provider.resolveAccess(request({authorization: "Bearer paired-token", "x-soulstream-node-id": "soulstream-lab"})))
      .rejects.toMatchObject({statusCode: 403});
  });

  it("applies the renamed Tailscale user's access", async () => {
    const provider = createLiveDashboardAccessProvider({ nodeCredentials: null, repository: { findUserByEmail: async email => email === "renamed@example.com" ? { email, isAdmin: true, allowedFolderIds: [] } : null }, resolveOwnerAlias: async email => email === "owner@example.com" ? "renamed@example.com" : null, jwt: { issueToken: async () => "", verifyToken: async () => null }, configProvider: configWith({ auth_bearer_token: "service-token", environment: "production", tailscale_auth_enabled: true, tailscale_allowed_login: "owner@example.com" }) });
    await expect(provider.resolveAccess(requestWith({ "tailscale-user-login": "owner@example.com" }))).resolves.toEqual({ restricted: false, allowedFolderIds: [] });
  });
  it("accepts OIDC cookies and bearer tokens with Tailscale enabled", async () => {
    const provider = createLiveDashboardAccessProvider({
      nodeCredentials: null,
      hasOidc: async () => true,
      repository: { findUserByEmail: async email => ({ email, isAdmin: false, allowedFolderIds: ["folder-a"] }) },
      jwt: { issueToken: async () => "", verifyToken: async token => token === "oidc-token" ? { email: "user@example.com" } : null },
      configProvider: configWith({ auth_bearer_token: "service-token", environment: "production", google_client_id: "", tailscale_auth_enabled: true, tailscale_allowed_login: "owner@example.com" }),
    });
    const access = { restricted: true, allowedFolderIds: ["folder-a"] };
    await expect(provider.resolveAccess(cookieRequest("oidc-token"))).resolves.toEqual(access);
    await expect(provider.resolveAccess(requestWith({ authorization: "Bearer oidc-token" }))).resolves.toEqual(access);
    await expect(provider.resolveAccess(requestWith({ "tailscale-user-login": "owner@example.com" }))).resolves.toEqual(access);
  });
  it("resolves the permitted Serve user through the users repository", async () => {
    const repository = { findUserByEmail: vi.fn(async (email: string) => email === "owner@example.com" ? { email, isAdmin: true, allowedFolderIds: [] } : null) };
    const provider = createLiveDashboardAccessProvider({ nodeCredentials: null, repository, cacheTtlMs: 0,
      jwt: { issueToken: async () => "", verifyToken: async () => null },
      configProvider: configWith({ auth_bearer_token: "service-token", environment: "production", google_client_id: "", tailscale_auth_enabled: true, tailscale_allowed_login: "owner@example.com" }),
    });
    await expect(provider.resolveAccess(requestWith({ "tailscale-user-login": "owner@example.com" }))).resolves.toEqual({ restricted: false, allowedFolderIds: [] });
    expect(repository.findUserByEmail).toHaveBeenCalledWith("owner@example.com");
    repository.findUserByEmail.mockResolvedValueOnce(null);
    await expect(provider.resolveAccess(requestWith({ "tailscale-user-login": "owner@example.com" }))).resolves.toEqual({ restricted: true, allowedFolderIds: [] });
    await expect(provider.resolveAccess(requestWith({ "tailscale-user-login": "other@example.com" }))).rejects.toMatchObject({ statusCode: 401 });
  });
  it("requires an explicit user repository", () => {
    const options = {
      configProvider: configWith({ environment: "production" }),
      jwt: {
        issueToken: vi.fn(async () => "token"),
        verifyToken: vi.fn(async () => null),
      },
    } as unknown as Parameters<typeof createLiveDashboardAccessProvider>[0];
    expect(() => createLiveDashboardAccessProvider(options)).toThrow("repository is required");
  });

  it("resolves DB users table policy for admin, unrestricted, restricted, and unknown users", async () => {
    const { provider, repository } = createProviderHarness();

    await expect(provider.resolveAccess(cookieRequest("admin-token"))).resolves.toEqual({
      restricted: false,
      allowedFolderIds: [],
    });
    const defaults=await provider.resolveAccess(cookieRequest("unrestricted-token"));
    expect(defaults).toEqual({restricted:true,allowedFolderIds:["","folder-a","folder-secret"],policy:expect.objectContaining({userId:"default"})});
    await expect(provider.resolveAccess(cookieRequest("restricted-token"))).resolves.toEqual({
      restricted: true,
      allowedFolderIds: ["folder-a"],
    });
    await expect(provider.resolveAccess(cookieRequest("unknown-token"))).resolves.toEqual({
      restricted: true,
      allowedFolderIds: [],
    });
    expect(repository.findUserByEmail).toHaveBeenNthCalledWith(1, "admin@example.com");
  });

  it("accepts service access email only from trusted server context", async () => {
    const { provider, repository } = createProviderHarness();

    await expect(
      provider.resolveAccess(requestWith({
        authorization: "Bearer service-token",
      })),
    ).resolves.toEqual({ restricted: true, allowedFolderIds: [] });
    expect(repository.findUserByEmail).not.toHaveBeenCalled();

    await expect(
      provider.resolveAccess(requestWith({
        authorization: "Bearer service-token",
        query: { access_email: " Restricted@Example.COM " },
      })),
    ).resolves.toEqual({ restricted: true, allowedFolderIds: [] });
    await expect(provider.resolveAccess(SERVICE_CALLER, { accessEmail: " Restricted@Example.COM " }))
      .resolves.toEqual({ restricted: true, allowedFolderIds: ["folder-a"] });
    expect(repository.findUserByEmail).toHaveBeenCalledWith("restricted@example.com");
  });

  it.each(["on", "off"] as const)("resolves system and legacy access with the switch %s", async mode => {
    const { provider } = createProviderHarness(mode);
    for (const url of ["/api/cards", "/api/persistent-sessions", "/api/folders"]) {
      const read = (extra: Record<string, string | undefined>) => {
        const req = requestWith({ authorization: "Bearer service-token" });
        Object.assign(req.headers, extra);
        return provider.resolveAccess(Object.assign(req, { method: "GET", routeOptions: { url } }));
      };
      for (const headers of [{}, { "x-soulstream-node-id": "node" }]) {
        await expect(read({ ...headers, authorization: "Bearer system" })).resolves.toMatchObject({ restricted: false });
        await expect(read(headers)).resolves.toMatchObject({ restricted: mode === "off" });
      }
      await expect(read({ authorization: "Bearer system", "x-soulstream-agent-session-id": "" })).rejects.toMatchObject({ statusCode: 403 });
      await expect(read({ "x-soulstream-agent-session-id": "s" })).resolves.toEqual({ restricted: true, allowedFolderIds: [] });
    }
  });

  it("gives an authenticated transport caller the same identity as a service bearer without email", async () => {
    const { provider, repository } = createProviderHarness();
    const legacy = await provider.resolveAccess(requestWith({ authorization: "Bearer service-token" }));
    await expect(provider.resolveAccess(SERVICE_CALLER)).resolves.toEqual(legacy);
    expect(repository.findUserByEmail).not.toHaveBeenCalled();
  });

  it("lets dashboard cookies win over service token access_email overrides", async () => {
    const { provider, repository } = createProviderHarness();

    await expect(
      provider.resolveAccess(
        requestWith({
          authorization: "Bearer service-token",
          cookie: `${AUTH_COOKIE_NAME}=restricted-token`,
        }),
        { accessEmail: "admin@example.com" },
      ),
    ).resolves.toEqual({ restricted: true, allowedFolderIds: ["folder-a"] });
    expect(repository.findUserByEmail).toHaveBeenCalledWith("restricted@example.com");
    expect(repository.findUserByEmail).not.toHaveBeenCalledWith("admin@example.com");
  });

  it("reuses a shared request-scoped dashboard token verifier", async () => {
    const { repository } = createProviderHarness();
    const jwt: AuthJwtHelper = {
      issueToken: vi.fn(async () => "token"),
      verifyToken: vi.fn(async () => null),
    };
    const verifyDashboardToken = vi.fn(async (_request, token: string) =>
      token === "restricted-token"
        ? { email: "restricted@example.com" }
        : null
    );
    const provider = createLiveDashboardAccessProvider({
      nodeCredentials: null,
      hasOidc: async () => true,
      configProvider: configWith({
        auth_bearer_token: "service-token",
        google_client_id: "google-client",
        environment: "production",
      }),
      jwt,
      repository,
      verifyDashboardToken,
    });
    const request = cookieRequest("restricted-token");

    await expect(provider.resolveAccess(request)).resolves.toEqual({
      restricted: true,
      allowedFolderIds: ["folder-a"],
    });
    expect(verifyDashboardToken).toHaveBeenCalledWith(
      request,
      "restricted-token",
    );
    expect(jwt.verifyToken).not.toHaveBeenCalled();
  });

  it("requires the password login cookie in password mode and keeps the Bearer carrier for Google mode", async () => {
    const repository = {
      findUserByEmail: vi.fn(async (email: string) => ({
        email,
        isAdmin: false,
        allowedFolderIds: ["folder-a"],
      })),
    };
    const jwt: AuthJwtHelper = {
      issueToken: vi.fn(async () => "token"),
      verifyToken: vi.fn(async (token) =>
        token === "owner-token" ? { email: "owner@local" } : null
      ),
    };
    const provider = createLiveDashboardAccessProvider({
      nodeCredentials: null,
      configProvider: configWith({
        auth_bearer_token: "service-token",
        google_client_id: "",
        dashboard_admin_password: "hunter2",
        environment: "production",
      }),
      jwt,
      repository,
    });

    await expect(provider.resolveAccess(cookieRequest("owner-token"))).resolves.toEqual({
      restricted: true,
      allowedFolderIds: ["folder-a"],
    });
    expect(repository.findUserByEmail).toHaveBeenCalledWith("owner@local");
    await expect(
      provider.resolveAccess(requestWith({ authorization: "Bearer owner-token" })),
    ).rejects.toMatchObject({ statusCode: 401 });
    await expect(
      provider.resolveAccess(requestWith({ authorization: "Bearer service-token" })),
    ).resolves.toEqual({ restricted: true, allowedFolderIds: [] });
    await expect(provider.resolveAccess(requestWith())).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  it("denies missing or invalid dashboard JWT requests before resolving user access", async () => {
    const { provider, repository } = createProviderHarness();

    for (const request of [
      requestWith(),
      cookieRequest("invalid-token"),
    ]) {
      await expect(provider.resolveAccess(request)).rejects.toMatchObject({
        statusCode: 401,
      });
    }
    expect(repository.findUserByEmail).not.toHaveBeenCalled();
  });

  it("builds Python-compatible auth status payload extras from the DB user row", async () => {
    const { provider } = createProviderHarness();

    await expect(provider.isAdminEmail(" ADMIN@example.com ")).resolves.toBe(true);
    await expect(provider.isAdminEmail("missing@example.com")).resolves.toBe(false);

    await expect(provider.userPayloadExtra({ email: "ADMIN@example.com" })).resolves.toEqual({
      isAdmin: true, canUsePlanner: true,
      manageableBackends: ["claude", "codex", "antigravity"], canManageAccounts: true,
      slackId: null,
      dashboardAccess: { restricted: false, allowedFolderIds: [] },
    });
    await expect(provider.userPayloadExtra({ email: "restricted@example.com" })).resolves.toEqual({
      isAdmin: false, canUsePlanner: false,
      manageableBackends: [], canManageAccounts: false,
      slackId: null,
      dashboardAccess: { restricted: true, allowedFolderIds: ["folder-a"] },
    });
    await expect(provider.userPayloadExtra({ email: "missing@example.com" })).resolves.toEqual({
      isAdmin: false, canUsePlanner: false,
      manageableBackends: [], canManageAccounts: false,
      slackId: null,
      dashboardAccess: { restricted: true, allowedFolderIds: [] },
    });
  });

});

function createProviderHarness(mode: "on" | "off" = "off") {
  const users = new Map<string, DashboardUserRecord>([
    ["admin@example.com", {
      email: "admin@example.com",
      isAdmin: true,
      allowedFolderIds: ["folder-secret"],
    }],
    ["unrestricted@example.com", {
      email: "unrestricted@example.com",
      policy:evaluateFolders("default",["folder-a","folder-secret"].map(id=>({id,kind: "normal" as const, home_user_id: null, parent_folder_id:null})),[{role_id:"default_users",resource_id:null,level:"manage"}]),
      isAdmin: false,
      allowedFolderIds: [],
    }],
    ["restricted@example.com", {
      email: "restricted@example.com",
      isAdmin: false,
      allowedFolderIds: ["folder-a"],
    }],
  ]);
  const repository: DashboardUserRepository = {
    findUserByEmail: vi.fn(async (email) => users.get(email) ?? null),
  };
  const jwt: AuthJwtHelper = {
    issueToken: vi.fn(async () => "token"),
    verifyToken: vi.fn(async (token) => {
      if (token === "admin-token") return { email: " Admin@Example.COM " };
      if (token === "unrestricted-token") return { email: "unrestricted@example.com" };
      if (token === "restricted-token") return { email: "restricted@example.com" };
      if (token === "unknown-token") return { email: "unknown@example.com" };
      return null;
    }),
  };
  const provider = createLiveDashboardAccessProvider({
    nodeCredentials: null,
    hasOidc: async () => true,
    configProvider: configWith({
      auth_bearer_token: "service-token",
      google_client_id: "google-client",
      legacy_service_access: mode,
      system_bearer_token: "system",
      environment: "production",
    }),
    jwt,
    repository,
  });
  return { provider, repository, jwt };
}

function configWith(values: Record<string, unknown>): LiveConfigProviderBoundary {
  return {
    getConfig: vi.fn(async () => values),
    requireConfig: vi.fn(async (key: string) => {
      if (!(key in values)) throw new Error(`${key} is required`);
      return values[key];
    }),
  };
}

function cookieRequest(token: string): FastifyRequest {
  return requestWith({ cookie: `${AUTH_COOKIE_NAME}=${token}` });
}

function requestWith(input: {
  authorization?: string;
  cookie?: string;
  "tailscale-user-login"?: string;
  query?: Record<string, unknown>;
  body?: unknown;
} = {}): FastifyRequest {
  return {
    headers: {
      ...(input.authorization === undefined ? {} : { authorization: input.authorization }),
      ...(input.cookie === undefined ? {} : { cookie: input.cookie }),
      ...(input["tailscale-user-login"] === undefined ? {} : { "tailscale-user-login": input["tailscale-user-login"] }),
    },
    query: input.query ?? {},
    body: input.body,
  } as unknown as FastifyRequest;
}

expect(DashboardAccessError).toBeDefined();
