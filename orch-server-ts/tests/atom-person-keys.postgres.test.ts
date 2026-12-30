import { createAtomAutoSync } from "../src/atom/atom_auto_sync.js";
import { resolverFor } from "./sql_test_helpers.js";
import { createIdentityAwareAdminUsersRepository } from "../src/runtime/live_admin_users_route_provider.js";
import { createAtomConnectionRepository } from "../src/atom/atom_connection_repository.js";
import { resolveAtomInstructionCredential } from "../src/mcp_central/atom_api_key.js";
import { buildNodeSnapshot } from "../src/mcp_central/node_snapshot.js";
import { randomUUID } from "node:crypto";
import fastify from "fastify";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { registerAtomConnectionRoutes } from "../src/atom/atom_connection_routes.js";
import { callAtomAsPerson, checkPersonKeys, readAtomPageLinkAsPerson } from "../src/atom/atom_person_keys.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

let db: IsolatedPostgres;
const issuer = "https://issuer.test";
let url = "https://atom.test";
let enabled = true;
const app = fastify();
let admin = true;
const deps = { sql: async () => db.sql as unknown as LivePostgresSql, issuer,
  config: async () => ({ atom_enabled: enabled, atom_server_url: url }) };
beforeAll(async () => {
  db = await openIsolatedPostgres({ max: 5 });
  await db.sql`INSERT INTO atom_connection(server_url,admin_key) VALUES (${url}, 'test-admin') ON CONFLICT DO NOTHING`;
  registerAtomConnectionRoutes(app, { currentEmail: () => "owner@local", isAdminEmail: () => admin }, deps, issuer);
}, 60000);
afterAll(async () => { vi.unstubAllGlobals(); await app.close(); await db?.cleanup(); });

it("never issues or changes an Atom key for a summary page read", async () => {
  const [owner] = await db.sql<{ id: string }[]>`
    INSERT INTO users (email, is_admin) VALUES ('atom-summary@example.test', true) RETURNING id
  `;
  const remote = vi.fn(async (target: URL | string, options: RequestInit) => {
    expect(new URL(target).pathname).toBe("/mcp");
    expect(JSON.parse(String(options.body)).params.name).toBe("compile_subtree");
    return Response.json({ result: { content: [{ type: "text", text: "Atom content" }] } });
  });
  vi.stubGlobal("fetch", remote);
  try {
    const args = { node_id: randomUUID() };
    expect(await readAtomPageLinkAsPerson(deps, owner!.id, args)).toEqual({ reason: "unavailable" });
    expect(remote).not.toHaveBeenCalled();
    await db.sql`INSERT INTO atom_person_keys (user_id, server_url, atom_person_id, atom_agent_id, atom_key_id, secret)
      VALUES (${owner!.id}, ${url}, ${randomUUID()}, 'summary-person', ${randomUUID()}, 'existing-test-key')`;
    expect(await readAtomPageLinkAsPerson(deps, owner!.id, args)).toHaveProperty("result");
    expect(remote).toHaveBeenCalledTimes(1);
    await db.sql`UPDATE atom_person_keys SET turned_off_at = now() WHERE user_id = ${owner!.id}`;
    expect(await readAtomPageLinkAsPerson(deps, owner!.id, args)).toEqual({ reason: "unavailable" });
    expect(remote).toHaveBeenCalledTimes(1);
  } finally {
    await db.sql`DELETE FROM atom_person_keys WHERE user_id = ${owner!.id}`;
    vi.unstubAllGlobals();
  }
});

