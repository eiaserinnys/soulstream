import { registerAdminSurfaces } from "../src/admin/admin_access.js";
import { createHash } from "node:crypto";
import Fastify, { type FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { folderPolicy, isBoardFolderAllowed, normalizeBoardAccess } from "../src/board/board_access.js";
import { createLocalOwnerEnsurer, warnWhenProductionHasNoLogin } from "../src/auth/first_login_access.js";
import { registerAuthRoutes } from "../src/auth/auth_routes.js";
import { registerPageBrowserRoutes } from "../src/page/page_browser_routes.js";
import { createLiveAuthenticatedUserResolvers } from "../src/runtime/live_authenticated_user_resolver.js";
import { createLiveAuthJwtHelper, createLiveAuthTokenResolver } from "../src/runtime/live_auth_route_provider.js";
import { createOidcProviderRepository } from "../src/auth/oidc_provider_repository.js";
import { createOidcIdentityRepository } from "../src/auth/oidc_identity_repository.js";
import { SqlOwnedAgentRepository } from "../src/owned-agents/repository.js";
import { OwnedAgentService } from "../src/owned-agents/service.js";
import { registerProductionAuthGuard } from "../src/runtime/production_auth_guard.js";
import { registerFolderRoutes } from "../src/folders/folder_routes.js";
import { registerMarkdownDocumentRoutes } from "../src/board/markdown_document_routes.js";
import { registerSessionSnapshotRoutes } from "../src/session/session_snapshot_routes.js";
import { registerAdminSettingsRoutes } from "../src/admin/admin_settings_routes.js";
import { createLiveAdminUsersRepository } from "../src/runtime/live_admin_users_route_provider.js";
import { createLiveDashboardAccessProvider } from "../src/runtime/live_dashboard_access_provider.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { configWith as testConfig } from "./orch_test_config.js";
import { registerAgentProfileRoutes } from "../src/node/agent_profile_routes.js";
import { createLiveAgentProfileRepository } from "../src/runtime/live_agent_profile_repository.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createFakeAgentPortraits } from "./fake_agent_portraits.js";

vi.mock("../src/auth/oidc_client.js", async load => ({
  ...(await load<typeof import("../src/auth/oidc_client.js")>()),
  finishOidcLogin: async () => ({ subject: "google-subject", email: "google@example.test", emailVerified: true, name: "Google User" }),
}));

let database: IsolatedPostgres;
beforeAll(async () => { database = await openIsolatedPostgres(); }, 60_000);
afterAll(async () => { await database?.cleanup(); }, 60_000);

it("preserves single-user Admin access for a new profile in direct and recurring runs", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  const {sql} = db;
  try {
    const [owner] = await sql<{id: string}[]>`
      INSERT INTO users (email, is_admin) VALUES ('owner@local', true) RETURNING id`;
    const portraits = createFakeAgentPortraits();
    registerAgentProfileRoutes(app, {
      repository: createLiveAgentProfileRepository({
        resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {},
      }, portraits),
      bundleRepository: { list: async () => [], get: async () => null, put: async () => { throw new Error("unused"); }, delete: async () => false },
      portraits,
      resolveActorId: async () => owner!.id,
    });
    const response = await app.inject({
      method: "PUT", url: "/api/agent-profiles/upgrade-agent",
      payload: {name: "Upgrade agent", expected_version: null},
    });
    expect(response.statusCode, response.body).toBe(200);
    await sql`INSERT INTO folders (id, name) VALUES ('existing', 'Existing'), ('other', 'Other')`;
    await sql`INSERT INTO sessions (session_id, agent_id, folder_id, created_by_user_id)
      VALUES ('direct', 'upgrade-agent', 'existing', ${owner!.id}),
        ('timer', 'upgrade-agent', 'existing', ${owner!.id})`;
    await sql`INSERT INTO recurring_jobs
      (job_id, owner_user_id, owner_email, execution_caller, name, prompt, schedule_expressions,
       timezone, node_id, agent_id, folder_id, created_idempotency_key, created_by, updated_by)
      VALUES ('upgrade-job', ${owner!.id}, 'owner@local', '{}', 'Job', 'Prompt', '["0 9 * * *"]',
        'UTC', 'local', 'upgrade-agent', 'existing', 'create-job', 'owner', 'owner')`;
    await sql`INSERT INTO recurring_job_runs
      (run_id, job_id, trigger, scheduled_for, session_id, job_snapshot, state)
      VALUES ('run', 'upgrade-job', 'scheduled', now(), 'timer', '{}', 'running')`;
    for (const id of ["direct", "timer"]) {
      const permission = await resolveAgentEffectivePermission(sql, id);
      expect(permission.access.restricted, id).toBe(false);
      for (const folder of ["existing", "other"]) expect(permission.explain(folder).level).toBe("manage");
    }
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 60_000);

// §1.11: one editable setup/request/expected entry per upgrade scenario.
const upgradeMatrix = {
  password: { setup: "password", request: "/api/auth/password-login", expected: "owner@local" },
  tailscale: {
    setup: { environment: "production", tailscale_auth_enabled: true, tailscale_allowed_login: "owner@example.test" },
    request: [{ "tailscale-user-login": "owner@example.test" }, { "tailscale-user-login": "other@example.test" }, { "tailscale-user-login": "owner@example.test", "tailscale-funnel-request": "?1" }],
    expected: ["owner@example.test", null, null],
  },
  noLogin: { setup: ["development", "production"], request: {}, expected: ["owner@local", null] },
  google: { setup: "oidc", request: "/api/auth/oidc/provider/callback?code=code&state=test-state", expected: "google@example.test", clients: ["web", "mobile", "desktop", "personal-token"] },
  googleNoRow: { install: "Google with only owner@local", after: "OIDC login refuses unknown email", recovery: "register provider and link a verified existing email" },
  folders: { setup: [["parent"], []], request: ["parent", "child", "other"], expected: [[true, true, false], [true, true, true]] },
  pagesAndWorker: { setup: "pages@example.test", request: "/api/pages", expected: "existing-page" },
} as const;

describe("existing dashboard login and Pages", () => {
  const rows = [upgradeMatrix.password, upgradeMatrix.google];

  it("accepts password, Tailscale and OIDC logins together", async () => {
    await database.sql`INSERT INTO users (email, is_admin) VALUES ('owner@local', true), ('tail@example.test', false), ('google@example.test', true) ON CONFLICT (email) DO UPDATE SET disabled = false`;
    const resolver = { resolveSql: async () => database.sql } as never;
    const providers = createOidcProviderRepository(resolver);
    const identities = createOidcIdentityRepository(resolver);
    const provider = (await providers.list()).find(item => item.issuer === "https://accounts.google.com") ?? await providers.create({ name: "Google", issuer: "https://accounts.google.com", clientId: "client", clientSecret: "secret", enabled: true });
    const configProvider = configWith({ jwt_secret: "test-secret", environment: "production", dashboard_admin_password: "password", tailscale_auth_enabled: true, tailscale_allowed_login: "tail@example.test" });
    const jwt = createLiveAuthJwtHelper({ configProvider });
    const users = createLiveAuthenticatedUserResolvers({ configProvider, jwt, hasOidc: async () => true });
    const app = Fastify();
    registerAuthRoutes(app, { configProvider: { getConfig: () => ({ loginMode: "tailscale", loginMethods: ["tailscale", "password"], tailscaleAllowedLogin: "tail@example.test", devModeEnabled: false, dashboardAdminPasswordSha256: createHash("sha256").update("password").digest("hex"), jwtSecretConfigured: true }) }, jwt,
      oidc: { providers, identities, jwt, admin: { currentEmail: () => null, isAdminEmail: () => false } }, resolveAuthenticatedUser: users.resolveUser,
      resolveTokenAccess: async () => ({ ok: true }), httpClient: { post: async () => ({ statusCode: 500, body: {} }), get: async () => ({ statusCode: 500, body: {} }) } });
    try {
      const password = await app.inject({ method: "POST", url: "/api/auth/password-login", payload: { password: "password" } });
      expect(password.statusCode).toBe(200);
      expect((await app.inject({ url: "/api/auth/status", headers: { cookie: String(password.headers["set-cookie"]) } })).json().user.email).toBe("owner@local");
      expect((await app.inject({ url: "/api/auth/status", headers: { "tailscale-user-login": "tail@example.test" } })).json().user.email).toBe("tail@example.test");
      const oidc = await app.inject({ url: `/api/auth/oidc/${provider.id}/callback?code=code&state=test-state`, headers: { cookie: "soul_oidc_state=test-state; soul_oidc_verifier=test-verifier" } });
      expect((await app.inject({ url: "/api/auth/status", headers: { cookie: String(oidc.headers["set-cookie"]) } })).json().user.email).toBe("google@example.test");
    } finally { await app.close(); }
  });

  it("refuses a Google email without a user row and issues no cookie", async () => {
    const isolated = await openIsolatedPostgres();
    const app = Fastify();
    try {
      await isolated.sql`INSERT INTO users (email, is_admin) VALUES ('owner@local', true)`;
      const identities = createOidcIdentityRepository({ resolveSql: async () => isolated.sql } as never);
      const providers = createOidcProviderRepository({ resolveSql: async () => isolated.sql } as never);
      const provider = await providers.create({ name: "Google", issuer: "https://accounts.google.com", clientId: "client", clientSecret: "secret", enabled: true });
      const jwt = createLiveAuthJwtHelper({ configProvider: configWith({ jwt_secret: "test-secret" }) });
      registerAuthRoutes(app, {
        configProvider: { getConfig: () => ({ loginMode: "none", devModeEnabled: false, dashboardAdminPasswordSha256: "", jwtSecretConfigured: true }) },
        oidc: { providers, identities, jwt, admin: { currentEmail: () => null, isAdminEmail: () => false } },
        jwt, resolveTokenAccess: async () => ({ ok: true }), httpClient: { post: async () => ({ statusCode: 500, body: {} }), get: async () => ({ statusCode: 500, body: {} }) },
      });
      const response = await app.inject({ url: `/api/auth/oidc/${provider.id}/callback?code=code&state=test-state`, headers: { cookie: "soul_oidc_state=test-state; soul_oidc_verifier=test-verifier" } });
      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toContain("error=no_user");
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect((await isolated.sql`SELECT email FROM users`)).toEqual([{ email: "owner@local" }]);
    } finally { await app.close(); await isolated.cleanup(); }
  }, 60_000);

  it.each(rows)("$setup login keeps its identity", async ({ setup, request, expected }) => {
    if (setup === "password") await database.sql`DELETE FROM users WHERE email = 'owner@local'`;
    else {
      await database.sql`INSERT INTO users (email, is_admin) VALUES (${expected}, true) ON CONFLICT (email) DO NOTHING`;
      await database.sql`DELETE FROM user_identities WHERE provider = 'oidc' AND issuer = 'https://accounts.google.com'`;
    }
    const repository = createLiveAdminUsersRepository({ sqlResolver: { resolveSql: async () => database.sql } as never });
    const configProvider = configWith({ jwt_secret: "test-secret", environment: "production", dashboard_admin_password: setup === "password" ? "password" : "" });
    const jwt = createLiveAuthJwtHelper({ configProvider });
    const hasOidc = async () => setup === "oidc";
    const users = createLiveAuthenticatedUserResolvers({ configProvider, jwt, hasOidc });
    const access = createLiveDashboardAccessProvider({ configProvider, jwt, repository, nodeCredentials: null, hasOidc });
    const app = Fastify();
    registerProductionAuthGuard(app, { resolveTokenAccess: createLiveAuthTokenResolver({ configProvider, jwt, nodeCredentials: null, hasOidc }) });
    const providers = createOidcProviderRepository({ resolveSql: async () => database.sql } as never);
    const identities = createOidcIdentityRepository({ resolveSql: async () => database.sql } as never);
    const provider = setup === "oidc" ? (await providers.list()).find(item => item.issuer === "https://accounts.google.com") ?? await providers.create({ name: "Google", issuer: "https://accounts.google.com", clientId: "client", clientSecret: "secret", enabled: true }) : null;
    const beforeUser = provider ? (await database.sql`SELECT id FROM users WHERE email = ${expected}`)[0] : null;
    const personalAgents = new OwnedAgentService(new SqlOwnedAgentRepository({ resolveSql: async () => database.sql as never, close: async () => {} }), repository.findUserByEmail);
    const personalAgent = provider ? await personalAgents.create(expected, "Existing agent") : null;
    const personalToken = personalAgent ? (await personalAgents.issue(expected, personalAgent.id)).token : null;
    registerAuthRoutes(app, {
      configProvider: { getConfig: () => ({ loginMode: setup === "password" ? "password" : "none", devModeEnabled: false,
        dashboardAdminPasswordSha256: createHash("sha256").update("password").digest("hex"),
        jwtSecretConfigured: true }) },
      ...(provider ? { oidc: { providers, identities, jwt, admin: { currentEmail: () => null, isAdminEmail: () => false } } } : {}),
      jwt, ensureLocalOwner: createLocalOwnerEnsurer({ resolveSql: async () => database.sql } as never),
      userPayloadExtra: access.userPayloadExtra,
      authorizeUser: async user => await repository.findUserByEmail(user.email) ? null : "no_user",
      resolveTokenAccess: async () => ({ ok: true }),
      httpClient: { post: async () => ({ statusCode: 200, body: { access_token: "test" } }),
        get: async () => ({ statusCode: 200, body: { email: "google@example.test" } }) },
    });
    const folders = [{ id: "folder-a", name: "Existing", parentFolderId: null }];
    registerFolderRoutes(app, { nodeCredentials: null, accessProvider: access,
      provider: { listFolders: async () => folders, listSessionAssignments: async () => ({}) },
      cardServiceProvider: async () => ({ listCards: async () => [], projectCards: async (cards: unknown[]) => cards }) as never });
    registerMarkdownDocumentRoutes(app, { accessProvider: access,
      provider: { listFolders: async () => folders, listMarkdownDocuments: async () => ({ documents: [], nextCursor: null }) } as never,
      serviceProvider: () => ({}) as never });
    registerSessionSnapshotRoutes(app, { snapshotService: { listSessions: async () => ({ sessions: [] }) as never } });
    registerAdminSettingsRoutes(app, { currentEmail: async request => (await users.resolveUser(request))?.email,
      isAdminEmail: access.isAdminEmail, getSessionReviewPolicy: async () => ({}) as never,
      updateSessionReviewPolicy: async () => ({}) as never });
    try {
      const response = setup === "password"
        ? await app.inject({ method: "POST", url: request, payload: { password: "password" } })
        : await app.inject({ method: "GET", url: request.replace("/provider/", `/${provider!.id}/`), headers: { cookie: "soul_oidc_state=test-state; soul_oidc_verifier=test-verifier" } });
      expect(response.statusCode).toBe(setup === "password" ? 200 : 302);
      const setCookie = response.headers["set-cookie"];
      const cookies = Array.isArray(setCookie) ? setCookie : [setCookie ?? ""];
      const cookie = cookies.find(value => value.startsWith("soul_dashboard_auth="))!.split(";")[0]!;
      const user = await users.resolveUser({ headers: { cookie } } as FastifyRequest);
      expect(user?.email).toBe(expected);
      if (provider && personalToken) {
        expect(personalToken).toMatch(/^ss_agent_/);
        expect((await database.sql`SELECT id FROM users WHERE email = ${expected}`)[0]?.id).toBe(beforeUser?.id);
        expect(await personalAgents.authenticate(personalToken)).toMatchObject({ ownerEmail: expected });
        const verifier = "mobile-verifier".repeat(4);
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        const native = await app.inject({ method: "GET", url: request.replace("/provider/", `/${provider.id}/`), headers: { cookie: `soul_oidc_state=test-state; soul_oidc_verifier=test-verifier; soul_oidc_native_challenge=${challenge}` } });
        const code = new URL(String(native.headers.location)).searchParams.get("code");
        const exchanged = await app.inject({ method: "POST", url: "/api/auth/oidc/native/exchange", payload: { code, verifier } });
        expect(exchanged.statusCode).toBe(200);
        expect((await users.resolveUser({ headers: { authorization: `Bearer ${exchanged.json().token}` } } as FastifyRequest))?.email).toBe(expected);
      }
      expect(await access.userPayloadExtra({ email: expected })).toMatchObject({ isAdmin: true });
      if (setup === "password") {
        for (const url of ["/api/folders", "/api/sessions", "/api/cards", "/api/markdown-documents", "/api/admin/settings/session-review-policy"]) {
          expect((await app.inject({ method: "GET", url, headers: { cookie } })).statusCode, url).toBe(200);
        }
      }
    } finally { await app.close(); }
  });

  it("denies an existing non-admin access to Pages", async () => {
    const { setup, request, expected } = upgradeMatrix.pagesAndWorker;
    await database.sql`INSERT INTO users (email, is_admin) VALUES (${setup}, false) ON CONFLICT (email) DO NOTHING`;
    const configProvider = configWith({ jwt_secret: "test-secret", environment: "production", dashboard_admin_password: "password" });
    const jwt = createLiveAuthJwtHelper({ configProvider });
    const users = createLiveAuthenticatedUserResolvers({ configProvider, jwt });
    const repository = createLiveAdminUsersRepository({ sqlResolver: { resolveSql: async () => database.sql } as never });
    expect(await repository.findUserByEmail(setup)).toMatchObject({ isAdmin: false });
    const app = Fastify();
    registerProductionAuthGuard(app, { resolveTokenAccess: createLiveAuthTokenResolver({ configProvider, jwt, nodeCredentials: null }) });
    const service = { listPages: async () => ({ items: [{ id: expected }], next_cursor: null }) };
    registerAdminSurfaces(app, { currentEmail: users.resolveEmail, isAdminEmail: async email => (await repository.findUserByEmail(email))?.isAdmin === true });
    registerPageBrowserRoutes(app, { service: service as never, reads: service as never, resolveUser: users.resolveUser });
    try {
      const cookie = `soul_dashboard_auth=${await jwt.issueToken({ email: setup })}`;
      const response = await app.inject({ method: "GET", url: request, headers: { cookie } });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ detail: "Admin access required" });
    } finally { await app.close(); }
  });
});

