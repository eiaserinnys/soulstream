import { readSteeringDeliveryInvokers } from "../src/session/steering_delivery_invoker.js";
import { settingsApiHandlers } from "../src/mcp/settings_api_handlers.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { randomUUID } from "node:crypto";
import fastify from "fastify";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { createMcpCentralService } from "../src/mcp_central/service.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import { registerLibrarianRoutes, tickLibrarian, type LibrarianOptions } from "../src/librarian/librarian.js";

let db: PagePostgresHarness;
const app = fastify();
const id = randomUUID();
const ref = "{{secret:atom-key-" + id + "}}";
const record = { id, agent_id: "own", is_active: true, access_scope: "branches", api_managed: true, name: null };
let keys: object[];
let grants: object[];
const root = randomUUID(), child = randomUUID(), project = randomUUID();
const write = (node_id: string) => ({
  node_id, id: randomUUID(), key_id: id, group_id: null, user_id: null, everyone: false, level: "write", source: "api",
});
const accepted = { status: 200, body: { outcome: "delivered", delivered: true } };
const send = vi.fn<LibrarianOptions["send"]>();
const options: LibrarianOptions = {
  sql: async () => db.liveSql,
  hostSecrets: () => [],
  config: async () => ({ atom_enabled: true, atom_server_url: "https://atom.example.test" }),
  currentEmail: (r) => r.headers["test-email"] as string,
  isAdminEmail: (email) => email === "admin@example.test",
  send,
};
const url = "/api/settings/librarian";
const admin = { "test-email": "admin@example.test" };
const choice = { session_id: "pas", interval_days: 3, card_limit: 17, expectedVersion: 0 };
const put = (payload = choice) => app.inject({ url, method: "PUT", headers: admin, payload });
const get = async () => (await app.inject({ url, headers: admin })).json().settings;
const now = Date.UTC(2026, 11, 1);
const tick = (days = 0) => tickLibrarian(options, now + days * 86400000);
beforeAll(async () => {
  db = await createPagePostgresHarness({ currentSchema: true });
  registerLibrarianRoutes(app, options);
  const { sql } = db;
  await sql`INSERT INTO users(email,is_admin) VALUES ('admin@example.test',true),('reader@example.test',false)`;
  await sql`INSERT INTO folders(id,name) VALUES ('private','Hidden title')`;
  await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) SELECT 'team','Secret name',id FROM users WHERE email='admin@example.test'`;
  await sql`INSERT INTO sessions(session_id,agent_id,node_id,pas_kind,status,folder_id) VALUES ('pas','team','one','team','completed','private')`;
  await sql`INSERT INTO roles(name) VALUES ('limited')`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) SELECT id,'folder','private','view' FROM roles WHERE name='limited'`;
  const mcp = createMcpCentralService({ resolveSql: options.sql });
  for (const node of ["one", "two"]) await mcp.addManagedNode(node);
  for (const server of ["atom", "own"])
    await mcp.putServer(server, {
      type: "streamable_http",
      node_scope: ["one", "two"],
      config: {
        url: "https://atom.example.test/mcp",
        headers: { "X-Api-Key": server === "own" ? ref : "shared-value" },
      },
    });
  await mcp.putProfile("profile", { mcp_servers: ["own"] });
  await mcp.setAgentBindings("team", { node_ids: ["one", "two"], mcp_profile_id: "profile" });
  await sql`INSERT INTO atom_profile_keys(profile_id,atom_key_id,mcp_server_id) VALUES ('profile',${id},'own')`;
  await sql`INSERT INTO folders(id,name,kind,parent_folder_id) VALUES
    ('knowledge','Knowledge','knowledge',null),('child','Child','normal','knowledge')`;
  await sql`INSERT INTO atom_branch_mappings(atom_node_id,atom_node_title,folder_id) VALUES
    (${root},'Knowledge','knowledge'),(${child},'Child','child'),(${project},'Project','private')`;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) => Response.json(url.pathname.endsWith("/grants") ? grants : keys)),
  );
}, 30000);
afterAll(async () => {
  vi.unstubAllGlobals();
  await app.close();
  await db?.cleanup();
});
beforeEach(async () => {
  const { sql } = db;
  keys = [record];
  grants = [];
  send.mockReset().mockResolvedValue(accepted);
  await sql`UPDATE mcp_managed_nodes SET central_active=true, applied_mode='central',
    applied_revision=(SELECT current_revision FROM mcp_config_state WHERE id=1)`;
  await sql`DELETE FROM system_settings WHERE setting_key IN ('librarian','librarian_run','multi_user')`;
  await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('multi_user','{"enabled":true}','admin')`;
  await sql`DELETE FROM role_assignments WHERE principal_kind='agent_profile' OR role_id IN (SELECT id FROM roles WHERE name='limited')`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) SELECT r.id,'agent_profile',p.principal_id FROM roles r,agent_profiles p WHERE r.name='limited' AND p.agent_id='team'`;
  await sql`UPDATE sessions SET pas_kind='team',status='completed',metadata='[{"type":"persistent_session","value":{"enabled":true}}]' WHERE session_id='pas'`;
  await sql`DELETE FROM session_event_archives`;
  await sql`UPDATE folders SET archived=false WHERE id='private'`;
  await sql`UPDATE mcp_profiles SET mcp_servers='["own"]' WHERE id='profile'`;
  await sql`UPDATE atom_profile_keys SET enabled=true,follow_kind='nobody',user_id=null`;
  await sql`UPDATE mcp_servers SET config=${sql.json({ url: "https://atom.example.test/mcp", headers: { "X-Api-Key": ref }, allow_in_sandbox: true })},node_overrides='{}' WHERE id='own'`;
  await sql`INSERT INTO mcp_secrets(name,value) VALUES (${"atom-key-" + id},'own-value') ON CONFLICT(name) DO UPDATE SET value=EXCLUDED.value`;
  await sql`INSERT INTO atom_connection(server_url,admin_key,import_decision,import_decided_at) VALUES ('https://atom.example.test','admin-value','skipped',now()) ON CONFLICT DO NOTHING`;
});
it("requires a signed-in human Admin, bounded integers and the current version", async () => {
  for (const headers of [
    {},
    { "test-email": "reader@example.test" },
    { ...admin, "x-soulstream-agent-session-id": "pas" },
    { "x-soulstream-agent-session-id": "external" },
  ]) {
    for (const method of ["GET", "PUT"] as const)
      expect([401, 403]).toContain(
        (await app.inject({ url, method, headers, ...(method === "PUT" ? { payload: choice } : {}) })).statusCode,
      );
  }
  expect(await get()).toMatchObject({ session_id: null, interval_days: 30, card_limit: 50, version: 0 });
  for (const patch of [
    { interval_days: 0 },
    { interval_days: 366 },
    { card_limit: 0 },
    { card_limit: 501 },
    { card_limit: 1.5 },
  ])
    expect((await put({ ...choice, ...patch })).statusCode).toBe(422);
  expect((await put()).statusCode).toBe(200);
  expect((await put()).statusCode).toBe(409);
});
const failures: [string, () => unknown][] = [
  [
    "archived",
    () =>
      db.sql`INSERT INTO session_event_archives(session_id,part_seq,backend_id,object_key,format_version,first_event_id,last_event_id,event_count,compressed_bytes,sha256,state) VALUES ('pas',1,'store','part',1,1,1,1,1,repeat('a',64),'committed')`,
  ],
  [
    "wrong_key_link",
    () =>
      db.sql`UPDATE mcp_servers SET config=jsonb_set(config,'{headers,Authorization}','"extra"') WHERE id='own'`,
  ],
  ["multi_user_off", () => db.sql`UPDATE system_settings SET value='{}' WHERE setting_key='multi_user'`],
  ["not_team", () => db.sql`UPDATE sessions SET pas_kind=null`],
  ["not_persistent", () => db.sql`UPDATE sessions SET metadata='[]'`],
  ["archived", () => db.sql`UPDATE folders SET archived=true`],
  [
    "admin_profile",
    () =>
      db.sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) SELECT id,'agent_profile',(SELECT principal_id FROM agent_profiles WHERE agent_id='team') FROM roles WHERE system_key='admin'`,
  ],
  [
    "shared_folder",
    () =>
      db.sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) SELECT id,'user',(SELECT id FROM users WHERE email='reader@example.test') FROM roles WHERE name='limited'`,
  ],
  ["key_disabled", () => db.sql`UPDATE atom_profile_keys SET enabled=false`],
  ["shared_key", () => db.sql`UPDATE mcp_profiles SET mcp_servers='["atom"]'`],
  ["shared_key", () => db.sql`UPDATE mcp_profiles SET mcp_servers='["own","atom"]'`],
  [
    "personal_follow",
    () =>
      db.sql`UPDATE atom_profile_keys SET follow_kind='user',user_id=(SELECT id FROM users WHERE email='reader@example.test')`,
  ],
  ["worker_not_ready", () => db.sql`UPDATE mcp_managed_nodes SET central_active=false WHERE node_id='one'`],
  ["worker_not_ready", () => db.sql`UPDATE mcp_managed_nodes SET applied_mode='local' WHERE node_id='one'`],
  ["worker_not_ready", () => db.sql`UPDATE mcp_managed_nodes SET applied_revision=applied_revision-1 WHERE node_id='one'`],
  ["write_outside_knowledge", () => (grants = [write(root), write(project)])],
  ["write_outside_knowledge", () => (grants = [write(randomUUID())])],
  ["inactive_key", () => (keys = [{ ...record, is_active: false }])],
  ["personal_key", () => (keys = [{ ...record, owner_user_id: randomUUID() }])],
  ["key_scope", () => (keys = [{ ...record, access_scope: "all" }])],
  ["key_scope", () => (keys = [{ ...record, access_scope: undefined }])],
  [
    "wrong_key_link",
    () =>
      db.sql`UPDATE mcp_servers SET node_overrides='{"one":{"type":"streamable_http","config":{"headers":{"x-api-key":"other"},"allow_in_sandbox":true}}}' WHERE id='own'`,
  ],
  [
    "sandbox_denied",
    () =>
      db.sql`UPDATE mcp_servers SET node_overrides=jsonb_build_object('one',jsonb_build_object('type',type,'config',config-'allow_in_sandbox')) WHERE id='own'`,
  ],
  ["sandbox_denied", () => db.sql`UPDATE mcp_secrets SET value='shared-value' WHERE name=${"atom-key-" + id}`],
  ["snapshot_failed", () => db.sql`DELETE FROM mcp_secrets WHERE name=${"atom-key-" + id}`],
  ["atom_disconnected", () => db.sql`DELETE FROM atom_connection`],
  [
    "atom_unavailable",
    () => vi.mocked(fetch).mockRejectedValueOnce(Error("offline")).mockRejectedValueOnce(Error("offline")),
  ],
];
it.each(failures)("refuses %s on save and again before dispatch", async (reason, breakCondition) => {
  const saved = await put();
  expect(saved.statusCode, saved.body).toBe(200);
  await breakCondition();
  const refused = await put({ ...choice, expectedVersion: 1 });
  expect(refused.statusCode).toBe(422);
  expect(refused.json().reason).toBe(reason);
  await tick();
  expect(send).not.toHaveBeenCalled();
  const [run] = await db.sql`SELECT value FROM system_settings WHERE setting_key='librarian_run'`;
  expect(run?.value.reason).toBe(reason);
});
it("claims once across timers, wakes with only profile rights and preserves cadence across edits", async () => {
  await put();
  send.mockImplementation(async (payload) => {
    expect(payload.caller_info).toEqual({ source: "system" });
    expect(payload.user).toBe("system");
    expect(payload.text).toContain("17");
    expect(payload.text).not.toMatch(/Hidden title|Secret name|own-value|admin@example|pas|team/);
    expect(payload.delivery_intent).toBe("durable_next_turn");
    expect(payload.delivery_id).toBeTruthy();
    const invokers = await readSteeringDeliveryInvokers(db.sql, payload.agentSessionId, [payload.delivery_id!]);
    const rights = await resolveAgentEffectivePermission(db.sql, payload.agentSessionId, undefined, invokers);
    expect(rights.access.restricted).toBe(true);
    expect(rights.runPeople).toEqual([null]);
    expect(rights.explain("private").level).toBe("view");
    return accepted;
  });
  await Promise.all([tick(), tickLibrarian({ ...options, sql: async () => db.peerLiveSql }, now)]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await get()).toMatchObject({
    last_run_at: new Date(now).toISOString(),
    last_result: "started",
    next_run_at: new Date(now + 3 * 86400000).toISOString(),
  });
  await put({ ...choice, interval_days: 2, expectedVersion: 1 });
  await tick(1);
  await db.sql`UPDATE sessions SET status='running'`;
  await tick(2);
  expect(send).toHaveBeenCalledTimes(1);
  await db.sql`UPDATE sessions SET status='completed'`;
  await tick(2);
  expect(send).toHaveBeenCalledTimes(2);
});
it("is silent without a choice, audits reason transitions and retries on recovery", async () => {
  const baseline = (await db.sql`SELECT action FROM audit_entries WHERE action LIKE 'librarian.%'`).length;
  await tick();
  expect(await db.sql`SELECT * FROM system_settings WHERE setting_key='librarian_run'`).toHaveLength(0);
  expect(await db.sql`SELECT * FROM audit_entries WHERE action LIKE 'librarian.%'`).toHaveLength(baseline);
  expect(send).not.toHaveBeenCalled();
  await put();
  keys = [];
  await tick();
  await tick();
  keys = [{ ...record, access_scope: "all" }];
  await tick();
  keys = [record];
  await tick();
  expect(send).toHaveBeenCalledOnce();
  const audit =
    await db.sql`SELECT action,reason FROM audit_entries WHERE action LIKE 'librarian.%' ORDER BY occurred_at OFFSET ${baseline}`;
  expect(audit.map((row) => row.reason ?? row.action)).toEqual([
    "librarian.settings",
    "inactive_key",
    "key_scope",
    "librarian.started",
  ]);
});
it("refuses an Admin session through the settings tool", async () => {
  const host = {
    app,
    authBearerToken: "test",
    resolveSessionOwner: async () => ({ ownerEmail: "admin@example.test", access: { restricted: false } }),
  } as unknown as McpHostOptions;
  const result = await settingsApiHandlers.call_settings_api(host, { path: url, method: "PUT", body: choice }, {
    principal: "internal",
    callerSessionId: "pas",
  } as Parameters<typeof settingsApiHandlers.call_settings_api>[2]);
  expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("403") }] });
  expect((await get()).version).toBe(0);
});
it("does not dispatch if the switch changes while waiting for Atom", async () => {
  await put();
  vi.mocked(fetch).mockImplementationOnce(async () => {
    await db.sql`UPDATE system_settings SET value='{}' WHERE setting_key='multi_user'`;
    return Response.json(keys);
  });
  await tick();
  expect(send).not.toHaveBeenCalled();
});
it("defers a claim if the worker falls behind during Atom verification", async () => {
  expect((await put()).statusCode).toBe(200);
  vi.mocked(fetch).mockImplementationOnce(async () => {
    await db.sql`UPDATE mcp_managed_nodes SET applied_revision=applied_revision-1 WHERE node_id='one'`;
    return Response.json(keys);
  });
  await tick();
  expect(send).not.toHaveBeenCalled();
  expect((await get()).last_run_at).toBeNull();
});

