import { countHarness } from "../../../packages/db-schema/scripts/count-harness.mjs";
import { createUserEmailRepository } from "../../src/auth/user_email_repository.js";
import { AUTH_COOKIE_NAME } from "../../src/auth/auth_cookie.js";
import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { customFetch } from "openid-client";
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer } from "node:net";
import Fastify from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { registerOAuthRoutes, finishOAuthInteraction } from "../../src/oauth/oauth_routes.js";
import { registerAuthRoutes, type AuthJwtHelper, type AuthUserAuthorizer } from "../../src/auth/auth_routes.js";
import { createOAuthAccessTokenResolver } from "../../src/oauth/oauth_access.js";
import { createLiveAuthenticatedUserResolvers } from "../../src/runtime/live_authenticated_user_resolver.js";
import { createLiveDashboardAccessProvider } from "../../src/runtime/live_dashboard_access_provider.js";
import { registerProductionAuthGuard } from "../../src/runtime/production_auth_guard.js";
import { createApp } from "../../src/app.js";
import { parseOrchServerConfig } from "../../src/config.js";
import { registerDashboardServing } from "../../src/dashboard/dashboard_serving.js";
import { registerFolderRoutes } from "../../src/folders/folder_routes.js";
import type { CardControlPlaneService } from "../../src/cards/card_control_plane_service.js";
import { fileURLToPath } from "node:url";
import { installCurrentSchema } from "../helpers/schema_test_setup.js";
import { startPostgresTestContainer } from "../../../packages/db-schema/scripts/postgres-test-container.mjs";
import { TEST_SCHEMA_PATTERN } from "../../../packages/db-schema/scripts/postgres-test-policy.mjs";
import { waitForPostgres } from "../persistent-session-settings-world.js";

const verifier = "v".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const account = "director@example.test";
const switchedAccount = "switched@example.test";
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

async function listen() {
  app.server.prependListener("request", (_req: IncomingMessage, res: ServerResponse) => { res.shouldKeepAlive = false; });
  await app.listen({ host: "127.0.0.1", port: Number(new URL(issuer).port) });
}
async function start() {
  app = Fastify();
  await registerOAuthRoutes(app, {
    issuer, sql,
    interaction: (provider, req, res) => finishOAuthInteraction(provider, req, res, accountId),
  });
  await listen();
}
async function register(redirect = "http://127.0.0.1:10001/callback", scope?: string) {
  const response = await fetch(`${issuer}/api/oauth/register`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Test", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", ...(scope ? { scope } : {}) }),
  });
  return { response, data: await response.json() as Record<string, string> };
}
async function authorize(clientId: string, redirect = "http://127.0.0.1:10002/callback") {
  const params = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", scope: "conversations cards:read folders:read", state: "state" });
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

// A new agent-free socket cannot reuse a connection belonging to the stopped server.
async function freshRequest(path: string, fields?: Record<string, string>) {
  const body = fields === undefined ? undefined : new URLSearchParams(fields).toString();
  return new Promise<{ status: number; data: Record<string, unknown> }>((resolve, reject) => {
    const request = httpRequest(`${issuer}${path}`, {
      agent: false,
      method: body === undefined ? "GET" : "POST",
      ...(body === undefined ? {} : { headers: { "content-type": "application/x-www-form-urlencoded" } }),
    }, response => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { text += chunk; });
      response.on("end", () => {
        try { resolve({ status: response.statusCode!, data: JSON.parse(text) as Record<string, unknown> }); }
        catch (error) { reject(error); }
      });
      response.on("error", reject);
    });
    request.on("error", reject);
    request.end(body);
  });
}
async function freshRefresh(clientId: string, token: string) {
  return freshRequest("/api/oauth/token", { grant_type: "refresh_token", client_id: clientId, refresh_token: token });
}

type DashboardOAuthTestState = { allowedEmail: string; providerEmail: string };

