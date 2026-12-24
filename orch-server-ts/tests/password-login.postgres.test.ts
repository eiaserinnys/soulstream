import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { registerAuthRoutes } from "../src/auth/auth_routes.js";
import { createOidcIdentityRepository } from "../src/auth/oidc_identity_repository.js";
import { createOidcProviderRepository } from "../src/auth/oidc_provider_repository.js";
import { verifyServiceBearerAuthorization } from "../src/auth/service_bearer.js";
import { createPasswordLoginSettings, requirePasswordLoginDisabled } from "../src/settings/password_login_settings.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { createDefaultCentralRuntimeConfig } from "../src/system/runtime_config_schema.js";

describe("password login switch", () => {
  let db: IsolatedPostgres;
  beforeAll(async () => { db = await openIsolatedPostgres(); }, 120000);
  afterAll(async () => { if (db) await db.cleanup(); }, 30000);
  it("guards the acting administrator, service status, invitations and recovery", async () => {
    const resolver = { resolveSql: async () => db.sql as unknown as LivePostgresSql, close: async () => {} };
    let passwordConfigured = true;
    const settings = createPasswordLoginSettings(resolver, async () => passwordConfigured);
    await db.sql`INSERT INTO users (email, disabled) VALUES ('admin@example.com', false), ('other@example.com', false)`;
    const app = Fastify();
    registerAuthRoutes(app, {
      oidc: { providers: createOidcProviderRepository(resolver), identities: createOidcIdentityRepository(resolver), jwt: { issueToken: async () => "jwt", verifyToken: async () => null }, admin: { currentEmail: request => request.headers.cookie === "admin" ? "admin@example.com" : null, isAdminEmail: () => true }, canChangeProvider: settings.canChangeProvider },
      configProvider: { getConfig: () => ({ loginMode: "password", devModeEnabled: false, dashboardAdminPasswordSha256: createHash("sha256").update("secret").digest("hex"), jwtSecretConfigured: true }) },
      jwt: { issueToken: async () => "jwt", verifyToken: async () => null },
      httpClient: { get: async () => ({ statusCode: 500, body: null }), post: async () => ({ statusCode: 500, body: null }) },
      resolveTokenAccess: async () => ({ ok: true }),
      passwordSettings: { ...settings, admin: { currentEmail: request => request.headers.cookie === "admin" ? "admin@example.com" : null, isAdminEmail: () => true }, serviceAuthorized: async request => verifyServiceBearerAuthorization(request.headers.authorization, { configuredToken: "service-secret", nodeCredentials: null }).ok },
    });
    const put = () => app.inject({ method: "PUT", url: "/api/admin/auth/password-login", headers: { cookie: "admin" }, payload: { password_login_enabled: false } });
    try {
      expect(await settings.enabled()).toBe(true);
      expect((await app.inject({method:"POST",url:"/api/auth/ldap-login",payload:{}})).statusCode).toBe(404);
      await expect(requirePasswordLoginDisabled(settings)).rejects.toThrow("먼저 비밀번호 로그인을 꺼 주세요");
      expect((await put()).statusCode).toBe(409);
      await db.sql`INSERT INTO oidc_providers (name, issuer, client_id, client_secret, enabled) VALUES ('example', 'https://example.test', 'client', 'secret', true)`;
      await db.sql`INSERT INTO user_identities (user_id, provider, issuer, subject, last_login_at) SELECT id, 'oidc', 'https://example.test', 'other', NOW() FROM users WHERE email = 'other@example.com'`;
      expect((await put()).statusCode).toBe(409);
      await db.sql`INSERT INTO user_identities (user_id, provider, issuer, subject) SELECT id, 'oidc', 'https://example.test', 'admin' FROM users WHERE email = 'admin@example.com'`;
      expect((await put()).statusCode).toBe(409);
      await db.sql`UPDATE user_identities SET last_login_at = NOW() WHERE subject = 'admin'`;
      await db.sql`UPDATE oidc_providers SET enabled = false`;
      expect((await put()).statusCode).toBe(409);
      await db.sql`UPDATE oidc_providers SET enabled = true`;
      expect((await put()).statusCode).toBe(200);
      const [provider] = await db.sql`SELECT id FROM oidc_providers`;
      await db.sql`INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by) VALUES ('password_login_enabled', ${db.sql.json({ enabled: true })}, 1, NOW(), 'test') ON CONFLICT (setting_key) DO UPDATE SET value = EXCLUDED.value`;
      passwordConfigured = false;
      expect((await app.inject({ method: "GET", url: "/api/admin/auth/password-login", headers: { cookie: "admin" } })).json()).toEqual({ password_login_enabled: false, password_configured: false });
      const beforeSetting = await db.sql`SELECT value FROM system_settings WHERE setting_key = 'password_login_enabled'`;
      const enable = await app.inject({ method: "PUT", url: "/api/admin/auth/password-login", headers: { cookie: "admin" }, payload: { password_login_enabled: true } });
      expect(enable.statusCode).toBe(409);
      expect(enable.json().detail).toContain("DASHBOARD_ADMIN_PASSWORD");
      expect(await db.sql`SELECT value FROM system_settings WHERE setting_key = 'password_login_enabled'`).toEqual(beforeSetting);
      expect((await app.inject({ method: "GET", url: "/api/internal/auth/password-status", headers: { authorization: "Bearer service-secret" } })).json()).toEqual({ password_login_enabled: false });
      expect((await app.inject({ method: "DELETE", url: `/api/admin/oidc-providers/${provider!.id}`, headers: { cookie: "admin" } })).statusCode).toBe(409);
      passwordConfigured = true;
      await put();
      expect(await settings.canChangeProvider('admin@example.com', String(provider!.id))).toBe(false);
      expect((await app.inject({ method: "DELETE", url: `/api/admin/oidc-providers/${provider!.id}`, headers: { cookie: "admin" } })).statusCode).toBe(409);
      await expect(requirePasswordLoginDisabled(settings)).resolves.toBeUndefined();
      expect((await app.inject({ method: "POST", url: "/api/auth/password-login", payload: { password: "secret" } })).statusCode).toBe(404);
      for (const headers of [{}, { cookie: "admin" }, { authorization: "Bearer wrong" }]) expect((await app.inject({ method: "GET", url: "/api/internal/auth/password-status", headers })).statusCode).toBe(401);
      expect((await app.inject({ method: "GET", url: "/api/internal/auth/password-status", headers: { authorization: "Bearer service-secret" } })).json()).toEqual({ password_login_enabled: false });
      const beforeUsers = await db.sql`SELECT * FROM users ORDER BY email`;
      const beforeIdentities = await db.sql`SELECT * FROM user_identities ORDER BY subject`;
      const root = fileURLToPath(new URL("../..", import.meta.url));
      await db.sql`DELETE FROM system_settings WHERE setting_key = 'central_runtime_config'`;
      expect(() => execFileSync("corepack", ["pnpm", "--filter", "orch-server-ts", "auth:enable-password"], { cwd: root, env: { ...process.env, DATABASE_URL: db.url, DASHBOARD_ADMIN_PASSWORD: "secret", SOULSTREAM_ENV_FILE: "/nonexistent" }, encoding: "utf8", stdio: "pipe" })).toThrow(/DASHBOARD_ADMIN_PASSWORD must be configured/);
      const centralWithoutPassword = createDefaultCentralRuntimeConfig();
      await db.sql`INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by) VALUES ('central_runtime_config', ${db.sql.json(centralWithoutPassword)}, 1, NOW(), 'test') ON CONFLICT (setting_key) DO UPDATE SET value = EXCLUDED.value`;
      expect(() => execFileSync("corepack", ["pnpm", "--filter", "orch-server-ts", "auth:enable-password"], { cwd: root, env: { ...process.env, DATABASE_URL: db.url, DASHBOARD_ADMIN_PASSWORD: "secret", SOULSTREAM_ENV_FILE: "/nonexistent" }, encoding: "utf8", stdio: "pipe" })).toThrow(/DASHBOARD_ADMIN_PASSWORD must be configured/);
      const centralWithPassword = createDefaultCentralRuntimeConfig();
      centralWithPassword.authBoundary.dashboardAdminPassword = "secret";
      await db.sql`UPDATE system_settings SET value = ${db.sql.json(centralWithPassword)}, version = version + 1 WHERE setting_key = 'central_runtime_config'`;
      const output = execFileSync("corepack", ["pnpm", "--filter", "orch-server-ts", "auth:enable-password"], { cwd: root, env: { ...process.env, DATABASE_URL: db.url, DASHBOARD_ADMIN_PASSWORD: "", SOULSTREAM_ENV_FILE: "/nonexistent" }, encoding: "utf8" });
      expect(output).toContain("Password login enabled.");
      expect(await settings.enabled()).toBe(true);
      expect((await app.inject({ method: "GET", url: "/api/internal/auth/password-status", headers: { authorization: "Bearer service-secret" } })).json()).toEqual({ password_login_enabled: true });
      expect(await db.sql`SELECT * FROM users ORDER BY email`).toEqual(beforeUsers);
      expect(await db.sql`SELECT * FROM user_identities ORDER BY subject`).toEqual(beforeIdentities);
    } finally { await app.close(); }
  }, 120000);
});
