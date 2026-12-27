import { registerAtomConnectionRoutes } from "../src/atom/atom_connection_routes.js";
import { randomUUID as uuid } from "node:crypto";
import fastify from "fastify";
import { beforeAll, beforeEach, afterAll, it, expect, vi } from "vitest";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { registerAgentOwnersRoutes } from "../src/admin/agent_owners_routes.js";
import { createMcpCentralService } from "../src/mcp_central/service.js";
import { createAtomConnectionRepository } from "../src/atom/atom_connection_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { ensureAtomSkillBranch } from "../src/atom/atom_skill_branches.js";

let db: IsolatedPostgres;
const app = fastify();
const url = "https://atom.test",
  issuer = "https://issuer.test",
  path = "/api/admin/handovers";
const leaver = uuid(),
  owner = uuid(),
  a = uuid(),
  b = uuid(),
  other = uuid(),
  group = uuid(),
  key = uuid();
const root = uuid(),
  personal = uuid(),
  target = uuid();
const sql = async () => db.sql as unknown as LivePostgresSql;
let enabled = true;
const config = async () => ({ atom_enabled: enabled, atom_server_url: url, soulstream_public_url: issuer });
const nodes = new Map<string, { id: string; title: string; parent_node_id: string | null }>();
function node(id: string = uuid(), parent_node_id: string | null = null, title = "Private") {
  nodes.set(id, { id, title, parent_node_id });
  return id;
}
let grants: Record<string, unknown>[] = [];
function grant(node_id: string, subject: Record<string, unknown> = { user_id: a }, level = "write") {
  grants.push({
    id: uuid(),
    node_id,
    user_id: null,
    key_id: null,
    group_id: null,
    everyone: false,
    source: "api",
    level,
    ...subject,
  });
}
let active: boolean, fail: string, probe: number, role: string, lost: boolean, switchServer: string;
const fingerprint = "a".repeat(64);
let applied: { subject: string; grants: { node_id: string; level: string }[] }[] = [];
const writes: string[] = [],
  credentials: string[] = [];
const collect = () => app.inject({ method: "POST", url: path, payload: { user_id: leaver } });
const list = async () => (await app.inject({ method: "GET", url: path })).json();
const decide = (item: { id: string; revision: string }, decision = "given") =>
  app.inject({
    method: "POST",
    url: path + "/decide",
    payload: { item_id: item.id, revision: item.revision, decision, owner_user_id: owner },
  });