it("reserves a shared account once, recovers lost replies and respects Admin revocation", async () => {
  const sql = db.sql;
  const users = await sql`INSERT INTO users(email,display_name,is_admin) VALUES
    ('a@example.test','A',false),('b@example.test','B',false) RETURNING id`;
  const person = { id: randomUUID(), email: "a@example.test", role: "editor", access_scope: "branches",
    identities: users.map(u => ({ subject: String(u.id), issuer, confirmed: true })), is_active: true };
  const keys: Array<{ id: string; owner_user_id: string; agent_id: string; is_active: boolean; secret: string }> = [];
  let lost = true;
  let echo = false;
  const branch = randomUUID();
  const fingerprint = "b".repeat(64);
  let failOff = false;
  const fetcher = vi.fn(async (target: URL | string, opts: RequestInit) => {
    const path = new URL(target).pathname.replace("/api/admin/v1/", "");
    const body = JSON.parse(String(opts.body ?? "{}"));
    if (path === "status") return Response.json({version:1,oidc_issuer:issuer});
    if (path === "nodes") return Response.json([{id:branch,parent_node_id:null,title:"Test",has_children:false}]);
    if (path.startsWith("permissions/")) {
      expect(body.keys).toEqual([]);
      return Response.json({fingerprint,retained:[],everyone:[],shortfalls:[],accounts:[],problems:[],changes:[]});
    }
    if (path === "people") return Response.json([person]);
    if (path === "keys" && !opts.method) return Response.json(keys);
    if (path === "keys") {
      expect(body.access_scope).toBeUndefined();
      keys.push({ ...body, id: randomUUID(), is_active: true, api_managed: true, secret: randomUUID() });
      if (lost) { lost = false; throw new Error("lost"); }
      return Response.json(keys.at(-1));
    }
    const key = keys.find(k => path.includes(k.id));
    if (key) {
      if (failOff && body.is_active === false) throw new Error("offline");
      expect(body.access_scope).toBeUndefined();
      if (path.endsWith("/reissue")) key.secret = randomUUID();
      else Object.assign(key, body);
      return Response.json(key);
    }
    const secret = new Headers(opts.headers).get("x-api-key");
    return Response.json({ result: echo ? secret : keys.some(k => k.secret === secret && k.is_active) });
  });
  vi.stubGlobal("fetch", fetcher);
  const use = (id: string) => callAtomAsPerson(deps, id, "team_search", { name: "search_cards", arguments: {} });
  const timer = createAtomAutoSync({ ...deps, warn: vi.fn() });
  timer.start();
  await timer.stop();
  expect(fetcher).not.toHaveBeenCalled();
  const [a,b] = users.map(u => String(u.id)) as [string,string];
  await sql`INSERT INTO users(email,is_admin) VALUES ('owner@local',true) ON CONFLICT DO NOTHING`;
  const [owner] = await sql`SELECT id FROM users WHERE email='owner@local'`;
  expect(await use(String(owner!.id))).toHaveProperty("reason");
  expect(fetcher).not.toHaveBeenCalled();
  person.is_active = false;
  expect(await use(a)).toEqual({reason:"atom_person_off"});
  person.is_active = true;
  person.identities[0]!.confirmed = false;
  expect(await use(a)).toEqual({reason:"no_link"});
  person.identities[0]!.confirmed = true;
  expect(keys).toHaveLength(0);
  expect(await use(a)).toHaveProperty("reason");
  expect(await Promise.all([use(a),use(a),use(b)])).toEqual([{ result:true }, { result:true }, { reason:"duplicate" }]);
  expect(keys).toHaveLength(1);
  echo = true;
  expect(await use(a)).toHaveProperty("reason");
  echo = false;
  const clock = vi.spyOn(Date,"now").mockReturnValue(Date.now() + 61000);
  fetcher.mockRejectedValueOnce(new Error(keys[0]!.secret));
  try {
    expect(await use(a)).toEqual({reason:"unavailable"});
  } finally { clock.mockRestore(); }
  const first = person.identities.shift()!;
  failOff = true;
  await checkPersonKeys(deps);
  expect(keys[0]!.is_active).toBe(true);
  expect(await use(a)).toHaveProperty("reason");
  failOff = false;
  await checkPersonKeys(deps);
  expect(keys[0]!.is_active).toBe(false);
  person.identities.unshift(first);
  expect(await use(a)).toEqual({result:true});
  person.identities.shift();
  await checkPersonKeys(deps);
  expect(await use(b)).toEqual({ result:true });
  keys[1]!.is_active = false;
  await checkPersonKeys(deps);
  keys[1]!.is_active = true;
  expect(await use(b)).toEqual({ reason:"admin_off" });
  await sql`INSERT INTO folders(id,name) VALUES ('test','Test')`;
  await sql`INSERT INTO atom_branch_mappings(atom_node_id,atom_node_title,folder_id) VALUES (${branch},'Test','test')`;
  const [sync] = await sql`UPDATE atom_connection SET import_decision='skipped', import_decided_at=now() RETURNING version`;
  const applied = await app.inject({method:"POST",url:"/api/admin/atom/sync/apply",
    payload:{version:Number(sync!.version),fingerprint,acknowledged:true}});
  expect(applied.json()).toMatchObject({state:"applied"});
  expect(await use(b)).toEqual({reason:"admin_off"});
  const route = "/api/admin/atom/person-keys";
  const restore = (headers = {}) => app.inject({ method:"POST", url:route + "/" + b + "/reissue", headers });
  admin = false;
  expect((await restore()).statusCode).toBe(403);
  admin = true;
  expect((await restore({"x-soulstream-agent-session-id":"agent"})).statusCode).toBe(403);
  expect((await restore()).statusCode).toBe(200);
  expect(await use(b)).toEqual({result:true});
  expect((await app.inject(route)).body).not.toContain(keys[1]!.secret);
  const state = async () => (await app.inject(route)).json().find((row: { user_id: string }) => row.user_id === b)?.state;
  expect(await state()).toBe("working");
  enabled = false;
  expect(await state()).toBe("disconnected");
  enabled = true;
  const originalUrl = url;
  url = "https://changed.test";
  expect(await state()).toBe("server_changed");
  url = originalUrl;
  const live = await deps.sql();
  const repo = createIdentityAwareAdminUsersRepository({ sqlResolver: resolverFor(live), atomConfig: deps.config });
  const connection = createAtomConnectionRepository(live);
  const version = async () => Number((await sql`SELECT version FROM atom_connection`)[0]!.version);
  const secret = keys[1]!.secret;
  await sql`INSERT INTO mcp_secrets(name,value) VALUES ('atom-instruction-key','instruction')`;
  expect(await resolveAtomInstructionCredential(deps.sql)).toEqual({key:"instruction", dedicated:true});
  expect(JSON.stringify(await buildNodeSnapshot(live,"local"))).not.toContain(secret);
  expect(JSON.stringify(await sql`SELECT * FROM audit_entries`)).not.toContain(secret);
  await sql`UPDATE users SET disabled=true WHERE id=${b}`;
  fetcher.mockClear();
  expect(await use(b)).toHaveProperty("reason");
  await sql`UPDATE users SET disabled=false WHERE id=${b}`;
  await sql`UPDATE atom_person_keys SET server_url='https://wrong.test' WHERE user_id=${b}`;
  expect(await state()).toBe("server_changed");
  expect(await use(b)).toHaveProperty("reason");
  await sql`UPDATE atom_person_keys SET server_url=${url} WHERE user_id=${b}`;
  const original = url;
  url = "https://other.test";
  expect(await use(b)).toHaveProperty("reason");
  url = original;
  for (const [use, allowed] of [["suggestion_place", "get_node"], ["apply_new_suggestion", "create_card"]] as const) {
    for (const name of ["get_node", "get_card", "create_card", "update_card", "compile_subtree", "search_cards"]) {
      if (name !== allowed) expect(await callAtomAsPerson(deps,b,use,{name,arguments:{}})).toEqual({reason:"forbidden"});
    }
  }
  for (const [useCase,name] of [["apply_suggestion","search_cards"],["apply_suggestion","create_card"],["apply_suggestion","compile_subtree"],["fourth","search_cards"],["team_search","create_card"]] as const) {
    expect(await callAtomAsPerson(deps,b,useCase as "team_search",{name,arguments:{}})).toEqual({reason:"forbidden"});
  }
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockImplementationOnce(async (_,opts) => {
    expect(opts.redirect).toBe("error");
    return Response.redirect("https://wrong.test",302);
  });
  expect(await use(b)).toHaveProperty("reason");
  expect(fetcher).toHaveBeenCalledTimes(1);
  keys.pop();
  await checkPersonKeys(deps);
  await connection.disconnect(await version(),"owner@local");
  await connection.save(null,"owner@local",url,"test-admin");
  expect(await use(b)).toEqual({reason:"admin_off"});
  url = "https://next.test";
  await connection.save(await version(),"owner@local",url,"test-admin");
  expect(await use(b)).toEqual({reason:"admin_off"});
  lost = true;
  expect((await restore()).statusCode).toBe(409);
  expect(await use(b)).toEqual({reason:"admin_off"});
  expect((await restore()).statusCode).toBe(200);
  expect(keys).toHaveLength(2);
  expect(await use(b)).toEqual({result:true});
  await sql`CREATE TABLE person_reference (id uuid REFERENCES users(id))`;
  await sql`INSERT INTO person_reference VALUES (${b})`;
  fetcher.mockClear();
  const remove = () => repo.deleteUser("b@example.test","owner@local");
  await expect(remove()).rejects.toMatchObject({code:"USER_IN_USE"});
  expect(fetcher).not.toHaveBeenCalled();
  expect(await state()).toBe("working");
  expect(await use(b)).toEqual({result:true});
  await sql`DELETE FROM person_reference`;
  failOff = true;
  await expect(remove()).rejects.toMatchObject({code:"ATOM_KEY_UNAVAILABLE"});
  expect(await use(b)).toEqual({result:true});
  failOff = false;
  await sql`INSERT INTO person_reference VALUES (${b})`;
  keys[1]!.is_active = false;
  await expect(remove()).rejects.toMatchObject({code:"USER_IN_USE"});
  const [keyAfterRejection] = await sql`SELECT turned_off_at FROM atom_person_keys WHERE user_id=${b}`;
  expect(keyAfterRejection?.turned_off_at).toBeNull();
  await checkPersonKeys(deps);
  expect(keys[1]!.is_active).toBe(false);
  expect(await use(b)).toEqual({reason:"admin_off"});
  await sql`DELETE FROM person_reference`;
  await remove();
  expect(keys[1]!.is_active).toBe(false);
  await connection.disconnect(await version(),"owner@local");
  expect((await app.inject(route)).json()).toEqual(expect.arrayContaining([expect.objectContaining({user_id:a,state:"disconnected"})]));
  fetcher.mockClear();
  await repo.deleteUser("a@example.test","owner@local");
  expect(fetcher).not.toHaveBeenCalled();
  expect(await sql`SELECT * FROM atom_person_keys`).toHaveLength(0);
});

