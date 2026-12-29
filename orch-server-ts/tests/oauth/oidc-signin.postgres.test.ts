import { countHarness } from "../../../packages/db-schema/scripts/count-harness.mjs";
import { createOidcClientRepository } from "../../src/auth/oidc_client_repository.js";
import { readAtomPermissionSnapshot } from "../../src/atom/atom_permission_description.js";
import { createIdentityAwareAdminUsersRepository } from "../../src/runtime/live_admin_users_route_provider.js";
import type { LivePostgresSql } from "../../src/runtime/live_db_sql.js";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import Fastify from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";
import { registerOAuthRoutes, finishOAuthInteraction } from "../../src/oauth/oauth_routes.js";
import { createOAuthAccessTokenResolver } from "../../src/oauth/oauth_access.js";
import { registerProductionAuthGuard } from "../../src/runtime/production_auth_guard.js";
import { installCurrentSchema } from "../helpers/schema_test_setup.js";
import { startPostgresTestContainer } from "../../../packages/db-schema/scripts/postgres-test-container.mjs";
import { TEST_SCHEMA_PATTERN } from "../../../packages/db-schema/scripts/postgres-test-policy.mjs";
import { waitForPostgres } from "../persistent-session-settings-world.js";

const verifier = "v".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const account = "director@example.test";
let accountId: string;
let sql: ReturnType<typeof postgres>;
let app: ReturnType<typeof Fastify>;
let issuer: string;
let stopContainer: (() => void) | undefined;
let ownsTestUrl = false;
const schema = `oauth_${Date.now()}_${Math.random().toString(36).slice(2)}`;
let schemaCreated = false;

async function freePort(): Promise<number> {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  return port;
}

async function start() {
  app = Fastify();
  const resolve = createOAuthAccessTokenResolver(sql);
  registerProductionAuthGuard(app, {
    resolveTokenAccess: async () => ({ ok: false, statusCode: 401, detail: "Authentication required" }),
    resolveOAuthAccess: request => resolve(request.headers.authorization?.slice(7) ?? ""),
  });
  app.get("/api/folders", async () => []);
  await registerOAuthRoutes(app, {
    issuer, sql,
    interaction: async (provider, req, res) => {
      prompts.push((await provider.interactionDetails(req, res)).prompt.name);
      await finishOAuthInteraction(provider, req, res, accountId);
    },
  });
  await app.listen({ host: "127.0.0.1", port: Number(new URL(issuer).port) });
}
async function register(extra = {}, redirect = "http://127.0.0.1:10001/callback") {
  const response = await fetch(`${issuer}/api/oauth/register`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Test", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", ...extra }),
  });
  return { response, data: await response.json() as Record<string, string> };
}
async function authorize(clientId: string, redirect = "http://127.0.0.1:10002/callback") {
  const params = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", scope: clientId === web ? identity : "folders:read", state: "state" });
  let target = `${issuer}/api/oauth/authorize?${params}`;
  const cookies = new Map<string, string>();
  for (let i = 0; i < 8; i++) {
    const response = await fetch(target, { redirect: "manual", headers: { cookie: [...cookies].map(([k,v]) => `${k}=${v}`).join("; ") } });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";"); const index = pair!.indexOf("="); cookies.set(pair!.slice(0,index), pair!.slice(index+1));
    }
    const location = response.headers.get("location");
    if (!location) throw new Error(`authorization did not redirect: ${response.status}`);
    const next = new URL(location, issuer);
    if (next.origin !== issuer) {
      expect(next.searchParams.get("state")).toBe("state");
      const code = next.searchParams.get("code");
      expect(code).toBeTruthy();
      return { code: code!, redirect };
    }
    target = next.href;
  }
  throw new Error("authorization redirect limit");
}
async function exchange(fields: Record<string, string>) {
  const response = await fetch(`${issuer}/api/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) });
  return { response, data: await response.json() as Record<string, string | number> };
}
async function codeToken(clientId: string, code: string, redirect: string, codeVerifier = verifier) {
  return exchange({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: redirect, code_verifier: codeVerifier });
}
async function refresh(clientId: string, token: string) {
  return exchange({ grant_type: "refresh_token", client_id: clientId, refresh_token: token });
}
beforeAll(async () => {
  countHarness("oidc-signin.full");
  if (!process.env.TEST_DATABASE_URL) {
    const container = startPostgresTestContainer({
      user: "oauth_test", password: "oauth_test", database: "oauth_test_db",
      staleAfterMs: Number.MAX_SAFE_INTEGER,
    });
    stopContainer = container.stop;
    process.env.TEST_DATABASE_URL = `postgres://oauth_test:oauth_test@127.0.0.1:${container.port}/oauth_test_db`;
    ownsTestUrl = true;
  }
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is required");
  const parsed = new URL(url); const db = parsed.pathname.slice(1).toLowerCase();
  if (!db.includes("test") || ["atom_db", "reverie", "soulstream", "serendipity"].some(name => `${parsed.hostname}/${db}`.toLowerCase().includes(name))) throw new Error("unsafe test database");
  sql = postgres(url, { max: 4, onnotice: () => {}, connection: { search_path: schema } });
  await waitForPostgres(sql);
  const rows = await sql<{ count: number }[]>`
    SELECT count(*)::int AS count FROM information_schema.tables
    WHERE table_schema NOT IN ('pg_catalog','information_schema')
      AND table_schema !~ ${TEST_SCHEMA_PATTERN}
  `;
  if (rows[0]?.count !== 0) throw new Error("test database must be empty");
  await sql.unsafe(`CREATE SCHEMA ${schema}`);
  schemaCreated = true;
  await installCurrentSchema(sql);
  accountId = (await sql`INSERT INTO users(email) VALUES (${account}) RETURNING id`)[0]!.id;
  issuer = `http://127.0.0.1:${await freePort()}`;
  await start();
}, 60_000);
afterAll(async () => {
  try {
    await app?.close();
  } finally {
    try {
      if (schemaCreated) await sql.unsafe(`DROP SCHEMA ${schema} CASCADE`);
    } finally {
      try { await sql?.end({ timeout: 2 }); }
      finally { stopContainer?.(); if (ownsTestUrl) delete process.env.TEST_DATABASE_URL; }
    }
  }
});

