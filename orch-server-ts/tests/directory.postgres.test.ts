import { invitations } from "../src/auth/invitations.js";
import Fastify from "fastify";
import { registerAuthRoutes } from "../src/auth/auth_routes.js";
import { expect, it, vi } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createDirectory } from "../src/auth/directory.js";
import { createPasswordLoginSettings } from "../src/settings/password_login_settings.js";

it("binds as the active user, resolves nested groups and reconciles only directory grants", async () => {
  const db = await openIsolatedPostgres();
  try {
    const sql = db.sql;
    const resolver = { resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {} };
    let email = "admin@example.com",
      nested = true;
    const bind = vi.fn(async (_name: string, password: string) => {
      if (password !== "valid") throw Error();
    });
    const search = vi.fn(async (_base: string, { filter }: { filter: string }) => ({
      searchEntries: filter.includes("1941")
        ? nested
          ? [{ dn: "CN=Team" }]
          : []
        : [{ dn: "CN=Admin", uid: "42", mailbox: email, memberships: ["CN=Direct"] }],
    }));
    const invites = invitations(resolver, {enabled:async()=>false}, async()=>false);
    const directory = createDirectory(resolver, () => ({ bind, search, unbind: async () => {} }), invites);
    const app = Fastify();
    registerAuthRoutes(app, {
      directory,
      configProvider: {
        getConfig: () => ({
          loginMode: "none",
          devModeEnabled: false,
          dashboardAdminPasswordSha256: "",
          jwtSecretConfigured: true,
        }),
      },
      jwt: { issueToken: async () => "session", verifyToken: async () => null },
      httpClient: {
        get: async () => ({ statusCode: 500, body: null }),
        post: async () => ({ statusCode: 500, body: null }),
      },
      resolveTokenAccess: async () => ({ ok: true }),
    });
    const post = () =>
      app.inject({
        method: "POST",
        url: "/api/auth/ldap-login",
        payload: { username: "admin@example.com", password: "valid" },
      });
    expect((await post()).statusCode).toBe(404);
    const login = (password = "valid", username = "admin@example.com") => directory.login(username, password);
    expect(await login()).toBeNull();
    expect(bind).not.toHaveBeenCalled();
    const [user] = await sql`INSERT INTO users(email,disabled) VALUES (${email},false) RETURNING id`;
    const groups = await sql`INSERT INTO groups(name) VALUES ('Manual'),('LDAP'),('SSO') RETURNING id`;
    await sql`INSERT INTO group_members(user_id,group_id) VALUES (${user!.id},${groups[0]!.id})`;
    const url = "ldaps://dc.example.com";
    await directory.save({
      config: {
        enabled: true,
        url,
        base: "dc=example,dc=com",
        upn: "principal",
        account: "login",
        mail: "mailbox",
        subject: "uid",
        memberOf: "memberships",
        chain: true,
      },
      mappings: groups.map(({ id }, i) => ({
        source_kind: i === 2 ? "oidc" : "ldap",
        issuer: i === 2 ? "https://id.example.com" : url,
        external_group: ["CN=Direct", "CN=Team", "staff"][i]!,
        group_id: id,
      })),
    }, email);
    expect(await sql`SELECT user_id, result, reason FROM audit_entries WHERE action = 'directory.settings.save'`).toEqual([
      { user_id: user?.id, result: "allowed", reason: null },
    ]);
    expect(await login("bad")).toBeNull();
    expect(await login()).toBe(email);
    expect(search.mock.calls[0]![1].filter).toContain("principal=admin@example.com");
    expect(search.mock.calls[1]![1].filter).toContain("member:1.2.840.113556.1.4.1941:=CN=Admin");
    expect(await login("valid", "EXAMPLE\\admin")).toBe(email);
    expect(bind).toHaveBeenCalledWith("EXAMPLE\\admin", "valid");
    expect(search.mock.calls[2]![1].filter).toContain("login=admin");
    expect(
      (await sql`SELECT last_login_at FROM user_identities WHERE provider='ldap'`)[0]!.last_login_at,
    ).toBeTruthy();
    expect(bind).toHaveBeenCalledWith("CN=Admin", "valid");
    expect((await post()).headers["set-cookie"]).toContain("soul_dashboard_auth=session");
    await app.close();
    expect(await createPasswordLoginSettings(resolver, async () => true).set(false, email)).toBe(true);
    const sync = (values: string[]) => directory.sync(email, "oidc", "https://id.example.com", values);
    const members = async () =>
      (await sql`SELECT name,source FROM group_members JOIN groups ON groups.id=group_id ORDER BY name`).map(
        (r) => r.name + ":" + r.source,
      );
    await sync(["staff"]);
    expect(await members()).toEqual(["LDAP:directory", "Manual:manual", "SSO:directory"]);
    nested = false;
    await login();
    expect(await members()).toEqual(["Manual:manual", "SSO:directory"]);
    await sync([]);
    expect(await members()).toEqual(["Manual:manual"]);
    await sql`UPDATE users SET disabled=true WHERE id=${user!.id}`;
    expect(await login()).toBeNull();
    await sql`DELETE FROM user_identities WHERE user_id=${user!.id}`;
    email = "unknown@example.com";
    expect(await login()).toBeNull();
    await sql`INSERT INTO users(email,is_admin) VALUES ('inviter@example.com',true)`;
    await sql`INSERT INTO user_identities(user_id,provider,issuer,subject,last_login_at) SELECT id,'ldap','directory','inviter',now() FROM users WHERE email='inviter@example.com'`;
    const {token} = await invites.create("inviter@example.com", email);
    expect(await directory.login(email,"bad",token)).toBeNull();
    expect(await directory.login(email,"valid",token)).toBe(email);
    expect(await directory.login(email,"valid",token)).toBeNull();
  } finally {
    await db.cleanup();
  }
}, 120000);
