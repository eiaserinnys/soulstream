import { createAtomAutoSync } from "../src/atom/atom_auto_sync.js";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import fastify from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { registerAtomConnectionRoutes } from "../src/atom/atom_connection_routes.js";
import type { AtomKeyDescription } from "../src/atom/atom_permission_description.js";
import { evaluateFolders, readFolderPolicy, readGroupFolderGrants } from "../src/board/folder_policy.js";
import { resolveAtomApiKey } from "../src/mcp_central/atom_api_key.js";
import { buildNodeSnapshot } from "../src/mcp_central/node_snapshot.js";
import { createServerStore } from "../src/mcp_central/server_store.js";
import { createMcpCentralService } from "../src/mcp_central/service.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";

const issuer = "https://soulstream.example.test";
const north = "9bb3d925-af0b-451e-8698-c87904ba6547";
const south = "34a6cf55-4bc5-462f-afe7-e7418424bd5a";
const sharedKey = "shared-secret";

type Key = {
  id: string; agent_id: string; name: string; secret: string; is_active: boolean; api_managed: boolean;
  access_scope: string; grants: AtomKeyDescription["grants"];
};

/** Behaves like Atom's admin API for keys. `fail` stops one call before or after it takes effect. */
async function fakeAtom() {
  const atom = {
    url: "", keys: [] as Key[], applies: [] as { keys: AtomKeyDescription[] }[], calls: [] as string[],
    retained: [] as object[], changes: [] as object[],
    fail: undefined as { call: string; when: "before" | "after" } | undefined,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const body = text ? JSON.parse(text) : {};
    const path = request.url!.replace("/api/admin/v1/", "");
    const call = `${request.method} ${path.replace(/[0-9a-f-]{36}/, ":id")}`;
    const failing = atom.fail?.call === call ? atom.fail.when : undefined;
    atom.calls.push(call);
    if (failing) atom.fail = undefined;
    if (failing === "before") return response.destroy();
    const send = (status: number, value: unknown) => {
      if (failing === "after") return response.destroy();
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    };
    const id = path.split("/")[1];
    const key = atom.keys.find(key => key.id === id);
    if (call === "GET status") return send(200, { version: 1, oidc_issuer: issuer });
    if (call === "GET nodes") {
      return send(200, [north, south].map(id => ({ id, parent_node_id: null, title: id === north ? "North" : "South", has_children: false })));
    }
    if (call === "GET keys") return send(200, atom.keys.map(({ secret: _secret, ...key }) => key));
    if (call === "POST keys") {
      if (atom.keys.some(key => key.agent_id === body.agent_id)) return send(409, { error: "in use" });
      expect(body).toMatchObject({ scope: "write", access_scope: "branches" });
      const made = { ...body, id: randomUUID(), secret: `secret-${randomUUID()}`, is_active: true, api_managed: true, grants: [] };
      atom.keys.push(made);
      return send(201, made);
    }
    if (call === "POST keys/:id/reissue" && key?.api_managed) {
      key.secret = `secret-${randomUUID()}`;
      return send(200, key);
    }
    if (call === "PATCH keys/:id" && key?.api_managed) {
      Object.assign(key, body);
      return send(200, key);
    }
    if (call.startsWith("POST permissions/")) {
      const { fingerprint: sent, ...description } = body;
      // Like Atom, the fingerprint covers the keys' settings but not their secrets.
      const state = atom.keys.map(({ secret: _secret, ...key }) => key);
      const fingerprint = createHash("sha256").update(JSON.stringify([description, state, atom.retained, atom.changes])).digest("hex");
      const described = new Map<string, AtomKeyDescription>(description.keys.map((key: AtomKeyDescription) => [key.agent_id, key]));
      const preview = {
        fingerprint, changes: atom.changes, retained: atom.retained, everyone: [], shortfalls: [],
        accounts: atom.keys.filter(key => key.api_managed && key.is_active !== described.has(key.agent_id))
          .map(key => ({ subject: "key", id: key.id, agent_id: key.agent_id, created: false, takeover: false, is_active: !key.is_active })),
        problems: [...described.keys()].flatMap(agent_id => {
          const key = atom.keys.find(key => key.agent_id === agent_id);
          return key?.api_managed ? [] : [{ problem: key ? "key_managed_manually" : "key_not_found", agent_id }];
        }),
      };
      if (call === "POST permissions/preview") return send(200, preview);
      if (sent !== fingerprint) return send(409, { error: "stale", preview });
      atom.applies.push(description);
      for (const key of atom.keys.filter(key => key.api_managed)) {
        const next = described.get(key.agent_id);
        Object.assign(key, { is_active: Boolean(next), access_scope: next?.access_scope ?? "branches", grants: next?.grants ?? [] });
      }
      return send(200, preview);
    }
    send(403, { error: "refused" });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  atom.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return atom;
}

let db: IsolatedPostgres;
let sql: LivePostgresSql;
let atom: Awaited<ReturnType<typeof fakeAtom>>;
let app: ReturnType<typeof fastify>;
let mcp: ReturnType<typeof createMcpCentralService>;
let changed = 0;
const ids: Record<string, string> = {};

beforeAll(async () => {
  // Keys are saved outside the transaction that holds the sync lock.
  db = await openIsolatedPostgres({ max: 5 });
  sql = db.sql as unknown as LivePostgresSql;
}, 60_000);
afterAll(() => db?.cleanup());

beforeEach(async () => {
  atom = await fakeAtom();
  changed = 0;
  await sql`TRUNCATE atom_connection, atom_branch_mappings, atom_profile_keys, atom_import_handovers,
    mcp_agent_bindings, mcp_profiles, mcp_servers, mcp_secrets, mcp_managed_nodes, mcp_config_revisions CASCADE`;
  await sql`DELETE FROM role_entries WHERE resource_kind = 'folder'`;
  await sql`DELETE FROM folders`;
  await sql`DELETE FROM groups`;
  await sql`DELETE FROM users WHERE email LIKE '%@example.test'`;
  await sql`DELETE FROM roles WHERE system_key IS NULL`;
  await sql`INSERT INTO folders (id, name) VALUES ('north', 'North'), ('south', 'South')`;
  await sql`INSERT INTO atom_connection (server_url, admin_key, import_decision, import_decided_at)
    VALUES (${atom.url}, 'admin-secret', 'skipped', now())`;
  await sql`INSERT INTO atom_branch_mappings (atom_node_id, atom_node_title, folder_id)
    VALUES (${north}, 'North', 'north'), (${south}, 'South', 'south')`;
  for (const [name, admin] of [["member", false], ["boss", true]] as const) {
    const [user] = await sql<{ id: string }[]>`INSERT INTO users (email, display_name, is_admin)
      VALUES (${name + "@example.test"}, ${name}, ${admin}) RETURNING id`;
    ids[name] = user!.id;
  }
  const [group] = await sql<{ id: string }[]>`INSERT INTO groups (name) VALUES ('crew') RETURNING id`;
  ids.crew = group!.id;
  await sql`INSERT INTO group_members (group_id, user_id) VALUES (${ids.crew!}, ${ids.member!})`;
  for (const [kind, id, folder, level] of [
    ["user", ids.member!, "north", "use"], ["group", ids.crew!, "south", "edit"],
  ] as const) {
    const [role] = await sql<{ id: string }[]>`INSERT INTO roles (name) VALUES (${folder + " role"}) RETURNING id`;
    await sql`INSERT INTO role_assignments (role_id, principal_kind, principal_id) VALUES (${role!.id}, ${kind}, ${id})`;
    await sql`INSERT INTO role_entries (role_id, resource_kind, resource_id, level) VALUES (${role!.id}, 'folder', ${folder}, ${level})`;
  }

  mcp = createMcpCentralService({ resolveSql: async () => sql });
  for (const node of ["one", "two"]) await mcp.addManagedNode(node);
  const http = (port: number) => ({
    type: "streamable_http", config: {
      url: `http://atom.example.test:${port}/mcp`, headers: { "x-api-key": sharedKey, "x-trace": "on" }, allow_in_sandbox: false,
    },
  });
  await mcp.putServer("atom", { ...http(1), node_scope: ["one", "two"], node_overrides: { two: http(2) } });
  await mcp.putServer("notes", { type: "sse", config: { url: "http://notes.example.test/sse" }, node_scope: ["one", "two"] });
  for (const id of ["research", "support", "plain"]) {
    await mcp.putProfile(id, { name: id[0]!.toUpperCase() + id.slice(1), mcp_servers: ["notes", "atom"] });
    await mcp.setAgentBindings(id + "-agent", { node_ids: ["one", "two"], mcp_profile_id: id });
  }
  await mcp.putProfile("no-atom", { mcp_servers: ["notes"] });

  app = fastify();
  registerAtomConnectionRoutes(app, {
    currentEmail: () => "owner@local", isAdminEmail: () => true,
  }, {
    sql: async () => sql, config: async () => ({ atom_enabled: true, atom_server_url: atom.url }),
    mcpConfigChanged: () => { changed++; },
  }, issuer);
}, 60_000);
afterEach(async () => {
  await app.close();
  await atom.close();
});

const call = async (method: "GET" | "PUT" | "POST", path: string, payload?: object) => {
  const response = await app.inject({ method, url: "/api/admin/atom" + path, payload });
  return response.body ? response.json() : { status: response.statusCode };
};
const page = () => call("GET", "");
async function choose(profileId: string, choice: object) {
  const { version } = await page();
  expect(await call("PUT", "/profile-key", { version, profileId, ...choice })).toEqual({ status: 204 });
}
const follow = (profileId: string, kind: string, id?: string) => choose(profileId, { enabled: true, follow: { kind, id } });
const turnOff = (profileId: string) => choose(profileId, { enabled: false });
const preview = () => call("POST", "/sync/preview", {});
async function sync() {
  const shown = await preview();
  return call("POST", "/sync/apply", {
    version: shown.version, fingerprint: shown.preview.fingerprint, acknowledged: true,
  });
}
/** What a node sends to Atom for an agent, and whether Atom accepts it. */
async function entry(profile: string, node = "one") {
  const { runtime } = await buildNodeSnapshot(sql, node);
  const { mcp_servers } = (runtime.profiles.profiles as { id: string; mcp_servers: string[] }[]).find(item => item.id === profile)!;
  const found = (runtime.registry.servers as { id: string; name?: string; url: string; headers?: Record<string, string>; allow_in_sandbox?: boolean }[])
    .filter(server => mcp_servers.includes(server.id) && (server.name ?? server.id) === "atom");
  expect(found).toHaveLength(1);
  const secret = found[0]!.headers!["x-api-key"]!;
  const key = atom.keys.find(key => key.secret === secret);
  return { ...found[0]!, secret, key, order: mcp_servers, works: secret === sharedKey || Boolean(key?.is_active) };
}

it("follows a person, a group, an Admin and nobody, and sends the folder check's result", async () => {
  expect((await page()).profiles.map((row: { id: string; current: string }) => [row.id, row.current]))
    .toEqual([["plain", "shared"], ["research", "shared"], ["support", "shared"]]);
  await mcp.putProfile("boss", { mcp_servers: ["atom"] });
  await mcp.putProfile("nobody", { mcp_servers: ["atom"] });
  await follow("research", "user", ids.member);
  await follow("support", "group", ids.crew);
  await follow("boss", "user", ids.boss);
  await follow("nobody", "nobody");
  expect(atom.keys).toEqual([]);

  const shown = await preview();
  expect(shown.keys).toEqual(expect.arrayContaining([
    expect.objectContaining({ profile: "Research", agents: ["research-agent"], action: "move", wholeTree: false,
      grants: [{ node_id: south, level: "write" }, { node_id: north, level: "read" }] }),
    expect.objectContaining({ profile: "boss", action: "move", wholeTree: true }),
  ]));
  expect(atom.keys).toEqual([]);
  expect(await call("POST", "/sync/apply", { version: shown.version, fingerprint: shown.preview.fingerprint, acknowledged: false }))
    .toEqual({ code: "acknowledgment_required" });
  expect(await sync()).toMatchObject({ state: "applied" });
  expect(changed).toBe(1);

  const sent = new Map(atom.applies.at(-1)!.keys.map(key => [key.name, key]));
  const folders = await sql<import("../src/board/folder_policy.js").Folder[]>`SELECT id, parent_folder_id, kind, home_user_id FROM folders`;
  const person = await readFolderPolicy(sql, ids.member!);
  const group = evaluateFolders(ids.crew!, folders, await readGroupFolderGrants(sql, ids.crew!));
  const expected = (policy: typeof person) => [[south, "south"], [north, "north"]].flatMap(([node_id, folder]) => {
    const level = { none: "none", view: "read", use: "read", edit: "write", manage: "write" }[policy.explain(folder!).level];
    return level === "none" ? [] : [{ node_id, level }];
  });
  expect(sent.get("Soulstream: Research")).toMatchObject({ access_scope: "branches", grants: expected(person) });
  expect(sent.get("Soulstream: Support")).toMatchObject({ access_scope: "branches", grants: expected(group) });
  expect(expected(group)).toEqual([{ node_id: south, level: "write" }]);
  expect(sent.get("Soulstream: boss")).toMatchObject({ access_scope: "all", grants: [] });
  expect(sent.get("Soulstream: nobody")).toMatchObject({ access_scope: "branches", grants: [] });

  await sql`UPDATE users SET disabled = TRUE WHERE id IN (${ids.member!}, ${ids.boss!})`;
  await sql`DELETE FROM groups WHERE id = ${ids.crew!}`;
  const states = Object.fromEntries((await page()).profiles.map((row: { id: string; follow: { state: string } }) => [row.id, row.follow.state]));
  expect(states).toMatchObject({ research: "disabled", support: "missing", boss: "disabled", nobody: "ok" });
  expect(await sync()).toMatchObject({ state: "applied" });
  expect(atom.applies.at(-1)!.keys.map(key => key.name)).toEqual(["Soulstream: nobody"]);
  for (const key of atom.applies.at(-1)!.keys) expect(key).toMatchObject({ access_scope: "branches", grants: [] });
  expect(atom.keys.filter(key => key.is_active).map(key => key.name)).toEqual(["Soulstream: nobody"]);
});

it("gives profiles different keys under one name and leaves the others as they were", async () => {
  const before = [await buildNodeSnapshot(sql, "one"), await buildNodeSnapshot(sql, "two")];
  const [server] = await sql`SELECT * FROM mcp_servers WHERE id = 'atom'`;
  await follow("research", "user", ids.member);
  await follow("support", "group", ids.crew);
  await sync();
  const [research, support, plain] = [await entry("research"), await entry("support"), await entry("plain")];
  expect(new Set([research.secret, support.secret, plain.secret]).size).toBe(3);
  expect(plain.secret).toBe(sharedKey);
  expect(research).toMatchObject({ name: "atom", url: "http://atom.example.test:1/mcp", works: true, order: ["notes", research.id] });
  expect(research.headers).toEqual({ "x-api-key": research.secret, "x-trace": "on" });
  expect(await entry("research", "two")).toMatchObject({ url: "http://atom.example.test:2/mcp", secret: research.secret });
  expect(research).not.toHaveProperty("allow_in_sandbox");

  for (const [index, node] of ["one", "two"].entries()) {
    const after = await buildNodeSnapshot(sql, node);
    const old = before[index]!;
    expect(after.runtime.profiles.profiles.find((profile: { id?: unknown }) => profile.id === "plain"))
      .toEqual(old.runtime.profiles.profiles.find((profile: { id?: unknown }) => profile.id === "plain"));
    for (const entry of old.runtime.registry.servers) expect(after.runtime.registry.servers).toContainEqual(entry);
  }
  expect(await sql`SELECT * FROM mcp_servers WHERE id = 'atom'`).toEqual([server]);
  expect(await resolveAtomApiKey(sql)).toBe(sharedKey);
  expect(JSON.stringify(await page())).not.toContain(research.secret);
});

it("returns to the shared key when turned off, and reuses the key when turned on again", async () => {
  await follow("research", "user", ids.member);
  await sync();
  const { key, id: serverId } = await entry("research");
  await turnOff("research");
  expect((await entry("research")).key).toBe(key);
  expect((await preview()).keys).toMatchObject([{ action: "return", agents: ["research-agent"] }]);
  expect(await sync()).toMatchObject({ state: "applied" });
  expect(await entry("research")).toMatchObject({ secret: sharedKey, order: ["notes", "atom"] });
  expect(key!.is_active).toBe(false);
  expect(await sql`SELECT id FROM mcp_servers WHERE id = ${serverId}`).toEqual([]);
  expect(await sql`SELECT name FROM mcp_secrets WHERE name LIKE 'atom-key-%'`).toEqual([]);
  expect((await preview()).keys).toEqual([]);

  await follow("research", "nobody");
  await sync();
  expect(await entry("research")).toMatchObject({ key: { id: key!.id }, works: true });
  expect(atom.keys).toHaveLength(1);
});

it("turns the key off at the next sync after its profile is deleted", async () => {
  await follow("research", "user", ids.member);
  await sync();
  await mcp.setAgentBindings("research-agent", { node_ids: ["one", "two"], mcp_profile_id: null });
  await mcp.deleteProfile("research");
  expect(await sql`SELECT id FROM mcp_servers ORDER BY id`).toEqual([{ id: "atom" }, { id: "notes" }]);
  expect(await sql`SELECT name FROM mcp_secrets WHERE name LIKE 'atom-key-%'`).toEqual([]);
  expect(atom.keys[0]!.is_active).toBe(true);
  expect((await preview()).keys).toMatchObject([{ action: "off", profile: "Soulstream: Research", agents: [] }]);
  await sync();
  expect(atom.keys[0]!.is_active).toBe(false);
});

it.each([
  ["create", "POST keys", "before"], ["create", "POST keys", "after"],
  ["second preview", "POST permissions/preview", "after"],
  ["apply", "POST permissions/apply", "before"], ["apply", "POST permissions/apply", "after"],
] as const)("keeps a working key when %s stops (%s, %s) and finishes with one key", async (_step, failing, when) => {
  await follow("research", "user", ids.member);
  const shown = await preview();
  atom.fail = { call: failing, when };
  expect(await call("POST", "/sync/apply", { version: shown.version, fingerprint: shown.preview.fingerprint, acknowledged: true }))
    .toHaveProperty("code");
  expect(atom.fail).toBeUndefined();
  expect((await entry("research")).secret).toBe(sharedKey);
  expect(await sync()).toMatchObject({ state: "applied" });
  expect(await entry("research")).toMatchObject({ works: true, key: { grants: expect.arrayContaining([{ node_id: north, level: "read" }]) } });
  expect(atom.keys).toHaveLength(1);
});

it.each([
  ["saving the key", "atom_profile_keys", "NEW.atom_key_id IS NOT NULL AND NEW.mcp_server_id IS NULL", "apply_uncertain"],
  ["adding the entry", "mcp_servers", "NEW.id <> 'atom'", "key_switch_failed"],
  ["switching the profile", "mcp_profiles", "TRUE", "key_switch_failed"],
])("keeps a working key when %s fails in Soulstream", async (_step, table, condition, code) => {
  await follow("research", "user", ids.member);
  await db.sql.unsafe(`
    CREATE FUNCTION stop_step() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'stopped'; END $$;
    CREATE TRIGGER stop_step BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW WHEN (${condition}) EXECUTE FUNCTION stop_step();`);
  try {
    expect(await sync()).toEqual({ code });
    expect((await entry("research")).secret).toBe(sharedKey);
  } finally {
    await db.sql.unsafe(`DROP TRIGGER stop_step ON ${table}; DROP FUNCTION stop_step();`);
  }
  expect(await sync()).toMatchObject({ state: "applied" });
  expect(await entry("research")).toMatchObject({ works: true, key: { name: "Soulstream: Research" } });
  expect(atom.keys).toHaveLength(1);
});

it("keeps the shared key working when turning a key off stops", async () => {
  await follow("research", "user", ids.member);
  await sync();
  await turnOff("research");
  atom.fail = { call: "PATCH keys/:id", when: "before" };
  expect(await sync()).toEqual({ code: "key_switch_failed" });
  expect(await entry("research")).toMatchObject({ secret: sharedKey, works: true });
  expect(await sync()).toMatchObject({ state: "applied" });
  expect(atom.keys).toMatchObject([{ is_active: false }]);
});

it("saves an unused profile as disabled without changing the connection", async () => {
  const { version } = await page();
  await turnOff("research");
  expect(await sql`SELECT profile_id FROM atom_profile_keys`).toEqual([]);
  expect((await page()).version).toBe(version);
});

it("rejects disabling a missing profile", async () => {
  const { version } = await page();
  const response = await app.inject({
    method: "PUT", url: "/api/admin/atom/profile-key",
    payload: { version, profileId: "missing", enabled: false },
  });
  expect(response.statusCode).toBe(409);
  expect(response.json()).toEqual({ code: "profile_missing" });
});

it("replaces a lost secret and a key that Atom no longer has", async () => {
  await follow("research", "user", ids.member);
  await sync();
  const first = await entry("research");
  await sql`DELETE FROM mcp_secrets WHERE name LIKE 'atom-key-%'`;
  expect((await preview()).keys).toMatchObject([{ action: "stay" }]);
  const beforeReissue = changed;
  expect(await sync()).toMatchObject({ state: "applied" });
  expect(changed).toBe(beforeReissue + 1);
  const second = await entry("research");
  expect(second).toMatchObject({ works: true, key: { id: first.key!.id } });
  expect(second.secret).not.toBe(first.secret);

  atom.keys = [];
  expect((await preview()).keys).toMatchObject([{ action: "renew" }]);
  await sync();
  expect(await entry("research")).toMatchObject({ works: true, id: first.id });
  expect(await sql`SELECT name FROM mcp_secrets WHERE name LIKE 'atom-key-%'`).toHaveLength(1);
});

it("asks again when something else changed while a key was made", async () => {
  await follow("research", "user", ids.member);
  const shown = await preview();
  const lost = { subject: "user", email: "member@example.test", node_id: north, before: "read", after: "none", direction: "loss" };
  const keys = atom.keys;
  // The change lands between the check of the confirmed preview and the one after the key is made.
  atom.keys = new Proxy(keys, { get: (target, name) => name === "push"
    ? (key: Key) => { atom.changes = [lost]; return target.push(key); } : Reflect.get(target, name) });
  expect(await call("POST", "/sync/apply", { version: shown.version, fingerprint: shown.preview.fingerprint, acknowledged: true }))
    .toMatchObject({ state: "changed", preview: { changes: [lost] } });
  expect(atom.applies).toEqual([]);
  expect((await entry("research")).secret).toBe(sharedKey);
  expect(await sync()).toMatchObject({ state: "applied" });
  expect(keys).toHaveLength(1);
});

it("reports access kept by hand with the key's agents, and keys an Atom Admin took over", async () => {
  await follow("research", "nobody");
  await follow("support", "nobody");
  await sync();
  const { key } = await entry("research");
  const kept = { subject: "key", id: key!.id, agent_id: key!.agent_id, node_id: north, before: "read", after: "read",
    access: "read", api_access_ends: false, reasons: ["own_grant"] };
  atom.retained = [kept];
  const shown = await preview();
  expect(shown.preview.retained).toEqual([kept]);
  expect(shown.keys).toContainEqual(expect.objectContaining({ agentId: key!.agent_id, agents: ["research-agent"], action: "stay" }));
  expect((await sync()).preview.retained).toEqual([kept]);

  await turnOff("support");
  await sync();
  atom.keys.find(key => key.name === "Soulstream: Support")!.api_managed = false;
  await follow("support", "nobody");
  expect((await preview()).keys).toContainEqual(expect.objectContaining({ profile: "Support", action: "blocked" }));
  await sync();
  expect((await entry("support")).secret).toBe(sharedKey);
});

it("refuses to delete an entry that holds a key until the key is turned off", async () => {
  await follow("research", "user", ids.member);
  await sync();
  const { id: serverId } = await entry("research");
  await mcp.putProfile("research", { name: "Research", mcp_servers: ["atom"] });
  await expect(mcp.deleteServer(serverId)).rejects.toMatchObject({ code: "MCP_SERVER_ATOM_KEY_INUSE", statusCode: 409 });
  await turnOff("research");
  await mcp.deleteServer(serverId);
  expect(await sql`SELECT enabled, mcp_server_id FROM atom_profile_keys`).toEqual([{ enabled: false, mcp_server_id: null }]);
});

it("counts a copied profile's agents with the key they use", async () => {
  await follow("research", "user", ids.member);
  await sync();
  const { id: serverId } = await entry("research");
  await mcp.setAgentBindings("copy-agent", { node_ids: ["one"], mcp_profile_id: "research", fork: true });
  const { profiles } = await page();
  expect(profiles).toContainEqual(expect.objectContaining({ id: "research", agents: ["copy-agent", "research-agent"] }));
  expect(profiles).toContainEqual(expect.objectContaining({ id: "research-copy-agent", current: "other", enabled: false }));
  await mcp.setAgentBindings("research-agent", { node_ids: ["one", "two"], mcp_profile_id: null });
  await expect(mcp.deleteProfile("research")).rejects.toMatchObject({ code: "MCP_PROFILE_ATOM_KEY_INUSE" });
  await turnOff("research");
  await sync();
  expect(await entry("research-copy-agent")).toMatchObject({ secret: sharedKey });
  expect(await sql`SELECT id FROM mcp_servers WHERE id = ${serverId}`).toEqual([]);
});

/** Turns the sandbox switch on for one node only, as an Admin can on a node's own definition. */
async function allowInSandbox(serverId: string) {
  const { id: _id, name, icon: _icon, ...server } = (await createServerStore().getServer(sql, serverId))!;
  const override = server.node_overrides.two!;
  // Sandboxes refuse the shared entry's own secrets, which includes its other headers.
  const { "x-trace": _trace, ...headers } = override.config.headers as Record<string, string>;
  await mcp.putServer(serverId, { ...server, name: name ?? undefined,
    node_overrides: { two: { ...override, config: { ...override.config, headers, allow_in_sandbox: true } } } });
}

it.each([
  ["a copy moves to its own key that follows an Admin", "move", "research-copy-agent", ["copy-agent"]],
  ["the profile goes back to the shared key", "return", "research", ["copy-agent", "research-agent"]],
  ["Atom no longer has the key", "renew", "research", ["copy-agent", "research-agent"]],
] as const)("asks to acknowledge lost sandbox access when %s", async (_case, action, profileId, agents) => {
  await follow("research", "user", ids.boss);
  await sync();
  await mcp.setAgentBindings("copy-agent", { node_ids: ["one", "two"], mcp_profile_id: "research", fork: true });
  await allowInSandbox((await entry("research")).id);
  expect(await entry(profileId, "two")).toMatchObject({ allow_in_sandbox: true });
  expect((await preview()).keys).toMatchObject([{ action: "stay", losesSandbox: false }]);

  if (action === "move") await follow(profileId, "user", ids.boss);
  if (action === "return") await turnOff(profileId);
  if (action === "renew") atom.keys = [];
  const shown = await preview();
  expect(shown.keys.filter((key: { losesSandbox: boolean }) => key.losesSandbox))
    .toMatchObject([{ action, agents, wholeTree: true }]);
  expect(shown.preview.changes).toEqual([]);
  const apply = (acknowledged: boolean) => call("POST", "/sync/apply", {
    version: shown.version, fingerprint: shown.preview.fingerprint, acknowledged });
  expect(await apply(false)).toEqual({ code: "acknowledgment_required" });
  expect(await entry(profileId, "two")).toMatchObject({ allow_in_sandbox: true });
  expect(await apply(true)).toMatchObject({ state: "applied" });
  expect((await entry(profileId, "two")).allow_in_sandbox).not.toBe(true);
  expect((await preview()).keys.some((key: { losesSandbox: boolean }) => key.losesSandbox)).toBe(false);
});

it("has no sandbox access to lose on the shared entry, which sandboxes never get", async () => {
  await expect(allowInSandbox("atom")).rejects.toMatchObject({ code: "MCP_SANDBOX_SERVER_INELIGIBLE", statusCode: 400 });
  // A switch saved before that check existed has no effect either.
  await sql`UPDATE mcp_servers SET config = jsonb_set(config, '{allow_in_sandbox}', 'true') WHERE id = 'atom'`;
  expect(await entry("research")).not.toHaveProperty("allow_in_sandbox");
  await follow("research", "user", ids.boss);
  const shown = await preview();
  expect(shown.keys).toMatchObject([{ action: "move", wholeTree: true, losesSandbox: false }]);
  expect(await call("POST", "/sync/apply", { version: shown.version, fingerprint: shown.preview.fingerprint, acknowledged: false }))
    .toMatchObject({ state: "applied" });
  expect(await entry("research")).not.toHaveProperty("allow_in_sandbox");
});

it("finishes replacing a key after a sync that stopped before the switch", async () => {
  await follow("research", "user", ids.member);
  await sync();
  atom.keys = [];
  atom.fail = { call: "POST permissions/apply", when: "before" };
  expect(await sync()).toEqual({ code: "apply_uncertain" });
  expect((await preview()).keys).toMatchObject([{ action: "renew" }]);
  expect(await sync()).toMatchObject({ state: "applied" });
  expect(await entry("research")).toMatchObject({ works: true });
  expect(atom.keys).toHaveLength(1);
  expect(await sql`SELECT name FROM mcp_secrets WHERE name LIKE 'atom-key-%'`).toHaveLength(1);
});

it("switches an enabled profile to its own key when its Atom entry comes back", async () => {
  await mcp.setAgentBindings("returning-agent", { node_ids: ["one"], mcp_profile_id: "no-atom" });
  await follow("no-atom", "nobody");
  expect((await sync()).state).toBe("applied");
  const { version } = await page();
  expect(await call("PUT", "/auto-sync", { version, enabled: true })).toEqual({ status: 204 });
  const worker = createAtomAutoSync({
    sql: async () => sql,
    config: async () => ({ atom_enabled: true, atom_server_url: atom.url }),
    issuer,
    warn: message => { throw new Error(message); },
  });
  atom.calls.length = 0;
  await worker.tick();
  expect(atom.calls).toEqual([]);

  await mcp.putProfile("no-atom", { mcp_servers: ["notes", "atom"] });
  await worker.tick();
  expect((await entry("no-atom")).key?.is_active).toBe(true);
  expect(await call("GET", "/auto-sync")).toMatchObject({ enabled: true, behindSince: null, error: null });

  atom.calls.length = 0;
  await worker.tick();
  expect(atom.calls).toEqual([]);
});