it("serializes simultaneous first uses for both the same user and competing users", async () => {
  const sql = db.sql;
  const users = await sql`INSERT INTO users(email) VALUES ('c@example.test'),('d@example.test') RETURNING id`;
  await sql`INSERT INTO atom_connection(server_url,admin_key) VALUES (${url}, 'test-admin') ON CONFLICT DO NOTHING`;
  const person = { id: randomUUID(), email: "c@example.test", role: "editor", access_scope: "branches",
    identities: users.map(u => ({ subject: u.id, issuer, confirmed: true })), is_active: true };
  const keys: object[] = [];
  vi.stubGlobal("fetch", async (target: string | URL, opts: RequestInit) => {
    const path = new URL(target).pathname;
    if (path.endsWith("/people")) return Response.json([person]);
    if (path.endsWith("/keys") && !opts.method) return Response.json(keys);
    if (path.endsWith("/keys")) {
      const key = { ...JSON.parse(String(opts.body)), id:randomUUID(), api_managed:true, is_active:true, secret:randomUUID() };
      keys.push(key);
      return Response.json(key);
    }
    return Response.json({result:true});
  });
  const use = (id: string) => callAtomAsPerson(deps,id,"team_search",{name:"search_cards",arguments:{}});
  const calls = await Promise.all(users.flatMap(u => [use(u.id),use(u.id)]));
  expect(keys).toHaveLength(1);
  expect(calls.filter(c => "result" in c)).toHaveLength(2);
  expect(calls.filter(c => "reason" in c && c.reason === "duplicate")).toHaveLength(2);
});

