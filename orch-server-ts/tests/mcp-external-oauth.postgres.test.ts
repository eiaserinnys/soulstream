import { EventReadRepository } from "../src/control_plane/repositories/event_read_repository.js";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, it } from "vitest";
import { AUTH_COOKIE_NAME } from "../src/auth/auth_cookie.js";
import { createSessionCommandAudit } from "../src/audit/session_command_audit.js";
import { FlatFolderContentHost } from "../src/board/flat_folder_content_host.js";
import { MarkdownDocumentService } from "../src/board/markdown_document_service.js";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { SessionMutationRepository } from "../src/control_plane/repositories/session_mutation_repository.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { createAuthAudit } from "../src/audit/auth_audit.js";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { ExternalEventsService } from "../src/external_events/service.js";
import { registerExternalEventsRoutes } from "../src/mcp/external_events_transport.js";
import { OwnedAgentService } from "../src/owned-agents/service.js";
import { SqlOwnedAgentRepository } from "../src/owned-agents/repository.js";
import { registerOAuthRoutes, type OAuthRouteOptions } from "../src/oauth/oauth_routes.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { registerProductionAuthGuard } from "../src/runtime/production_auth_guard.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { unusedClusterDependencies } from "./mcp-cluster-unused-fixture.js";