beforeAll(async () => {
  db = await openIsolatedPostgres({ max: 6 });
  await db.sql`INSERT INTO users(email,is_admin) VALUES ('admin@test.test',true)`;
  await db.sql`INSERT INTO users(id,email,disabled) VALUES (${leaver},'a@test.test',true),(${owner},'b@test.test',false)`;
  await db.sql`INSERT INTO folders(id,name) VALUES ('test','Test')`;
  await createMcpCentralService({ resolveSql: sql }).putServer("atom", {
    type: "streamable_http",
    node_scope: [],
    config: { url: url + "/mcp", headers: { "x-api-key": "shared-secret" } },
  });
  await createAtomConnectionRepository(await sql()).save(null, "owner@local", url, "admin-secret");
  registerAtomConnectionRoutes(
    app,
    { currentEmail: () => "admin@test.test", isAdminEmail: () => true },
    { sql, config },
    issuer,
  );
  registerAgentOwnersRoutes(app, {
    roleSql: sql,
    atomConfig: config,
    currentEmail: () => "admin@test.test",
    isAdminEmail: () => true,
  });
}, 60000);
afterAll(async () => {
  vi.unstubAllGlobals();
  await app.close();
  await db?.cleanup();
});
beforeEach(async () => {
  enabled = true;
  await db.sql`DELETE FROM handovers`;
  await db.sql`UPDATE users SET disabled=true WHERE id=${leaver}`;
  await db.sql`DELETE FROM atom_branch_mappings`;
  await db.sql`DELETE FROM atom_skill_branches`;
  await db.sql`UPDATE atom_connection SET server_url=${url}`;
  await db.sql`UPDATE users SET disabled=false WHERE id=${owner}`;
  await db.sql`INSERT INTO mcp_secrets(name,value) VALUES ('atom-instruction-key','instruction') ON CONFLICT(name) DO UPDATE SET value='instruction'`;
  await db.sql`INSERT INTO atom_skill_branches(atom_node_id,user_id) VALUES (${root},null),(${personal},${leaver}),(${uuid()},${leaver})`;
  nodes.clear();
  node(root, null, "Skills");
  node(personal, root);
  grants = [];
  grant(personal);
  active = true;
  fail = "";
  probe = 404;
  role = "editor";
  lost = false;
  switchServer = "";
  writes.length = credentials.length = 0;
  vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit) => {
    const u = new URL(input),
      p = u.pathname.replace("/api/admin/v1/", ""),
      method = init.method ?? "GET";
    const headers = new Headers(init.headers),
      credential = headers.get("authorization") ?? headers.get("x-api-key")!;
    credentials.push(credential);
    const body = JSON.parse(String(init.body ?? "{}"));
    if (method !== "GET") writes.push(method + " " + p + " " + credential);
    if (fail === "refused" && p === "/mcp") return new Response(null, { status: 403 });
    if (p === fail) return new Response(null, { status: 503 });
    if (p === "people")
      return Response.json(
        [
          [a, leaver],
          [b, owner],
          [other, other],
        ].map(([id, subject]) => ({
          id,
          email: id + "@test.test",
          role: id === b ? role : "editor",
          access_scope: "branches",
          is_active: id !== a || active,
          identities: [{ issuer, subject, confirmed: fail !== "missing" }],
        })),
      );
    if (p === "people/" + a) {
      active = false;
      return Response.json({ id: a, is_active: false });
    }
    if (p === "status") return Response.json({ version: 1, oidc_issuer: issuer });
    if (p.startsWith("permissions/")) {
      if (p.endsWith("apply")) applied = body.people;
      return Response.json({
        fingerprint,
        retained: [],
        everyone: [],
        shortfalls: [],
        accounts: [],
        problems: [],
        changes: [],
      });
    }
    if (p === "keys" && switchServer === "before") await db.sql`UPDATE atom_connection SET server_url='https://changed.test'`;
    if (p === "keys")
      return Response.json([
        { id: key, agent_id: "agent", name: null, is_active: true, api_managed: true, access_scope: "branches" },
      ]);
    if (p === "groups") return Response.json([{ id: group, name: "Group", members: [other] }]);
    if (p === "nodes")
      return Response.json(
        [...nodes.values()]
          .filter((n) => n.parent_node_id === u.searchParams.get("parent"))
          .map((n) => ({ ...n, has_children: [...nodes.values()].some((c) => c.parent_node_id === n.id) })),
      );
    if (p === "grants" && method === "GET") return Response.json(grants);
    if (p === "grants") {
      if (body.subject_id === a && !active) return new Response(null, { status: 409 });
      grant(body.node_id, { user_id: body.subject_id });
      return new Response(null, { status: 204 });
    }
    if (p.startsWith("grants/")) {
      if (fail === "cleanup") return new Response(null, { status: 503 });
      grants = grants.filter((g) => g.id !== p.slice(7));
      if (switchServer === "removed") await db.sql`DELETE FROM atom_connection`;
      else if (switchServer) await db.sql`UPDATE atom_connection SET server_url='https://changed.test'`;
      return new Response(null, { status: 204 });
    }
    if (p.endsWith("/children")) return new Response(null, { status: probe });
    if (p === "/api/cards")
      return Response.json({ node_id: node(body.title === "a@test.test" ? uuid() : target, body.parent_node_id) });
    if (p === "/mcp") {
      expect(method).toBe("POST");
      expect(headers.get("accept")).toContain("text/event-stream");
      expect(headers.get("content-type")).toBe("application/json");
      const move = body.params.name === "move_node";
      expect(body).toEqual({
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: move ? "move_node" : "delete_node",
          arguments: move ? { node_id: personal, parent_node_id: target } : { node_id: personal } },
      });
      if (fail === "move") return Response.json({ jsonrpc: "2.0", id: 1, result: { isError: true } });
      if (move) nodes.get(personal)!.parent_node_id = target;
      else nodes.delete(personal);
      if (lost) throw Error("lost reply");
      const text = JSON.stringify(move ? nodes.get(personal) : { deleted: true });
      const reply = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } };
      return new Response("event: message\ndata: " + JSON.stringify(reply) + "\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    }
    throw Error(p);
  });
});
it.each(["nodes", "grants"])("closes before failed %s and retries an open departure", async (failure) => {
  fail = failure;
  expect((await collect()).statusCode).toBe(204);
  expect(active).toBe(false);
  expect((await list()).handovers[0]).toMatchObject({ atom_state: "closed", atom_branches_pending: true });
  fail = "";
  await collect();
  expect((await list()).handovers[0].atom_branches_pending).toBe(false);
  expect((await list()).items[0]).toMatchObject({
    item_id: personal,
    title: "Private",
    place: "Skills",
    still_theirs: true,
  });
});
async function map(id: string) {
  await db.sql`INSERT INTO atom_branch_mappings VALUES (${id},'test','Mapped')`;
}
async function prepare() {
  await collect();
  return (await list()).items[0];
}
it("uses nearest entries per subject, excludes mappings and reconciles only open items", async () => {
  const parent = node(uuid(), null, "Library"),
    child = node(uuid(), parent);
  grant(child);
  grant(node(uuid(), child));
  grant(node(uuid(), personal));
  grant(parent, { everyone: true });
  grant(child, { everyone: true }, "none");
  for (const subject of [{ everyone: true }, { group_id: group }, { key_id: key }, { user_id: other }]) {
    const shared = node();
    grant(shared, subject);
    grant(node(uuid(), shared));
    const direct = node();
    grant(direct);
    grant(direct, subject);
  }
  const mapped = node(),
    below = node(uuid(), mapped),
    above = node();
  nodes.get(mapped)!.parent_node_id = above;
  await map(mapped);
  grant(mapped);
  grant(below);
  grant(above);
  await collect();
  const count = credentials.length;
  const { items } = await list();
  expect(credentials).toHaveLength(count);
  expect(items).toHaveLength(2);
  expect(items).toContainEqual(expect.objectContaining({ item_id: child, place: "Library" }));
  grants = grants.filter((g) => g.user_id !== a);
  const extra = node();
  grant(extra);
  await collect();
  expect((await list()).items).toHaveLength(3);
  grant(child, { user_id: other });
  nodes.delete(extra);
  await collect();
  expect((await list()).items.map((i: { item_id: string }) => i.item_id)).toEqual([personal]);
});
it("moves under a new private branch, preserves sync inheritance and starts fresh on return", async () => {
  const item = await prepare();
  expect((await decide(item)).statusCode).toBe(204);
  expect(nodes.get(personal)?.parent_node_id).toBe(target);
  expect(grants.filter((g) => g.node_id === personal)).toEqual([]);
  expect(writes).toContain("POST /mcp shared-secret");
  expect(writes.findIndex(w => w.startsWith("DELETE grants/"))).toBeGreaterThan(writes.indexOf("POST /mcp shared-secret"));
  expect(credentials.every((k) => ["shared-secret", "instruction", "Bearer admin-secret"].includes(k))).toBe(true);
  await map(node());
  const [connection] =
    await db.sql`UPDATE atom_connection SET import_decision='skipped',import_decided_at=now() RETURNING version`;
  const sync = await app.inject({
    method: "POST",
    url: "/api/admin/atom/sync/apply",
    payload: { version: Number(connection!.version), fingerprint, acknowledged: true },
  });
  expect(sync.json()).toMatchObject({ state: "applied" });
  expect(
    applied
      .filter((p) => p.grants.some((g) => g.node_id === target || g.node_id === personal))
      .map((p) => [p.subject, p.grants.filter((g) => g.node_id === target || g.node_id === personal)]),
  ).toEqual([[owner, [{ node_id: target, level: "write" }]]]);
  await db.sql`UPDATE users SET disabled=false WHERE id=${leaver}`;
  active = true;
  const result = await ensureAtomSkillBranch({ sql, config, issuer }, leaver);
  expect(result).toHaveProperty("nodeId");
  if ("nodeId" in result) {
    expect(result.nodeId).not.toBe(personal);
    expect([...nodes.values()].some((n) => n.parent_node_id === result.nodeId)).toBe(false);
  }
});
it.each(["given", "deleted"])("retries %s after a lost reply", async (decision) => {
  const item = await prepare();
  lost = true;
  expect((await decide(item, decision)).statusCode).toBe(503);
  lost = false;
  expect((await decide(item, decision)).statusCode).toBe(204);
  expect(writes.filter(w => w.includes("/mcp"))).toEqual(["POST /mcp shared-secret"]);
  if (decision === "given") expect(grants.some(g => g.node_id === personal)).toBe(false);
  expect(await db.sql`SELECT 1 FROM atom_skill_branches WHERE atom_node_id=${personal}`).toHaveLength(0);
  expect((await list()).items[0].decision).toBe(decision);
});
it("serializes decisions and keeps without Atom", async () => {
  const item = await prepare(),
    count = credentials.length;
  const results = await Promise.all([decide(item, "kept"), decide(item, "kept")]);
  expect(results.map((r) => r.statusCode).sort()).toEqual([204, 409]);
  expect(credentials).toHaveLength(count);
  await collect();
  expect((await list()).items[0].decision).toBe("kept");
});
it.each(["changed", "removed"])("stops finalization if the connection is %s after removing a grant", async (change) => {
  const item = await prepare();
  switchServer = change;
  expect((await decide(item)).json()).toEqual({ reason: "disconnected" });
  expect((await list()).items[0].decision).toBeNull();
  if (change === "removed")
    await createAtomConnectionRepository(await sql()).save(null, "owner@local", url, "admin-secret");
});
it.each([
  ["person_off", 422],
  ["no_account", 422],
  ["atom_write_required", 422],
  ["recipient_branch_shared", 422],
  ["instruction_key_required", 409],
  ["parent_readable", 409],
  ["privacy_unknown", 409],
  ["parent_moved", 409],
  ["branch_moved", 409],
  ["branch_mapped", 409],
  ["atom_refused", 409],
  ["item_changed", 409],
  ["disconnected", 503],
  ["unavailable", 503],
] as const)("refuses %s without deciding or moving", async (reason, status) => {
  const item = await prepare();
  node(target, root);
  grant(target, { user_id: b });
  await db.sql`INSERT INTO atom_skill_branches(atom_node_id,user_id) VALUES (${target},${owner})`;
  switch (reason) {
    case "person_off":
      await db.sql`UPDATE users SET disabled=true WHERE id=${owner}`;
      break;
    case "no_account":
      fail = "missing";
      break;
    case "atom_write_required":
      role = "viewer";
      break;
    case "recipient_branch_shared":
      grant(root, { group_id: group });
      break;
    case "instruction_key_required":
      await db.sql`DELETE FROM mcp_secrets WHERE name='atom-instruction-key'`;
      break;
    case "parent_readable":
      probe = 200;
      break;
    case "privacy_unknown":
      probe = 500;
      break;
    case "parent_moved":
      node(root, node());
      break;
    case "branch_moved":
      node(target);
      break;
    case "branch_mapped":
      await map(node(uuid(), personal));
      break;
    case "atom_refused":
      fail = "refused";
      break;
    case "item_changed":
      item.revision = "stale";
      break;
    case "disconnected":
      await db.sql`UPDATE atom_connection SET server_url='https://offline.test'`;
      break;
    case "unavailable":
      fail = "nodes";
      break;
  }
  const before = structuredClone(grants);
  const response = await decide(item);
  expect(response.statusCode).toBe(status);
  expect(response.json()).toEqual({ reason });
  expect((await list()).items[0].decision).toBeNull();
  expect(nodes.get(personal)?.parent_node_id).toBe(root);
  expect(grants).toEqual(before);
});
it("leaves the original entry untouched when Atom explicitly refuses the move", async () => {
  const item = await prepare();
  const before = structuredClone(grants[0]);
  fail = "move";
  const response = await decide(item);
  expect(response.json()).toEqual({ reason: "atom_refused" });
  expect(grants).toContainEqual(before);
  expect(grants).toContainEqual(expect.objectContaining({ node_id: personal, user_id: a, level: "write" }));
  expect((await list()).items[0].decision).toBeNull();
});
it("collects a departure from before branch discovery and leaves manual grants intact", async () => {
  await db.sql`INSERT INTO handovers(user_id,atom_state) VALUES (${leaver},'closed')`;
  grants[0]!.source = "manual";
  const item = await prepare();
  expect((await decide(item)).statusCode).toBe(204);
  expect(grants[0]).toMatchObject({ node_id: personal, user_id: a, source: "manual" });
});