async function transferFixture() {
  const sql = db.sql;
  await sql`DELETE FROM atom_person_keys`;
  const first = randomUUID(), second = randomUUID();
  const email = first + "@example.test";
  await sql`INSERT INTO users(id,email) VALUES (${first},${email}),(${second},${second + "@example.test"})`;
  const person = { id: randomUUID(), email, role: "editor", access_scope: "branches", is_active: true,
    identities: [{ issuer, subject: first, confirmed: true }] };
  const keys: {id:string; agent_id:string; owner_user_id:string; secret:string; is_active:boolean}[] = [];
  const lost = { create: false, reissue: false };
  const writes: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (target: string | URL, opts: RequestInit) => {
    const path = new URL(target).pathname.replace("/api/admin/v1/", "");
    if (path === "people") return Response.json([person]);
    if (path === "keys" && !opts.method) return Response.json(keys);
    if (path === "/mcp") return Response.json({result:keys.some(k =>
      k.is_active && k.secret === new Headers(opts.headers).get("x-api-key"))});
    const body = JSON.parse(String(opts.body));
    if (path === "keys") {
      writes.push("create");
      keys.push({...body, id:randomUUID(), api_managed:true, is_active:true, secret:randomUUID()});
      if (lost.create) throw new Error("lost create");
      return Response.json(keys.at(-1));
    }
    const key = keys.find(k => path.includes(k.id))!;
    if (path.endsWith("/reissue")) {
      writes.push("reissue");
      key.secret = randomUUID();
      if (lost.reissue) throw new Error("lost reissue");
    } else {
      writes.push(body.is_active ? "enable" : "disable");
      key.is_active = body.is_active;
    }
    return Response.json(key);
  }));
  const use = (id = first) => callAtomAsPerson(deps,id,"team_search",{name:"search_cards",arguments:{}});
  return { sql, first, second, email, person, keys, lost, writes, use };
}

