import { atomAttributionNextTurn, singleRunPerson } from "../src/session/single_run_person.js";
import { expect, it } from "vitest";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import { createBackendPermissionResolver } from "../src/session/backend_permission.js";
import { InMemoryNodeRegistry } from "../src/node/registry.js";
import { requireWorkerScope, selectTurnAccounts, SessionCommandRouter, steeringNextTurn } from "../src/session/session_command_router.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

it("refreshes all three backend scopes on every turn and gates only the session backend", async () => {
  const db = await openIsolatedPostgres();
  try {
    const {sql} = db;
    const [user] = await sql`INSERT INTO users(email,is_admin) VALUES('turn@test',true) RETURNING id`;
    const [profile] = await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES('turn','Turn',${user!.id}) RETURNING principal_id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT id,'agent_profile',${profile!.principal_id} FROM roles WHERE system_key='admin'`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id) VALUES('turn','turn',${user!.id})`;
    const resolve = createBackendPermissionResolver(async()=>sql as unknown as LivePostgresSql,async()=>null);
    async function turn() {
      const scopes = await (await resolveAgentEffectivePermission(sql,"turn")).resolveAccountScopes(resolve);
      requireWorkerScope({scopes,customEndpoint:()=>false,reportDenied:()=>{}},"claude",{nodeId:"old",capabilities:{}});
      return scopes;
    }
    expect(await turn()).toEqual({claude:{kind:"all"},codex:{kind:"all"},antigravity:{kind:"all"}});
    await sql`UPDATE users SET is_admin=false WHERE id=${user!.id}`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT id,'user',${user!.id} FROM roles WHERE system_key='default_users'`;
    expect(await turn()).toEqual({claude:{kind:"all"},codex:{kind:"accounts",accountIds:[]},antigravity:{kind:"accounts",accountIds:[]}});
    await sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,level,effect,account_key)
      SELECT id,'backend_account','claude','use','deny','b' FROM roles WHERE system_key='default_users'`;
    await expect(turn()).rejects.toMatchObject({code:"WORKER_ACCOUNT_SCOPE_UNSUPPORTED"});
  } finally {await db.cleanup();}
}, 60_000);

it("rechecks SQL grants, keeps the earlier sender and fails closed on old workers", async () => {
  const db = await openIsolatedPostgres();
  try {
    const {sql} = db;
    const [owner] = await sql`INSERT INTO users(email,is_admin) VALUES('owner@test',true) RETURNING id`;
    const [profile] = await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES('turn','Turn',${owner!.id}) RETURNING principal_id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) SELECT id,'agent_profile',${profile!.principal_id} FROM roles WHERE system_key='admin'`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id) VALUES('turn','turn',${owner!.id})`;
    const users = new Map<string,string>();
    for (const key of ["a","b"]) {
      const [user] = await sql`INSERT INTO users(email) VALUES(${key+"@test"}) RETURNING id`;
      users.set(key, user!.id);
      const [role] = await sql`INSERT INTO roles(name) VALUES(${key}) RETURNING id`;
      await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES(${role!.id},'user',${user!.id})`;
      await sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,level,effect,account_key) VALUES(${role!.id},'backend_account','claude','use','allow',${key})`;
    }
    const resolve = createBackendPermissionResolver(async()=>sql as unknown as LivePostgresSql,async()=>null);
    const turn = (ids:string[], modern=true, custom=false) => selectTurnAccounts(ids,
      {nodeId:"n",capabilities:{steering_denial_v1:modern}}, async batch => {
        const permission = await resolveAgentEffectivePermission(sql,"turn",undefined,batch.map(id=>({kind:"user",userId:users.get(id)!})));
        return {backend:"claude", accounts:{scopes:await permission.resolveAccountScopes(resolve),customEndpoint:()=>custom,reportDenied:()=>{}}};
      });
    expect(await turn(["b","a"])).toMatchObject({deniedDeliveryIds:["a"],accounts:{scopes:{claude:{accountIds:["b"]}}}});
    expect(await turn(["a"],true,true)).toMatchObject({deniedDeliveryIds:["a"]});
    await sql`DELETE FROM role_entries WHERE account_key='b'`;
    expect(await turn(["b","a"])).toMatchObject({deniedDeliveryIds:["b"],accounts:{scopes:{claude:{accountIds:["a"]}}}});
    const legacy = await turn(["b","a"],false);
    expect(legacy).not.toHaveProperty("deniedDeliveryIds");
    expect(legacy.accounts.scopes.claude).toEqual({kind:"accounts",accountIds:[]});
  } finally { await db.cleanup(); }
}, 60_000);