const issuer = "http://oauth.example.test";
const path = "/external/mcp";
const resource = issuer + path;
const email = "mcp-person@example.test";
const verifier = "v".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const redirect = "http://127.0.0.1:10001/callback";
type App = FastifyInstance;
let app: App;
let db: IsolatedPostgres;
let sql: IsolatedPostgres["sql"];
let accountId: string;
let audit: ReturnType<typeof createAuthAudit>;
let events: ExternalEventsService;
let closeIngress: () => Promise<void>;
let stateDir: string;
let roleId: string;
let ownedAgents: OwnedAgentService;
let denyOAuthAccount: string | null = null;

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
  ownedAgents = new OwnedAgentService(new SqlOwnedAgentRepository({ resolveSql: async () => liveSql, close: async () => {} }),
    async email => {
      const [user] = await sql<{ disabled: boolean }[]>`SELECT disabled FROM users WHERE email=${email}`;
      return user ? { email, disabled: user.disabled, isAdmin: true, allowedFolderIds: [] } : null;
    }, "legacy");
  const cards = new CardControlPlaneService(services, { appendEventTx: async () => 0 });
  const resolver = { resolveSql: async () => liveSql, close: async () => {} };
  audit = createAuthAudit(resolver);
  const commandAudit = createSessionCommandAudit(async () => sql, () => null);
  const sessionReads = new SessionReadRepository(sql);
  const sessionMutations = new SessionMutationRepository(sql);
  const deliveries = new SessionDeliveryRepository(sql);
  await sql`INSERT INTO sessions(session_id,folder_id,node_id,status,created_by_user_id)
    VALUES ('steering-target','a','node','running',${accountId})`;
  const host = new FlatFolderContentHost(resolver, new MarkdownDocumentService(resolver, async () => {}),
    undefined as never, async () => {}, async () => {});
  const listFolders = async () => sql`SELECT id,name,parent_folder_id AS "parentFolderId" FROM folders`;
  const sessions = {
    commandAudit,
    router: {
      waitForNode: async () => {},
      selectLaunchNode: async () => ({ node: { nodeId: "node" }, profileId: "worker" }),
      createSession: (payload: { agentSessionId: string; caller_info: Record<string, unknown>; prompt: string }) =>
        ({ node: { nodeId: "node" }, payload }),
    },
    bridge: {
      sendPendingCommand: async ({ payload }: { payload: { agentSessionId: string; caller_info: Record<string, unknown>; prompt: string } }) => {
        await sessionMutations.registerSession({
          idempotencyKey: payload.agentSessionId, sessionId: payload.agentSessionId, nodeId: "node", agentId: "worker",
          claudeSessionId: null, sessionType: "new", prompt: payload.prompt, clientId: null, status: "running",
          createdAt: new Date(), updatedAt: new Date(), callerSessionId: null, predecessorSessionId: null,
          callerInfo: payload.caller_info,
        });
        return { type: "create_session_ack", agentSessionId: payload.agentSessionId };
      },
    },
  } as unknown as McpHostOptions["cluster"]["sessions"];
  const steering = {
    commandAudit,
    deliveryRepositoryProvider: async () => deliveries,
    router: {
      requireNodeForExistingSession: async () => ({ nodeId: "node" }),
      routeExistingSessionPendingCommand: async () => ({}),
    },
    bridge: { sendPendingCommand: async () => ({ type: "intervene_ack", status: "ok", delivered: true }) },
  } as unknown as McpHostOptions["sessionMessages"];
  stateDir = await mkdtemp(join(tmpdir(), "mcp-oauth-"));
  events = await ExternalEventsService.open({
    path: join(stateDir, "events.json"), owner: "fixture",
    post: async (_url, body) => ({ status: 200, body: JSON.stringify({ challenge: JSON.parse(body).challenge }) }),
  });
  app = Fastify();
  registerProductionAuthGuard(app, {
    externalMcpPath: path,
    resolveTokenAccess: async () => ({ ok: false, statusCode: 401, detail: "Authentication required" }),
  });
  const oauth: OAuthRouteOptions = {
    issuer, sql, mcpResource: resource,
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
      authorizeUser: async user => denyOAuthAccount === user.email ? "no_user" : null,
    },

  };
  registerOAuthRoutes(app, oauth);
  closeIngress = registerExternalEventsRoutes(app, {
    ...unusedClusterDependencies,
    authBearerToken: "internal", nodeCredentials: null,
    board: { host, catalogFolderProvider: { listFolders }, broadcaster: { append() {} } } as unknown as McpHostOptions["board"],
    folders: { serviceProvider: async () => ({ getAllFolders: listFolders }) } as unknown as McpHostOptions["folders"],
    cluster: { ...unusedClusterDependencies.cluster, sessions, readSession: id => sessionReads.getSession(id),
      logger: app.log },
    sessions: { repositoryProvider: async () => ({ sessionReads, eventReads: new EventReadRepository(sql) }) } as McpHostOptions["sessions"],
    sessionMessages: steering,
    resolveOwnerAccess: async email => {
      const [user] = await sql<{ id: string; is_admin: boolean }[]>`SELECT id, is_admin FROM users WHERE email=${email}`;
      if (user!.is_admin) return { restricted: false, allowedFolderIds: [] };
      const policy = await readFolderPolicy(sql, user!.id);
      return { restricted: true, allowedFolderIds: policy.visible, policy };
    },
    cards: {
      cardServiceProvider: async () => cards,
      provider: { listFolders: async () => [{ id: "a" }, { id: "b" }], listSessionAssignments: () => ({}) },
      resolveAccess: () => { throw new Error("Expected person-scoped access"); },
    },
    externalLlm: { service: events, getSession: async () => null },
    audit,
  }, { path, ownedAgents, nodeId: "test", source: "test-mcp", displayName: "Test MCP",
    auth: { requireAuth: true, bearerToken: "legacy", allowedHosts: [] },
  }, oauth);
}, 120_000);