it("lists a person as ready for first use after switching Atom servers", async () => {
  const { sql, first, keys, use } = await transferFixture();
  const connection = createAtomConnectionRepository(await deps.sql());
  const current = (await connection.connection())!;
  const state = async () => (await app.inject("/api/admin/atom/person-keys")).json()
    .find((row: { user_id: string }) => row.user_id === first)?.state;

  expect(await use()).toEqual({ result: true });
  expect(await state()).toBe("working");

  url = "https://replacement-atom.test";
  expect(await state()).toBe("server_changed");
  expect(await use()).toEqual({ reason: "disconnected" });

  await connection.save(Number(current.version), "owner@local", url, "test-admin");
  keys.length = 0;
  const [row] = await sql`SELECT server_url, secret FROM atom_person_keys WHERE user_id=${first}`;
  expect(row).toMatchObject({ server_url: current.server_url, secret: null });
  expect(await state()).toBe("next_use");
  expect(await use()).toEqual({ result: true });
  expect(keys).toHaveLength(1);
  expect(await state()).toBe("working");
});

it.each(["disabled", "admin_off", "lost_create"])("releases a moved link after %s", async mode => {
  const {sql,first,second,person,keys,lost,writes,use} = await transferFixture();
  lost.create = mode === "lost_create";
  expect(await use()).toEqual(lost.create ? {reason:"unavailable"} : {result:true});
  lost.create = false;
  if (mode === "disabled") await sql`UPDATE users SET disabled=true WHERE id=${first}`;
  if (mode === "admin_off") {
    keys[0]!.is_active = false;
    await checkPersonKeys(deps);
    keys[0]!.is_active = true;
  }
  person.identities[0]!.subject = second;
  await checkPersonKeys(deps);
  await checkPersonKeys(deps);
  expect(keys[0]!.is_active).toBe(false);
  expect(writes).toEqual(["create","disable"]);
  const [row] = await sql`SELECT turned_off_at,admin_off_at FROM atom_person_keys WHERE user_id=${first}`;
  expect(row!.turned_off_at).not.toBeNull();
  if (mode === "admin_off") expect(row!.admin_off_at).not.toBeNull();
  expect(await use(second)).toEqual({result:true});
  if (mode === "disabled") {
    person.identities[0]!.subject = first;
    await checkPersonKeys(deps);
    expect(keys[0]!.is_active).toBe(false);
    expect(await use()).toEqual({reason:"person_off"});
  }
});

it("deactivates a key by saved name and owner when deletion follows a lost create reply", async () => {
  const {email,keys,lost,use} = await transferFixture();
  lost.create = true;
  expect(await use()).toEqual({reason:"unavailable"});
  const repo = createIdentityAwareAdminUsersRepository({sqlResolver:resolverFor(await deps.sql()),atomConfig:deps.config});
  vi.mocked(fetch).mockRejectedValueOnce(new Error("unavailable"));
  await expect(repo.deleteUser(email,"owner@local")).rejects.toMatchObject({code:"ATOM_KEY_UNAVAILABLE"});
  await repo.deleteUser(email,"owner@local");
  expect(keys[0]!.is_active).toBe(false);
});

it("retries a lost reissue after relink and reconnect without inventing an Admin hold", async () => {
  const {sql,first,person,keys,lost,use} = await transferFixture();
  expect(await use()).toEqual({result:true});
  const link = person.identities.pop()!;
  await checkPersonKeys(deps);
  const connection = createAtomConnectionRepository(await deps.sql());
  await connection.disconnect(Number((await sql`SELECT version FROM atom_connection`)[0]!.version),"owner@local");
  await connection.save(null,"owner@local",url,"test-admin");
  person.identities.push(link);
  lost.reissue = true;
  expect(await use()).toEqual({reason:"unavailable"});
  lost.reissue = false;
  expect(await use()).toEqual({result:true});
  expect(keys).toHaveLength(1);
  expect(await sql`SELECT id FROM audit_entries WHERE subject_user_id=${first} AND action='atom.person_key.admin_off'`).toHaveLength(0);
});
