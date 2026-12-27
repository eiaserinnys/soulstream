import { randomUUID } from "node:crypto";
import fastify from "fastify";
import { expect, it, vi } from "vitest";
import { callAtomAsPerson } from "../src/atom/atom_person_keys.js";
import { PageAccess } from "../src/page/page_access.js";
import { registerPageYjsHostOperationRoutes } from "../src/page/page_host_operations.js";
import { readPageLinks } from "../src/page/read_page_links.js";
import type { PageYjsService } from "../src/page/page_service.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import { singleRunPerson } from "../src/session/single_run_person.js";
import { setSteeringExecutionTurn } from "../src/session/steering_delivery_invoker.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("restricts each personal use to its tool", async () => {
  const uses = { page_links: "compile_subtree", team_search: "search_cards",
    reusable_knowledge: "create_card", personal_skills: "compile_subtree" };
  for (const use of Object.keys(uses) as (keyof typeof uses)[]) {
    for (const name of [...Object.values(uses), "get_card", "delete_node"]) {
      if (uses[use] === name) continue;
      expect(await callAtomAsPerson({} as never, "id", use, { name, arguments: {} })).toEqual({ reason: "forbidden" });
    }
  }
});

it("authorizes saved links before issuing keys and isolates every bounded compile", async () => {
  const db = await openIsolatedPostgres({ max: 5 });
  const { sql } = db;
  const logs: string[] = [];
  const app = fastify({ logger: { stream: { write: line => logs.push(line) } } });
  try {
    const issuer = "https://issuer.test", url = "https://atom.test";
    const deps = { issuer, sql: async () => sql as unknown as LivePostgresSql,
      config: async () => ({ atom_enabled: enabled, atom_server_url: url }) };
    let enabled = true;
    await sql`INSERT INTO atom_connection(server_url,admin_key) VALUES (${url},'admin-secret')`;
    const users = await sql<{id:string;email:string}[]>`INSERT INTO users(email,is_admin) VALUES
      ('a@test',false),('b@test',false),('admin@test',true),('owner@local',true) RETURNING id,email`;
    const [a,b,admin] = users.map(u => u.id) as [string,string,string];
    await sql`INSERT INTO pages(id,title,version,archived) VALUES ('p','Project',1,false),('closed','Closed',1,false),('other','Other',1,false)`;
    await sql`INSERT INTO folders(id,name,project_page_id) VALUES ('f','Folder','p'),('hidden','Hidden','closed')`;
    const [role] = await sql<{id:string}[]>`INSERT INTO roles(name) VALUES ('Project') RETURNING id`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','f','view')`;
    const [agent] = await sql<{principal_id:string}[]>`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('agent','Agent',${admin}) RETURNING principal_id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'agent_profile',${agent!.principal_id})`;
    for (const u of users) {
      await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${u.id})`;
      await sql`INSERT INTO sessions(session_id,agent_id,node_id,created_by_user_id,registered_starter_user_id) VALUES (${u.email},'agent','local',${u.id},${u.id})`;
    }
    const [off] = await sql<{id:string}[]>`INSERT INTO users(email,disabled) VALUES ('off@test',true) RETURNING id`;
    await sql`INSERT INTO sessions(session_id,agent_id,node_id,created_by_user_id,caller_session_id) VALUES
      ('child','agent','local',${a},'a@test'),('team-child','agent','local',${a},'none'),('none','agent','local',${a},NULL),
      ('steered','agent','local',${a},NULL),('unresolved','agent','local',${off!.id},NULL)`;
    await sql`UPDATE sessions SET agent_owner_user_id=NULL,pas_kind='team' WHERE session_id='none'`;
    await sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids) VALUES
      ('session','team-child',ARRAY[${a}::uuid],'{}'),
      ('session','steered',ARRAY[${b}::uuid],'{}'),('session','unresolved',ARRAY[${a}::uuid],'{}')`;
    await sql`INSERT INTO sessions(session_id,node_id,created_by_user_id,agent_owner_user_id,metadata)
      VALUES ('pas','local',${a},${b},'[{"type":"persistent_session","value":{"enabled":true}}]')`;
    await sql`SELECT session_register('unstarted','local','agent',NULL,'codex','',NULL,'running',now(),now())`;
    await sql`SELECT session_register_with_model_preset(
      'registered','local','agent',NULL,'codex','',NULL,'running',now(),now(),
      NULL,true,false,NULL,NULL,NULL,NULL,NULL,'a@test'
    )`;
    await sql`UPDATE sessions SET execution_registration_id='team-registration' WHERE session_id='none'`;
    await sql`INSERT INTO session_deliveries(delivery_id,target_session_id,relation_key,intent,source,payload_hash)
      VALUES ('team-steering','none','team-steering','human_live_steer','user_message','steering-hash')`;
    await sql`INSERT INTO steering_delivery_invokers(delivery_id,user_id) VALUES ('team-steering',${a})`;
    expect(await setSteeringExecutionTurn(sql as never, {
      sessionId: "none", nodeId: "local", registrationId: "team-registration",
      turnId: "team-turn", deliveryIds: ["team-steering"],
    })).toBe(true);
    const runPerson = async (sessionId: string) => singleRunPerson(
      (await resolveAgentEffectivePermission(sql as unknown as LivePostgresSql, sessionId)).runPeople,
    );
    for (const session of ["none", "team-child", "unstarted"]) {
      expect(await runPerson(session), session).toBeNull();
    }
    const [fallbackAdmin] = await sql<{email: string}[]>`
      SELECT u.email FROM sessions s JOIN users u ON u.id = s.created_by_user_id
      WHERE s.session_id = 'unstarted' AND u.is_admin AND s.metadata IS NULL
    `;
    expect(fallbackAdmin).toBeDefined();
    const laterCaller = JSON.stringify({
      type: "caller_info", value: { source: "browser", email: fallbackAdmin!.email },
    });
    await sql`SELECT session_apply_metadata_entry('unstarted', ${laterCaller}, NULL, now())`;
    expect(await runPerson("unstarted")).toBeNull();
    expect(await runPerson("registered")).toBe(a);
    const nodeId = randomUUID();
    const closed = randomUUID();
    const service = {
      pageAccess: async () => new PageAccess(sql as never),
      getPage: async (page_id: string) => ({ blocks: [
        ...["full","index","titles"].map(mode => ({
          id: mode, page_id, block_type: "atom_ref", properties: { instance: "atom", nodeId, depth: 2, limit: 4, mode },
        })),
        { id: "closed", page_id, block_type: "atom_ref", properties: { instance: "atom", nodeId: closed } },
      ] }),
    } as unknown as PageYjsService;
    registerPageYjsHostOperationRoutes(app, { service, authBearerToken: "worker", nodeCredentials: null,
      readPageLinks: (...args) => readPageLinks(deps, ...args) });
    await sql`INSERT INTO session_deliveries(delivery_id,target_session_id,relation_key,intent,source,payload_hash)
      VALUES ('current-steering','a@test','current-steering','human_live_steer','user_message','current-hash')`;
    await sql`INSERT INTO steering_delivery_invokers(delivery_id,user_id) VALUES ('current-steering',${b})`;
    const request = async (session = "a@test", block: string | string[] = "full", page = "p", node = "local", extra = {}, deliveryIds?: string[]) => {
      const response = await app.inject({ method: "POST", url: "/api/page-yjs/host/read-context-links",
        headers: { authorization: "Bearer worker", "x-soulstream-node-id": node },
        payload: { context_session_id: session, delivery_ids: deliveryIds, links: [block].flat().map(block_id => ({ page_id: page, block_id, ...extra })) } });
      return response.json();
    };
    const people = users.map(u => ({ id: randomUUID(), email: u.email, is_active: true, role: "editor",
      access_scope: "branches", identities: [{ subject: u.id, issuer, confirmed: false }] }));
    const keys: { id:string; secret:string; owner_user_id:string }[] = [];
    let fail = true, error = false, revoked = false;
    const calls: unknown[] = [];
    const atom = vi.fn(async (target: string, opts: RequestInit) => {
      const path = new URL(target).pathname.replace("/api/admin/v1/", "");
      const body = JSON.parse(String(opts.body ?? "{}"));
      if (path === "people") return Response.json(people);
      if (path === "keys" && !opts.method) return Response.json(keys);
      if (path === "keys") {
        if (fail) throw Error("offline");
        const key = { ...body, id: randomUUID(), secret: randomUUID(), api_managed: true, is_active: true };
        keys.push(key);
        return Response.json(key);
      }
      const key = keys.find(k => k.secret === new Headers(opts.headers).get("x-api-key"));
      const person = people.find(p => p.id === key?.owner_user_id);
      if (!person || path !== "/mcp") throw Error("unexpected request");
      calls.push(body.params);
      if (body.params.arguments.node_id === closed) {
        return Response.json({ result: { isError: true, content: [{ type: "text", text: "nodeNotFound" }] } });
      }
      return Response.json({ result: { isError: error, content: [{ type: "text",
        text: revoked ? "public" : "private title " + person.email }] } });
    });
    vi.stubGlobal("fetch", atom);
    for (const session of ["none","team-child","unstarted","steered","unresolved","pas","admin@test","owner@local","missing"])
      expect(await request(session), session).toEqual([]);
    expect(await request("a@test","full","p","other")).toEqual([]);
    for (const page of ["other","closed","made-up"]) expect(await request("a@test","full",page)).toEqual([]);
    expect(await request("a@test","invalid")).toEqual([]);
    for (const extra of [{node_id:"forged"},{depth:5}]) expect(await request("a@test","full","p","local",extra)).toEqual([]);
    expect(atom).not.toHaveBeenCalled();
    expect(await request()).toEqual([]);
    expect(atom).toHaveBeenCalled();
    people.forEach(p => { p.identities[0]!.confirmed = true; });
    expect(await request()).toEqual([]);
    fail = false;
    const read = (who: string) => [{ page_id:"p", block_id:"full", node_id:nodeId, root:"private title " + who, mode:"full" }];
    expect(await Promise.all([request("child"),request("b@test")])).toEqual([read("a@test"),read("b@test")]);
    expect(keys).toHaveLength(2);
    expect(await request()).toEqual(read("a@test"));
    atom.mockClear();
    expect(await request("a@test", "full", "p", "local", {}, ["current-steering"])).toEqual([]);
    expect(atom).not.toHaveBeenCalled();
    expect(await request("b@test")).toEqual(read("b@test"));
    for (const mode of ["index","titles"]) expect(await request("a@test",mode)).toMatchObject([{ mode, titles:"private title a@test" }]);
    const compile = (depth: number, titles_only: boolean) => ({ name:"compile_subtree",
      arguments:{ node_id:nodeId, depth, titles_only, max_chars:50000, limit:4, include_ids:true } });
    expect(calls).toEqual([...Array(4).fill(compile(2,false)),compile(0,false),compile(1,true),compile(0,false),compile(2,true)]);
    for (const order of [["full", "closed"], ["closed", "full"]]) {
      expect.soft(await request("a@test", order), order.join(" then ")).toEqual(read("a@test"));
    }
    for (const content of [[], [{ type: "text", text: "  " }], [{ text: "missing type" }]]) {
      atom.mockResolvedValueOnce(Response.json({ result: { content: [{ type: "text", text: "partial root" }] } }));
      atom.mockResolvedValueOnce(Response.json({ result: { content } }));
      expect.soft(await request("a@test", ["titles", "full"])).toEqual(read("a@test"));
    }
    expect(await request("registered")).toEqual(read("a@test"));
    revoked = true;
    expect(await request()).toMatchObject([{ root:"public" }]);
    // One deadline for both requests in titles mode, even when a fetch
    // ignores cancellation. Finishing late must not start the titles read.
    let finish!: (response: Response) => void;
    const slow = new Promise<Response>(resolve => { finish = resolve; });
    atom.mockImplementationOnce(() => slow);
    const before = atom.mock.calls.length;
    const start = Date.now();
    expect(await request("a@test","titles")).toEqual([]);
    expect(Date.now() - start).toBeLessThan(10000);
    finish(Response.json({ result: { content: [{type:"text",text:"late"}] } }));
    await new Promise(resolve => setImmediate(resolve));
    expect(atom).toHaveBeenCalledTimes(before + 1);
    atom.mockResolvedValueOnce(Response.json({ result: { content: [{type:"text",text:keys[0]!.secret}] } }));
    const firstUser = keys[0]!.owner_user_id === people[0]!.id ? "a@test" : "b@test";
    expect(await request(firstUser)).toEqual([]);
    error = true;
    expect(await request()).toEqual([]);
    atom.mockResolvedValueOnce(Response.json({ result:{ content:[{text:"missing type"}] } }));
    expect(await request()).toEqual([]);
    enabled = false;
    const count = atom.mock.calls.length;
    expect(await request()).toEqual([]);
    enabled = true;
    await sql`UPDATE atom_person_keys SET admin_off_at=now() WHERE user_id=${a}`;
    expect(await request()).toEqual([]);
    expect(atom).toHaveBeenCalledTimes(count);
    const audit = await sql`SELECT * FROM audit_entries`;
    const saved = JSON.stringify([audit,logs]);
    expect(saved).not.toContain("private title");
    for (const key of keys) expect(saved).not.toContain(key.secret);
  } finally {
    vi.unstubAllGlobals();
    await app.close();
    await db.cleanup();
  }
}, 60000);
