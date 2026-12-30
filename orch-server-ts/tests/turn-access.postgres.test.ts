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

it("forces the production worker profile decision for an Admin-owned summary", async () => {
  const { fileURLToPath } = await import("node:url");
  const { createSandboxSessionMcpToken } = await import("@soulstream/mcp-contract");
  const { createLiveProductionApplication, loadOrchServerEnvironment } = await import("../src/index.js");
  const db = await openIsolatedPostgres();
  const { sql } = db;
  let production: Awaited<ReturnType<typeof createLiveProductionApplication>> | undefined;
  try {
    const [owner] = await sql<{ id: string }[]>`INSERT INTO users(email,is_admin)
      VALUES ('summary-admin@test.local', true) RETURNING id`;
    const [profile] = await sql<{ principal_id: string }[]>`INSERT INTO agent_profiles
      (agent_id, name, owner_user_id, backend, summary_mode, summary_result_form)
      VALUES ('summary-agent','Summary',${owner!.id},'claude',true,'{"done":{"type":"boolean"}}') RETURNING principal_id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT id,'agent_profile',${profile!.principal_id} FROM roles WHERE system_key='admin'`;
    await sql`INSERT INTO sessions(session_id,agent_id,agent_owner_user_id,created_by_user_id,
      registered_starter_user_id,node_id,session_type,summary_run,status)
      VALUES ('10000000-0000-4000-8000-000000000050','summary-agent',${owner!.id},${owner!.id},${owner!.id},'local','claude',true,'running'),
        ('ordinary-run','summary-agent',${owner!.id},${owner!.id},${owner!.id},'local','claude',false,'running')`;
    production = await createLiveProductionApplication(loadOrchServerEnvironment({
      HOST: "127.0.0.1", SOULSTREAM_PUBLIC_URL: "https://summary.example.test",
      DATABASE_URL: db.url, LEGACY_SERVICE_ACCESS: "off", ENVIRONMENT: "production",
      CORS_ALLOWED_ORIGINS: "http://127.0.0.1",
      DASHBOARD_DIR: fileURLToPath(new URL("./fixtures/dashboard-build", import.meta.url)),
      AUTH_BEARER_TOKEN: "summary-worker-fixture", DASHBOARD_ADMIN_PASSWORD: "test-password",
      JWT_SECRET: "summary-test-jwt", CLAUDE_OAUTH_CLIENT_ID: "fixture",
      CLAUDE_OAUTH_CALLBACK_URL: "http://127.0.0.1/claude/callback",
    }), { warn() {} }, { sqlResolver: { resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {} } });
    const turn = async (id: string) => production!.app.inject({
      url: "/api/agent-profiles/runtime?turn_session=" + id,
      headers: { authorization: "Bearer summary-worker-fixture", "x-soulstream-node-id": "local" },
    });
    const summary = await turn("10000000-0000-4000-8000-000000000050");
    expect(summary.statusCode, summary.body).toBe(200);
    expect(summary.json()).toMatchObject({ summaryRun: true, requiredTier: "restricted", profileAllowListed: false });
    expect(summary.json()).not.toHaveProperty("adminOwnerEmail");
    const ordinary = await turn("ordinary-run");
    expect(ordinary.statusCode, ordinary.body).toBe(200);
    expect(ordinary.json()).toMatchObject({ nonAdminOwner: false, adminOwnerEmail: "summary-admin@test.local" });
    expect(ordinary.json()).not.toHaveProperty("requiredTier");
    const call = (tool: string, args: Record<string, unknown>) => production!.app.inject({
      method: "POST", url: "/api/mcp/host/" + tool,
      headers: { authorization: "Bearer summary-worker-fixture", "x-soulstream-node-id": "local" },
      payload: { args, context: { principal: "internal", node_id: "local", caller_session_id: "10000000-0000-4000-8000-000000000050" } },
    });
    for (const [tool, args] of [
      ["set_session_name", { session_id: "ordinary-run", name: "Should not persist" }],
      ["create_remote_agent_session", { node_id: "local", agent_id: "summary-agent", prompt: "Should not launch" }],
    ] as const) {
      const denied = await call(tool, args);
      expect(denied.statusCode, denied.body).toBe(200);
      expect(denied.json()).toMatchObject({ isError: true, structuredContent: { error: "Folder access denied" } });
    }
    const summarySession = "10000000-0000-4000-8000-000000000050";
    const restrictedCall = await production.app.inject({
      method: "POST", url: "/api/mcp/host/invoke_summary_agent",
      headers: {
        authorization: "Bearer summary-worker-fixture", "x-soulstream-node-id": "local",
        "x-soulstream-session-authorization": "Bearer " + createSandboxSessionMcpToken(summarySession, "summary-worker-fixture"),
      },
      payload: { args: { agent_id: "summary-agent", request: "Should not launch" },
        context: { principal: "internal", node_id: "local", caller_session_id: summarySession } },
    });
    expect(restrictedCall.statusCode, restrictedCall.body).toBe(403);
    expect(restrictedCall.json()).toEqual({ detail: "Tool unavailable to restricted sessions" });
    const [ordinaryRow] = await sql`SELECT display_name FROM sessions WHERE session_id = 'ordinary-run'`;
    expect(ordinaryRow?.display_name).toBeNull();
    const { default: Fastify } = await import("fastify");
    const { registerMcpHostRoutes } = await import("../src/mcp/mcp_host_routes.js");
    const { SessionReadRepository } = await import("../src/control_plane/repositories/session_read_repository.js");
    const host = Fastify();
    const reads = new SessionReadRepository(sql);
    // The summary gate must still deny writes if a write-capable access policy reaches the host.
    registerMcpHostRoutes(host, {
      authBearerToken: "summary-worker-fixture", environment: "production",
      nodeCredentials: { resolve: () => ({ node_id: "local" }) },
      cluster: { readSession: (id: string) => reads.getSession(id) },
      resolveOwnerAccess: async () => ({ restricted: false }),
      resolveSessionOwner: async (id: string) => ({
        ownerEmail: "summary-admin@test.local", callerInfo: {},
        summaryRun: (await reads.getSession(id))?.summary_run,
        access: { restricted: false },
      }),
      cards: {},
    } as unknown as Parameters<typeof registerMcpHostRoutes>[1]);
    try {
      for (const [tool, args] of [
        ["set_session_name", { session_id: "ordinary-run", name: "Should not persist" }],
        ["create_remote_agent_session", { node_id: "local", agent_id: "summary-agent", prompt: "Should not launch" }],
      ] as const) {
        const response = await host.inject({
          method: "POST", url: "/api/mcp/host/" + tool,
          headers: { authorization: "Bearer summary-worker-fixture", "x-soulstream-node-id": "local" },
          payload: { args, context: { principal: "internal", node_id: "local", caller_session_id: summarySession } },
        });
        expect(response.json()).toMatchObject({ isError: true, structuredContent: { error: "Folder access denied" } });
      }
    } finally {
      await host.close();
    }
    await sql`UPDATE agent_profiles SET allow_host_and_knowledge = true WHERE agent_id = 'summary-agent'`;
    expect((await turn("10000000-0000-4000-8000-000000000050")).statusCode).toBeGreaterThanOrEqual(400);
  } finally {
    await production?.app.close();
    await db.cleanup();
  }
}, 60_000);