function dashboardOAuthTestDependencies(state: DashboardOAuthTestState) {
  const provider = { id: "test-provider", name: "Test provider", issuer: "https://issuer.example", clientId: "client", clientSecret: "secret", enabled: true };
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/.well-known/openid-configuration")) return Response.json({ issuer: provider.issuer, authorization_endpoint: `${provider.issuer}/authorize`, token_endpoint: `${provider.issuer}/token`, jwks_uri: `${provider.issuer}/jwks`, response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"] });
    if (url !== `${provider.issuer}/token`) throw new Error(`Unexpected issuer request: ${url}`);
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const data = `${encode({ alg: "RS256" })}.${encode({ iss: provider.issuer, sub: "subject", aud: "client", iat: now, exp: now + 600, email: state.providerEmail, email_verified: true, name: "Director" })}`;
    return Response.json({ access_token: "access", token_type: "Bearer", id_token: `${data}.${createSign("RSA-SHA256").update(data).sign(privateKey).toString("base64url")}` });
  };
  const configProvider = {
    getConfig: async () => ({
      loginMode: "password" as const,
      devModeEnabled: false,
      dashboardAdminPasswordSha256: "",
      jwtSecretConfigured: true,
      environment: "test",
      auth_bearer_token: "fake-service-token",
    }),
    requireConfig: async (key: string) => key,
  };
  const jwt: AuthJwtHelper = {
    issueToken: async () => "fake-dashboard-session",
    verifyToken: async token => token === "fake-dashboard-session"
      ? { email: account, name: "Director", picture: "https://example.test/director.png" }
      : token === "switched-dashboard-session" ? { email: switchedAccount } : null,
  };
  const authorizeUser: AuthUserAuthorizer = async user =>
    user.email.trim().toLowerCase() === state.allowedEmail.trim().toLowerCase()
      ? null
      : "no_user";
  const authRoutes = {
    oidc: {
      providers: { list: async () => [provider], getCredentials: async (id: string) => id === provider.id ? provider : null },
      identities: { login: async (_issuer: string, _subject: string, email?: string) => email === state.allowedEmail ? email : null },
      jwt,
      admin: { currentEmail: () => null, isAdminEmail: () => false },
      clientOptions: { [customFetch]: fetcher },
    } as unknown as NonNullable<Parameters<typeof registerAuthRoutes>[1]["oidc"]>,
    configProvider,
    jwt,
    authorizeUser,
    resolveTokenAccess: async () => ({ ok: true as const }),
    httpClient: {
      post: async () => ({ statusCode: 200, body: { access_token: "fake-google-access-token" } }),
      get: async () => ({ statusCode: 200, body: { email: state.providerEmail, name: "Director", picture: "https://example.test/director.png" } }),
    },
  };
  return { configProvider, jwt, authorizeUser, authRoutes };
}

async function startDashboardOAuthServer(state: DashboardOAuthTestState) {
  app = Fastify();
  const dependencies = dashboardOAuthTestDependencies(state);
  registerAuthRoutes(app, dependencies.authRoutes);
  await registerOAuthRoutes(app, {
    issuer,
    sql,
    dashboardAuth: {
      configProvider: dependencies.configProvider,
      jwt: dependencies.jwt,
      authorizeUser: dependencies.authorizeUser,
    },
  });
  await listen();
  return dependencies;
}

async function fetchWithCookies(
  path: string,
  cookies: Map<string, string>,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (cookies.size > 0) headers.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
  const response = await fetch(new URL(path, issuer), { ...init, headers, redirect: "manual" });
  for (const setCookie of response.headers.getSetCookie()) {
    const pair = setCookie.split(";", 1)[0] ?? "";
    const index = pair.indexOf("=");
    if (index <= 0) continue;
    const name = pair.slice(0, index);
    const value = pair.slice(index + 1);
    if (/max-age=0/i.test(setCookie)) cookies.delete(name);
    else cookies.set(name, value);
  }
  return response;
}

async function beginInteraction(
  clientId: string,
  cookies = new Map<string, string>(),
  scope = "conversations cards:read folders:read",
) {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: "http://127.0.0.1:10002/callback",
    code_challenge: challenge,
    code_challenge_method: "S256",
    scope,
    state: "interaction-state",
  });
  const response = await fetchWithCookies(`/api/oauth/authorize?${params}`, cookies);
  const location = response.headers.get("location");
  if (!location) throw new Error(`authorization did not redirect to interaction: ${response.status}`);
  const interaction = new URL(location, issuer);
  return { interactionPath: `${interaction.pathname}${interaction.search}`, cookies };
}

