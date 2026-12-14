import { createHash } from "node:crypto";
import Fastify, { type FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isBoardFolderAllowed, normalizeBoardAccess } from "../src/board/board_access.js";
import { createLocalOwnerEnsurer, warnWhenProductionHasNoLogin } from "../src/auth/first_login_access.js";
import { registerAuthRoutes } from "../src/auth/auth_routes.js";
import { registerPageBrowserRoutes } from "../src/page/page_browser_routes.js";
import { createLiveAuthenticatedUserResolvers } from "../src/runtime/live_authenticated_user_resolver.js";
import { createActiveAuthUserAuthorizer, createLiveAuthJwtHelper, createLiveAuthTokenResolver } from "../src/runtime/live_auth_route_provider.js";
import { registerProductionAuthGuard } from "../src/runtime/production_auth_guard.js";
import { registerFolderRoutes } from "../src/folders/folder_routes.js";
import { registerMarkdownDocumentRoutes } from "../src/board/markdown_document_routes.js";
import { registerSessionSnapshotRoutes } from "../src/session/session_snapshot_routes.js";
import { registerAdminSettingsRoutes } from "../src/admin/admin_settings_routes.js";
import { createLiveAdminUsersRepository } from "../src/runtime/live_admin_users_route_provider.js";
import { createLiveDashboardAccessProvider } from "../src/runtime/live_dashboard_access_provider.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { configWith } from "./orch_test_config.js";

let database: IsolatedPostgres;
beforeAll(async () => { database = await openIsolatedPostgres(); }, 60_000);
afterAll(async () => { await database?.cleanup(); }, 60_000);

// §1.11: one editable setup/request/expected entry per upgrade scenario.
const upgradeMatrix = {
  password: { setup: "password", request: "/api/auth/password-login", expected: "owner@local" },
  tailscale: {
    setup: { environment: "production", tailscale_auth_enabled: true, tailscale_allowed_login: "owner@example.test" },
    request: [{ "tailscale-user-login": "owner@example.test" }, { "tailscale-user-login": "other@example.test" }, { "tailscale-user-login": "owner@example.test", "tailscale-funnel-request": "?1" }],
    expected: ["owner@example.test", null, null],
  },
  noLogin: { setup: ["development", "production"], request: {}, expected: ["owner@local", null] },
  google: { setup: "google", request: "/api/auth/google/callback?code=code&state=test-state", expected: "google@example.test" },
  googleNoRow: { install: "Google with only owner@local", before: "login succeeds with empty restricted access", after: "login refused with no_user", recovery: "temporarily disable legacy Google, configure password and JWT, sign in as owner@local and add the user, or register Google as OIDC after PR 4" },
  folders: { setup: [["parent"], []], request: ["parent", "child", "other"], expected: [[true, true, false], [true, true, true]] },
  pagesAndWorker: { setup: "pages@example.test", request: "/api/pages", expected: "existing-page" },
} as const;