const prompts: string[] = [];
const web = "ss_client_test";
const callback = "https://hub.example.test/callback";
const identity = "openid profile email";
const credentials = { client_id: web, client_secret: "a".repeat(48) };
const bearer = (token: string, path = "/api/oauth/userinfo") =>
  fetch(issuer + path, { headers: { authorization: `Bearer ${token}` } });
const renew = (token: string) => exchange({ ...credentials, grant_type: "refresh_token", refresh_token: token });

async function signIn() {
  prompts.length = 0;
  const { code } = await authorize(web, callback);
  const result = await exchange({ ...credentials, grant_type: "authorization_code", code,
    redirect_uri: callback, code_verifier: verifier });
  expect(result.response.status, JSON.stringify(result.data.error)).toBe(200);
  return result.data as Record<string, string>;
}

it("restricts dynamic registration to native API clients", async () => {
  for (const extra of [{ scope: "openid" }, { application_type: "web" },
    { token_endpoint_auth_method: "client_secret_basic" }, { soulstream_client_kind: "admin_web" },
    { soulstream_first_party: true }, { grant_types: ["authorization_code", "client_credentials"] }]) {
    expect((await register(extra)).response.status, JSON.stringify(extra)).toBe(400);
  }
  expect((await register()).response.status).toBe(201);
});