async function loginThroughOidc(
  clientId: string,
  cookies = new Map<string, string>(),
  scope = "conversations cards:read folders:read",
): Promise<{ interactionPath: string; cookies: Map<string, string>; view?: Record<string, unknown>; lastResponse: Response }> {
  const started = await beginInteraction(clientId, cookies, scope);
  let response = await fetchWithCookies(started.interactionPath, cookies, { headers: { accept: "application/json" } });
  const loginLocation = response.headers.get("location");
  if (!loginLocation) return { ...started, lastResponse: response };
  response = await fetchWithCookies(`/api/auth/oidc/test-provider/start?${new URLSearchParams({ return_to: started.interactionPath })}`, cookies);
  const providerLocation = response.headers.get("location");
  if (!providerLocation) return { ...started, lastResponse: response };
  const providerUrl = new URL(providerLocation);
  const state = providerUrl.searchParams.get("state");
  if (!state) throw new Error("OIDC authorization state was not set");
  response = await fetchWithCookies(`/api/auth/oidc/test-provider/callback?${new URLSearchParams({ code: "fake-code", state })}`, cookies);
  let target = response.headers.get("location");
  if (!target) return { ...started, lastResponse: response };
  for (let attempt = 0; attempt < 5; attempt++) {
    const next = new URL(target, issuer);
    if (next.origin !== issuer) return { ...started, lastResponse: response };
    if (next.pathname === "/" && next.searchParams.has("error")) return { ...started, lastResponse: response };
    response = await fetchWithCookies(`${next.pathname}${next.search}`, cookies, { headers: { accept: "application/json" } });
    if (response.status === 200 && response.headers.get("content-type")?.includes("application/json")) {
      const view = await response.json() as Record<string, unknown>;
      const cookieName = `soul_oauth_csrf_${createHash("sha256").update(next.pathname.split("/").at(-1)!).digest("hex").slice(0, 16)}`;
      expect(cookies.get(cookieName)).toBe(view.csrf);
      return { ...started, interactionPath: `${next.pathname}${next.search}`, view, lastResponse: response };
    }
    target = response.headers.get("location");
    if (!target) break;
  }
  return { ...started, lastResponse: response };
}

async function followInteractionRedirects(response: Response, cookies: Map<string, string>): Promise<URL> {
  for (let attempt = 0; attempt < 8; attempt++) {
    expect(response.status).toBeGreaterThanOrEqual(300);
    expect(response.status).toBeLessThan(400);
    const location = response.headers.get("location");
    if (!location) throw new Error("OAuth interaction did not redirect");
    const next = new URL(location, issuer);
    if (next.origin !== issuer) return next;
    response = await fetchWithCookies(`${next.pathname}${next.search}`, cookies);
  }
  throw new Error("OAuth interaction redirect limit");
}

