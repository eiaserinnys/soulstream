import { createHash } from "node:crypto";
import Fastify from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgresTestContainer } from "../../../packages/db-schema/scripts/postgres-test-container.mjs";
import { createMcpOAuthAccessTokenResolver, createOAuthAccessTokenResolver, oauthScopeForRoute, oauthScopes } from "../../src/oauth/oauth_access.js";
import { registerOAuthRoutes } from "../../src/oauth/oauth_routes.js";
import { AUTH_COOKIE_NAME } from "../../src/auth/auth_cookie.js";
import { registerProductionAuthGuard } from "../../src/runtime/production_auth_guard.js";
import { installCurrentSchema } from "../helpers/schema_test_setup.js";
import { waitForPostgres } from "../persistent-session-settings-world.js";

const issuer = "http://oauth.example.test";
const resource = issuer + "/external/mcp";
const email = "mcp-person@example.test";
const verifier = "v".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const redirect = "http://127.0.0.1:10001/callback";
const mcpRequests: Record<string, string>[] = [{ resource }, { scope: "mcp" }];
const routes = [
  ["GET", "/api/conversations/v1/sessions"],
  ["GET", "/api/cards"],
  ["GET", "/api/folders"],
  ["GET", "/api/usage/summary"],
  ["POST", "/api/folders"],
  ["POST", "/api/sessions"],
  ["GET", "/api/nodes"],
] as const;
let sql: ReturnType<typeof postgres>;
let stop: (() => void) | undefined;
let accountId: string;

function server(mcpResource?: string) {
  const app = Fastify();
  const resolveRest = createOAuthAccessTokenResolver(sql);
  registerProductionAuthGuard(app, {
    resolveTokenAccess: async () => ({ ok: false, statusCode: 401, detail: "Authentication required" }),
    resolveOAuthAccess: async request => resolveRest(request.headers.authorization?.slice(7) ?? ""),
  });
  for (const [method, url] of routes) app.route({ method, url, handler: async () => ({ ok: true }) });
  registerOAuthRoutes(app, {
    issuer, sql, mcpResource,
    dashboardAuth: {
      configProvider: {
        getConfig: async () => ({
          loginMode: "password",
          devModeEnabled: false,
          dashboardAdminPasswordSha256: "",
          jwtSecretConfigured: true,
          environment: "test",
        }),
      },
      jwt: {
        issueToken: async () => "test-dashboard-session",
        verifyToken: async value => value === "test-dashboard-session" ? { uid: accountId, email } : null,
      },
    },
  });
  return app;
}

type App = ReturnType<typeof server>;
let app: App;

async function register(app: App, callback = redirect, scope?: string) {
  return app.inject({
    method: "POST", url: "/api/oauth/register",
    payload: {
      client_name: "Native test app", redirect_uris: [callback],
      grant_types: ["authorization_code", "refresh_token"],
      ...(scope ? { scope } : {}),
    },
  });
}

async function authorize(app: App, clientId: string, callback: string, fields: Record<string, string>) {
  const params = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: callback,
    code_challenge: challenge, code_challenge_method: "S256", state: "test-state", ...fields,
  });
  const cookies = new Map([[AUTH_COOKIE_NAME, "test-dashboard-session"]]);
  let next = new URL("/api/oauth/authorize?" + params, issuer);
  for (let index = 0; index < 8; index++) {
    const url = next.pathname + next.search;
    const headers = { host: new URL(issuer).host, accept: "application/json" };
    let response = await app.inject({ url, headers, cookies: Object.fromEntries(cookies) });
    for (const cookie of response.cookies) cookies.set(cookie.name, cookie.value);
    if (next.pathname.startsWith("/api/oauth/interaction/") && response.statusCode === 200) {
      const view = response.json<{ csrf: string; permissions: string }>();
      if (fields.resource === resource || fields.scope === "mcp") {
        expect(view.permissions).toBe("접근할 수 있는 폴더에서 이 계정으로 Soulstream MCP 도구 사용");
      }
      response = await app.inject({
        method: "POST", url, cookies: Object.fromEntries(cookies),
        headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({ csrf: view.csrf, action: "allow" }).toString(),
      });
      for (const cookie of response.cookies) cookies.set(cookie.name, cookie.value);
    }
    expect(response.headers.location, response.body).toBeTruthy();
    next = new URL(response.headers.location!, issuer);
    if (next.origin !== issuer) return next;
  }
  throw new Error("Authorization did not reach the callback");
}

