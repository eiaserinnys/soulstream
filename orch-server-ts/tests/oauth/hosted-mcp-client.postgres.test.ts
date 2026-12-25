import { createHash } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, it } from "vitest";
import { AUTH_COOKIE_NAME } from "../../src/auth/auth_cookie.js";
import { FlatFolderContentHost } from "../../src/board/flat_folder_content_host.js";
import { MarkdownDocumentService } from "../../src/board/markdown_document_service.js";
import type { McpHostOptions } from "../../src/mcp/types.js";
import { readFolderPolicy } from "../../src/board/folder_policy.js";
import { createFolderContentSqlAdapter } from "../../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../../src/cards/card_control_plane_service.js";
import { registerExternalEventsRoutes } from "../../src/mcp/external_events_transport.js";
import { registerOAuthRoutes, type OAuthRouteOptions } from "../../src/oauth/oauth_routes.js";
import type { LivePostgresSql } from "../../src/runtime/live_db_sql.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "../isolated_postgres_harness.js";
import { unusedClusterDependencies } from "../mcp-cluster-unused-fixture.js";

import { registerClientRoutes } from "../../src/auth/oidc_client_routes.js";
import { createOidcClientRepository } from "../../src/auth/oidc_client_repository.js";
import { oauthScopes } from "../../src/oauth/oauth_access.js";