beforeAll(async () => {
  countHarness("oauth-flow.full");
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

describe("OAuth authorization server", () => {
  it("exposes both metadata documents and only the intended OAuth grants and scopes", async () => {
    const meta = await fetch(`${issuer}/.well-known/oauth-authorization-server`);
    expect(meta.headers.get("content-type")).toContain("application/json");
    const value = await meta.json() as { issuer: string; scopes_supported: string[]; grant_types_supported: string[]; code_challenge_methods_supported: string[] };
    expect(value.issuer).toBe(issuer);
    expect(value.scopes_supported.sort()).toEqual(["agents:read", "cards:read", "conversations", "folders:read", "folders:write", "sessions:write", "usage:read"]);
    expect(value.grant_types_supported.sort()).toEqual(["authorization_code", "refresh_token"]);
    expect(value.code_challenge_methods_supported).toEqual(["S256"]);
    const resource = await fetch(`${issuer}/.well-known/oauth-protected-resource`);
    expect(resource.headers.get("content-type")).toContain("application/json");
    expect(await resource.json()).toMatchObject({ resource: issuer, authorization_servers: [issuer] });
  });
  it("rejects non-loopback redirects and returns no client secret for native clients", async () => {
    for (const redirect of ["https://example.com/callback", "http://192.0.2.1/callback"]) expect((await register(redirect)).response.status).toBe(400);
    const result = await register();
    expect(result.response.status).toBe(201);
    expect(result.data.client_id).toBeTruthy();
    expect(result.data.client_secret).toBeUndefined();
  });
  it("requires an S256 challenge", async () => {
    const { data } = await register();
    for (const method of ["plain", ""]) {
      const params = new URLSearchParams({ response_type: "code", client_id: data.client_id!, redirect_uri: "http://127.0.0.1:10001/callback", scope: "conversations", code_challenge: verifier });
      if (method) params.set("code_challenge_method", method);
      const response = await fetch(`${issuer}/api/oauth/authorize?${params}`, { redirect: "manual" });
      if (response.status < 400) expect(new URL(response.headers.get("location")!).searchParams.get("error")).toBeTruthy();
      else expect(response.status).toBeGreaterThanOrEqual(400);
    }
  });
  it("validates verifier and exact token redirect, issues opaque tokens, and rejects reused codes", async () => {
    const { data } = await register(); const id = data.client_id!; const auth = await authorize(id);
    expect((await codeToken(id, auth.code, auth.redirect, "x".repeat(43))).response.status).toBe(400);
    expect((await codeToken(id, auth.code, "http://127.0.0.1:10003/callback")).response.status).toBe(400);
    const token = await codeToken(id, auth.code, auth.redirect);
    expect(token.response.status).toBe(200);
    expect(token.data).toMatchObject({ token_type: "Bearer", expires_in: 3600 });
    expect(typeof token.data.access_token).toBe("string"); expect(typeof token.data.refresh_token).toBe("string");
    expect((token.data.access_token as string).split(".")).toHaveLength(1);
    expect((await codeToken(id, auth.code, auth.redirect)).response.status).toBe(400);
  });
  it("allows only one simultaneous code exchange", async () => {
    const { data } = await register(); const id = data.client_id!; const auth = await authorize(id);
    const results = await Promise.all([codeToken(id, auth.code, auth.redirect), codeToken(id, auth.code, auth.redirect)]);
    expect(results.map(result => result.response.status).sort()).toEqual([200, 400]);
  });
  it("expires authorization codes after five minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const now = Date.now();
      const { data } = await register(); const id = data.client_id!; const auth = await authorize(id);
      vi.setSystemTime(now + 301_000);
      expect((await codeToken(id, auth.code, auth.redirect)).response.status).toBe(400);
    } finally { vi.useRealTimers(); }
  });
  it("rotates refresh without offline_access, survives restart, and rejects reuse", async () => {
    const { data } = await register(); const id = data.client_id!; const auth = await authorize(id);
    const initial = await codeToken(id, auth.code, auth.redirect);
    const first = await refresh(id, initial.data.refresh_token as string);
    expect(first.response.status).toBe(200);
    expect(first.data.refresh_token).not.toBe(initial.data.refresh_token);
    const publicKeys = await (await fetch(`${issuer}/api/oauth/jwks`)).json();
    await app.close(); await start();
    expect((await freshRequest("/api/oauth/jwks")).data).toEqual(publicKeys);
    const second = await freshRefresh(id, first.data.refresh_token as string);
    expect(second.status).toBe(200);
    expect(second.data.refresh_token).not.toBe(first.data.refresh_token);
    expect((await freshRefresh(id, first.data.refresh_token as string)).status).toBe(400);
    expect((await freshRefresh(id, second.data.refresh_token as string)).status).toBe(400);
  });
  it("revokes the associated grant", async () => {
    const { data } = await register(); const id = data.client_id!; const auth = await authorize(id);
    const token = (await codeToken(id, auth.code, auth.redirect)).data.refresh_token as string;
    const revoked = await fetch(`${issuer}/api/oauth/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: id, token, token_type_hint: "refresh_token" }) });
    expect(revoked.status).toBe(200);
    expect((await refresh(id, token)).response.status).toBe(400);
  });
  it("expires an unused refresh after 30 days", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const now = Date.now();
      const { data } = await register(); const id = data.client_id!; const auth = await authorize(id);
      const initial = await codeToken(id, auth.code, auth.redirect);
      vi.setSystemTime(now + 31 * 86400_000);
      expect((await refresh(id, initial.data.refresh_token as string)).response.status).toBe(400);
    } finally { vi.useRealTimers(); }
  });
  it("continues rotation past 30 days and expires at the fixed 365-day grant", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const now = Date.now();
      const { data } = await register(); const id = data.client_id!; const auth = await authorize(id);
      let token = (await codeToken(id, auth.code, auth.redirect)).data.refresh_token as string;
      for (let day = 29; day <= 348; day += 29) {
        vi.setSystemTime(now + day * 86400_000);
        const result = await refresh(id, token);
        expect(result.response.status).toBe(200);
        token = result.data.refresh_token as string;
      }
      vi.setSystemTime(now + 366 * 86400_000);
      expect((await refresh(id, token)).response.status).toBe(400);
    } finally { vi.useRealTimers(); }
  });
  it("leaves production interaction closed without an injected handler", async () => {
    const other = Fastify();
    await registerOAuthRoutes(other, { issuer, sql });
    const response = await other.inject({ method: "GET", url: "/api/oauth/interaction/missing" });
    expect(response.statusCode).toBe(501);
    expect((await other.inject({ method: "POST", url: "/api/oauth/interaction/missing" })).statusCode).toBe(501);
    await other.close();
  });
  it("serves metadata through the production guard and dashboard fallback", async () => {
    const server = createApp({
      config: parseOrchServerConfig({ environment: "test", databaseUrl: "unused", authBearerToken: "unused" }),
      productionAuth: { resolveTokenAccess: async () => ({ ok: false, statusCode: 401, detail: "Authentication required" }) },
      oauthRoutes: { issuer, sql },
    });
    await registerDashboardServing(server, { dashboardDir: fileURLToPath(new URL("../fixtures/dashboard-build", import.meta.url)) });
    await server.listen({ host: "127.0.0.1", port: 0 });
    const addr = server.server.address() as { port: number };
    for (const path of ["/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource"]) {
      const response = await fetch(`http://127.0.0.1:${addr.port}${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("application/json");
    }
    await server.close();
  });
});