afterAll(async () => {
  await closeIngress?.();
  await app?.close();
  await audit?.close();
  if (stateDir) await rm(stateDir, { recursive: true, force: true });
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

async function signIn(scope: string) {
  const registered = await register(app, redirect, scope);
  expect(registered.statusCode, registered.body).toBe(201);
  const clientId = registered.json().client_id as string;
  const callback = await authorize(app, clientId, redirect, scope === "mcp" ? { scope, resource } : { scope });
  const tokens = await exchange(app, clientId, callback, scope === "mcp" ? { resource } : {});
  return { ...tokens, clientId };
}

const tool = (name: string, args: object, access: string) =>
  rpc("tools/call", { name, arguments: args }, access);

it("discovers sign-in and accepts only active MCP tokens", async () => {
  const response = await rpc("tools/list", {});
  expect(response.statusCode).toBe(401);
  const challenge = String(response.headers["www-authenticate"]);
  const metadataUrl = challenge.match(/resource_metadata="([^"]+)"/)?.[1];
  expect(challenge).toMatch(/^Bearer /);
  const metadata = await app.inject(new URL(metadataUrl!).pathname);
  expect(metadata.json()).toMatchObject({ resource, authorization_servers: [issuer], scopes_supported: ["mcp"] });
  expect((await app.inject("/.well-known/oauth-protected-resource")).json().scopes_supported).not.toContain("mcp");
  const discovery = await app.inject({ url: "/.well-known/oauth-authorization-server", headers: { host: new URL(issuer).host } });
  expect(discovery.json()).toMatchObject({ issuer, registration_endpoint: issuer + "/api/oauth/register" });
  const mcp = await signIn(metadata.json().scopes_supported[0]);
  const get = (access: string) => tool("get_card", { card_id: "card-a" }, access);
  expect((await get(mcp.access_token)).json().result.structuredContent.card.id).toBe("card-a");

  const rest = await signIn("cards:read");
  const desktop = await exchange(app, "soul-desktop", await authorize(app, "soul-desktop", redirect, { scope: "desktop" }));
  const webId = "mcp-web";
  const webCallback = "https://web.example.test/callback";
  await sql`INSERT INTO oidc_clients(client_id,name,client_secret,redirect_uris,token_endpoint_auth_method)
    VALUES (${webId},'Web','test-secret',ARRAY[${webCallback}],'client_secret_post')`;
  const web = await exchange(app, webId, await authorize(app, webId, webCallback, { scope: "openid profile email" }), { client_secret: "test-secret" });
  for (const access of [rest.access_token, desktop.access_token, web.access_token]) {
    expect((await get(access)).statusCode).toBe(401);
  }
  await sql`UPDATE users SET disabled=true WHERE id=${accountId}`;
  try {
    expect((await get(mcp.access_token)).statusCode).toBe(401);
  } finally {
    await sql`UPDATE users SET disabled=false WHERE id=${accountId}`;
  }
  const expired = await signIn("mcp");
  await sql`UPDATE oauth_entities SET expires_at=now()-interval '1 second' WHERE kind='AccessToken' AND id=${expired.access_token}`;
  expect((await get(expired.access_token)).statusCode).toBe(401);
  const revoke = await app.inject({ method: "POST", url: "/api/oauth/revoke",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams({ client_id: mcp.clientId, token: mcp.access_token }).toString() });
  expect(revoke.statusCode, revoke.body).toBe(200);
  expect((await get(mcp.access_token)).statusCode).toBe(401);
}, 30_000);

it("blocks an already-issued MCP token once authorizeUser rejects its account", async () => {
  const mcp = await signIn("mcp");
  expect((await rpc("tools/list", {}, mcp.access_token)).statusCode).toBe(200);
  denyOAuthAccount = email;
  try {
    expect((await rpc("tools/list", {}, mcp.access_token)).statusCode).toBe(401);
  } finally {
    denyOAuthAccount = null;
  }
  expect((await rpc("tools/list", {}, mcp.access_token)).statusCode).toBe(200);
}, 30_000);

it("keeps registered keys and the shared credential ahead of OAuth", async () => {
  const owned = await ownedAgents.create(email, "External agent");
  const personal = await ownedAgents.issue(email, owned.id);
  const shared = await ownedAgents.registerExisting(email);
  for (const access of [personal.token, "legacy"]) {
    const response = await rpc("tools/list", {}, access);
    expect(response.statusCode).toBe(200);
    expect(response.json().result.tools).toContainEqual(expect.objectContaining({ name: "list_recurring_jobs" }));
  }
  await ownedAgents.revoke(email, owned.id, personal.credential.id);
  await ownedAgents.revoke(email, shared.agent.id, shared.credential.id);
  for (const access of [personal.token, "legacy"]) {
    const response = await rpc("tools/list", {}, access);
    expect(response.statusCode).toBe(401);
    expect(response.headers["www-authenticate"]).toContain("resource_metadata");
  }
}, 30_000);

it("enforces current folder grants and audits reads, changes and refusals", async () => {
  const mcp = await signIn("mcp");
  const call = async (name: string, args: object) => (await tool(name, args, mcp.access_token)).json().result;
  const inventory = (await rpc("tools/list", {}, mcp.access_token)).json().result.tools;
  expect(inventory.some((item: { name: string }) => item.name.includes("recurring_job"))).toBe(false);
  expect(await call("create_recurring_job", {})).toMatchObject({
    isError: true, content: [{ text: "Recurring-job tools require a registered external agent." }],
  });
  expect(await call("get_card", { card_id: "card-b" })).toMatchObject({ isError: true });
  expect(await call("search_cards", { query: "Hidden", folder_id: "b" })).toMatchObject({ isError: true });
  expect(await call("create_card", { folder_id: "b", title: "Denied", request: "Denied" })).toMatchObject({ isError: true });
  expect((await call("get_card", { card_id: "card-a" })).structuredContent.card.id).toBe("card-a");
  expect(await call("create_card", { folder_id: "a", title: "Allowed", request: "Allowed" })).not.toHaveProperty("isError", true);
  await sql`DELETE FROM role_entries WHERE role_id=${roleId}`;
  try {
    expect(await call("get_card", { card_id: "card-a" })).toMatchObject({ isError: true });
  } finally {
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${roleId},'folder','a','edit')`;
  }
  await audit.close();
  const entries = await sql`SELECT entry_type,user_id,source_client_id,actor_label FROM audit_entries
    WHERE source_client_id=${mcp.clientId}`;
  for (const entry_type of ["read", "change", "refused"]) {
    expect(entries).toContainEqual({ entry_type, user_id: accountId, source_client_id: mcp.clientId, actor_label: "Native test app" });
  }
}, 30_000);

it("keeps subscriptions across refresh and isolates apps and people", async () => {
  const mcp = await signIn("mcp");
  const otherApp = await signIn("mcp");
  const originalAccount = accountId;
  const [other] = await sql<{ id: string }[]>`INSERT INTO users(email) VALUES ('other-mcp@example.test') RETURNING id`;
  accountId = other!.id;
  let otherPerson;
  try {
    otherPerson = await exchange(app, mcp.clientId,
      await authorize(app, mcp.clientId, redirect, { scope: "mcp", resource }), { resource });
  } finally {
    accountId = originalAccount;
  }
  const subscription = { name: "soulstream.message.created", arguments: { recipient_label: "OAuth recipient" },
    delivery: { mode: "webhook", url: "https://receiver.example/events", secret: "whsec_" + Buffer.alloc(32, 8).toString("base64") } };
  const event = async (method: string, access: string) => {
    const result = await rpc(method, subscription, access, "2026-07-28");
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).not.toHaveProperty("error");
    return result.json().result;
  };
  const created = await event("events/subscribe", mcp.access_token);
  const refreshed = await token(app, { grant_type: "refresh_token", client_id: mcp.clientId,
    refresh_token: mcp.refresh_token, resource });
  expect(refreshed.access_token).not.toBe(mcp.access_token);
  for (const access of [otherApp.access_token, otherPerson.access_token]) {
    expect((await tool("list_external_llm_recipients", {}, access)).json().result).toMatchObject({ isError: true });
    await event("events/unsubscribe", access);
    const foreign = await event("events/subscribe", access);
    expect(foreign.id).not.toBe(created.id);
    await event("events/unsubscribe", access);
  }
  expect(events.allRecipients()).toMatchObject([{ recipient_id: created.id }]);
  expect((await event("events/subscribe", refreshed.access_token)).id).toBe(created.id);
  await event("events/unsubscribe", refreshed.access_token);
  expect(events.allRecipients()).toEqual([]);
}, 30_000);

it("attributes steering, custom view changes and remote session creation to the signed-in app", async () => {
  const mcp = await signIn("mcp");
  const call = async (name: string, args: object) => {
    const response = await tool(name, args, mcp.access_token);
    const result = response.json().result;
    expect(result?.isError, response.body).not.toBe(true);
    return result.structuredContent;
  };
  await call("send_message_to_session", { target_session_id: "steering-target", message: "Audit this message" });
  const view = await call("create_custom_view", {
    folder_id: "a", title: "OAuth view", html: "<p>Before</p>", idempotency_key: "oauth-view-create",
  });
  await call("patch_custom_view", {
    custom_view_id: view.customView.id, expected_revision: 1, html: "<p>After</p>", idempotency_key: "oauth-view-patch",
  });
  const session = await call("create_remote_agent_session", {
    folder_id: "a", node_id: "node", agent_id: "worker", prompt: "OAuth session",
  });
  const entries = await sql`
    SELECT action, item_id, channel, user_id, source_client_id, actor_label FROM audit_entries
    WHERE item_id IN ('steering-target', ${view.boardItem.id}, ${session.agentSessionId})
    ORDER BY id
  `;
  const actor = { channel: "mcp", user_id: accountId, source_client_id: mcp.clientId, actor_label: "Native test app" };
  expect(entries).toEqual([
    { action: "session.steer.accepted", item_id: "steering-target", ...actor },
    { action: "session.steer.outcome", item_id: "steering-target", ...actor },
    { action: "board_item.upsert", item_id: view.boardItem.id, ...actor },
    { action: "board_item.upsert", item_id: view.boardItem.id, ...actor },
    { action: "session.create.accepted", item_id: session.agentSessionId, ...actor },
    { action: "session.create", item_id: session.agentSessionId, ...actor },
  ]);
  expect(await sql`SELECT created_by_user_id FROM board_items WHERE id=${view.boardItem.id}`)
    .toEqual([{ created_by_user_id: accountId }]);
}, 30_000);

it("denies restricted OAuth usage reads with multi-user off and allows unrestricted reads", async () => {
  const mcp = await signIn("mcp");
  await sql`INSERT INTO system_settings(setting_key,updated_by,value) VALUES ('multi_user','test','{"enabled":false}')
    ON CONFLICT(setting_key) DO UPDATE SET value=excluded.value`;
  const since = "2026-06-01T00:00:00Z";
  const until = "2026-06-02T00:00:00Z";
  const [other] = await sql`INSERT INTO users(email) VALUES ('payer@example.org') RETURNING id`;
  await sql`INSERT INTO sessions(session_id,folder_id,status,session_type) VALUES ('other-turn','b','idle','claude')`;
  await sql`INSERT INTO events(session_id,id,event_type,payload,created_at)
    VALUES ('other-turn',1,'complete','{"usage":{"input_tokens":10,"output_tokens":2}}',${since})`;
  await sql`INSERT INTO session_statistics_facts(session_id,event_id,part_key,fact_kind,recorded_at,
    source_event_type,normalization_version,provider,payer_kind,payer_id)
    VALUES ('other-turn',1,'usage','usage',${since},'complete',1,'claude','user',${other!.id})`;
  const names = ["list_turn_usage", "summarize_turn_usage"];
  for (const name of names) {
    for (const args of [{ since, until }, { since, until, payer: other!.id }]) {
      const result = (await tool(name, args, mcp.access_token)).json().result;
      expect(result.isError, JSON.stringify(result)).toBe(true);
      expect(result.content[0].text).toContain("Usage access denied");
    }
  }
  await sql`UPDATE users SET is_admin=true WHERE id=${accountId}`;
  try {
    for (const name of names) {
      const result = (await tool(name, { since, until }, mcp.access_token)).json().result;
      expect(result.isError, JSON.stringify(result)).toBeFalsy();
      const data = JSON.parse(result.content[0].text);
      expect(name === "list_turn_usage" ? data.total : data.totals.turns).toBe(1);
    }
  } finally {
    await sql`UPDATE users SET is_admin=false WHERE id=${accountId}`;
  }
});

it("lists and summarizes paid turns through OAuth with live grant changes", async () => {
  const mcp = await signIn("mcp");
  const inventory = (await rpc("tools/list", {}, mcp.access_token)).json().result.tools;
  const names = ["list_turn_usage", "summarize_turn_usage"];
  for (const name of names) expect(inventory).toContainEqual(expect.objectContaining({ name }));
  await sql`INSERT INTO system_settings(setting_key,updated_by,value) VALUES ('multi_user','test','{"enabled":true}')
    ON CONFLICT(setting_key) DO UPDATE SET value=excluded.value`;
  const since = "2026-07-01T00:00:00Z";
  const until = "2026-07-02T00:00:00Z";
  for (const folder of ["a","b"]) {
    const sid = "usage-"+folder;
    await sql`INSERT INTO sessions(session_id,folder_id,status,session_type) VALUES (${sid},${folder},'idle','claude')`;
    await sql`INSERT INTO events(session_id,id,event_type,payload,created_at) VALUES
      (${sid},1,'context_manifest','{"total_chars":123}',${since}),
      (${sid},2,'complete','{"usage":{"input_tokens":10,"output_tokens":2}}',${since})`;
    await sql`INSERT INTO session_statistics_facts(session_id,event_id,part_key,fact_kind,recorded_at,
      source_event_type,normalization_version,provider,payer_kind,payer_id)
      VALUES (${sid},2,'usage','usage',${since},'complete',1,'claude',${folder==="a"?"user":"system"},${folder==="a"?accountId:null})`;
  }
  async function verify(count: number, visibleSummaryTurn = true) {
    for (const name of names) {
      const result = (await tool(name, {since,until,...(name === "list_turn_usage" ? { limit: 1 } : {})},mcp.access_token)).json().result;
      expect(result.isError,JSON.stringify(result)).toBeFalsy();
      const data = JSON.parse(result.content[0].text);
      expect(JSON.stringify(data)).not.toContain("usage-b");
      if(name==="list_turn_usage") {
        expect(data.total).toBe(count);
        expect(data.next_cursor).toBe(count > 1 ? 1 : null);
        expect(data.turns).toHaveLength(Math.min(count, 1));
        if (count && visibleSummaryTurn) expect(data.turns[0].injection_chars).toBe(123);
        if (count && !visibleSummaryTurn) expect(data.turns[0]).toMatchObject({ session_id: null, event_id: null, input_tokens: 10, output_tokens: 2 });
      } else expect(data.totals).toMatchObject({ turns: count, sessions: count });
    }
  }
  await verify(1);
  await sql`INSERT INTO role_entries(role_id,resource_kind,settings_id,effect,level)
    VALUES (${roleId},'settings_tab','usage_view_all','allow','view')`;
  await verify(2);
  const [otherOwner] = await sql`INSERT INTO users(email) VALUES ('usage-summary-owner@example.org') RETURNING id`;
  await sql`UPDATE sessions SET summary_run=true, agent_owner_user_id=${otherOwner!.id} WHERE session_id='usage-a'`;
  await verify(1, false);
  await sql`DELETE FROM role_entries WHERE role_id=${roleId} AND settings_id='usage_view_all'`;
  await verify(0);
  await sql`UPDATE sessions SET agent_owner_user_id=${accountId} WHERE session_id='usage-a'`;
  await verify(1);
});
