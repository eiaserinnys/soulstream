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
import { callAtomAsPerson, checkPersonKeys } from "../src/atom/atom_person_keys.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

let db: IsolatedPostgres;
const issuer = "https://issuer.test";
let url = "https://atom.test";
const app = fastify();
let admin = true;
const deps = { sql: async () => db.sql as unknown as LivePostgresSql, issuer,
  config: async () => ({ atom_enabled: true, atom_server_url: url }) };
beforeAll(async () => {
  db = await openIsolatedPostgres({ max: 5 });
  await db.sql`INSERT INTO atom_connection(server_url,admin_key) VALUES (${url}, 'test-admin') ON CONFLICT DO NOTHING`;
  registerAtomConnectionRoutes(app, { currentEmail: () => "owner@local", isAdminEmail: () => admin }, deps, issuer);
}, 60000);
afterAll(async () => { vi.unstubAllGlobals(); await app.close(); await db?.cleanup(); });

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
  expect(await use(b)).toHaveProperty("reason");
  await sql`UPDATE atom_person_keys SET server_url=${url} WHERE user_id=${b}`;
  const original = url;
  url = "https://other.test";
  expect(await use(b)).toHaveProperty("reason");
  url = original;
  for (const [useCase,name] of [["fourth","search_cards"],["team_search","create_card"]] as const) {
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
  expect(await use(b)).toEqual({result:true});
  await sql`DELETE FROM person_reference`;
  failOff = true;
  await expect(remove()).rejects.toMatchObject({code:"ATOM_KEY_UNAVAILABLE"});
  expect(await use(b)).toEqual({result:true});
  failOff = false;
  await remove();
  expect(keys[1]!.is_active).toBe(false);
  await connection.disconnect(await version(),"owner@local");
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