describe("existing dashboard login and Pages", () => {
  const rows = [upgradeMatrix.password, upgradeMatrix.google];

  it("refuses a Google email without a user row and issues no cookie", async () => {
    const isolated = await openIsolatedPostgres();
    const app = Fastify();
    try {
      await isolated.sql`INSERT INTO users (email, is_admin) VALUES ('owner@local', true)`;
      const repository = createLiveAdminUsersRepository({ sqlResolver: { resolveSql: async () => isolated.sql } as never });
      const configProvider = configWith({ environment: "production", google_client_id: "client", allowed_email: "missing@example.test", jwt_secret: "test-secret" });
      const jwt = createLiveAuthJwtHelper({ configProvider });
      registerAuthRoutes(app, {
        configProvider: { getConfig: () => ({ loginMode: "google", devModeEnabled: false, dashboardAdminPasswordSha256: "", googleClientId: "client", googleClientSecret: "secret", callbackUrl: "/api/auth/google/callback", jwtSecretConfigured: true }) },
        jwt, authorizeUser: createActiveAuthUserAuthorizer(configProvider, repository), resolveTokenAccess: async () => ({ ok: true }),
        nativeVerifier: async () => ({}), httpClient: { post: async () => ({ statusCode: 200, body: { access_token: "test" } }), get: async () => ({ statusCode: 200, body: { email: "missing@example.test" } }) },
      });
      const response = await app.inject({ url: "/api/auth/google/callback?code=code&state=test-state", headers: { cookie: "soul_oauth_state=test-state" } });
      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toContain("error=no_user");
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect((await isolated.sql`SELECT email FROM users`)).toEqual([{ email: "owner@local" }]);
    } finally { await app.close(); await isolated.cleanup(); }
  }, 60_000);

  it.each(rows)("$setup login keeps its identity", async ({ setup, request, expected }) => {
    if (setup === "password") await database.sql`DELETE FROM users WHERE email = 'owner@local'`;
    else await database.sql`INSERT INTO users (email, is_admin) VALUES (${expected}, true) ON CONFLICT (email) DO NOTHING`;
    const repository = createLiveAdminUsersRepository({ sqlResolver: { resolveSql: async () => database.sql } as never });
    const configProvider = configWith({ jwt_secret: "test-secret", environment: "production", google_client_id: setup === "google" ? "client" : "", dashboard_admin_password: setup === "password" ? "password" : "" });
    const jwt = createLiveAuthJwtHelper({ configProvider });
    const users = createLiveAuthenticatedUserResolvers({ configProvider, jwt });
    const access = createLiveDashboardAccessProvider({ configProvider, jwt, repository, nodeCredentials: null });
    const app = Fastify();
    registerProductionAuthGuard(app, { resolveTokenAccess: createLiveAuthTokenResolver({ configProvider, jwt, nodeCredentials: null }) });
    registerAuthRoutes(app, {
      configProvider: { getConfig: () => ({ loginMode: setup, devModeEnabled: false,
        dashboardAdminPasswordSha256: createHash("sha256").update("password").digest("hex"),
        googleClientId: "client", googleClientSecret: "secret", callbackUrl: "/api/auth/google/callback", jwtSecretConfigured: true }) },
      jwt, ensureLocalOwner: createLocalOwnerEnsurer({ resolveSql: async () => database.sql } as never),
      userPayloadExtra: access.userPayloadExtra,
      authorizeUser: async user => await repository.findUserByEmail(user.email) ? null : "no_user",
      resolveTokenAccess: async () => ({ ok: true }), nativeVerifier: async () => ({}),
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
        : await app.inject({ method: "GET", url: request, headers: { cookie: "soul_oauth_state=test-state" } });
      expect(response.statusCode).toBe(setup === "password" ? 200 : 302);
      const setCookie = response.headers["set-cookie"];
      const cookies = Array.isArray(setCookie) ? setCookie : [setCookie ?? ""];
      const cookie = cookies.find(value => value.startsWith("soul_dashboard_auth="))!.split(";")[0]!;
      const user = await users.resolveUser({ headers: { cookie } } as FastifyRequest);
      expect(user?.email).toBe(expected);
      expect(await access.userPayloadExtra({ email: expected })).toMatchObject({ isAdmin: true });
      if (setup === "password") {
        for (const url of ["/api/folders", "/api/sessions", "/api/cards", "/api/markdown-documents", "/api/admin/settings/session-review-policy"]) {
          expect((await app.inject({ method: "GET", url, headers: { cookie } })).statusCode, url).toBe(200);
        }
      }
    } finally { await app.close(); }
  });

  it("allows an existing non-admin to list Pages", async () => {
    const { setup, request, expected } = upgradeMatrix.pagesAndWorker;
    await database.sql`INSERT INTO users (email, is_admin) VALUES (${setup}, false) ON CONFLICT (email) DO NOTHING`;
    const configProvider = configWith({ jwt_secret: "test-secret", environment: "production", google_client_id: "client" });
    const jwt = createLiveAuthJwtHelper({ configProvider });
    const users = createLiveAuthenticatedUserResolvers({ configProvider, jwt });
    const repository = createLiveAdminUsersRepository({ sqlResolver: { resolveSql: async () => database.sql } as never });
    expect(await repository.findUserByEmail(setup)).toMatchObject({ isAdmin: false });
    const app = Fastify();
    registerProductionAuthGuard(app, { resolveTokenAccess: createLiveAuthTokenResolver({ configProvider, jwt, nodeCredentials: null }) });
    const service = { listPages: async () => ({ items: [{ id: expected }], next_cursor: null }) };
    registerPageBrowserRoutes(app, { service: service as never, reads: service as never, resolveUser: users.resolveUser });
    try {
      const cookie = `soul_dashboard_auth=${await jwt.issueToken({ email: setup })}`;
      const response = await app.inject({ method: "GET", url: request, headers: { cookie } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ items: [{ id: expected }] });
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
    await database.sql`INSERT INTO users (email, is_admin, allowed_folder_ids)
      VALUES ('member@example.test', false, ${setup}::text[])`;
    const repository = createLiveAdminUsersRepository({
      sqlResolver: { resolveSql: async () => database.sql } as never,
    });
    const provider = createLiveDashboardAccessProvider({
      repository, nodeCredentials: null, cacheTtlMs: 0,
      configProvider: configWith({ environment: "production", google_client_id: "test-client" }),
      jwt: { issueToken: async () => "unused", verifyToken: async () => ({ email: "member@example.test" }) },
    });
    const access = await provider.resolveAccess({ headers: { cookie: "soul_dashboard_auth=test" } } as FastifyRequest);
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
