import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOidcIdentityRepository } from "../src/auth/oidc_identity_repository.js";
import { createOidcProviderRepository } from "../src/auth/oidc_provider_repository.js";
import type { LiveDbSqlResolver, LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import Fastify from "fastify";
import { registerSystemConfigRoutes } from "../src/system/system_config_routes.js";

describe("OIDC identity and provider storage", () => {
  let db: IsolatedPostgres;
  let resolver: LiveDbSqlResolver;
  beforeAll(async () => {
    db = await openIsolatedPostgres();
    resolver = { resolveSql: async () => db.sql as unknown as LivePostgresSql, close: async () => {} };
    await db.sql`INSERT INTO users (email, disabled) VALUES ('alice@example.com', false), ('disabled@example.com', true)`;
  }, 120000);
  afterAll(async () => { if (db) await db.cleanup(); }, 30000);

  it("links only verified active users and subsequently resolves by issuer and subject", async () => {
    const identities = createOidcIdentityRepository(resolver);
    const issuer = "https://issuer.example";
    expect(await identities.login(issuer, "unverified", "alice@example.com", false)).toBeNull();
    expect(await identities.login(issuer, "unknown", "unknown@example.com", true)).toBeNull();
    expect(await identities.login(issuer, "disabled", "disabled@example.com", true)).toBeNull();
    expect(await identities.login(issuer, "alice", "ALICE@example.com", true)).toBe("alice@example.com");
    expect(await identities.login(issuer, "alice", undefined, false)).toBe("alice@example.com");
    expect(await identities.login("https://other.example", "alice", undefined, false)).toBeNull();
    const rows = await db.sql`SELECT last_login_at FROM user_identities WHERE subject = 'alice'`;
    expect(rows[0]?.last_login_at).toBeTruthy();
    await db.sql`UPDATE users SET disabled = true WHERE email = 'alice@example.com'`;
    expect(await identities.login(issuer, "alice", "alice@example.com", true)).toBeNull();
  });

  it("keeps credentials out of provider list and mutation responses", async () => {
    const providers = createOidcProviderRepository(resolver);
    const created = await providers.create({ name: "Example", issuer: "https://example.com", clientId: "client", clientSecret: "private-value", enabled: true });
    expect(JSON.stringify(created)).not.toContain("private-value");
    expect(JSON.stringify(await providers.list())).not.toContain("private-value");
    const genericSettings = await db.sql`SELECT * FROM system_settings`;
    expect(JSON.stringify(genericSettings)).not.toContain("private-value");
    const app = Fastify();
    registerSystemConfigRoutes(app, { provider: { getSystemPortrait: async () => undefined, listConnectedNodes: () => [] }, httpClient: async () => ({ statusCode: 404 }) });
    try {
      const response = await app.inject({ method: "GET", url: "/api/config/settings" });
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain("private-value");
    } finally { await app.close(); }
    expect((await providers.getCredentials(created.id))?.clientSecret).toBe("private-value");
  });
});