it("protects the shared skills root and its ancestors during discovery and stale deletes", async () => {
  const above = node();
  node(root, above, "Skills");
  node(target, root);
  grant(target, { user_id: b });
  for (const id of [above, root]) grant(id, { user_id: a, source: "manual" }, "read");
  await collect();
  expect((await list()).items.map((i: { item_id: string }) => i.item_id)).toEqual([personal]);
  for (const id of [above, root]) {
    await db.sql`INSERT INTO handover_items(handover_id,kind,item_id,title)
      SELECT id,'atom_branch',${id},'Stale' FROM handovers WHERE user_id=${leaver}`;
    const stale = (await list()).items.find((i: { item_id: string }) => i.item_id === id);
    expect((await decide(stale, "deleted")).statusCode).toBe(409);
  }
  expect(writes.some(w => w.startsWith("DELETE"))).toBe(false);
  expect(nodes.has(target)).toBe(true);
});

it("honors manual overrides and omits a shared personal branch until private again", async () => {
  grant(personal, { user_id: other }, "none");
  grant(personal, { user_id: other, source: "manual" }, "read");
  const denied = node();
  grant(denied);
  grant(denied, { user_id: a, source: "manual" }, "none");
  const privateId = node();
  grant(privateId);
  grant(privateId, { user_id: other });
  grant(privateId, { user_id: other, source: "manual" }, "none");
  await collect();
  expect((await list()).items.map((i: { item_id: string }) => i.item_id)).toEqual([privateId]);
  grants = grants.filter(g => g.node_id !== personal || g.source !== "manual");
  await collect();
  expect((await list()).items).toHaveLength(2);
});