it("holds cross-person messages for member and Admin owners and keeps own messages live", async () => {
  const db = await openIsolatedPostgres();
  try {
    const {sql} = db;
    const users: Record<string,string> = {};
    for (const name of ["admin","other","member","teammate"]) {
      const [user] = await sql`INSERT INTO users(email,is_admin) VALUES(${name+"@test"},${name==="admin" || name==="other"}) RETURNING id`;
      users[name] = user!.id;
    }
    const [profile] = await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES('p','P',${users.admin!}) RETURNING principal_id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) SELECT id,'agent_profile',${profile!.principal_id} FROM roles WHERE system_key='admin'`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) SELECT id,'user',${users.member!} FROM roles WHERE system_key='default_users'`;
    const [role] = await sql`INSERT INTO roles(name) VALUES('limited') RETURNING id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES(${role!.id},'user',${users.teammate!})`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,level,effect,account_key) VALUES(${role!.id},'backend_account','claude','use','allow','a')`;
    const resolve = createBackendPermissionResolver(async()=>sql as unknown as LivePostgresSql,async()=>null);
    const registry = new InMemoryNodeRegistry();
    registry.registerNode({type:"node_register",node_id:"local",supported_backends:["claude"]});
    const node = registry.getConnectedNode("local")!;
    Object.assign(node.capabilities,{non_admin_sandbox_v1:true,steering_scope_v1:true,account_scope_v1:true});
    for (const owner of ["member","admin"]) {
      await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,registered_starter_user_id) VALUES(${owner},'p',${users[owner]!},${users[owner]!})`;
      for (const sender of ["teammate", owner === "admin" ? "other" : owner]) {
        const invokers = [{kind:"user" as const,userId:users[sender]!}];
        const permission = await resolveAgentEffectivePermission(sql,owner,undefined,invokers);
        const scopes = await permission.resolveAccountScopes(resolve);
        if (sender === "teammate") expect(scopes.claude).toEqual({kind:"accounts",accountIds:["a"]});
        const restricted = permission.access.restricted;
        const router = new SessionCommandRouter({registry,resolveExecutionTier:async()=>({
          tier:restricted?"restricted":"full",backend:"claude",
          steeringNextTurn:steeringNextTurn(restricted,owner,users[owner],invokers),
          attributeNextTurn: await atomAttributionNextTurn("user_message", true, permission.runPeople,
            async () => (await resolveAgentEffectivePermission(sql, owner)).runPeople),
          accounts:{scopes,customEndpoint:()=>false,reportDenied:()=>{}},
        })});
        const command = await router.prepareExecutionCommand(node,{type:"intervene",agentSessionId:owner,delivery_id:"d"});
        expect(command.steering_next_turn).toBe(sender !== owner ? true : undefined);
      }
    }
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,registered_starter_user_id,caller_session_id)
      VALUES ('admin-child','p',${users.admin!},${users.admin!},'admin')`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,registered_starter_user_id,pas_kind)
      VALUES ('legacy','p',${users.admin!},null,null),('team-pas','p',${users.admin!},null,'team')`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,registered_starter_user_id,caller_session_id)
      VALUES ('legacy-child','p',${users.admin!},${users.admin!},'legacy')`;
    const standaloneRegistry = new InMemoryNodeRegistry();
    standaloneRegistry.registerNode({ type: "node_register", node_id: "standalone", supported_backends: ["codex"] });
    const standalone = standaloneRegistry.getConnectedNode("standalone")!;
    expect(standalone.capabilities.steering_scope_v1).not.toBe(true);
    for (const { target = "admin", source, invokers, queued } of [
      { source: "user_message", invokers: [{ kind: "session" as const, sessionId: "admin-child" }], queued: false },
      { source: "completion_notification", invokers: [], queued: false },
      { source: "user_message", invokers: [{ kind: "user" as const, userId: users.other! }], queued: true },
      { source: "external_mcp", invokers: [{ kind: "user" as const, userId: users.admin! }], queued: true },
      { source: "user_message", invokers: [], queued: true },
      { target: "legacy", source: "user_message", invokers: [{ kind: "user" as const, userId: users.admin! }], queued: false },
      { target: "legacy", source: "user_message", invokers: [{ kind: "session" as const, sessionId: "legacy-child" }], queued: false },
      { target: "legacy-child", source: "user_message", invokers: [{ kind: "user" as const, userId: users.admin! }], queued: false },
      { target: "team-pas", source: "user_message", invokers: [{ kind: "user" as const, userId: users.admin! }], queued: false },
      { target: "team-pas", source: "external_mcp", invokers: [{ kind: "user" as const, userId: users.admin! }], queued: false },
    ]) {
      const base = () => resolveAgentEffectivePermission(sql, target);
      expect(singleRunPerson((await base()).runPeople)).toBe(target === "admin" ? users.admin : null);
      const permission = await resolveAgentEffectivePermission(sql, target, undefined, invokers);
      expect(permission.access.restricted).toBe(false);
      const router = new SessionCommandRouter({
        registry: standaloneRegistry,
        resolveExecutionTier: async () => ({
          tier: "full",
          backend: "codex",
          steeringNextTurn: steeringNextTurn(permission.access.restricted, target, users.admin, invokers),
          attributeNextTurn: await atomAttributionNextTurn(source, invokers.length > 0, permission.runPeople,
            async () => (await base()).runPeople),
        }),
      });
      for (const worker of [standalone, node]) {
        const command = await router.prepareExecutionCommand(worker, {
          type: "intervene", agentSessionId: target, delivery_id: "delivery",
        });
        expect(command.steering_next_turn).toBe(queued ? true : undefined);
      }
    }
  } finally { await db.cleanup(); }
}, 60_000);