describe("OAuth dashboard login, consent, and scoped resource access", () => {
  const state: DashboardOAuthTestState = { allowedEmail: account, providerEmail: account };
  let dependencies: ReturnType<typeof dashboardOAuthTestDependencies>;

  beforeAll(async () => {
    await app.close();
    issuer = `http://127.0.0.1:${await freePort()}`;
    dependencies = await startDashboardOAuthServer(state);
  });
  it("requires the active dashboard account to authorize a first-party web client", async () => {
    const clientId = "dashboard-session-web";
    const callback = "https://web.example.test/callback";
    await sql`INSERT INTO users(email) VALUES (${switchedAccount})`;
    await sql`INSERT INTO oidc_clients(client_id, name, client_secret, redirect_uris, token_endpoint_auth_method, first_party)
      VALUES (${clientId}, 'Session test', 'test-secret', ARRAY[${callback}], 'client_secret_post', true)`;
    const params = new URLSearchParams({
      response_type: "code", client_id: clientId, redirect_uri: callback,
      code_challenge: challenge, code_challenge_method: "S256", scope: "openid profile email",
    });
    const cookies = new Map([[AUTH_COOKIE_NAME, "fake-dashboard-session"]]);
    const begin = () => fetchWithCookies(`/api/oauth/authorize?${params}`, cookies);
    const interactionPath = (response: Response) => {
      const path = new URL(response.headers.get("location")!, issuer).pathname;
      expect(path).toMatch(/^\/api\/oauth\/interaction\//);
      return path;
    };
    const expectCode = (response: Response) => {
      const redirect = new URL(response.headers.get("location")!);
      expect(redirect.origin + redirect.pathname).toBe(callback);
      expect(redirect.searchParams.get("code")).toBeTruthy();
    };
    const signIn = async () => {
      const login = await fetchWithCookies(interactionPath(await begin()), cookies);
      expectCode(await fetchWithCookies(login.headers.get("location")!, cookies));
    };

    await signIn();
    expectCode(await begin());
    const previousSession = cookies.get("_session")!;
    expect(previousSession).toBeTruthy();
    expect((await fetchWithCookies("/api/auth/logout", cookies, { method: "POST" })).status).toBe(200);
    expect(cookies.has(AUTH_COOKIE_NAME)).toBe(false);
    expect(cookies.has("_session")).toBe(false);
    expect(await sql`SELECT id FROM oauth_entities WHERE kind = 'Session' AND id = ${previousSession}`).toHaveLength(0);
    const signedOut = await fetchWithCookies(interactionPath(await begin()), cookies);
    expect(signedOut.headers.get("location")).toMatch(/^\/\?return_to=/);

    cookies.set(AUTH_COOKIE_NAME, "fake-dashboard-session");
    await signIn();
    cookies.set(AUTH_COOKIE_NAME, "switched-dashboard-session");
    interactionPath(await begin());
  });

  it("upgrades native credentials once and resumes the open consent interaction", async () => {
    const clientId = (await register()).data.client_id!;
    const pending = await loginThroughOidc(clientId);
    const approve = async (flow: typeof pending, csrf: string) => {
      const response = await fetchWithCookies(flow.interactionPath, flow.cookies, {
        method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ action: "allow", csrf }),
      });
      const callback = await followInteractionRedirects(response, flow.cookies);
      return codeToken(clientId, callback.searchParams.get("code")!, "http://127.0.0.1:10002/callback");
    };
    const first = await loginThroughOidc(clientId);
    const issued = await approve(first, String(first.view?.csrf));
    expect(issued.response.status).toBe(200);
    await app.close();
    // Reproduce the old provider's payloads without changing cookies, grants or token IDs.
    const legacyEmail = account.toUpperCase();
    const deletedEmail = "deleted-oauth-user@example.test";
    await sql`INSERT INTO oauth_entities (kind, id, payload)
      VALUES ('RefreshToken', 'deleted-user-token', jsonb_build_object('accountId', ${deletedEmail}::text))`;
    const legacy = await sql`UPDATE oauth_entities SET payload = jsonb_set(payload,
      CASE WHEN kind = 'Interaction' THEN '{session,accountId}' ELSE '{accountId}' END::text[],
      to_jsonb(${legacyEmail}::text))
      WHERE payload->>'accountId' = ${accountId} OR payload#>>'{session,accountId}' = ${accountId}
      RETURNING kind, id`;
    expect(legacy.map(row => row.kind)).toEqual(expect.arrayContaining([
      "AccessToken", "RefreshToken", "Grant", "Session", "Interaction",
    ]));
    const submissions = await sql`UPDATE oauth_entities
      SET payload = jsonb_set(payload, '{lastSubmission,login,accountId}', to_jsonb(${legacyEmail}::text))
      WHERE kind = 'Interaction' AND payload#>>'{lastSubmission,login,accountId}' = ${accountId}
      RETURNING id`;
    expect(submissions.length).toBeGreaterThan(0);
    // Between submitting login and resuming it, the provider stores login in result.
    await sql`INSERT INTO oauth_entities (kind, id, payload)
      SELECT kind, 'submitted-login', (payload - 'lastSubmission') ||
        jsonb_build_object('result', payload->'lastSubmission')
      FROM oauth_entities WHERE kind = 'Interaction' AND id = ${submissions[0]!.id}`;
    const snapshot = async () => sql`SELECT kind,id,payload,xmin::text AS version FROM oauth_entities
      WHERE kind IN ('AccessToken','RefreshToken','Grant','Session','Interaction','AuthorizationCode') ORDER BY kind,id`;
    dependencies = await startDashboardOAuthServer(state);
    const migrated = await snapshot();
    for (const { kind, id } of legacy) {
      const payload = migrated.find(row => row.kind === kind && row.id === id)!.payload;
      expect(kind === "Interaction" ? payload.session.accountId : payload.accountId).toBe(accountId);
    }
    for (const { id } of submissions) {
      expect(migrated.find(row => row.kind === "Interaction" && row.id === id)!.payload.lastSubmission.login.accountId).toBe(accountId);
    }
    expect(migrated.find(row => row.id === "submitted-login")!.payload.result.login.accountId).toBe(accountId);
    expect(migrated.some(row => row.id === "deleted-user-token")).toBe(false);
    await app.close();
    await sql`INSERT INTO users(email) VALUES (${deletedEmail})`;
    dependencies = await startDashboardOAuthServer(state);
    expect(await snapshot()).toEqual(migrated);
    expect((await refresh(clientId, String(issued.data.refresh_token))).response.status).toBe(200);
    const get = await fetchWithCookies(pending.interactionPath, pending.cookies, { headers: { accept: "application/json" } });
    expect(get.status).toBe(200);
    const view = await get.json() as { email: string; csrf: string };
    expect(view.email).toBe(account);
    const completed = await approve(pending, view.csrf);
    expect(completed.response.status).toBe(200);
    expect(await createOAuthAccessTokenResolver(sql)(String(completed.data.access_token))).toMatchObject({ email: account });
  });


  it("rejects desktop handoff requests without the required credentials", async () => {
    const issue = await fetch(issuer + "/api/oauth/desktop/ticket", { method: "POST" });
    expect(issue.status).toBe(401);
    const redeem = await fetch(issuer + "/api/oauth/desktop/redeem", { redirect: "manual" });
    expect(redeem.status).toBe(401);
    expect(redeem.headers.has("set-cookie")).toBe(false);
  });

  it("binds a one-use desktop ticket to the authorized account for at most 60 seconds", async () => {
    const issue = async () => {
      const flow = await loginThroughOidc("soul-desktop", new Map(), "desktop");
      expect(flow.view?.clientName).toBe("Soulstream Desktop");
      const accepted = await fetchWithCookies(flow.interactionPath, flow.cookies, {
        method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ csrf: String(flow.view?.csrf), action: "allow" }),
      });
      const callback = await followInteractionRedirects(accepted, flow.cookies);
      const token = await codeToken("soul-desktop", callback.searchParams.get("code")!, "http://127.0.0.1:10002/callback");
      expect(token.response.status).toBe(200);
      return () => fetch(issuer + "/api/oauth/desktop/ticket", {
        method: "POST", headers: { authorization: "Bearer " + token.data.access_token },
      });
    };
    const redeem = (ticket: string) => fetch(issuer + "/api/oauth/desktop/redeem?ticket=" + ticket + "&email=other@example.test", { redirect: "manual" });
    const jwt = vi.spyOn(dependencies.jwt, "issueToken");
    try {
      const first = await issue();
      const { ticket } = await (await first()).json() as { ticket: string };
      expect(ticket).toBeTruthy();
      expect((await fetch(issuer + "/api/oauth/desktop/redeem?ticket=" + ticket, { headers: { "sec-fetch-site": "cross-site" }, redirect: "manual" })).status).toBe(403);
      const response = await redeem(ticket);
      expect(response.status).toBe(302);
      expect(response.headers.get("set-cookie")).toContain("soul_dashboard_auth=fake-dashboard-session");
      expect(jwt).toHaveBeenLastCalledWith(expect.objectContaining({ email: account }));
      expect((await redeem(ticket)).status).toBe(401);
      expect((await first()).status).toBe(401);
      const second = await issue();
      const expired = await (await second()).json() as { ticket: string };
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.advanceTimersByTime(60_000);
      expect((await redeem(expired.ticket)).status).toBe(401);
      vi.useRealTimers();
      const third = await issue();
      const fourth = await issue();
      const pending = await (await third()).json() as { ticket: string };
      state.allowedEmail = "other@example.test";
      expect((await fourth()).status).toBe(403);
      expect((await redeem(pending.ticket)).status).toBe(403);
    } finally {
      state.allowedEmail = account;
      vi.useRealTimers();
      jwt.mockRestore();
    }
  }, 30_000);

  it("returns an opaque token that reads cards and folders through the signed-in account ACL", async () => {
    const { data: client } = await register();
    const flow = await loginThroughOidc(client.client_id!);
    expect(flow.view).toMatchObject({
      email: account,
      clientName: "Test",
      permissions: "작업 대화, 카드와 폴더 읽기",
    });
    expect(flow.cookies.has("soul_dashboard_auth")).toBe(true);
    const csrf = flow.view?.csrf;
    expect(typeof csrf).toBe("string");

    const invalidCsrf = await fetchWithCookies(flow.interactionPath, flow.cookies, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: "wrong", action: "allow" }),
    });
    expect(invalidCsrf.status).toBe(403);

    const accepted = await fetchWithCookies(flow.interactionPath, flow.cookies, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: String(csrf), action: "allow" }),
    });
    const callback = await followInteractionRedirects(accepted, flow.cookies);
    expect(`${callback.origin}${callback.pathname}`).toBe("http://127.0.0.1:10002/callback");
    expect(callback.searchParams.get("state")).toBe("interaction-state");
    const code = callback.searchParams.get("code");
    expect(code).toBeTruthy();
    const token = await codeToken(client.client_id!, code!, "http://127.0.0.1:10002/callback");
    expect(token.response.status).toBe(200);
    const accessToken = token.data.access_token as string;
    expect(accessToken.split(".")).toHaveLength(1);

    const resolveOAuthToken = createOAuthAccessTokenResolver(sql, dependencies.authorizeUser);
    const oauthAccess = await resolveOAuthToken(accessToken);
    expect(oauthAccess).toMatchObject({
      email: account,
      displayName: "Director",
      avatarUrl: "https://example.test/director.png",
      clientId: client.client_id,
      clientName: "Test",
      scopes: ["conversations", "cards:read", "folders:read"],
    });
    state.allowedEmail = "different@example.test";
    expect(await resolveOAuthToken(accessToken)).toBeNull();
    state.allowedEmail = account;

    const userResolvers = createLiveAuthenticatedUserResolvers({
      jwt: dependencies.jwt,
      resolveOAuthToken,
    });
    const accessProvider = createLiveDashboardAccessProvider({
      nodeCredentials: null,
      configProvider: dependencies.configProvider,
      jwt: dependencies.jwt,
      repository: {
        findUserByEmail: email => email === account
          ? { email, isAdmin: false, allowedFolderIds: ["folder-allowed"] }
          : null,
      },
      resolveOAuthAccess: userResolvers.resolveOAuthAccess,
    });
    const api = Fastify();
    registerProductionAuthGuard(api, {
      resolveTokenAccess: async () => ({ ok: false, statusCode: 401, detail: "Authentication required" }),
      resolveOAuthAccess: userResolvers.resolveOAuthAccess,
    });
    const records = [
      { id: "allowed-card", folder_id: "folder-allowed", title: "Allowed" },
      { id: "private-card", folder_id: "folder-private", title: "Private" },
    ];
    const cardsStore = {
      listCards: async ({ allowedFolderIds }: { allowedFolderIds: readonly string[] | null }) =>
        records.filter(record => allowedFolderIds === null || allowedFolderIds.includes(record.folder_id)),
      projectCards: async (cards: typeof records) => cards,
      getCard: async (id: string) => {
        const card = records.find(record => record.id === id);
        return card ? { card } : null;
      },
    } as unknown as CardControlPlaneService;
    let callerInfo: Awaited<ReturnType<typeof userResolvers.resolveCallerInfo>>;
    registerFolderRoutes(api, {
      nodeCredentials: null,
      provider: {
        listFolders: () => [{ id: "folder-allowed" }, { id: "folder-private" }],
        listSessionAssignments: () => ({}),
      },
      accessProvider: { resolveAccess: async request => {
        callerInfo = await userResolvers.resolveCallerInfo(request, { source: "spoofed", email: "attacker@example.test" }, "test-node");
        return accessProvider.resolveAccess(request);
      } },
      cardServiceProvider: async () => cardsStore,
    });
    api.post("/api/sessions", async () => ({ created: true }));
    api.post("/api/sessions/:session_id/intervene", async () => ({ sent: true }));

    const headers = { authorization: `Bearer ${accessToken}` };
    const cards = await api.inject({ method: "GET", url: "/api/cards", headers });
    expect(cards.statusCode).toBe(200);
    expect(cards.json().cards).toEqual([{ id: "allowed-card", folderId: "folder-allowed", title: "Allowed" }]);
    expect(callerInfo!).toMatchObject({
      source: "browser",
      transport: "oauth",
      oauth_client_id: client.client_id,
      oauth_client_name: "Test",
      display_name: "Director",
      user_id: account,
      email: account,
      avatar_url: "https://example.test/director.png",
    });
    const folders = await api.inject({ method: "GET", url: "/api/folders", headers });
    expect(folders.statusCode).toBe(200);
    expect(folders.json().folders).toEqual([
      { id: "folder-allowed", kind: "normal", starred: false, projectPageVersion: null },
    ]);
    expect((await api.inject({ method: "GET", url: "/api/cards/private-card", headers })).statusCode).toBe(403);
    expect((await api.inject({ method: "GET", url: "/api/folders/folder-private", headers })).statusCode).toBe(403);
    expect((await api.inject({ method: "POST", url: "/api/sessions", headers })).statusCode).toBe(403);
    expect((await api.inject({ method: "POST", url: "/api/sessions/test-session/intervene", headers })).statusCode).toBe(200);
    await api.close();
  });

  it("keeps a disallowed OIDC account from reaching consent and returns access_denied on cancel", async () => {
    state.allowedEmail = "different@example.test";
    const { data: blockedClient } = await register();
    const blocked = await loginThroughOidc(blockedClient.client_id!);
    expect(blocked.view).toBeUndefined();
    expect(new URL(blocked.lastResponse.headers.get("location")!, issuer).searchParams.get("error")).toBe("no_user");
    expect(blocked.cookies.has("soul_dashboard_auth")).toBe(false);

    state.allowedEmail = account;
    const { data: client } = await register();
    const flow = await loginThroughOidc(client.client_id!);
    expect(flow.view?.email).toBe(account);
    const response = await fetchWithCookies(flow.interactionPath, flow.cookies, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: String(flow.view?.csrf), action: "cancel" }),
    });
    const callback = await followInteractionRedirects(response, flow.cookies);
    expect(`${callback.origin}${callback.pathname}`).toBe("http://127.0.0.1:10002/callback");
    expect(callback.searchParams.get("error")).toBe("access_denied");
    expect(callback.searchParams.get("state")).toBe("interaction-state");
  });

  it("registers a usage-only client, shows its permission, and issues its token", async () => {
    const { response: registration, data: client } = await register("http://127.0.0.1:10001/callback", "usage:read");
    expect(registration.status).toBe(201);
    expect(client.client_id).toBeTruthy();
    const flow = await loginThroughOidc(client.client_id!, new Map(), "usage:read");
    expect(flow.view).toMatchObject({ clientName: "Test", permissions: "사용량 읽기" });
    const accepted = await fetchWithCookies(flow.interactionPath, flow.cookies, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: String(flow.view?.csrf), action: "allow" }),
    });
    const callback = await followInteractionRedirects(accepted, flow.cookies);
    const code = callback.searchParams.get("code");
    expect(code).toBeTruthy();
    const token = await codeToken(client.client_id!, code!, "http://127.0.0.1:10002/callback");
    expect(token.response.status).toBe(200);
    const resolveOAuthToken = createOAuthAccessTokenResolver(sql, dependencies.authorizeUser);
    expect(await resolveOAuthToken(token.data.access_token as string)).toMatchObject({ scopes: ["usage:read"] });
  });
});

