import Fastify, { type FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createIdentityAwareAdminUsersRepository } from "../src/runtime/live_admin_users_route_provider.js";
import { createLiveAuthJwtHelper, createLiveAuthTokenResolver, signJwt } from "../src/runtime/live_auth_route_provider.js";
import { createLiveAuthenticatedUserResolvers } from "../src/runtime/live_authenticated_user_resolver.js";
import { registerProductionAuthGuard } from "../src/runtime/production_auth_guard.js";
import { resolveEnabledLoginMethods } from "../src/auth/login_mode.js";
import { registerAuthRoutes } from "../src/auth/auth_routes.js";
import { registerAdminUsersRoutes } from "../src/admin/admin_users_routes.js";
import { SqlOwnedAgentRepository } from "../src/owned-agents/repository.js";
import { OwnedAgentService } from "../src/owned-agents/service.js";
import { registerExternalEventsRoutes } from "../src/mcp/external_events_transport.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { registerSseReplayRoutes } from "../src/sse/sse_replay_routes.js";
import { InMemorySseReplayBroadcaster } from "../src/sse/replay_broadcaster.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { configWith } from "./orch_test_config.js";

describe("active dashboard users", () => {
  let db: IsolatedPostgres;
  beforeAll(async () => { db = await openIsolatedPostgres(); }, 60_000);
  afterAll(async () => { await db?.cleanup(); }, 60_000);

  it("accepts concurrent password and Tailscale identities and rejects the next request after disabling", async () => {
    await db.sql`INSERT INTO users (email, is_admin) VALUES ('owner@local', true), ('tail@example.test', false)`;
    const repo = createIdentityAwareAdminUsersRepository({ sqlResolver: { resolveSql: async () => db.sql } as never });
    const configProvider = configWith({ environment: "production", jwt_secret: "secret", google_client_id: "", dashboard_admin_password: "pass", tailscale_auth_enabled: true, tailscale_allowed_login: "tail@example.test" });
    const jwt = createLiveAuthJwtHelper({ configProvider, resolveUserId: async email => (await repo.findUserByEmail(email))?.id ?? null });
    const users = createLiveAuthenticatedUserResolvers({ configProvider, jwt, isActiveUser: async (email, uid) => {
      const user = await repo.findUserByEmail(email); return !!user && !user.disabled && (!uid || user.id === uid);
    } });
    expect(resolveEnabledLoginMethods({ dashboard_admin_password: "pass", tailscale_auth_enabled: true })).toEqual(["tailscale", "password"]);
    const token = await jwt.issueToken({ email: "owner@local" });
    expect((await jwt.verifyToken(token))?.uid).toBe((await repo.findUserByEmail("owner@local"))?.id);
    const app = Fastify();
    registerProductionAuthGuard(app, { resolveTokenAccess: createLiveAuthTokenResolver({ configProvider, jwt, resolveDashboardUser: users.resolveUser, nodeCredentials: null }) });
    registerAuthRoutes(app, { configProvider: { getConfig: () => ({ loginMode: "tailscale", loginMethods: ["tailscale", "password"], tailscaleAllowedLogin: "tail@example.test", devModeEnabled: false, dashboardAdminPasswordSha256: createHash("sha256").update("pass").digest("hex"), googleClientId: "", googleClientSecret: "", callbackUrl: "", jwtSecretConfigured: true }) }, jwt,
      resolveTokenAccess: async () => ({ ok: true }), nativeVerifier: async () => ({}), httpClient: { post: async () => ({ statusCode: 500, body: {} }), get: async () => ({ statusCode: 500, body: {} }) } });
    app.get("/api/sessions", async () => ({ ok: true }));
    registerSseReplayRoutes(app, { session: { broadcaster: new InMemorySseReplayBroadcaster(), loadSnapshot: async () => ({ sessions: [] }) }, replayOnlyForTests: true });
    try {
      const login = await app.inject({ method: "POST", url: "/api/auth/password-login", payload: { password: "pass" } });
      expect(login.statusCode).toBe(200);
      const setCookie = login.headers['set-cookie'];
      const cookie = { cookie: (Array.isArray(setCookie) ? setCookie[0] : setCookie)!.split(';')[0]! };
      const tailscale = { "tailscale-user-login": "tail@example.test" };
      const first = await app.inject({ url: "/api/sessions", headers: cookie });
      expect(first.statusCode, first.body).toBe(200);
      expect((await app.inject({ url: "/api/sessions", headers: tailscale })).statusCode).toBe(200);
      expect((await app.inject({ url: "/api/sessions/stream", headers: cookie })).statusCode).toBe(200);
      await repo.updateUser("owner@local", { disabled: true });
      expect((await app.inject({ url: "/api/sessions", headers: cookie })).statusCode).toBe(401);
      expect((await app.inject({ url: "/api/sessions/stream", headers: cookie })).statusCode).toBe(401);
      await repo.updateUser("tail@example.test", { disabled: true });
      expect((await app.inject({ url: "/api/sessions", headers: tailscale })).statusCode).toBe(401);
    } finally { await app.close(); }
  });

  it("accepts a legacy sub-only token", async () => {
    const configProvider = configWith({ environment: "production", jwt_secret: "secret", dashboard_admin_password: "pass" });
    const jwt = createLiveAuthJwtHelper({ configProvider });
    const token = signJwt({ sub: "legacy@example.test", exp: Math.floor(Date.now() / 1000) + 60 }, "secret");
    const resolver = createLiveAuthenticatedUserResolvers({ configProvider, jwt, isActiveUser: async email => email === "legacy@example.test" });
    expect((await resolver.resolveUser({ headers: { cookie: `soul_dashboard_auth=${token}` } } as FastifyRequest))?.email).toBe("legacy@example.test");
  });

  it("does not accept a purpose-bound token as a dashboard credential", async () => {
    const configProvider = configWith({ environment: "production", jwt_secret: "secret", dashboard_admin_password: "pass" });
    const jwt = createLiveAuthJwtHelper({ configProvider });
    for (const payload of [
      { sub: "legacy@example.test", purpose: "session_attachment_upload" },
      { sub: "legacy@example.test", email: "legacy@example.test", uid: "user-id", purpose: "other" },
    ]) {
      const token = signJwt({ ...payload, exp: Math.floor(Date.now() / 1000) + 60 }, "secret");
      expect(await jwt.verifyToken(token)).toBeNull();
    }
  });

  it("refuses to disable the last active administrator", async () => {
    await db.sql`UPDATE users SET disabled = false WHERE email = 'owner@local'`;
    const repo = createIdentityAwareAdminUsersRepository({ sqlResolver: { resolveSql: async () => db.sql } as never });
    const app = Fastify();
    registerAdminUsersRoutes(app, { provider: { ...repo, currentEmail: async () => "owner@local", isAdminEmail: async () => true, listFolders: async () => [], broadcastAccessChange: () => {} } });
    try {
      const response = await app.inject({ method: "PATCH", url: "/api/admin/users/owner%40local", payload: { disabled: true } });
      expect(response.statusCode).toBe(400);
      expect((await repo.findUserByEmail("owner@local"))?.disabled).toBe(false);
    } finally { await app.close(); }
  });

  it("rejects development no-login once more than one user exists", async () => {
    const configProvider = configWith({ environment: "development", google_client_id: "", dashboard_admin_password: "", auth_bearer_token: "", jwt_secret: "secret" });
    const jwt = createLiveAuthJwtHelper({ configProvider });
    const resolver = createLiveAuthenticatedUserResolvers({ configProvider, jwt, isNoLoginAllowed: async () => (await db.sql`SELECT email FROM users`).length <= 1 });
    expect(await resolver.resolveUser({ headers: {} } as FastifyRequest)).toBeNull();
    const cookie = await jwt.issueToken({ email: "owner@local" });
    expect(await resolver.resolveUser({ headers: { cookie: `soul_dashboard_auth=${cookie}` } } as FastifyRequest)).toBeNull();
    const guard = createLiveAuthTokenResolver({ configProvider, jwt, resolveDashboardUser: resolver.resolveUser, isNoLoginAllowed: async () => (await db.sql`SELECT email FROM users`).length <= 1, nodeCredentials: null });
    expect(await guard({ headers: { authorization: `Bearer ${cookie}` } } as FastifyRequest)).toMatchObject({ ok: false, statusCode: 401 });
    expect(await guard({ headers: { authorization: "Bearer arbitrary" } } as FastifyRequest)).toMatchObject({ ok: false, statusCode: 401 });
  });

  it("rechecks OAuth subjects on each request", async () => {
    let disabled = false;
    const resolver = createLiveAuthenticatedUserResolvers({
      jwt: { issueToken: async () => "", verifyToken: async () => null },
      isActiveUser: async () => !disabled,
      resolveOAuthToken: async () => ({ email: "oauth@example.test", displayName: "OAuth", avatarUrl: "", clientId: "client", clientName: "Client", scopes: ["cards:read"] }),
    });
    const request = () => ({ headers: { authorization: "Bearer oauth-token" } } as FastifyRequest);
    expect(await resolver.resolveOAuthAccess(request())).not.toBeNull();
    disabled = true;
    expect(await resolver.resolveOAuthAccess(request())).toBeNull();
  });

  it("rejects the next MCP request with a disabled owner's personal token", async () => {
    const users = createIdentityAwareAdminUsersRepository({ sqlResolver: { resolveSql: async () => db.sql } as never });
    const repository = new SqlOwnedAgentRepository({ resolveSql: async () => db.sql as never, close: async () => {} });
    const service = new OwnedAgentService(repository, users.findUserByEmail);
    const agent = await service.create("owner@local", "Test agent");
    const issued = await service.issue("owner@local", agent.id);
    const app = Fastify();
    const close = registerExternalEventsRoutes(app, {} as never, { path: "/identity-mcp", nodeId: "test", source: "test", displayName: "Test", ownedAgents: service, auth: { requireAuth: true, bearerToken: "unused", allowedHosts: [] } });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    if (!address || typeof address === "string") throw new Error("missing test address");
    const client = new Client({ name: "identity-test", version: "1" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/identity-mcp`), { requestInit: { headers: { authorization: `Bearer ${issued.token}` } } }));
      expect((await client.listTools()).tools.length).toBeGreaterThan(0);
      await users.updateUser("owner@local", { disabled: true });
      await expect(client.listTools()).rejects.toBeTruthy();
    } finally { await client.close(); await close(); await app.close(); }
  });
});