it("allows knowledge writes including descendants, ignoring other keys and read grants", async () => {
  grants = [write(root), write(child), { ...write(project), level: "read" }, { ...write(project), key_id: randomUUID() }];
  expect((await put()).statusCode).toBe(200);
  await tick();
  expect(send).toHaveBeenCalledOnce();
});

it.each(["delivered", "auto_resumed", "queued", "unknown"])("records %s without a quick retry", async (outcome) => {
  await put();
  send.mockResolvedValueOnce({ status: 200, body: { outcome, delivered: outcome === "unknown" ? null : outcome !== "queued" } });
  await tick();
  await tick(1);
  expect(send).toHaveBeenCalledOnce();
  const result = outcome === "unknown" ? "unknown" : "started";
  expect((await get()).last_result).toBe(result);
  const [audit] = await db.sql`SELECT action FROM audit_entries WHERE action LIKE 'librarian.%' ORDER BY occurred_at DESC LIMIT 1`;
  expect(audit?.action).toBe("librarian." + result);
});

it.each(["deferred", "suppressed", "403", "503", "exception"])("audits %s and retries after five minutes", async (outcome) => {
  await put();
  if (outcome === "exception") send.mockRejectedValueOnce(Error("offline"));
  else send.mockResolvedValueOnce({ status: Number(outcome) || 200, body: { outcome, delivered: false } });
  await tick();
  const retry = now + 5 * 60000;
  expect(await get()).toMatchObject({ last_result: "failed", next_run_at: new Date(retry).toISOString() });
  const [audit] = await db.sql`SELECT action,result FROM audit_entries WHERE action LIKE 'librarian.%' ORDER BY occurred_at DESC LIMIT 1`;
  expect(audit).toMatchObject({ action: "librarian.failed", result: "failed" });
  await tickLibrarian(options, retry - 1);
  expect(send).toHaveBeenCalledOnce();
  await tickLibrarian(options, retry);
  expect(send).toHaveBeenCalledTimes(2);
  expect((await get()).last_result).toBe("started");
});
it("keeps the previous run when cleared and reselected", async () => {
  await put();
  await tick();
  const cleared = await app.inject({
    url,
    method: "PUT",
    headers: admin,
    payload: { ...choice, session_id: null, expectedVersion: 1 },
  });
  expect(cleared.statusCode).toBe(200);
  expect(await get()).toMatchObject({ reason: "not_configured", next_run_at: null });
  await tick(1);
  expect(send).toHaveBeenCalledOnce();
  await put({ ...choice, expectedVersion: 2 });
  await tick(1);
  expect(send).toHaveBeenCalledOnce();
});
