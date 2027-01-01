import { appendCardUpdated } from "../src/cards/card_control_plane_runtime.js";
import { createSessionStreamEventFilter } from "../src/session/session_stream_event_filter.js";
import type { SessionStreamEvent } from "../src/sse/replay_broadcaster.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { listCardRouteBody, mutateCardRouteBody, type CardRouteBodyOptions } from "../src/cards/card_route_body.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import { appendCardEventTx } from "./card-work-postgres-fixture.js";
import { readSteeringDeliveryInvokers } from "../src/session/steering_delivery_invoker.js";
import { settingsApiHandlers } from "../src/mcp/settings_api_handlers.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { randomUUID } from "node:crypto";
import fastify from "fastify";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { createMcpCentralService } from "../src/mcp_central/service.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import { registerLibrarianRoutes, tickLibrarian, librarianTimer, type LibrarianOptions } from "../src/librarian/librarian.js";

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
const put = (payload: Record<string, unknown> = choice) => app.inject({ url, method: "PUT", headers: admin, payload });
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
        (await app.inject({ url, method, headers, ...(method === "PUT" ? { payload: { ...choice, weekly_misses: 9, monthly_percent: 18 } } : {}) })).statusCode,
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

it("asks once, limits disclosure and only reads eligible human replies on later runs", async () => {
  const { sql } = db;
  await sql`UPDATE folders SET archived=false WHERE id='knowledge'`;
  const issuer = "https://soul.test";
  const people = await sql`SELECT id,email FROM users WHERE NOT disabled`;
  const reader = people.find((u) => u.email === "reader@example.test")!.id;
  const adminId = people.find((u) => u.email === "admin@example.test")!.id;
  const identities = (ids: string[]) =>
    ids.map((subject) => ({ id: randomUUID(), identities: [{ issuer, subject }] }));
  let readers = people.map((u) => u.id),
    writers = [reader, adminId];
  let failure = "";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL, init: RequestInit) => {
      if (!url.pathname.endsWith("/card-access"))
        return Response.json(url.pathname.endsWith("/grants") ? grants : keys);
      if (failure === "down") return new Response(null, { status: 503 });
      const { card_ids } = JSON.parse(String(init.body));
      return Response.json({
        cards: card_ids.map((card_id: string) => ({ card_id, found: failure !== "unknown" })),
        readers: identities(readers),
        writers: identities(writers),
      });
    }),
  );
  const events: SessionStreamEvent[] = [];
  const emitCardUpdated = async (cardId: string, folderId: string): Promise<void> => {
    await appendCardUpdated(
      {
        broadcaster: { append: (event: SessionStreamEvent) => events.push(event) } as never,
        warn: (message) => {
          throw Error(message);
        },
      },
      cards,
      cardId,
      folderId,
    );
  };
  const cards = new CardControlPlaneService(
    createFolderContentSqlAdapter(db.liveSql),
    { appendEventTx: appendCardEventTx },
    { emitCardUpdated, emitFolderUpdated: async () => {} },
  );
  const routes = {
    cardServiceProvider: async () => cards,
    provider: { listFolders: () => sql`SELECT id FROM folders` },
  } as unknown as CardRouteBodyOptions;
  const { access: restricted } = await resolveAgentEffectivePermission(sql, "pas");
  const host = {
    librarian: { ...options, issuer },
    cards: routes,
    resolveOwnerAccess: async () => restricted,
    resolveSessionOwner: async () => ({ access: restricted, ownerEmail: "admin@example.test" }),
  } as unknown as McpHostOptions;
  const call = (
    args: Record<string, unknown>,
    callerSessionId: string | null = "pas",
    principal: "internal" | "external" = "internal",
  ) => executeMcpTool(host, "librarian", args, { principal, callerSessionId, nodeId: "one" });
  const ids = [randomUUID(), randomUUID()];
  const ask = {
    action: "ask",
    card_ids: ids,
    title: "Hidden Atom title",
    text: "Confidential question",
    options: ["Yes", "No"],
  };
  const list = { action: "list" };
  const settle = (card_id: string) => call({ action: "settle", card_id, note: "Resolved" });
  expect((await put()).statusCode).toBe(200);
  for (const caller of ["other-team", "personal", "admin-agent", null])
    expect((await call(list, caller)).isError).toBe(true);
  expect((await call(list, "pas", "external")).isError).toBe(true);
  expect(
    (
      await executeMcpTool(host, "librarian", list, {
        callerSessionId: "pas",
        principal: "internal",
        systemCaller: true,
        nodeId: "one",
      })
    ).isError,
  ).toBe(true);
  await sql`UPDATE atom_profile_keys SET enabled=false`;
  expect((await call(list)).isError).toBe(true);
  await sql`UPDATE atom_profile_keys SET enabled=true`;
  const [role] = await sql`INSERT INTO roles(name) VALUES ('Question users') RETURNING id`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${reader})`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','knowledge','use')`;
  const access = { restricted: true, policy: await readFolderPolicy(db.liveSql, reader) };
  const actor = { actorKind: "user" as const, actorSessionId: null, actorUserId: "reader@example.test" };
  const mutate = (
    op: Parameters<typeof mutateCardRouteBody>[1],
    card: string | undefined,
    body: object,
    who: Parameters<typeof mutateCardRouteBody>[5] = () => actor,
    scope = access,
  ) => mutateCardRouteBody(routes, op, card, { ...body, idempotencyKey: randomUUID() }, () => scope, who);
  for (failure of ["down", "unknown"]) {
    const refused = await call(ask);
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain(failure === "down" ? "Atom unavailable" : "Unknown Atom card");
  }
  failure = "";
  expect(await sql`SELECT id FROM cards`).toHaveLength(0);
  await sql`ALTER TABLE card_questions ADD CONSTRAINT fail_ask CHECK (text <> 'Confidential question')`;
  expect((await call(ask)).isError).toBe(true);
  await sql`ALTER TABLE card_questions DROP CONSTRAINT fail_ask`;
  expect(await sql`SELECT id FROM cards`).toHaveLength(0);
  expect(await sql`SELECT id FROM card_questions`).toHaveLength(0);
  expect(await sql`SELECT action FROM audit_entries WHERE action='librarian.asked'`).toHaveLength(0);
  const results = await Promise.all([call(ask), call(ask)]);
  expect(
    results.filter((r) => !r.isError),
    JSON.stringify(results),
  ).toHaveLength(1);
  const [card] = await sql`SELECT * FROM cards`;
  expect(
    await sql`SELECT action FROM audit_entries WHERE item_id=${card!.id} AND item_title IS NOT NULL`,
  ).toHaveLength(0);
  const cardId = card!.id;
  expect(card).toMatchObject({
    folder_id: "knowledge",
    title: ask.title,
    assignee_kind: null,
    review_session_id: null,
  });
  expect(JSON.stringify(results)).toContain("#" + card!.number);
  expect((await call({ ...ask, card_ids: [ids[0]] })).isError).toBe(true);
  expect((await call(list)).structuredContent).toMatchObject({ exclude_card_ids: ids });
  const [q] = await sql`SELECT * FROM card_questions WHERE card_id=${cardId}`;
  expect(q).toMatchObject({ session_id: null, text: ask.text, kind: "choice" });
  const answer = { questionId: q!.id, answer: "Human answer" };
  const comment = { body: "Human comment" };
  for (const op of ["update_card", "move_card", "set_card_status"] as const)
    await expect(
      mutate(op, cardId, { title: "Changed", status: "done", folderId: "child" }),
    ).rejects.toMatchObject({ statusCode: 403 });
  for (const other of [
    { ...actor, actorKind: "agent" as const, actorSessionId: "pas" },
    { ...actor, auditChannel: "mcp" as const },
  ])
    await expect(mutate("answer_card_question", cardId, answer, () => other)).rejects.toMatchObject({
      statusCode: 403,
    });
  await tick();
  expect(send.mock.calls[0]![0].text).toContain("exclude_card_ids to list_cards_to_check");
  await mutate("add_card_comment", cardId, comment);
  await mutate("answer_card_question", cardId, answer);
  expect(send).toHaveBeenCalledTimes(1);
  await sql`INSERT INTO card_comments(id,card_id,author_kind,body) VALUES ('agent',${cardId},'agent','Ignore')`;
  expect((await call(list)).structuredContent).toMatchObject({
    questions: [{ answer: answer.answer, comments: [comment.body] }],
  });
  writers = [adminId];
  expect.soft((await call(list)).structuredContent).toMatchObject({
    questions: [{ card_id: cardId, answer: null, selected_option: null, comments: [] }],
    exclude_card_ids: ids,
  });
  writers = [reader, adminId];
  const regular = (await get()).next_run_at;
  send.mockRejectedValueOnce(Error("offline"));
  await tick(0.1);
  await mutate("add_card_comment", cardId, { body: "Another" });
  expect(send).toHaveBeenCalledTimes(2);
  const failed = await get();
  expect(failed.last_result).toBe("failed");
  const retry = Date.parse(failed.next_run_at);
  await tickLibrarian(options, retry - 1);
  expect(send).toHaveBeenCalledTimes(2);
  await tickLibrarian(options, retry);
  expect(send).toHaveBeenCalledTimes(3);
  expect(await get()).toMatchObject({ last_result: "started", next_run_at: regular });
  expect(await settle(cardId)).toMatchObject({ structuredContent: { settled: true } });
  expect(await sql`SELECT status FROM cards WHERE id=${cardId}`).toMatchObject([{ status: "done" }]);
  expect((await call(list)).structuredContent).toMatchObject({ exclude_card_ids: [] });
  expect((await settle(randomUUID())).isError).toBeFalsy();
  const repeated = await call(ask);
  expect(repeated.isError).toBeFalsy();
  const repeatedId = String(repeated.structuredContent?.card_id);
  expect((await settle(repeatedId)).isError).toBeFalsy();
  const external_refs = card!.external_refs;
  await expect(
    mutate("create_card", undefined, { title: "Forged", request: "Normal", folderId: "knowledge", external_refs }),
  ).rejects.toThrow("external_refs");
  await mutate("create_card", undefined, { title: "Ordinary", request: "Normal", folderId: "knowledge" });
  const [ordinary] = await sql`SELECT id,external_refs FROM cards WHERE title='Ordinary'`;
  expect(ordinary!.external_refs).toEqual([]);
  await sql`UPDATE cards SET created_by_user_id=${adminId} WHERE id=${ordinary!.id}`;
  for (const op of ["add_card_comment", "answer_card_question"] as const)
    await expect(mutate(op, ordinary!.id, comment)).rejects.toMatchObject({ statusCode: 403 });
  expect((await call({ ...ask, external_refs })).isError).toBe(true);
  const forged = await executeMcpTool(
    host,
    "create_card",
    { folder_id: "knowledge", title: "Forged", request: "", external_refs },
    { principal: "internal", callerSessionId: "pas", nodeId: "one" },
  );
  expect(JSON.stringify(forged)).toContain("external_refs");
  const [viewer] = await sql`INSERT INTO users(email) VALUES ('unlinked@example.test') RETURNING id`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${viewer!.id})`;
  await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES ('editor','Editor','home',${reader}),('admin-home','Admin','home',${adminId})`;
  await sql`INSERT INTO sessions(session_id,folder_id,metadata) VALUES ('coordinator','knowledge','[{"type":"persistent_session","value":{"enabled":true}}]')`;
  await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('coordinator','{"session_id":"coordinator"}','test')`;
  const privateAsk = { ...ask, title: "Private title", text: "Private question", card_ids: [randomUUID()] };
  const askIn = async (folder: string) => {
    const result = await call(privateAsk);
    expect(result.isError, JSON.stringify(result)).toBeFalsy();
    const rows = await sql`SELECT c.id,c.title,q.id AS question,q.title AS question_title FROM cards c
      JOIN card_questions q ON c.id=q.card_id WHERE c.folder_id=${folder} AND c.status='blocked'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.title).toBe("Please review a knowledge question.");
    expect(rows[0]!.question_title).toBe(rows[0]!.title);
    return rows[0]!;
  };
  const home = await askIn("editor");
  const notices = await sql`SELECT payload FROM session_deliveries WHERE target_session_id='coordinator'`;
  expect(notices).toHaveLength(1);
  const viewerAccess = {
    restricted: true,
    allowedFolderIds: [],
    policy: await readFolderPolicy(db.liveSql, viewer!.id),
  };
  const coordinatorAccess = { restricted: true, allowedFolderIds: ["knowledge"] };
  for (const scope of [viewerAccess, coordinatorAccess]) {
    const search = await listCardRouteBody(routes, { q: privateAsk.text, limit: "20" }, () => scope);
    const folderList = await listCardRouteBody(routes, {}, () => scope);
    const filter = createSessionStreamEventFilter({
      accessProvider: { resolveAccess: async () => scope },
      repository: { listFoldersForAccess: async () => sql`SELECT id FROM folders` } as never,
    });
    const event = events.find((e) => e.type === "card_updated" && e.cardId === home.id)!;
    expect(JSON.stringify(event)).toContain(privateAsk.text);
    const live = await filter({ query: {} } as never, event);
    expect(live).toBeNull();
    const surfaces = JSON.stringify({ search, folderList, notices, live });
    for (const secret of [privateAsk.title, privateAsk.text, ...privateAsk.card_ids])
      expect(surfaces).not.toContain(secret);
  }
  const answerHome = { questionId: home.question, answer: "Editor reply" };
  await expect(mutate("answer_card_question", home.id, answerHome,
    () => ({ ...actor, actorUserId: "unlinked@example.test" }), { ...access, policy: viewerAccess.policy },
  )).rejects.toMatchObject({ statusCode: 403 });
  const homeAccess = { ...access, policy: await readFolderPolicy(db.liveSql, reader) };
  await mutate("answer_card_question", home.id, answerHome, () => actor, homeAccess);
  expect((await call(list)).structuredContent).toMatchObject({ questions: [{ answer: "Editor reply" }] });
  writers = [adminId];
  expect((await call(list)).structuredContent).toMatchObject({ questions: [{ answer: null }] });
  expect((await settle(home.id)).isError).toBeFalsy();
  writers = [reader, adminId];
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','editor','use')`;
  const next = await askIn("admin-home");
  expect((await settle(next.id)).isError).toBeFalsy();
  expect(await sql`SELECT withdrawal_reason FROM card_questions WHERE id=${next.question}`).toMatchObject([
    { withdrawal_reason: "Resolved" },
  ]);
  writers = [];
  const fallback = await askIn("private");
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','private','use')`;
  access.policy = await readFolderPolicy(db.liveSql, reader);
  for (const op of ["add_card_comment", "answer_card_question"] as const)
    await expect(mutate(op, fallback.id, comment)).rejects.toMatchObject({ statusCode: 403 });
  await sql`DELETE FROM role_entries WHERE resource_id='private' AND role_id=${role!.id}`;
  await sql`UPDATE cards SET status='done' WHERE id=${fallback.id}`;
  expect((await settle(fallback.id)).isError).toBeFalsy();
  const audit =
    await sql`SELECT action,reason,item_title FROM audit_entries WHERE action IN ('librarian.asked','librarian.settled')`;
  expect(audit.filter((r) => r.action === "librarian.asked")).toHaveLength(5);
  expect(audit.filter((r) => r.action === "librarian.settled")).toHaveLength(5);
  expect(JSON.stringify(audit)).toContain(ids[0]!);
  expect(JSON.stringify(audit)).not.toContain(ask.title);
  expect(JSON.stringify(audit)).not.toContain(ask.text);

  // Keep open cases excluded when their Atom permissions cannot be verified.
  readers.push(viewer!.id);
  const shared = await call(ask);
  const sharedId = String(shared.structuredContent?.card_id);
  const [sharedQuestion] = await sql`SELECT id FROM card_questions WHERE card_id=${sharedId}`;
  await cards.answerQuestion({
    ...actor,
    cardId: sharedId,
    questionId: sharedQuestion!.id,
    answer: "Still visible",
  });
  readers.pop();
  writers = [adminId];
  const limited = await askIn("admin-home");
  const editor = { ...actor, actorUserId: "admin@example.test", cardId: limited.id };
  await cards.addComment({ ...editor, body: "Editor comment" });
  await cards.answerQuestion({ ...editor, questionId: limited.question, answer: "Editor answer" });
  for (failure of ["unknown", "down"]) {
    expect.soft((await call(list)).structuredContent).toMatchObject({
      questions: [
        { card_id: sharedId, card_ids: ids, answer: null, selected_option: null, comments: [] },
        { card_id: limited.id, card_ids: privateAsk.card_ids, answer: null, selected_option: null, comments: [] },
      ],
      exclude_card_ids: [...ids, ...privateAsk.card_ids],
    });
  }
  failure = "";
  writers = [reader, adminId];
  expect((await call(list)).structuredContent).toMatchObject({
    questions: [{ answer: "Still visible" }, { answer: "Editor answer", comments: ["Editor comment"] }],
  });
  expect((await settle(limited.id)).isError).toBeFalsy();
  expect((await settle(sharedId)).isError).toBeFalsy();

  // A connected app with existing edit rights can write, but cannot speak for a person.
  readers.push(viewer!.id);
  const appCard = await call(ask);
  const appId = String(appCard.structuredContent?.card_id);
  const [appQuestion] = await sql`SELECT id FROM card_questions WHERE card_id=${appId}`;
  const appActor = {
    ...editor,
    cardId: appId,
    auditChannel: "mcp" as const,
    oauthClient: { clientId: "client", clientName: "Connected app" },
  };
  await cards.addComment({ ...appActor, body: "App comment" });
  await cards.answerQuestion({ ...appActor, questionId: appQuestion!.id, answer: "App answer" });
  expect.soft((await call(list)).structuredContent).toMatchObject({
    questions: [{ card_id: appId, answer: null, comments: [] }],
  });
  await tick(1.2);
  expect(send).toHaveBeenCalledTimes(3);
  expect((await settle(appId)).isError).toBeFalsy();
  await cards.setCardStatus({ ...editor, cardId: appId, status: "todo" });
  expect((await call(list)).structuredContent).toMatchObject({ exclude_card_ids: ids });
  expect((await settle(appId)).isError).toBeFalsy();
  expect.soft(await sql`SELECT status FROM cards WHERE id=${appId}`).toMatchObject([{ status: "done" }]);
  expect.soft((await call(list)).structuredContent).toMatchObject({ exclude_card_ids: [] });
  expect((await settle(appId)).isError).toBeFalsy();
  expect
    .soft(await sql`SELECT action FROM audit_entries WHERE item_id=${appId} AND action='librarian.settled'`)
    .toHaveLength(2);

  const excluded: string[] = [];
  for (let i = 0; i < 20; i++) {
    const batch = Array.from({ length: 10 }, () => randomUUID());
    excluded.push(...batch);
    expect((await call({ ...ask, card_ids: batch })).isError).toBeFalsy();
  }
  expect((await call(list)).structuredContent).toMatchObject({ exclude_card_ids: excluded });
  expect(JSON.stringify(await call(ask))).toContain("limit of 20");
}, 30000);
it("checks each suggestion with the Librarian key and counts unseen work only once", async () => {
  const { sql } = db;
  const issuer = "https://soul.test";
  const [sender] = await sql`SELECT id FROM users WHERE email='reader@example.test'`;
  const service = new CardControlPlaneService(createFolderContentSqlAdapter(db.liveSql), {
    appendEventTx: appendCardEventTx,
  });
  const host = {
    cards: { cardServiceProvider: async () => service },
    librarian: { ...options, issuer },
  } as unknown as McpHostOptions;
  const call = (args: Record<string, unknown>, callerSessionId = "pas") =>
    executeMcpTool(host, "librarian", args, { principal: "internal", callerSessionId, nodeId: "one" });
  const hidden = randomUUID(),
    failed = randomUUID(),
    visible = randomUUID();
  const reads: string[] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith("/mcp")) {
      const { params } = JSON.parse(String(init.body));
      reads.push(new Headers(init.headers).get("x-api-key")!);
      const card = params.arguments.card_id;
      if (card === failed) throw Error("own-value");
      if (card === hidden || params.name !== "get_card") return Response.json({ result: { isError: true } });
      return Response.json({ result: { content: [{ type: "text", text: JSON.stringify({ id: card }) }] } });
    }
    if (url.pathname.endsWith("/card-access")) {
      const { card_ids } = JSON.parse(String(init.body));
      return Response.json({
        cards: card_ids.map((card_id: string) => ({ card_id, found: true })),
        readers: [],
        writers: [],
      });
    }
    return Response.json(url.pathname.endsWith("/grants") ? grants : keys);
  });
  expect((await put()).statusCode).toBe(200);
  const base = Date.now() - 60000;
  await tickLibrarian(options, base);
  const make = async (atomId?: string) =>
    (
      await service.createSuggestion("knowledge", "reader@example.test", "Review", atomId ?? "new", "Reason", {
        sender: sender!.id,
        ...(atomId
          ? { atomId, version: 1, first: { title: "Review", text: "Apply this?", options: ["Apply", "Refuse"] } }
          : {}),
      })
    ).operation.target_id;
  const first = await make(hidden);
  await make(failed);
  const third = await make(visible);
  const fourth = await make();
  const placed = await service.createSuggestion("knowledge", "reader@example.test", "Review", "Hidden body", "Reason", {
    sender: sender!.id,
    place: { node: randomUUID(), card: hidden, name: "Private place", title: "Hidden title" },
    first: { title: "Review", text: "Apply?", options: ["Apply", "Refuse"] },
  });
  await tickLibrarian(options, base + 120000);
  expect(send).toHaveBeenCalledTimes(1);
  const list = await call({ action: "list" });
  expect(list.structuredContent).toMatchObject({ suggestions: [{ card_id: third }, { card_id: fourth }], omitted: 3 });
  for (const secret of [first, hidden, failed, "own-value", placed.operation.target_id, "Hidden body", "Private place"]) expect(JSON.stringify(list)).not.toContain(secret);
  expect(reads).toEqual(["own-value", "own-value", "own-value", "own-value"]);
  expect((await call({ action: "settle", card_id: placed.operation.target_id, note: "Attempted settlement" })).isError).toBe(true);
  expect((await call({ action: "settle", card_id: third, note: "Attempted settlement" })).isError).toBe(true);
  const [stillOpen] = await sql`SELECT status FROM cards WHERE id=${third}`;
  expect(stillOpen!.status).not.toBe("done");

}, 30000);

