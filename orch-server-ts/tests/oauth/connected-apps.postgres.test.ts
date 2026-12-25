import { createHash } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { expect, it } from "vitest";
import { createMcpOAuthAccessTokenResolver } from "../../src/oauth/oauth_access.js";
import { registerOAuthRoutes } from "../../src/oauth/oauth_routes.js";
import { AUTH_COOKIE_NAME } from "../../src/auth/auth_cookie.js";
import { createLiveAuthenticatedUserResolvers } from "../../src/runtime/live_authenticated_user_resolver.js";
import { configWith } from "../orch_test_config.js";
import { openIsolatedPostgres } from "../isolated_postgres_harness.js";
const issuer = "http://oauth.example.test";
const resource = issuer + "/external/mcp";
const verifier = "v".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const redirect = "http://127.0.0.1:10001/callback";
async function authorize(app: App, clientId: string, callback: string, fields: Record<string, string>, account: string) {
  const params = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: callback,
    code_challenge: challenge, code_challenge_method: "S256", state: "test-state", ...fields,
  });
  const cookies = new Map([[AUTH_COOKIE_NAME, account]]);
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

async function tokenRequest(app: App, fields: Record<string, string>) {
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
  return tokenRequest(app, {
    grant_type: "authorization_code", client_id: clientId, code: code!,
    redirect_uri: callback.origin + callback.pathname, code_verifier: verifier, ...extra,
  });
}

type App = FastifyInstance;
type ConnectedApp = { id: string; name: string; connectedAt: string; expiresAt: string };

