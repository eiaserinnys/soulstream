import Fastify, { type FastifyRequest } from "fastify";
import { createTurnAccess } from "../src/session/turn_access.js";
import { registerMcpHostRoutes } from "../src/mcp/mcp_host_routes.js";
import { createLiveDashboardAccessProvider } from "../src/runtime/live_dashboard_access_provider.js";
import {
  createIdentityAwareAdminUsersRepository,
  createLiveAdminUsersRouteProvider,
} from "../src/runtime/live_admin_users_route_provider.js";
import { registerAdminUsersRoutes } from "../src/admin/admin_users_routes.js";
import { expect, it } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { invitations, invitationHash } from "../src/auth/invitations.js";
import { installAccess } from "../src/auth/install_access.js";

it("guards invitations and counts only reachable people through acceptance", async () => {
  const db = await openIsolatedPostgres();
  try {
    const sql = db.sql;
    const resolver = {
      resolveSql: async () => sql as unknown as LivePostgresSql,
      close: async () => {},
    };
    let password = true,
      legacy = false;
    const access = installAccess(resolver, async () => password);
    const invites = invitations(
      resolver,
      { enabled: async () => password },
      async () => legacy,
    );
    const admin = "admin@example.org",
      email = "guest@example.org";
    await sql`INSERT INTO users(email,is_admin) VALUES ('owner@local',true),(${admin},true) ON CONFLICT(email) DO NOTHING`;
    await expect(invites.create(admin, email)).rejects.toThrow(
      "먼저 비밀번호 로그인을 꺼 주세요",
    );
    await expect(access.checkStartup()).rejects.toThrow(
      "LEGACY_SERVICE_ACCESS=on",
    );
    password = false;
    await access.checkStartup();
    expect(await access.single()).toBe(true);
    await expect(invites.create(admin, email)).rejects.toThrow(
      "EXTERNAL_LOGIN_REQUIRED",
    );
    await sql`INSERT INTO user_identities(user_id,provider,issuer,subject,last_login_at)
      SELECT id,'ldap','directory',email,now() FROM users WHERE email=${admin}`;
    legacy = true;
    await expect(invites.create(admin, email)).rejects.toThrow(
      "LEGACY_SERVICE_ACCESS_ENABLED",
    );
    legacy = false;
    const accept = (token: string, address = email, verified = true) =>
      invites.accept(
        invitationHash(token),
        "oidc",
        "issuer",
        "subject",
        address,
        verified,
      );
    const revoked = await invites.create(admin, email);
    expect(await access.single()).toBe(false);
    await expect(access.checkStartup()).rejects.toThrow("2 active");
    await invites.revoke(String((await invites.list()).invitations[0]!.id), admin);
    expect(await accept(revoked.token)).toBeNull();
    expect(await access.single()).toBe(true);
    const expired = await invites.create(admin, email);
    await sql`UPDATE invitations SET expires_at=now()-interval '1 minute'`;
    expect(await accept(expired.token)).toBeNull();
    expect(await access.single()).toBe(true);
    const earlier = await invites.create(admin, email);
    const { token } = await invites.create(admin, email);
    expect((await invites.list()).invitations).toHaveLength(1);
    expect(await access.count()).toBe(2);
    expect(await accept(earlier.token)).toBeNull();
    expect(await sql`SELECT expires_at=created_at+interval '7 days' AS seven_days
      FROM invitations WHERE token_hash=${invitationHash(token)}`).toEqual([{ seven_days: true }]);
    const [row] =
      await sql`SELECT * FROM invitations WHERE token_hash=${invitationHash(token)}`;
    expect(row).toBeDefined();
    expect(JSON.stringify(row)).not.toContain(token);
    expect(await accept(token, admin)).toBeNull();
    expect(await accept(token, email, false)).toBeNull();
    await sql`INSERT INTO user_email_aliases(email,user_id) SELECT ${email},id FROM users WHERE email=${admin}`;
    expect(await accept(token)).toBeNull();
    await sql`DELETE FROM user_email_aliases WHERE email=${email}`;
    await sql`INSERT INTO users(email) VALUES(${email})`;
    expect(await accept(token)).toBeNull();
    await sql`DELETE FROM users WHERE email=${email}`;
    expect(await accept(token)).toBe(email);
    expect(await sql`SELECT a.action, a.result, u.email FROM audit_entries a JOIN users u ON u.id = a.user_id
      WHERE a.action = 'invitation.accept'`).toEqual([{ action: "invitation.accept", result: "allowed", email }]);
    expect(await accept(token)).toBeNull();
    expect(
      await sql`SELECT u.is_admin,i.subject FROM users u JOIN user_identities i ON u.id=i.user_id WHERE u.email=${email}`,
    ).toEqual([{ is_admin: false, subject: "subject" }]);
    expect(await access.count()).toBe(2);
    await sql`UPDATE users SET disabled=true WHERE email=${email}`;
    expect(await access.count()).toBe(1);
    expect(await access.count(email)).toBe(2);
    await sql`DELETE FROM users WHERE email=${email}`;
    expect(await accept(earlier.token)).toBeNull();
    await sql`INSERT INTO user_identities(user_id,provider,issuer,subject) SELECT id,'oidc','issuer','owner' FROM users WHERE email='owner@local'`;
    await expect(access.checkStartup()).rejects.toThrow("2 active");
  } finally {
    await db.cleanup();
  }
}, 120000);

