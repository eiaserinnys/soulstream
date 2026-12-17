import { invitations } from "../src/auth/invitations.js";
import { createSign, generateKeyPairSync } from "node:crypto";
import Fastify from "fastify";
import { customFetch } from "openid-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerOidcRoutes } from "../src/auth/oidc_routes.js";
import { createOidcProviderRepository } from "../src/auth/oidc_provider_repository.js";
import { createOidcIdentityRepository } from "../src/auth/oidc_identity_repository.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { createUserEmailRepository } from "../src/auth/user_email_repository.js";

describe("OIDC login against a mock issuer and PostgreSQL", () => {
  let db: IsolatedPostgres;
  beforeAll(async () => { db = await openIsolatedPostgres(); }, 120000);
  afterAll(async () => { if (db) await db.cleanup(); }, 30000);

  it("links verified active users, rejects others and reuses the linked subject", async () => {
    await db.sql`INSERT INTO users (email, disabled, is_admin) VALUES ('alice@example.com', false, true), ('disabled@example.com', true, false), ('second@example.com', false, true)`;
    const [alice] = await db.sql`SELECT id FROM users WHERE email = 'alice@example.com'`;
    const [second] = await db.sql`SELECT id FROM users WHERE email = 'second@example.com'`;
    const resolver = { resolveSql: async () => db.sql } as never;
    const providers = createOidcProviderRepository(resolver);
    const identities = createOidcIdentityRepository(resolver);
    const issuer = "https://accounts.google.com";
    const provider = await providers.create({ name: "Example", issuer, clientId: "client", clientSecret: "secret", enabled: true });
    const entraIssuer = "https://login.microsoftonline.com/tenant/v2.0";
    const entra = await providers.create({ name: "Entra", issuer: entraIssuer, clientId: "client", clientSecret: "secret", enabled: true });
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const callbacks: string[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const issuer = String(input).startsWith(entraIssuer) ? entraIssuer : "https://accounts.google.com";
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
        explicit: { sub: "explicit", email: "elsewhere@example.com" },
      };
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const now = Math.floor(Date.now() / 1000);
      const data = `${encode({ alg: "RS256" })}.${encode({ iss: issuer, aud: "client", iat: now, exp: now + 600, ...profiles[code ?? ""] })}`;
      const signature = createSign("RSA-SHA256").update(data).sign(privateKey).toString("base64url");
      return Response.json({ access_token: "access", token_type: "Bearer", id_token: `${data}.${signature}` });
    };
    const jwt = { issueToken: async ({ email }: { email: string }) => `token:${email}`, verifyToken: async () => null };
    const app = Fastify();
    const invites = invitations(resolver, { enabled: async () => false }, async () => false);
    registerOidcRoutes(app, { invitations: invites, providers, identities, emails: createUserEmailRepository(resolver), resolveUser: async request => request.headers.cookie?.includes('actor=second') ? { email: 'second@example.com', uid: String(second!.id) } : request.headers.cookie?.includes('actor=alice') ? { email: 'alice@example.com', uid: String(alice!.id) } : null, jwt, publicOrigin: async () => "https://soul.example", clientOptions: { [customFetch]: fetcher }, admin: { currentEmail: () => "admin@example.com", isAdminEmail: () => true } });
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
      const rows = await db.sql`SELECT last_login_at, user_id FROM user_identities WHERE issuer = ${issuer} AND subject = 'alice'`;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.last_login_at).toBeTruthy();
      expect(rows[0]?.user_id).toBe(String(alice!.id));
      expect(callbacks).toEqual(Array(5).fill(callback));
      for (const code of ["edovFalse", "edovMissing"]) expect((await login(code, entra)).headers.location).toBe("/?error=no_user");
      expect((await login("edov")).headers.location).toBe("/?error=no_user");
      expect(String((await login("edov", entra)).headers["set-cookie"])).toContain("token:alice@example.com");
      const link = async (actor: string, code: string) => {
        const headers = { host: 'soul.example', 'x-forwarded-proto': 'https', cookie: `actor=${actor}` };
        const start = await app.inject({ url: `/api/auth/link/oidc/${provider.id}/start`, headers });
        const authorize = new URL(String(start.headers.location));
        const cookies = (start.headers['set-cookie'] as string[]).map(value => value.split(';')[0]).join('; ');
        return app.inject({ url: `/api/auth/oidc/${provider.id}/callback?code=${code}&state=${authorize.searchParams.get('state')}`, headers: { ...headers, cookie: `${headers.cookie}; ${cookies}` } });
      };
      expect((await link('second', 'verified')).headers.location).toBe('/?account_link=in_use');
      expect((await link('second', 'explicit')).headers.location).toBe('/?account_link=success');
      expect((await db.sql`SELECT user_id FROM user_identities WHERE subject = 'explicit'`)[0]?.user_id).toBe(String(second!.id));
      const custom = await app.inject({
        method: "PATCH", url: `/api/admin/oidc-providers/${provider.id}`,
        payload: { name: provider.name, issuer, clientId: provider.clientId, enabled: true, callbackOrigin: "https://login.example" },
      });
      expect(custom.statusCode).toBe(200);
      expect(custom.json().callbackUrl).toBe(`https://login.example/api/auth/oidc/${provider.id}/callback`);
      expect((await providers.getCredentials(provider.id))?.callbackOrigin).toBe("https://login.example");
      const start = await app.inject({ url: `/api/auth/oidc/${provider.id}/start`, headers: { host: "login.example", "x-forwarded-proto": "https" } });
      expect(new URL(String(start.headers.location)).searchParams.get("redirect_uri")).toBe(custom.json().callbackUrl);
      const {token} = await invites.create("alice@example.com","unknown@example.com");
      const redirect = await app.inject({url: `/api/auth/oidc/${provider.id}/start?invitation=${token}`, headers:{host:"soul.example","x-forwarded-proto":"https"}});
      const next = new URL(String(redirect.headers.location));
      expect(next.origin).toBe("https://login.example");
      const headers = {host:next.host,"x-forwarded-proto":"https"};
      const begin = await app.inject({url:next.pathname+next.search,headers});
      const state = new URL(String(begin.headers.location)).searchParams.get("state");
      const cookie = (begin.headers["set-cookie"] as string[]).map(value=>value.split(";")[0]).join("; ");
      const finish = await app.inject({url:`/api/auth/oidc/${provider.id}/callback?code=unknown&state=${state}`,headers:{...headers,cookie}});
      expect(String(finish.headers["set-cookie"])).toContain("token:unknown@example.com");
      expect(await db.sql`SELECT a.id FROM role_assignments a JOIN users u ON a.principal_id=u.id WHERE u.email='unknown@example.com'`).toHaveLength(0);
    } finally { await app.close(); }
  });
});