describe("existing login identities", () => {
  const rows = [
    ...upgradeMatrix.tailscale.request.map((request, index) => ({ name: `Tailscale ${index + 1}`, setup: upgradeMatrix.tailscale.setup, request, expected: upgradeMatrix.tailscale.expected[index] })),
    ...upgradeMatrix.noLogin.setup.map((environment, index) => ({ name: `${environment} without login`, setup: { environment }, request: upgradeMatrix.noLogin.request, expected: upgradeMatrix.noLogin.expected[index] })),
  ];
  it.each(rows)("$name", async ({ setup, request, expected }) => {
    const resolver = createLiveAuthenticatedUserResolvers({
      configProvider: configWith(setup),
      jwt: { issueToken: async () => "unused", verifyToken: async () => null },
      ensureLocalOwner: createLocalOwnerEnsurer({ resolveSql: async () => database.sql } as never),
    });
    const result = await resolver.resolveUser({ headers: request } as FastifyRequest);
    expect(result?.email ?? null).toBe(expected);
    if (expected === "owner@local") {
      const rows = await database.sql`SELECT is_admin FROM users WHERE email = 'owner@local'`;
      expect(rows[0]?.is_admin).toBe(true);
    }
    if (setup.environment === "production" && !("tailscale_auth_enabled" in setup)) {
      const configProvider = configWith({ environment: "production", google_client_id: "", auth_bearer_token: "service-token" });
      const jwt = { issueToken: async () => "unused", verifyToken: async () => null };
      const app = Fastify();
      registerProductionAuthGuard(app, { resolveTokenAccess: createLiveAuthTokenResolver({ configProvider, jwt, nodeCredentials: null }) });
      registerSessionSnapshotRoutes(app, { snapshotService: { listSessions: async () => ({ sessions: [] }) as never } });
      try { expect((await app.inject({ method: "GET", url: "/api/sessions" })).statusCode).toBe(401); }
      finally { await app.close(); }
    }
  });
  it("warns when production has no login method", () => {
    const warnings: string[] = [];
    warnWhenProductionHasNoLogin({ environment: "production" }, message => warnings.push(message));
    expect(warnings).toHaveLength(1);
  });
});

