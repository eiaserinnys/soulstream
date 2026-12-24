import { expect, it } from "vitest";
import { evaluateFolders } from "../src/board/folder_policy.js";
import { createTurnAccess } from "../src/session/turn_access.js";
import type { FastifyRequest } from "fastify";

const edit = (userId: string, level: "use" | "edit" = "edit") => ({
  restricted: true,
  allowedFolderIds: ["f"],
  policy: evaluateFolders(
    userId,
    [{ id: "f", parent_folder_id: null }],
    [{ role_id: "r", resource_id: "f", level }],
  ),
});
const root = { session_id: "parent", caller_session_id: null };
const target = { session_id: "target", caller_session_id: "parent" };
const read = async () => ({
  getSession: async (id: string) => ({
    session_id: id,
    node_id: "n",
    folder_id: "f",
    created_by_user_id: "owner",
  }),
  getSessionCallerChain: async (id: string) =>
    id === "target"
      ? { root: target, ancestors: [root] }
      : { root: { session_id: id, caller_session_id: null }, ancestors: [] },
});

it("lets editors steer and answer while preserving owner, Admin and paired caller access", async () => {
  const guard = createTurnAccess({
    auth: { configuredToken: "service", nodeCredentials: { resolve: () => ({ node_id: "n" }) } },
    read,
    resolveOwner: async (id: string) => ({ ownerEmail: id === "editor-session" ? "editor" : "use", callerInfo: {} }),
    access: {
      resolveAccess: async ({ request, accessEmail }: { request: FastifyRequest; accessEmail?: string }) => {
        const user = accessEmail ?? request.headers.user;
        return user === "admin" ? { restricted: false, allowedFolderIds: [] }
          : edit(String(user), user === "use" || user === "owner" ? "use" : "edit");
      },
    },
  } as unknown as Parameters<typeof createTurnAccess>[0]);
  const submit = (user: string, route: string, caller?: string) =>
    guard(
      {
        method: "POST",
        routeOptions: { url: route },
        headers: {
          user,
          ...(caller && { authorization: "Bearer paired", "x-soulstream-agent-session-id": caller }),
        },
        body: { callerInfo: { email: "owner" }, restricted_messaging: false },
      } as unknown as FastifyRequest,
      "target",
      route.endsWith("/interrupt"),
      !route.endsWith("/respond"),
    );
  await expect(submit("editor", "/api/sessions/target/interrupt")).resolves.toBeDefined();
  for (const route of [
    "/api/sessions/target/intervene",
    "/api/sessions/target/message",
    "/api/cards/c/questions/q/answer",
  ]) {
    await expect(submit("editor", route)).resolves.toBeDefined();
    await expect(submit("use", route)).rejects.toMatchObject({ statusCode: 403 });
    await expect(submit("editor", route, "editor-session")).resolves.toMatchObject({ email: "editor" });
    await expect(submit("use", route, "unrelated")).rejects.toMatchObject({ statusCode: 403 });
    await expect(submit("use", route, "parent")).resolves.toMatchObject({ email: "use" });
    for (const user of ["owner", "admin"]) await expect(submit(user, route)).resolves.toBeDefined();
  }
  await expect(submit("editor", "/api/sessions/target/respond")).rejects.toMatchObject({ statusCode: 403 });
});

it("accepts worker relays only on intervene with matching node identity", async () => {
  const guard = createTurnAccess({
    auth: { configuredToken: "service", nodeCredentials: { resolve: () => ({ node_id: "n" }) } },
    read, access: { resolveAccess: async () => edit("editor") },
  } as unknown as Parameters<typeof createTurnAccess>[0]);
  const send = (token: string, node: string, action: string) => guard({
    method: "POST", routeOptions: { url: "/api/sessions/:session_id/" + action },
    headers: { authorization: "Bearer " + token, "x-soulstream-node-id": node },
  } as unknown as FastifyRequest, "target");
  for (const token of ["service", "paired"]) {
    await expect(send(token, "n", "intervene")).resolves.toBeDefined();
    await expect(send(token, "n", "message")).rejects.toMatchObject({ statusCode: 403 });
  }
  await expect(send("paired", "other", "intervene")).rejects.toMatchObject({ statusCode: 403 });
});

it("refreshes all three backend scopes on every turn and gates only the session backend", async () => {
  const {resolveAgentEffectivePermission} = await import("../src/session/agent_effective_permission.js");
  const {createBackendPermissionResolver} = await import("../src/session/backend_permission.js");
  const {requireWorkerScope} = await import("../src/session/session_command_router.js");
  const {openIsolatedPostgres} = await import("./isolated_postgres_harness.js");
  const db = await openIsolatedPostgres();
  try {
    const {sql} = db;
    const [user] = await sql`INSERT INTO users(email,is_admin) VALUES('turn@test',true) RETURNING id`;
    const [profile] = await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES('turn','Turn',${user!.id}) RETURNING principal_id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT id,'agent_profile',${profile!.principal_id} FROM roles WHERE system_key='admin'`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id) VALUES('turn','turn',${user!.id})`;
    const resolve = createBackendPermissionResolver(async()=>sql as unknown as import("../src/runtime/live_db_sql.js").LivePostgresSql,async()=>null);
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
});

it("rechecks SQL grants, keeps the earlier sender and fails closed on old workers", async () => {
  const { resolveAgentEffectivePermission } = await import("../src/session/agent_effective_permission.js");
  const { createBackendPermissionResolver } = await import("../src/session/backend_permission.js");
  const { selectTurnAccounts } = await import("../src/session/session_command_router.js");
  const db = await (await import("./isolated_postgres_harness.js")).openIsolatedPostgres();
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
    const resolve = createBackendPermissionResolver(async()=>sql as unknown as import("../src/runtime/live_db_sql.js").LivePostgresSql,async()=>null);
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
});