it("enforces exact redirects, consent, identity-only tokens and live revocation", async () => {
  const users = createIdentityAwareAdminUsersRepository({ sqlResolver: {
    resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {},
  } });
  await sql`UPDATE users SET is_admin = true, display_name = 'Director' WHERE id = ${accountId}`;
  await sql`INSERT INTO oidc_clients(client_id, name, client_secret, redirect_uris, token_endpoint_auth_method)
    VALUES (${web}, 'Hub', ${credentials.client_secret}, ARRAY[${callback}], 'client_secret_post')`;
  const doc = await (await fetch(issuer + "/.well-known/openid-configuration")).json();
  expect(doc).toMatchObject({ userinfo_endpoint: issuer + "/api/oauth/userinfo",
    scopes_supported: identity.split(" "), claims_supported: expect.arrayContaining(["is_admin"]) });
  expect(doc).not.toHaveProperty("pushed_authorization_request_endpoint");
  expect(doc).not.toHaveProperty("end_session_endpoint");
  await expect(authorize(web, callback + "/")).rejects.toThrow("authorization did not redirect: 400");
  const first = await signIn();
  expect((await fetch(issuer + "/api/oauth/admins", { headers: { authorization: "Bearer " + first.access_token } })).status).toBe(401);
  expect(prompts).toEqual(["login"]);
  const claims = { sub: accountId, uid: accountId, name: "Director", email: account, is_admin: true };
  const issued = JSON.parse(Buffer.from(first.id_token!.split(".")[1]!, "base64url").toString());
  expect(issued).toMatchObject(claims);
  const snapshot = await readAtomPermissionSnapshot(sql as unknown as LivePostgresSql, issuer, new Map(), new Set());
  expect(snapshot.description.people).toContainEqual({
    issuer: issued.iss, subject: issued.sub, email: issued.email, name: issued.name,
    admin: issued.is_admin, grants: [],
  });
  expect(await (await bearer(first.access_token!)).json()).toMatchObject(claims);
  expect((await bearer(first.access_token!, "/api/folders")).status).toBe(401);
  const rotated = await renew(first.refresh_token!);
  expect(rotated.response.status).toBe(200);

  const native = (await register()).data.client_id!;
  const flow = await authorize(native);
  const token = (await codeToken(native, flow.code, flow.redirect)).data;
  expect((await bearer(String(token.access_token), "/api/folders")).status).toBe(200);
  await users.updateUser(account, { isAdmin: false });
  expect((await bearer(String(rotated.data.access_token))).status).toBe(401);
  expect((await renew(String(rotated.data.refresh_token))).response.status).toBe(400);
  const next = await refresh(native, String(token.refresh_token));
  expect(next.response.status).toBe(200);
  await sql`UPDATE oidc_clients SET first_party = false WHERE client_id = ${web}`;
  const second = await signIn();
  expect(prompts).toContain("consent");
  expect(await (await bearer(second.access_token!)).json()).toMatchObject({ is_admin: false });
  await users.updateUser(account, { disabled: true });
  expect((await bearer(second.access_token!)).status).toBe(401);
  expect((await renew(second.refresh_token!)).response.status).toBe(400);
  expect((await refresh(native, String(next.data.refresh_token))).response.status).toBe(400);
  await expect(authorize(web, callback)).rejects.toThrow();
  await users.updateUser(account, { disabled: false });
  const restored = await signIn();
  await users.deleteUser(account);
  expect((await bearer(restored.access_token!)).status).toBe(401);
  expect(await sql`SELECT id FROM oauth_entities WHERE payload->>'accountId' = ${accountId}`).toHaveLength(0);
});

it("limits the optional Admin directory to enabled, opted-in clients with current Basic credentials", async () => {
  const admins = await sql`INSERT INTO users(email, display_name, slack_id, is_admin, disabled) VALUES
    ('one@test.org', 'One', 'U123456', true, false), ('two@test.org', null, null, true, false),
    ('off@test.org', 'Off', null, true, true) RETURNING id AS uid, display_name AS name, slack_id`;
  const clients = createOidcClientRepository({ resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {} });
  const client = (await clients.create({ name: "Directory", redirect_uris: ["https://example.org/cb"],
    token_endpoint_auth_method: "client_secret_post", enabled: true, first_party: false }, "one@test.org"))!;
  expect(client.allowAdminDirectory).toBe(false);
  const id = String(client.id);
  const current = String(client.client_secret);
  const read = (authorization: string) => app.inject({ url: "/api/oauth/admins", headers: { authorization } });
  const basic = (secret: string) => read("Basic " + Buffer.from(String(client.client_id) + ":" + secret).toString("base64"));
  expect((await basic(current)).statusCode).toBe(401);
  expect(await clients.update(id, { allowAdminDirectory: true })).toMatchObject({ allowAdminDirectory: true });
  expect(await clients.list()).toContainEqual(expect.objectContaining({ id, allowAdminDirectory: true }));
  const response = await basic(current);
  expect(response.statusCode).toBe(200);
  expect(response.headers["cache-control"]).toBe("no-store");
  expect(response.json()).toEqual({ admins: admins.slice(0, 2).sort((a, b) => a.uid.localeCompare(b.uid)) });
  expect(response.body).not.toContain("@");
  expect((await read("Bearer sign-in")).statusCode).toBe(401);
  expect((await basic("wrong")).statusCode).toBe(401);
  const rotated = (await clients.rotate(id))!;
  expect((await basic(current)).statusCode).toBe(401);
  await clients.update(id, { enabled: false });
  expect((await basic(String(rotated.client_secret))).statusCode).toBe(401);
});