const issuer = "http://oauth.example.test";
const path = "/external/mcp";
const resource = issuer + path;
const email = "mcp-person@example.test";
const verifier = "v".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const redirect = "https://hosted.example.test/callback";
type App = FastifyInstance;
let app: App;
let db: IsolatedPostgres;
let sql: IsolatedPostgres["sql"];
let accountId: string;
let closeIngress: () => Promise<void>;
let roleId: string;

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
      const view = response.json<{ csrf: string; permissions: string; clientName: string }>();
      if (fields.resource === resource || fields.scope === "mcp") {
        expect(view.clientName).toBe("Hosted app fixture");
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
  db = await openIsolatedPostgres();
  sql = db.sql;
  const [user] = await sql<{ id: string }[]>`INSERT INTO users(email) VALUES (${email}) RETURNING id`;
  accountId = user!.id;
  await sql`INSERT INTO folders(id,name) VALUES ('a','A'),('b','B')`;
  await sql`INSERT INTO cards(id,folder_id,position_key,title,request,status)
    VALUES ('card-a','a','a0','Visible card','Request','todo'),('card-b','b','a0','Hidden card','Request','todo')`;
  const [role] = await sql<{ id: string }[]>`INSERT INTO roles(name) VALUES ('MCP member') RETURNING id`;
  roleId = role!.id;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${roleId},'user',${accountId})`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${roleId},'folder','a','edit')`;
  const liveSql = sql as unknown as LivePostgresSql;
  const services = createFolderContentSqlAdapter(liveSql);
  const cards = new CardControlPlaneService(services, { appendEventTx: async () => 0 });
  const resolver = { resolveSql: async () => liveSql, close: async () => {} };
  const host = new FlatFolderContentHost(resolver, new MarkdownDocumentService(resolver, async () => {}),
    undefined as never, async () => {}, async () => {});
  const listFolders = async () => sql`SELECT id,name,parent_folder_id AS "parentFolderId" FROM folders`;
  app = Fastify();
  const oauth: OAuthRouteOptions = {
    issuer, sql, mcpResource: resource,
    resolveDashboardPerson: async request => request.headers.cookie === AUTH_COOKIE_NAME + "=test-dashboard-session"
      ? { id: accountId } : null,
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

  };
  registerOAuthRoutes(app, oauth);
  registerClientRoutes(app, createOidcClientRepository(resolver), {
    currentEmail: req => req.headers["x-test-member"] ? "member" : email,
    isAdminEmail: candidate => candidate === email,
  });
  closeIngress = registerExternalEventsRoutes(app, {
    ...unusedClusterDependencies,
    authBearerToken: "internal", nodeCredentials: null,
    board: { host, catalogFolderProvider: { listFolders }, broadcaster: { append() {} } } as unknown as McpHostOptions["board"],
    folders: { serviceProvider: async () => ({ getAllFolders: listFolders }) } as unknown as McpHostOptions["folders"],
    resolveOwnerAccess: async email => {
      const [user] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email=${email}`;
      const policy = await readFolderPolicy(sql, user!.id);
      return { restricted: true, allowedFolderIds: policy.visible, policy };
    },
    cards: {
      cardServiceProvider: async () => cards,
      provider: { listFolders: async () => [{ id: "a" }, { id: "b" }], listSessionAssignments: () => ({}) },
      resolveAccess: () => { throw new Error("Expected person-scoped access"); },
    },
  }, { path, nodeId: "test", source: "test-mcp", displayName: "Test MCP",
    auth: { requireAuth: true, bearerToken: "legacy", allowedHosts: [] },
  }, oauth);
}, 120_000);

afterAll(async () => {
  await closeIngress?.();
  await app?.close();
  await db?.cleanup();
}, 30_000);

async function rpc(method: string, params: object, access?: string, version = "2025-06-18") {
  const response = await app.inject({ method: "POST", url: path, headers: {
    accept: "application/json, text/event-stream", "mcp-protocol-version": version,
    ...(version === "2026-07-28" ? { "mcp-method": method } : {}),
    ...(access ? { authorization: "Bearer " + access } : {}),
  }, payload: { jsonrpc: "2.0", id: 1, method, params: version === "2026-07-28" ? { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} } } : params } });
  return { statusCode: response.statusCode, headers: response.headers, body: response.body, json: () =>
    response.body.startsWith("event: ") ? JSON.parse(response.body.split("\n").find(line => line.startsWith("data: "))!.slice(6)) : response.json() };
}

const collection = "/api/admin/oidc-clients";

async function createClient(allowMcp?: boolean) {
  const created = await app.inject({ method: "POST", url: collection, payload: {
    name: "Hosted app fixture", redirect_uris: [redirect], first_party: false,
    token_endpoint_auth_method: "client_secret_post", ...(allowMcp === undefined ? {} : { allowMcp }),
  } });
  expect(created.statusCode, created.body).toBe(201);
  return created.json<{ id: string; client_id: string; client_secret: string; allowMcp: boolean }>();
}

async function callTool(accessToken: string) {
  return rpc("tools/call", { name: "get_card", arguments: { card_id: "card-a" } }, accessToken);
}

async function expectToolAccess(accessToken: string) {
  const response = await callTool(accessToken);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().result?.structuredContent?.card?.id, response.body).toBe("card-a");
}

it("lets an Admin enable MCP and refresh a person's access", async () => {
  const client = await createClient();
  expect(client.allowMcp).toBe(false);
  const { client_id, client_secret } = client;
  const mcp = { scope: "mcp", resource };
  expect((await authorize(app, client_id, redirect, mcp)).searchParams.get("error")).toBe("invalid_scope");
  const url = collection + "/" + client.id;
  const update = { method: "PATCH", url, payload: { allowMcp: true } } as const;
  expect((await app.inject({ ...update, headers: { "x-test-member": "yes" } })).statusCode).toBe(403);
  expect((await app.inject(update)).json()).toMatchObject({ allowMcp: true });
  expect(await sql`SELECT action, user_id FROM audit_entries WHERE item_id = ${client.id} AND action = 'oidc.client.change'`)
    .toEqual([{ action: "oidc.client.change", user_id: accountId }]);

  const tokens = await exchange(app, client_id, await authorize(app, client_id, redirect, mcp), { client_secret, resource });
  expect(tokens.scope).toBe("mcp");
  await expectToolAccess(tokens.access_token);
  const refreshed = await token(app, {
    grant_type: "refresh_token", client_id, client_secret, refresh_token: tokens.refresh_token, resource,
  });
  await expectToolAccess(refreshed.access_token);

  expect((await app.inject({ method: "PATCH", url, payload: { allowMcp: false } })).json()).toMatchObject({ allowMcp: false });
  expect((await callTool(refreshed.access_token)).statusCode).toBe(401);
  expect((await authorize(app, client_id, redirect, { scope: "mcp" })).searchParams.get("error")).toBe("invalid_scope");
  const identity = await exchange(app, client_id,
    await authorize(app, client_id, redirect, { scope: "openid profile email" }), { client_secret });
  expect(identity).toHaveProperty("id_token");
});

it.each(["disable", "delete"])("rejects the next MCP call after %s", async action => {
  const client = await createClient(true);
  const { client_id, client_secret } = client;
  const tokens = await exchange(app, client_id, await authorize(app, client_id, redirect, { resource }), { client_secret, resource });
  await expectToolAccess(tokens.access_token);
  const url = collection + "/" + client.id;
  const response = await app.inject(action === "delete" ? { method: "DELETE", url }
    : { method: "PATCH", url, payload: { enabled: false } });
  expect(response.statusCode).toBe(action === "delete" ? 204 : 200);
  expect((await callTool(tokens.access_token)).statusCode).toBe(401);
});

it("refuses REST scopes and HTTPS self-registration", async () => {
  const { client_id } = await createClient(true);
  for (const scope of oauthScopes) {
    expect((await authorize(app, client_id, redirect, { scope })).searchParams.get("error")).toBe("invalid_scope");
  }
  const registered = await app.inject({ method: "POST", url: "/api/oauth/register", payload: {
    client_name: "Unregistered hosted client", redirect_uris: [redirect],
    grant_types: ["authorization_code", "refresh_token"], scope: "mcp",
  } });
  expect(registered.statusCode).toBe(400);
});

it("lists the hosted app under its registered name and lets the person disconnect it", async () => {
  const url = "/api/oauth/connected-apps";
  const cookies = { [AUTH_COOKIE_NAME]: "test-dashboard-session" };
  type ConnectedApps = { apps: { id: string; name: string }[] };
  const before = (await app.inject({ url, cookies })).json<ConnectedApps>().apps;
  const { client_id, client_secret } = await createClient(true);
  const callback = await authorize(app, client_id, redirect, { scope: "mcp", resource });
  const tokens = await exchange(app, client_id, callback, { client_secret, resource });
  await expectToolAccess(tokens.access_token);

  const listed = await app.inject({ url, cookies });
  expect(listed.statusCode, listed.body).toBe(200);
  const added = listed.json<ConnectedApps>().apps.filter(app => !before.some(previous => previous.id === app.id));
  expect(added).toEqual([expect.objectContaining({ name: "Hosted app fixture" })]);

  const disconnected = await app.inject({ method: "DELETE", url: url + "/" + added[0]!.id, cookies });
  expect(disconnected.statusCode, disconnected.body).toBe(204);
  expect((await callTool(tokens.access_token)).statusCode).toBe(401);
  expect((await app.inject({ url, cookies })).json()).toEqual({ apps: before });
});