it("discards undecided items on connection replacement without losing personal ownership", async () => {
  const item = await prepare();
  const repo = createAtomConnectionRepository(await sql());
  const [row] = await db.sql`SELECT version FROM atom_connection`;
  await repo.disconnect(Number(row!.version), "admin@test.test");
  await repo.save(null, "admin@test.test", url, "admin-secret");
  nodes.clear();
  expect((await decide(item, "deleted")).statusCode).toBe(409);
  expect((await list()).items).toHaveLength(0);
  expect(await db.sql`SELECT 1 FROM atom_skill_branches WHERE atom_node_id=${personal}`).toHaveLength(1);
});

it("keeps the closed state when a refresh finds Atom temporarily disabled", async () => {
  await prepare();
  enabled = false;
  await collect();
  expect((await list()).handovers[0]).toMatchObject({ atom_state: "closed", atom_branches_pending: true });
});

it.each([{ user_id: other }, { group_id: group }, { key_id: key }, { everyone: true }])(
  "excludes a branch shared further down with %j and rejects stale decisions", async subject => {
    const item = await prepare();
    grant(node(uuid(), node(uuid(), personal)), subject);
    for (const decision of ["deleted", "given"]) expect((await decide(item, decision)).statusCode).toBe(409);
    expect(writes.some(w => w.includes("/mcp"))).toBe(false);
    await collect();
    expect((await list()).items).toEqual([]);
  },
);

