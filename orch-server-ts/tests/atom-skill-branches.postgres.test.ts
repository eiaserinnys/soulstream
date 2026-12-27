import { createAtomAutoSync } from "../src/atom/atom_auto_sync.js";
import { localAtomFingerprint } from "../src/atom/atom_sync_service.js";
import { changeAtomAccess } from "../src/atom/atom_handover.js";
import { randomUUID } from "node:crypto";
import fastify from "fastify";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { resolverFor } from "./sql_test_helpers.js";
import { createIdentityAwareAdminUsersRepository } from "../src/runtime/live_admin_users_route_provider.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createMcpCentralService } from "../src/mcp_central/service.js";
import { createAtomConnectionRepository } from "../src/atom/atom_connection_repository.js";
import { registerAtomConnectionRoutes } from "../src/atom/atom_connection_routes.js";
import { readAtomPermissionSnapshot } from "../src/atom/atom_permission_description.js";
import { ensureAtomSkillBranch } from "../src/atom/atom_skill_branches.js";

let db: IsolatedPostgres;
const app = fastify();
const issuer = "https://issuer.test",
  A = "https://a.test",
  B = "https://b.test";
let url = A,
  privacy = 404,
  confirmed = true,
  failTree = false;
let alice: string, bob: string;
const atomAlice = randomUUID(), atomBob = randomUUID();
const deps = {
  issuer,
  sql: async () => db.sql as unknown as LivePostgresSql,
  config: async () => ({ atom_enabled: true, atom_server_url: url, soulstream_public_url: issuer }),
};
const ensure = (id: string) => ensureAtomSkillBranch(deps, id);
type Node = { id: string; parent_node_id: string | null; title: string };
const trees = new Map<string, Node[]>();
const requests: { server: string; path: string; key: string | null }[] = [];
const grants: { node_id: string; subject_id: string; level: string }[] = [];
const fingerprint = "a".repeat(64);
const applied: { subject: string; grants: unknown[] }[][] = [];
let active = true;
let role = "editor", scope = "branches";
let switched: (() => Promise<void>) | undefined;
const version = async () => Number((await db.sql`SELECT version FROM atom_connection`)[0]?.version) || null;
async function connect(server: string) {
  await createAtomConnectionRepository(await deps.sql()).save(await version(), "owner@local", server, "admin-secret");
  url = server;
}
const snapshot = async () =>
  readAtomPermissionSnapshot(
    await deps.sql(),
    issuer,
    new Map(trees.get(url)!.map((n) => [n.id, n.parent_node_id ? [n.parent_node_id] : []])),
    new Set(),
  );