describe("existing non-admin folder access", () => {
  const folders = [
    { id: "parent", name: "Parent", parentFolderId: null },
    { id: "child", name: "Child", parentFolderId: "parent" },
    { id: "other", name: "Other", parentFolderId: null },
  ];
  const rows = upgradeMatrix.folders.setup.map((setup, index) => ({ setup: [...setup], request: upgradeMatrix.folders.request, expected: upgradeMatrix.folders.expected[index]! }));

  it.each(rows)("preserves allowed folders $setup", async ({ setup, request, expected }) => {
    await database.sql`DELETE FROM users WHERE email = 'member@example.test'`;
    await database.sql`INSERT INTO users (email) VALUES ('member@example.test')`;
    for (const f of folders) await database.sql`INSERT INTO folders(id,name,parent_folder_id,created_by_user_id)
      SELECT ${f.id},${f.name},${f.parentFolderId},id FROM users WHERE email='owner@local' ON CONFLICT DO NOTHING`;
    if (setup.length) {
      await database.sql`INSERT INTO roles(name,migration_owner_user_id) SELECT 'Migrated',id FROM users WHERE email='member@example.test'`;
      await database.sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level)
        SELECT id,'folder',${setup[0]!},'manage' FROM roles WHERE name='Migrated'`;
    }
    await database.sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT r.id,'user',u.id FROM users u, roles r WHERE u.email='member@example.test'
        AND (r.migration_owner_user_id=u.id OR (${!setup.length} AND r.system_key='default_users'))`;
    const repository = createLiveAdminUsersRepository({
      sqlResolver: { resolveSql: async () => database.sql } as never,
    });
    const provider = createLiveDashboardAccessProvider({
      repository, nodeCredentials: null, cacheTtlMs: 0,
      configProvider: configWith({ environment: "production", dashboard_admin_password: "password" }),
      jwt: { issueToken: async () => "unused", verifyToken: async () => ({ email: "member@example.test" }) },
    });
    const access = await provider.resolveAccess({ headers: { cookie: "soul_dashboard_auth=test" } } as FastifyRequest);
    expect(folderPolicy(access)?.allows("parent","manage")).toBe(true);
    expect(folderPolicy(access)?.allows(null,"manage")).toBe(!setup.length);
    expect(request.map(id => isBoardFolderAllowed(normalizeBoardAccess(access), folders, id))).toEqual(expected);
    const app = Fastify();
    registerFolderRoutes(app, { nodeCredentials: null, accessProvider: provider,
      provider: { listFolders: async () => folders, listSessionAssignments: async () => ({}) },
      cardServiceProvider: async () => ({ getFolder: async (id: string) => ({ folder: { id }, cards: [] }) }) as never });
    try {
      const headers = { cookie: "soul_dashboard_auth=test" };
      const response = await app.inject({ method: "GET", url: "/api/folders", headers });
      expect(response.statusCode).toBe(200);
      expect(response.json().folders.map((folder: { id: string }) => folder.id)).toEqual(request.filter((_, index) => expected[index]));
      expect((await app.inject({ method: "GET", url: "/api/folders/other", headers })).statusCode).toBe(expected[2] ? 200 : 403);
    } finally { await app.close(); }
  });
});

function configWith(values: Record<string, unknown>) {
  return testConfig({ ...values, system_bearer_token: "system" });
}