async function token(app: App, fields: Record<string, string>) {
  const response = await app.inject({
    method: "POST", url: "/api/oauth/token",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams(fields).toString(),
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json<{ access_token: string; refresh_token: string; scope: string }>();
}

async function exchange(app: App, clientId: string, callback: URL, extra: Record<string, string> = {}) {
  expect(callback.searchParams.get("error")).toBeNull();
  const code = callback.searchParams.get("code");
  expect(code).toBeTruthy();
  return token(app, {
    grant_type: "authorization_code", client_id: clientId, code: code!,
    redirect_uri: callback.origin + callback.pathname, code_verifier: verifier, ...extra,
  });
}

beforeAll(async () => {
  const container = startPostgresTestContainer({ user: "oauth_test", password: "oauth_test", database: "oauth_test_db" });
  stop = container.stop;
  sql = postgres(`postgres://oauth_test:oauth_test@127.0.0.1:${container.port}/oauth_test_db`, { onnotice: () => {} });
  await waitForPostgres(sql);
  await installCurrentSchema(sql);
  const [user] = await sql<{ id: string }[]>`INSERT INTO users(email) VALUES (${email}) RETURNING id`;
  accountId = user!.id;
  app = server(resource);
}, 60_000);

afterAll(async () => {
  try {
    await app?.close();
    await sql?.end({ timeout: 2 });
  } finally {
    stop?.();
  }
});

describe("MCP OAuth tokens", () => {
  it.each([true, false])("signs in with the default registered scopes (External MCP: %s)", async enabled => {
    const instance = enabled ? app : server();
    try {
      const registered = await register(instance);
      expect(registered.statusCode, registered.body).toBe(201);
      const { client_id: clientId, scope } = registered.json<{ client_id: string; scope: string }>();
      const callback = await authorize(instance, clientId, redirect, { scope });
      const tokens = await exchange(instance, clientId, callback);
      expect(scope.split(" ")).toEqual([...oauthScopes]);
      expect(tokens.scope.split(" ").sort()).toEqual([...oauthScopes].sort());
      expect(await createMcpOAuthAccessTokenResolver(sql, resource)(tokens.access_token)).toBeNull();
    } finally {
      if (!enabled) await instance.close();
    }
  });

  it.each(mcpRequests)("issues and rotates an opaque MCP token for %o", async fields => {
    const registered = await register(app, redirect, "mcp");
    expect(registered.statusCode, registered.body).toBe(201);
    const id = registered.json().client_id;
    const callback = await authorize(app, id, redirect, fields);
    const extra: Record<string, string> = fields.resource ? { resource } : {};
    const tokens = await exchange(app, id, callback, extra);
    const resolveMcp = createMcpOAuthAccessTokenResolver(sql, resource);
    expect(tokens.scope).toBe("mcp");
    expect(tokens.access_token).not.toContain(".");
    expect(await resolveMcp(tokens.access_token)).toMatchObject({
      user: { id: accountId, email }, clientId: id, clientName: "Native test app",
    });
    const refreshed = await token(app, {
      grant_type: "refresh_token", client_id: id, refresh_token: tokens.refresh_token, ...extra,
    });
    expect(refreshed.refresh_token).not.toBe(tokens.refresh_token);
    expect(await resolveMcp(refreshed.access_token)).toMatchObject({ user: { id: accountId } });

    const headers = { authorization: `Bearer ${tokens.access_token}` };
    expect(new Set(routes.map(([method, path]) => oauthScopeForRoute(method, path))).size).toBe(7);
    for (const [method, url] of [...routes, ["GET", "/api/oauth/userinfo"]] as const) {
      expect([401, 403]).toContain((await app.inject({ method, url, headers })).statusCode);
    }
    await sql`UPDATE users SET disabled = true WHERE id = ${accountId}`;
    try {
      expect(await resolveMcp(refreshed.access_token)).toBeNull();
    } finally {
      await sql`UPDATE users SET disabled = false WHERE id = ${accountId}`;
    }
  });

  it("refuses unrelated resources, mixed scopes and disabled ingress", async () => {
    const id = (await register(app)).json().client_id;
    const invalidRequests: Record<string, string>[] = [
      { resource: issuer + "/other", scope: "mcp" },
      { resource, scope: "mcp cards:read" },
      { scope: "mcp cards:read" },
    ];
    for (const fields of invalidRequests) {
      expect((await authorize(app, id, redirect, fields)).searchParams.get("error")).toBeTruthy();
    }
    const disabled = server();
    try {
      for (const fields of mcpRequests) {
        expect((await authorize(disabled, id, redirect, fields)).searchParams.get("error")).toBe("invalid_target");
      }
    } finally {
      await disabled.close();
    }
  });

  it("does not resolve REST, web or desktop tokens as MCP tokens", async () => {
    const resolveMcp = createMcpOAuthAccessTokenResolver(sql, resource);
    const native = (await register(app)).json().client_id;
    const rest = await exchange(app, native, await authorize(app, native, redirect, { scope: "cards:read" }));
    expect(await createOAuthAccessTokenResolver(sql)(rest.access_token)).toMatchObject({ scopes: ["cards:read"] });
    expect(await resolveMcp(rest.access_token)).toBeNull();

    const desktop = await exchange(app, "soul-desktop",
      await authorize(app, "soul-desktop", redirect, { scope: "desktop" }));
    expect(await resolveMcp(desktop.access_token)).toBeNull();

    const webId = "mcp-test-web";
    const webCallback = "https://web.example.test/callback";
    const secret = "test-secret";
    await sql`INSERT INTO oidc_clients(client_id, name, client_secret, redirect_uris, token_endpoint_auth_method)
      VALUES (${webId}, 'Web app', ${secret}, ARRAY[${webCallback}], 'client_secret_post')`;
    const web = await exchange(app, webId, await authorize(app, webId, webCallback, { scope: "openid profile email" }), { client_secret: secret });
    expect(await resolveMcp(web.access_token)).toBeNull();
  });

  it.each([
    ["localhost", "/callback"], ["127.0.0.1", "/callback/client-id"], ["[::1]", "/another/path"],
  ])("allows a different port on %s%s", async (host, path) => {
    const registered = await register(app, `http://${host}:10001${path}`);
    expect(registered.statusCode, registered.body).toBe(201);
    const callback = await authorize(app, registered.json().client_id, `http://${host}:10002${path}`, { scope: "mcp" });
    expect(callback.origin + callback.pathname).toBe(`http://${host}:10002${path}`);
    expect(callback.searchParams.get("code")).toBeTruthy();
  });

  it.each([
    "http://example.test/callback", "http://127.0.0.2/callback", "https://localhost/callback",
    "native://localhost/callback", "http://user@localhost/callback", "http://localhost/callback?",
    "http://localhost/callback#fragment",
  ])("refuses native registration for %s", async callback => {
    expect((await register(app, callback)).statusCode).toBe(400);
  });
});