it("rechecks all three legacy paths and Tailscale against live SQL without restarting", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  try {
    const sql = db.sql;
    const resolver = {
      resolveSql: async () => sql as unknown as LivePostgresSql,
      close: async () => {},
    };
    let configured = false;
    const access = installAccess(resolver, async () => configured);
    const single = access.single;
    const admin = "admin@example.org";
    await sql`INSERT INTO users(email,is_admin) VALUES(${admin},true)`;
    const request = {
      headers: { authorization: "Bearer service" },
      routeOptions: { url: "/test" },
      method: "GET",
    } as FastifyRequest;
    const dashboard = createLiveDashboardAccessProvider({
      single,
      configProvider: {
        getConfig: async () => ({
          legacy_service_access: "on",
          auth_bearer_token: "service",
          environment: "production",
          tailscale_auth_enabled: true,
          tailscale_allowed_login: admin,
        }),
      },
      repository: { findUserByEmail: async () => ({ isAdmin: true }) },
      nodeCredentials: null,
    } as never);
    const tailscale = () =>
      dashboard.resolveAccess({
        headers: { "tailscale-user-login": admin },
      } as unknown as FastifyRequest);
    await sql`INSERT INTO users(email) VALUES('owner@local') ON CONFLICT DO NOTHING`;
    await access.checkStartup();
    expect((await tailscale()).restricted).toBe(false);
    configured = true;
    await expect(tailscale()).rejects.toThrow();
    await expect(access.checkStartup()).rejects.toThrow("2 active");
    configured = false;
    await sql`INSERT INTO user_identities(user_id,provider,issuer,subject) SELECT id,'ldap','issuer','owner' FROM users WHERE email='owner@local'`;
    await expect(tailscale()).rejects.toThrow();
    await expect(access.checkStartup()).rejects.toThrow("2 active");
    await sql`DELETE FROM user_identities WHERE subject='owner'`;
    const turn = createTurnAccess({
      single,
      legacyServiceAccess: "on",
      auth: { configuredToken: "service", nodeCredentials: null },
      read: async () => ({}),
    } as never);
    registerMcpHostRoutes(app, {
      single,
      legacyServiceAccess: "on",
      authBearerToken: "service",
      nodeCredentials: null,
      cluster: {
        nodes: { snapshotService: { listNodes: () => ({ nodes: [] }) } },
      },
    } as never);
    const mcp = () =>
      app.inject({
        method: "POST",
        url: "/api/mcp/host/list_nodes",
        headers: { authorization: "Bearer service" },
        payload: {
          args: {},
          context: { principal: "internal", node_id: "local" },
        },
      });
    let recovery = false;
    const invites = invitations(
      resolver,
      { enabled: async () => recovery },
      async () => recovery,
    );
    const repository = createIdentityAwareAdminUsersRepository({
      sqlResolver: resolver,
    });
    let on = true;
    const provider = createLiveAdminUsersRouteProvider({
      repository,
      currentEmail: request => request.headers["x-test-email"] as string | undefined,
      isAdminEmail: email => email === admin,
      listFolders: async () => [],
      broadcastAccessChange: () => {},
      checkEnable: (email) => access.checkEnable(email, on),
    });
    registerAdminUsersRoutes(app, { provider, invitations: invites });
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/admin/users",
          headers: { "x-test-email": admin },
          payload: { email: "blocked@example.org" },
        })
      ).statusCode,
    ).toBe(404);
    expect(await access.count()).toBe(1);
    expect((await tailscale()).restricted).toBe(false);
    await sql`INSERT INTO user_identities(user_id,provider,issuer,subject,last_login_at) SELECT id,'ldap','issuer','admin',now() FROM users WHERE email=${admin}`;
    await invites.create(admin, "another@example.org");
    await expect(tailscale()).rejects.toThrow();
    const pending = (await invites.list()).invitations[0]!;
    recovery = true;
    await sql`DELETE FROM user_identities WHERE provider='ldap' AND subject='admin'`;
    const revoke = (email?: string) => app.inject({
      method: "DELETE",
      url: "/api/admin/invitations/" + pending.id,
      headers: email ? { "x-test-email": email } : {},
    });
    expect((await revoke()).statusCode).toBe(401);
    expect((await revoke("non-admin@example.org")).statusCode).toBe(403);
    expect((await invites.list()).invitations).toHaveLength(1);
    expect((await revoke(admin)).statusCode).toBe(200);
    expect((await invites.list()).invitations).toHaveLength(0);
    expect((await tailscale()).restricted).toBe(false);
    expect((await dashboard.resolveAccess(request)).restricted).toBe(false);
    expect((await turn(request, "target")).access.restricted).toBe(false);
    expect((await mcp()).statusCode).toBe(200);
    await sql`INSERT INTO users(email) VALUES('guest@example.org')`;
    expect((await dashboard.resolveAccess(request)).restricted).toBe(true);
    await expect(turn(request, "target")).rejects.toThrow(
      "Session access denied",
    );
    expect((await mcp()).statusCode).toBe(403);
    await sql`UPDATE users SET disabled=true WHERE email='guest@example.org'`;
    expect((await tailscale()).restricted).toBe(false);
    const patch = () =>
      app.inject({
        method: "PATCH",
        url: "/api/admin/users/guest@example.org",
        headers: { "x-test-email": admin },
        payload: { disabled: false, displayName: "New", isAdmin: true },
      });
    const blocked = await patch();
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().code).toBe("LEGACY_SERVICE_ACCESS_ENABLED");
    expect(
      await sql`SELECT disabled,display_name,is_admin FROM users WHERE email='guest@example.org'`,
    ).toEqual([{ disabled: true, display_name: null, is_admin: false }]);
    on = false;
    expect((await patch()).statusCode).toBe(200);
    expect(await access.count()).toBe(2);
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 120000);
