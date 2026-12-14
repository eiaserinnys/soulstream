import { createSign, generateKeyPairSync } from "node:crypto";
import Fastify from "fastify";
import { customFetch } from "openid-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerOidcRoutes } from "../src/auth/oidc_routes.js";
import { createOidcProviderRepository } from "../src/auth/oidc_provider_repository.js";
import { createOidcIdentityRepository } from "../src/auth/oidc_identity_repository.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";

describe("OIDC login against a mock issuer and PostgreSQL", () => {
  let db: IsolatedPostgres;
  beforeAll(async () => { db = await openIsolatedPostgres(); }, 120000);
  afterAll(async () => { if (db) await db.cleanup(); }, 30000);

  it("links verified active users, rejects others and reuses the linked subject", async () => {
    await db.sql`INSERT INTO users (email, disabled) VALUES ('alice@example.com', false), ('disabled@example.com', true)`;
    const resolver = { resolveSql: async () => db.sql } as never;
    const providers = createOidcProviderRepository(resolver);
    const identities = createOidcIdentityRepository(resolver);
    const issuer = "https://issuer.example";
    const provider = await providers.create({ name: "Example", issuer, clientId: "client", clientSecret: "secret", enabled: true });
    const entraIssuer = "https://login.microsoftonline.com/tenant/v2.0";
    const entra = await providers.create({ name: "Entra", issuer: entraIssuer, clientId: "client", clientSecret: "secret", enabled: true });
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const callbacks: string[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const issuer = String(input).startsWith(entraIssuer) ? entraIssuer : "https://issuer.example";
      if (String(input).endsWith("/.well-known/openid-configuration")) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, userinfo_endpoint: `${issuer}/userinfo`, jwks_uri: `${issuer}/jwks`, response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"] });
      if (String(input) === `${issuer}/userinfo`) return new Response("unavailable", { status: 503 });
      if (String(input) !== `${issuer}/token`) throw new Error("unexpected issuer request");
      const body = new URLSearchParams(String(init?.body));
      callbacks.push(body.get("redirect_uri") ?? "");
      const code = body.get("code");
      const profiles: Record<string, { sub: string; email?: string; email_verified?: boolean; xms_edov?: boolean }> = {
        verified: { sub: "alice", email: "alice@example.com", email_verified: true },
        later: { sub: "alice" },
        unverified: { sub: "unverified", email: "alice@example.com", email_verified: false },
        unknown: { sub: "unknown", email: "unknown@example.com", email_verified: true },
        disabled: { sub: "disabled", email: "disabled@example.com", email_verified: true },
        edov: { sub: "edov", email: "alice@example.com", xms_edov: true },
        edovFalse: { sub: "edovFalse", email: "alice@example.com", xms_edov: false },
        edovMissing: { sub: "edovMissing", email: "alice@example.com" },
      };
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const now = Math.floor(Date.now() / 1000);
      const data = `${encode({ alg: "RS256" })}.${encode({ iss: issuer, aud: "client", iat: now, exp: now + 600, ...profiles[code ?? ""] })}`;
      const signature = createSign("RSA-SHA256").update(data).sign(privateKey).toString("base64url");
      return Response.json({ access_token: "access", token_type: "Bearer", id_token: `${data}.${signature}` });
    };
    const jwt = { issueToken: async ({ email }: { email: string }) => `token:${email}`, verifyToken: async () => null };
    const app = Fastify();
    registerOidcRoutes(app, { providers, identities, jwt, publicOrigin: async () => "https://soul.example", clientOptions: { [customFetch]: fetcher }, admin: { currentEmail: () => "admin@example.com", isAdminEmail: () => true } });
    try {
      const listed = await app.inject({ url: "/api/admin/oidc-providers", headers: { host: "alias.example" } });
      const callback = listed.json().providers.find((entry: { id: string }) => entry.id === provider.id).callbackUrl;
      const login = async (code: string, selected = provider) => {
        const start = await app.inject({ url: `/api/auth/oidc/${selected.id}/start`, headers: { host: "soul.example", "x-forwarded-proto": "https" } });
        const authorize = new URL(String(start.headers.location));
        const selectedCallback = `https://soul.example/api/auth/oidc/${selected.id}/callback`;
        expect(authorize.searchParams.get("redirect_uri")).toBe(selectedCallback);
        const cookies = (start.headers["set-cookie"] as string[]).map(value => value.split(";")[0]).join("; ");
        return app.inject({ url: `/api/auth/oidc/${selected.id}/callback?code=${code}&state=${authorize.searchParams.get("state")}`, headers: { host: "soul.example", "x-forwarded-proto": "https", cookie: cookies } });
      };
      for (const code of ["unverified", "unknown", "disabled"]) expect((await login(code)).headers.location).toBe("/?error=no_user");
      expect(String((await login("verified")).headers["set-cookie"])).toContain("token:alice@example.com");
      expect(String((await login("later")).headers["set-cookie"])).toContain("token:alice@example.com");
      const rows = await db.sql`SELECT last_login_at FROM user_identities WHERE issuer = ${issuer} AND subject = 'alice'`;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.last_login_at).toBeTruthy();
      expect(callbacks).toEqual(Array(5).fill(callback));
      for (const code of ["edovFalse", "edovMissing"]) expect((await login(code, entra)).headers.location).toBe("/?error=no_user");
      expect((await login("edov")).headers.location).toBe("/?error=no_user");
      expect(String((await login("edov", entra)).headers["set-cookie"])).toContain("token:alice@example.com");
    } finally { await app.close(); }
  });
});