describe("native OAuth account lifecycle", () => {
  beforeAll(async () => {
    await app.close();
    await start();
  });

  async function issue() {
    const id = (await register()).data.client_id!;
    const auth = await authorize(id);
    const { data } = await codeToken(id, auth.code, auth.redirect);
    return { id, access: String(data.access_token), refreshToken: String(data.refresh_token) };
  }

  it("resolves old and refreshed tokens to the renamed user", async () => {
    const token = await issue();
    const email = "renamed@example.test";
    await createUserEmailRepository({ resolveSql: async () => sql as never, close: async () => {} }).rename(accountId, email);
    const resolve = createOAuthAccessTokenResolver(sql);
    expect(await resolve(token.access)).toMatchObject({ email });
    const next = await refresh(token.id, token.refreshToken);
    expect(next.response.status).toBe(200);
    expect(await resolve(String(next.data.access_token))).toMatchObject({ email });
  });

  it("rejects both tokens when the user is disabled", async () => {
    const token = await issue();
    const resolve = createOAuthAccessTokenResolver(sql);
    expect(await resolve(token.access)).toBeTruthy();
    await sql`UPDATE users SET disabled = true WHERE id = ${accountId}`;
    expect(await resolve(token.access)).toBeNull();
    expect((await refresh(token.id, token.refreshToken)).response.status).toBe(400);
  });
});
