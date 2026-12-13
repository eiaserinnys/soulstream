import type { FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isBoardFolderAllowed } from "../src/board/board_access.js";
import { createLocalOwnerEnsurer } from "../src/auth/first_login_access.js";
import { createLiveAuthenticatedUserResolvers } from "../src/runtime/live_authenticated_user_resolver.js";
import { createLiveAdminUsersRepository } from "../src/runtime/live_admin_users_route_provider.js";
import { createLiveDashboardAccessProvider } from "../src/runtime/live_dashboard_access_provider.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { configWith } from "./orch_test_config.js";

let database: IsolatedPostgres;
beforeAll(async () => { database = await openIsolatedPostgres(); }, 60_000);
afterAll(async () => { await database?.cleanup(); }, 60_000);

describe("existing login identities", () => {
  const rows = [
    { name: "Tailscale allowed", setup: { environment: "production", tailscale_auth_enabled: true, tailscale_allowed_login: "owner@example.test" }, request: { "tailscale-user-login": "owner@example.test" }, expected: "owner@example.test" },
    { name: "Tailscale other user", setup: { environment: "production", tailscale_auth_enabled: true, tailscale_allowed_login: "owner@example.test" }, request: { "tailscale-user-login": "other@example.test" }, expected: null },
    { name: "Tailscale Funnel", setup: { environment: "production", tailscale_auth_enabled: true, tailscale_allowed_login: "owner@example.test" }, request: { "tailscale-user-login": "owner@example.test", "tailscale-funnel-request": "?1" }, expected: null },
    { name: "development without login", setup: { environment: "development" }, request: {}, expected: "owner@local" },
    { name: "production without login", setup: { environment: "production" }, request: {}, expected: null },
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
  });
});

describe("existing non-admin folder access", () => {
  const folders = [
    { id: "parent", parentFolderId: null },
    { id: "child", parentFolderId: "parent" },
    { id: "other", parentFolderId: null },
  ];
  const rows = [
    { setup: ["parent"], request: ["parent", "child", "other"], expected: [true, true, false] },
    { setup: [], request: ["parent", "child", "other"], expected: [true, true, true] },
  ];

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
    expect(request.map(id => isBoardFolderAllowed(access, folders, id))).toEqual(expected);
  });
});