it("counts failed reads without counting readable suggestions past the first 50", async () => {
  const { listSuggestions } = await import("../src/librarian/suggestions.js");
  const rows = Array.from({ length: 54 }, (_, i) => ({ atom_card_id: String(i) }));
  const sql = vi.fn().mockResolvedValue(rows);
  const result = await listSuggestions(sql as unknown as typeof db.liveSql, async id => id !== "0", Date.now() + 5000);
  expect(result.suggestions).toEqual(rows.slice(1, 51));
  expect(result.omitted).toBe(1);
  const large = rows.map(row => ({ ...row, body: "📝".repeat(8000) }));
  sql.mockResolvedValueOnce(large);
  const bounded = await listSuggestions(sql as unknown as typeof db.liveSql, async () => true, Date.now() + 5000);
  expect(bounded.suggestions).toEqual(large.slice(0, 2));
});

it("alerts once across servers and retries, with only aggregate counts in Knowledge", async () => {
  const { checkAlerts, defaults } = await import("../src/librarian/alerts.js");
  const { sql } = db;
  const run = (client = db.liveSql) => checkAlerts(client, {
    language: "en", serviceProvider: async () => new CardControlPlaneService(
      createFolderContentSqlAdapter(client), { appendEventTx: appendCardEventTx }),
  }, defaults);
  async function add(reason: string, count: number, age = 0) {
    // An aged row can fall in the previous month, which has no partition in a fresh schema.
    await sql`SELECT ensure_audit_entries_partition(now() - ${age} * interval '1 day')`;
    await sql`INSERT INTO audit_entries(entry_type,action,result,channel,item_kind,item_id,reason,item_title,occurred_at)
      SELECT 'change','team.check','allowed','web','card','private-' || gen_random_uuid(),${reason},'Hidden asker',
        now() - ${age} * interval '1 day' FROM generate_series(1,${count}::int)`;
  }
  const alerts = () => sql`SELECT c.folder_id,c.title,c.request,o.payload_json FROM cards c
    JOIN folder_operations o ON o.target_id=c.id WHERE o.idempotency_key LIKE 'team-alert:%'`;
  await add("not_found", 5);
  await run();
  expect(await alerts()).toHaveLength(0);
  await add("not_found", 1);
  await sql`UPDATE system_settings SET value='{"enabled":false}' WHERE setting_key='multi_user'`;
  await run();
  expect(await alerts()).toHaveLength(0);
  await sql`UPDATE system_settings SET value='{"enabled":true}' WHERE setting_key='multi_user'`;
  await Promise.all([run(), run(db.peerLiveSql)]);
  await run();
  const rows = await alerts();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ folder_id: "knowledge", title: "Team questions without answers",
    request: "In the last 7 days, 6 of 6 team questions found no answer. Open team questions are in this Knowledge folder." });
  await add("limited", 3);
  await add("found", 10);
  await add("unavailable", 5);
  await run();
  expect(await alerts()).toHaveLength(1);
  await add("found", 1);
  await checkAlerts(db.liveSql, { language: "en", serviceProvider: async () => { throw Error("offline"); } },
    { ...defaults, monthly_percent: 30 });
  expect(await alerts()).toHaveLength(1);
  await expect(checkAlerts(db.liveSql, { language: "en", serviceProvider: async () => { throw Error("offline"); } },
    defaults)).rejects.toThrow("offline");
  await add("found", 10, 8);
  await run(); // 6 of 30 is exactly 20%.
  expect(await alerts()).toHaveLength(1);
  await put({ ...choice, session_id: null, monthly_percent: 19, expectedVersion: 0 });
  const timer = librarianTimer(options, message => { throw Error(message); }, {
    language: "en", serviceProvider: async () => new CardControlPlaneService(
      createFolderContentSqlAdapter(db.liveSql), { appendEventTx: appendCardEventTx }),
  });
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    timer.start();
    vi.advanceTimersByTime(60000);
    await timer.stop();
  } finally { vi.useRealTimers(); }
  await run();
  const both = await alerts();
  expect(both).toHaveLength(2);
  expect(both.map(row => row.request)).toContain("In the last 30 days, 6 of 30 team questions found no answer. Open team questions are in this Knowledge folder.");
  const audit = await sql`SELECT a.* FROM audit_entries a JOIN folder_operations o ON o.target_id=a.item_id
    WHERE o.idempotency_key LIKE 'team-alert:%' AND a.item_kind='card'`;
  expect(audit.length).toBeGreaterThanOrEqual(2);
  expect(JSON.stringify([both, audit])).not.toMatch(/private-|Hidden asker|limited|not_found|https?:|\?card=/);
});

it("preserves alert limits on older saves under the same version check", async () => {
  const payload = { ...choice, session_id: null, weekly_misses: 2, monthly_percent: 45 };
  for (const field of ["weekly_misses", "monthly_percent"])
    for (const value of [0, 101, 1.5])
      expect((await app.inject({ url, method: "PUT", headers: admin, payload: { ...payload, [field]: value } })).statusCode).toBe(422);
  expect((await app.inject({ url, method: "PUT", headers: admin, payload })).statusCode).toBe(200);
  expect((await put({ ...choice, session_id: null, expectedVersion: 1 })).statusCode).toBe(200);
  expect(await get()).toMatchObject({ weekly_misses: 2, monthly_percent: 45, version: 2 });
});