beforeAll(async () => {
  db = await openIsolatedPostgres({ max: 6 });
  const users = await db.sql`INSERT INTO users(email,display_name,is_admin) VALUES
    ('alice@test.test','Alice',false),('bob@test.test','Bob',false) RETURNING id`;
  alice = String(users[0]!.id);
  bob = String(users[1]!.id);
  await createMcpCentralService({ resolveSql: deps.sql }).putServer("atom", {
    type: "streamable_http",
    node_scope: [],
    config: { url: A + "/mcp", headers: { "x-api-key": "shared-secret" } },
  });
  await db.sql`INSERT INTO folders(id,name) VALUES ('test','Test')`;
  registerAtomConnectionRoutes(app, { currentEmail: () => "owner@local", isAdminEmail: () => true }, deps, issuer);
}, 60000);
afterAll(async () => {
  vi.unstubAllGlobals();
  await app.close();
  await db?.cleanup();
});
beforeEach(async () => {
  await db.sql`DELETE FROM atom_skill_branches`;
  await db.sql`DELETE FROM atom_branch_mappings`;
  await db.sql`UPDATE users SET disabled=false,is_admin=false WHERE id IN (${alice},${bob})`;
  await db.sql`INSERT INTO mcp_secrets(name,value) VALUES ('atom-instruction-key','instruction')
    ON CONFLICT(name) DO UPDATE SET value=excluded.value`;
  await connect(A);
  applied.length = 0;
  active = true;
  role = "editor";
  scope = "branches";
  privacy = 404;
  confirmed = true;
  failTree = false;
  switched = undefined;
  trees.set(A, []);
  trees.set(B, []);
  requests.length = grants.length = 0;
  vi.stubGlobal("fetch", async (target: URL | string, opts: RequestInit) => {
    const { origin, pathname, searchParams } = new URL(target);
    const path = pathname.replace("/api/admin/v1/", "");
    const nodes = trees.get(origin)!;
    const headers = new Headers(opts.headers);
    requests.push({ server: origin, path, key: headers.get("x-api-key") ?? headers.get("authorization") });
    const body = JSON.parse(String(opts.body ?? "{}"));
    if (path === "people")
      return Response.json(
        [alice, bob].map((subject, i) => ({
          id: i ? atomBob : atomAlice,
          email: i ? "bob@test.test" : "alice@test.test",
          is_active: active,
          role,
          access_scope: scope,
          identities: [{ issuer, subject, confirmed }],
        })),
      );
    if (path === "status") return Response.json({ version: 1, oidc_issuer: issuer });
    if (path === "keys") return Response.json([]);
    if (path.startsWith("permissions/")) {
      if (path.endsWith("apply")) applied.push(body.people);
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
    if (path.startsWith("people/")) {
      active = body.is_active;
      return Response.json({ id: path.split("/")[1], is_active: active });
    }
    if (path === "grants" && !opts.method)
      return Response.json(
        grants.map((g) => ({
          id: randomUUID(),
          node_id: g.node_id,
          user_id: g.subject_id,
          group_id: null,
          key_id: null,
          everyone: false,
          source: "api",
          level: g.level,
        })),
      );
    if (path === "nodes") {
      const parent = searchParams.get("parent");
      if (parent && failTree) throw Error("offline");
      return Response.json(
        nodes
          .filter((n) => n.parent_node_id === parent)
          .map((n) => ({ ...n, has_children: nodes.some((c) => c.parent_node_id === n.id) })),
      );
    }
    if (path === "/cards" || path.startsWith("/tree/")) return new Response(null, { status: 401 });
    const parent = nodes.find((node) => path === "/api/tree/" + node.id + "/children");
    if (parent && (opts.method ?? "GET") === "GET") {
      if (headers.get("x-api-key") !== "instruction") return new Response(null, { status: 401 });
      if (privacy !== 200) return new Response(null, { status: privacy });
      return Response.json(nodes.filter((node) => node.parent_node_id === parent.id));
    }
    if (path === "/api/cards" && opts.method === "POST") {
      if (headers.get("x-api-key") !== "shared-secret") return new Response(null, { status: 401 });
      await new Promise((resolve) => setTimeout(resolve, 35));
      const id = randomUUID();
      nodes.push({ id, title: body.title, parent_node_id: body.parent_node_id });
      if (body.parent_node_id && switched) await switched();
      return Response.json({ node_id: id }, { status: 201 });
    }
    if (path === "grants" && opts.method === "PUT") {
      grants.push(body);
      return new Response(null, { status: 204 });
    }
    throw Error(path);
  });
});
it.each([false, true])("serializes Alice, Alice and Bob with saved parent = %s", async (saved) => {
  const nodes = trees.get(A)!;
  if (saved) {
    const id = randomUUID();
    nodes.push({ id, parent_node_id: null, title: "Personal skills" });
    await db.sql`INSERT INTO atom_skill_branches(atom_node_id) VALUES (${id})`;
  }
  const [first, again, other] = await Promise.all([ensure(alice), ensure(alice), ensure(bob)]);
  expect(first).toEqual(again);
  expect(nodes).toHaveLength(3);
  expect(requests.filter((r) => r.path === "/api/cards")).toHaveLength(saved ? 2 : 3);
  expect(nodes[0]).toMatchObject({ parent_node_id: null, title: "Personal skills" });
  for (const [name, id, result] of [
    ["Alice", alice, first],
    ["Bob", bob, other],
  ] as const) {
    const node = nodes.find((n) => n.title === name)!;
    expect(node.parent_node_id).toBe(nodes[0]!.id);
    expect(result).toEqual({ nodeId: node.id });
    expect(grants.filter((g) => g.subject_id === (id === alice ? atomAlice : atomBob)).map((g) => [g.node_id, g.level])).toEqual([
      [node.id, "write"],
    ]);
  }
  expect(await db.sql`SELECT DISTINCT user_id FROM atom_skill_branches`).toHaveLength(3);
  const audit =
    await db.sql`SELECT subject_user_id,item_title FROM audit_entries WHERE action='atom.skill_branch.create' AND item_id=ANY(${nodes.map((n) => n.id)}::text[])`;
  expect(audit).toHaveLength(saved ? 2 : 3);
  expect(audit.every((row) => [alice, bob].includes(row.subject_user_id) && row.item_title === null)).toBe(true);
  for (const r of requests)
    expect(r.key).toBe(
      r.path === "/api/cards" ? "shared-secret" : r.path.startsWith("/api/tree/") ? "instruction" : "Bearer admin-secret",
    );
});

it("reuses an API write grant and restores it once after loss", async () => {
  const result = await ensure(alice);
  const node_id = trees.get(A)![1]!.id;
  expect(result).toEqual({ nodeId: node_id });
  expect(await ensure(alice)).toEqual(result);
  expect(grants).toMatchObject([{ node_id, subject_id: atomAlice, level: "write" }]);

  grants.length = 0;
  expect(await ensure(alice)).toEqual(result);
  expect(grants).toMatchObject([{ node_id, subject_id: atomAlice, level: "write" }]);
});

it("requires effective Atom write access for a Soulstream admin", async () => {
  await db.sql`UPDATE users SET is_admin=true WHERE id=${alice}`;
  expect(await ensure(alice)).toEqual({ reason: "atom_write_required" });
  scope = "all";
  role = "viewer";
  expect(await ensure(alice)).toEqual({ reason: "atom_write_required" });
  expect(trees.get(A)).toEqual([]);
  role = "editor";
  expect(await ensure(alice)).toHaveProperty("nodeId");
  scope = "branches";
  expect(await ensure(alice)).toEqual({ reason: "atom_write_required" });
  expect(grants).toHaveLength(0);
});

it("requires an eligible person, a connected server and a separate instruction key", async () => {
  await db.sql`UPDATE users SET disabled=true WHERE id=${bob}`;
  expect(await ensure(bob)).toEqual({ reason: "person_off" });
  const [owner] = await db.sql`INSERT INTO users(email,is_admin) VALUES ('owner@local',true)
    ON CONFLICT(email) DO UPDATE SET is_admin=true RETURNING id`;
  expect(await ensure(String(owner!.id))).toEqual({ reason: "person_off" });
  confirmed = false;
  expect(await ensure(alice)).toEqual({ reason: "no_account" });
  confirmed = true;
  active = false;
  expect(await ensure(alice)).toEqual({ reason: "no_account" });
  active = true;
  await db.sql`UPDATE mcp_secrets SET value='shared-secret' WHERE name='atom-instruction-key'`;
  expect(await ensure(alice)).toEqual({ reason: "instruction_key_required" });
  await db.sql`DELETE FROM mcp_secrets WHERE name='atom-instruction-key'`;
  expect(await ensure(alice)).toEqual({ reason: "instruction_key_required" });
  await createAtomConnectionRepository(await deps.sql()).disconnect((await version())!, "owner@local");
  expect(await ensure(alice)).toEqual({ reason: "disconnected" });
  expect(trees.get(A)).toEqual([]);
});

it("checks the instruction key on every use and never adopts a title", async () => {
  for (const code of [200, 401, 500]) {
    privacy = code;
    expect(await ensure(alice)).toEqual({ reason: code === 200 ? "parent_readable" : "privacy_unknown" });
    expect(trees.get(A)).toHaveLength(1);
  }
  const nodes = trees.get(A)!;
  nodes.push({ id: randomUUID(), parent_node_id: nodes[0]!.id, title: "Alice" });
  privacy = 403;
  const result = await ensure(alice);
  expect(result).toEqual({ nodeId: nodes[2]!.id });
  grants.length = 0;
  privacy = 401;
  expect(await ensure(alice)).toEqual({ reason: "privacy_unknown" });
  expect(grants).toHaveLength(0);
  privacy = 404;
  expect(await ensure(alice)).toEqual(result);
  expect(grants).toHaveLength(1);
  failTree = true;
  expect(await ensure(bob)).toEqual({ reason: "unavailable" });
  failTree = false;
  nodes[2]!.parent_node_id = null;
  expect(await ensure(alice)).toEqual({ reason: "branch_moved" });
  nodes[0]!.parent_node_id = nodes[2]!.id;
  expect(await ensure(bob)).toEqual({ reason: "parent_moved" });
  expect(nodes).toHaveLength(3);
  expect(grants).toHaveLength(1);
});

const map = async (branchId: string, ancestorIds: string[] = []) =>
  app.inject({
    method: "PUT",
    url: "/api/admin/atom/mapping",
    payload: { branchId, ancestorIds, folderId: "test", version: await version() },
  });
async function normalMapping() {
  const id = randomUUID();
  trees.get(url)!.push({ id, parent_node_id: null, title: "Ordinary" });
  expect((await map(id)).statusCode).toBe(204);
}
const own = async () => (await snapshot()).description.people.find((p) => p.subject === alice)!.grants;
it("switches A to B and back, retaining ownership across disconnects", async () => {
  const first = await ensure(alice);
  const a = trees.get(A)![1]!.id;
  await normalMapping();
  await connect(B);
  expect(await db.sql`SELECT * FROM atom_branch_mappings`).toHaveLength(0);
  expect(await db.sql`SELECT * FROM atom_skill_branches`).toHaveLength(2);
  requests.length = 0;
  expect(await own()).toEqual([]);
  await ensure(alice);
  expect(requests.every((r) => r.server === B)).toBe(true);
  expect(await own()).toEqual([{ node_id: trees.get(B)![1]!.id, level: "write" }]);
  await connect(A);
  for (let pass = 0; pass < 2; pass++) {
    grants.length = 0;
    expect(await ensure(alice)).toEqual(first);
    expect(grants).toMatchObject([{ node_id: a, level: "write" }]);
    expect(await own()).toEqual([{ node_id: a, level: "write" }]);
    await createAtomConnectionRepository(await deps.sql()).disconnect((await version())!, "owner@local");
    await connect(A);
  }
  expect(requests.filter((r) => r.path === "/api/cards")).toHaveLength(2);
  expect(await db.sql`SELECT * FROM atom_skill_branches`).toHaveLength(4);
});
it("keeps the ID when the connection switches during creation", async () => {
  switched = () => connect(B);
  expect(await ensure(alice)).toHaveProperty("reason");
  expect(grants).toHaveLength(0);
  expect(requests.every((r) => r.server === A)).toBe(true);
  switched = undefined;
  await connect(A);
  expect(await ensure(alice)).toEqual({ nodeId: trees.get(A)![1]!.id });
  expect(trees.get(A)).toHaveLength(2);
});

it("excludes private paths from mapping and preserves a disabled user's old branch", async () => {
  await ensure(alice);
  const nodes = trees.get(A)!;
  nodes.push({ id: randomUUID(), parent_node_id: nodes[1]!.id, title: "Nested" });
  expect((await app.inject("/api/admin/atom/branches")).json()).toEqual([]);
  for (const [index, node] of nodes.entries()) {
    const response = await map(
      node.id,
      nodes.slice(0, index).map((n) => n.id),
    );
    expect(response.json()).toMatchObject({ code: "branch_taken" });
  }
  await normalMapping();
  const users = createIdentityAwareAdminUsersRepository({
    sqlResolver: resolverFor(await deps.sql()),
    atomConfig: deps.config,
  });
  for (const server of [A, B]) {
    if (server === B) await connect(B);
    await expect(users.deleteUser("alice@test.test", "owner@local")).rejects.toMatchObject({
      code: "USER_IN_USE",
      statusCode: 409,
    });
    expect(await db.sql`SELECT * FROM atom_skill_branches WHERE user_id=${alice}`).toHaveLength(1);
  }
  await users.updateUser("alice@test.test", { disabled: true }, "owner@local");
  expect(await ensure(alice)).toEqual({ reason: "person_off" });
});

it("keeps write through manual and automatic sync, demotion and return", async () => {
  await normalMapping();
  const baseline = await snapshot();
  await db.sql`UPDATE users SET is_admin=true WHERE id=${bob}`;
  role = "admin";
  expect(await ensure(bob)).toHaveProperty("nodeId");
  role = "editor";
  expect(grants).toHaveLength(0);
  await ensure(alice);
  const write = { node_id: trees.get(A)!.at(-1)!.id, level: "write" };
  await db.sql`UPDATE atom_connection SET import_decision='skipped',import_decided_at=now()`;
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/atom/sync/apply",
    payload: { version: await version(), fingerprint, acknowledged: true },
  });
  expect(response.json()).toMatchObject({ state: "applied" });
  expect(applied[0]!.find((p) => p.subject === alice)!.grants).toEqual([write]);
  expect(applied[0]!.find((p) => p.subject === bob)!.grants).toEqual([]);
  await db.sql`UPDATE users SET is_admin=false WHERE id=${bob}`;
  await db.sql`UPDATE atom_connection SET auto_sync=true`;
  await createAtomAutoSync({ ...deps, warn: vi.fn() }).tick();
  expect(applied[1]!.find((p) => p.subject === alice)!.grants).toEqual([write]);
  expect(applied[1]!.find((p) => p.subject === bob)!.grants).toEqual([
    { node_id: trees.get(A)![2]!.id, level: "write" },
  ]);
  active = false;
  expect(
    await changeAtomAccess(db.sql, deps.config, alice, "alice@test.test", true, {
      atom_person_id: atomAlice,
      atom_key_ids: [],
    }),
  ).toBe("closed");
  expect(active).toBe(true);
  await db.sql`DELETE FROM atom_skill_branches`;
  const empty = await snapshot();
  expect(empty.description).toEqual(baseline.description);
  expect(localAtomFingerprint(empty)).toBe(localAtomFingerprint(baseline));
});

it("commits ownership after a failed grant and replaces only missing IDs", async () => {
  const nodes = trees.get(A)!;
  const original = globalThis.fetch;
  vi.stubGlobal("fetch", (target: URL | string, opts: RequestInit) =>
    String(target).endsWith("/grants") ? new Response(null, { status: 503 }) : original(target, opts),
  );
  expect(await ensure(alice)).toEqual({ reason: "unavailable" });
  vi.stubGlobal("fetch", original);
  expect(await ensure(alice)).toEqual({ nodeId: nodes[1]!.id });
  const old = nodes.pop()!;
  await ensure(alice);
  expect(await db.sql`SELECT * FROM atom_skill_branches WHERE user_id=${alice}`).toHaveLength(2);
  nodes.push(old);
  expect(await ensure(alice)).toEqual({ nodeId: nodes[1]!.id });
  expect(await own()).toHaveLength(2);
});