it("does not create a destination after the handover ends", async () => {
  const item = await prepare();
  await db.sql`UPDATE handovers SET ended_at=now()`;
  expect((await decide(item)).statusCode).toBe(409);
  expect(nodes.has(target)).toBe(false);
});

it("keeps closed through a transient outage during recollection", async () => {
  await prepare();
  fail = "people";
  await collect();
  expect((await list()).handovers[0]).toMatchObject({ atom_state: "closed", atom_branches_pending: true });
});

it("stops before moving if the connection changes during discovery", async () => {
  const item = await prepare();
  switchServer = "before";
  expect((await decide(item)).json()).toEqual({ reason: "disconnected" });
  expect(writes.some(w => w.includes("/mcp"))).toBe(false);
  expect(nodes.get(personal)?.parent_node_id).toBe(root);
});

it("retries failed grant cleanup without repeating a successful move", async () => {
  const item = await prepare();
  fail = "cleanup";
  expect((await decide(item)).statusCode).toBe(503);
  expect(nodes.get(personal)?.parent_node_id).toBe(target);
  expect((await list()).items[0].decision).toBeNull();
  fail = "";
  expect((await decide(item)).statusCode).toBe(204);
  expect(writes.filter(w => w.includes("/mcp"))).toHaveLength(1);
  expect(grants.some(g => g.node_id === personal)).toBe(false);
});

it("confirms a successful delete_node result", async () => {
  expect((await decide(await prepare(), "deleted")).statusCode).toBe(204);
  expect(nodes.has(personal)).toBe(false);
  expect((await list()).items[0].decision).toBe("deleted");
});