it("lists and disconnects each person's MCP sign-ins independently and audits both actions", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  try {
    const { sql } = db;
    const first = "first-connected";
    const second = "second-connected";
    const users = await sql<{ id: string; email: string }[]>`
      INSERT INTO users(email) VALUES (${first + "@example.test"}), (${second + "@example.test"}) RETURNING id, email
    `;
    const jwt = {
      issueToken: async () => first,
      verifyToken: async (session: string) => {
        const user = users.find(item => item.email === session + "@example.test");
        return user ? { uid: user.id, email: user.email } : null;
      },
    };
    const tailscaleEmail = first + "@example.test";
    const configProvider = configWith({
      environment: "production", dashboard_admin_password: "test-password", tailscale_auth_enabled: true,
      tailscale_allowed_login: tailscaleEmail,
    });
    const { resolveEmail } = createLiveAuthenticatedUserResolvers({ configProvider, jwt });
    registerOAuthRoutes(app, {
      issuer, sql, mcpResource: resource,
      resolveDashboardPerson: async request => {
        const email = await resolveEmail(request);
        return users.find(user => user.email === email) ?? null;
      },
      dashboardAuth: {
        configProvider: { getConfig: async () => ({
          loginMode: "password", devModeEnabled: false, dashboardAdminPasswordSha256: "",
          jwtSecretConfigured: true, environment: "test",
        }) },
        jwt,
      },
    });

    async function register(name: string) {
      const result = await app.inject({
        method: "POST", url: "/api/oauth/register",
        payload: { client_name: name, redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"] },
      });
      expect(result.statusCode, result.body).toBe(201);
      return result.json<{ client_id: string }>().client_id;
    }

    const sharedClient = await register("Shared app");
    const privateClient = await register("Second person's app");
    const signIn = async (clientId: string, account: string) => {
      const callback = await authorize(app, clientId, redirect, { resource }, account);
      return { ...await exchange(app, clientId, callback), clientId };
    };
    const firstLaptop = await signIn(sharedClient, first);
    const secondLaptop = await signIn(sharedClient, first);
    const secondShared = await signIn(sharedClient, second);
    const secondPrivate = await signIn(privateClient, second);
    const allTokens = [firstLaptop, secondLaptop, secondShared, secondPrivate];

    const url = "/api/oauth/connected-apps";
    const api = (account: string, id?: string) => app.inject({
      method: id ? "DELETE" : "GET", url: id ? `${url}/${id}` : url,
      cookies: { [AUTH_COOKIE_NAME]: account },
    });
    const list = async (account: string) => {
      const response = await api(account);
      expect(response.statusCode).toBe(200);
      for (const pair of allTokens) {
        expect(response.body).not.toContain(pair.access_token);
        expect(response.body).not.toContain(pair.refresh_token);
      }
      return response.json<{ apps: ConnectedApp[] }>().apps;
    };
    expect((await app.inject(url)).statusCode).toBe(401);
    const firstApps = await list(first);
    const secondApps = await list(second);
    expect(firstApps.map(item => item.name)).toEqual(["Shared app", "Shared app"]);
    expect(secondApps.map(item => item.name).sort()).toEqual(["Second person's app", "Shared app"]);
    expect(new Set([...firstApps, ...secondApps].map(item => item.id)).size).toBe(4);
    expect(firstApps.every(item => Date.parse(item.expiresAt) > Date.parse(item.connectedAt))).toBe(true);

    const [token] = await sql<{ grant_id: string }[]>`
      SELECT grant_id FROM oauth_entities WHERE kind = 'AccessToken' AND id = ${firstLaptop.access_token}
    `;
    const disconnected = token!.grant_id;
    const resolve = createMcpOAuthAccessTokenResolver(sql, resource);
    expect((await api(second, disconnected)).statusCode).toBe(404);
    expect(await list(first)).toEqual(firstApps);
    expect(await list(second)).toEqual(secondApps);
    expect(await resolve(firstLaptop.access_token)).not.toBeNull();

    const tailscale = { "tailscale-user-login": tailscaleEmail };
    const tailList = await app.inject({ url, headers: tailscale });
    expect(tailList.statusCode, tailList.body).toBe(200);
    expect(tailList.json()).toEqual({ apps: firstApps });
    const blocked = await app.inject({ method: "DELETE", url: `${url}/${secondApps[0]!.id}`, headers: tailscale });
    expect(blocked.statusCode).toBe(404);
    expect(await list(second)).toEqual(secondApps);

    const deleted = await app.inject({ method: "DELETE", url: `${url}/${disconnected}`, headers: tailscale });
    expect(deleted.statusCode).toBe(204);
    expect(deleted.body).toBe("");
    expect(await list(first)).toEqual(firstApps.filter(item => item.id !== disconnected));
    expect(await list(second)).toEqual(secondApps);
    expect(await resolve(firstLaptop.access_token)).toBeNull();

    const refreshFields = (pair: typeof firstLaptop) => ({
      grant_type: "refresh_token", client_id: pair.clientId, refresh_token: pair.refresh_token, resource,
    });
    const refused = await app.inject({
      method: "POST", url: "/api/oauth/token",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams(refreshFields(firstLaptop)).toString(),
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toBe("invalid_grant");
    for (const pair of allTokens.slice(1)) {
      expect(await resolve(pair.access_token)).not.toBeNull();
      const refreshed = await tokenRequest(app, refreshFields(pair));
      expect(await resolve(refreshed.access_token)).not.toBeNull();
    }

    const audit = await sql<{ action: string; user_id: string; item_id: string }[]>`
      SELECT * FROM audit_entries WHERE item_kind = 'connected_app'
    `;
    expect(audit).toHaveLength(5);
    for (const [owner, apps] of [[users[0]!.id, firstApps], [users[1]!.id, secondApps]] as const) {
      for (const { id } of apps) expect(audit).toContainEqual(expect.objectContaining({
        action: "mcp.app.connect", user_id: owner, item_id: id,
      }));
    }
    expect(audit.filter(entry => entry.action === "mcp.app.disconnect")).toEqual([
      expect.objectContaining({ user_id: users[0]!.id, item_id: disconnected }),
    ]);
    for (const pair of allTokens) {
      expect(JSON.stringify(audit)).not.toContain(pair.access_token);
      expect(JSON.stringify(audit)).not.toContain(pair.refresh_token);
    }
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 120_000);
