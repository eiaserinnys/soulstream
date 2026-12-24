import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { createAuthAudit } from "../src/audit/auth_audit.js";
import { InMemoryNodeRegistry } from "../src/node/registry.js";
import { createBackendPermissionResolver } from "../src/session/backend_permission.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import {
  SessionCommandRouter,
  SessionCommandRouteError,
  sessionCommandRouteErrorResponse,
} from "../src/session/session_command_router.js";
import {
  readSteeringDeliveryInvokers,
  recordSteeringDeliveryInvoker,
} from "../src/session/steering_delivery_invoker.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import type { SqlClient } from "../src/control_plane/control_plane_types.js";

let db: IsolatedPostgres;
let owner: string, other: string, profile: string, primary: string, secondary: string, veto: string;
const resolveSql = async () => db.sql as unknown as LivePostgresSql;
const resolve = createBackendPermissionResolver(resolveSql, async () => null);
const registry = new InMemoryNodeRegistry();
registry.registerNode({
  type: "node_register",
  node_id: "local",
  agents: [{ id: "test", backend: "claude" }],
  supported_backends: ["claude"],
  capabilities: { account_scope_v1: true, non_admin_sandbox_v1: true, steering_scope_v1: true },
});
const node = registry.getConnectedNode("local")!;
const audit = createAuthAudit({ resolveSql, close: async () => {} });
const router = new SessionCommandRouter({
  registry,
  resolveExecutionTier: async (id, launch, delivery) => {
    const senders = delivery
      ? await readSteeringDeliveryInvokers(db.sql as unknown as SqlClient, id, [delivery])
      : [];
    const permission = await resolveAgentEffectivePermission(db.sql, id, launch, senders);
    return {
      tier: permission.access.restricted ? "restricted" : "full",
      backend: "claude",
      steeringNextTurn: !!delivery,
      accounts: {
        scopes: await permission.resolveAccountScopes(resolve),
        customEndpoint: () => false,
        reportDenied: () =>
          audit.recordRefusal({
            action: "backend.use",
            channel: "worker",
            reason: "backend_account_use_denied",
            agentSessionId: id,
          }),
      },
    };
  },
});
const run = (type: string, delivery_id?: string) =>
  router.prepareExecutionCommand(node, {
    type,
    agentSessionId: type === "create_session" ? "new" : "s",
    profile: "test",
    caller_info: { email: "owner@test" },
    delivery_id,
  });
const commands = ["create_session", "ensure_session_running", "intervene"];
async function denied(command: string, delivery?: string) {
  const error = await run(command, delivery).catch((e) => e);
  expect(error).toBeInstanceOf(SessionCommandRouteError);
  expect(sessionCommandRouteErrorResponse(error)).toMatchObject({
    status: 403,
    body: { error: { code: "BACKEND_ACCOUNT_USE_DENIED", message: expect.stringContaining("Claude") } },
  });
}
beforeAll(async () => {
  db = await openIsolatedPostgres();
  const { sql } = db;
  const users = await sql`INSERT INTO users(email) VALUES('owner@test'),('other@test') RETURNING id`;
  owner = users[0]!.id;
  other = users[1]!.id;
  const roles = await sql`INSERT INTO roles(name) VALUES('Primary'),('Secondary'),('Veto') RETURNING id`;
  primary = roles[0]!.id;
  secondary = roles[1]!.id;
  veto = roles[2]!.id;
  const [p] =
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES('test','Test',${owner}) RETURNING principal_id`;
  profile = p!.principal_id;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES
    (${primary},'user',${owner}),(${secondary},'user',${other}),(${veto},'user',${owner})`;
  await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id) VALUES('s','test',${owner}),('parent','test',${other})`;
  await sql`INSERT INTO session_deliveries(delivery_id,target_session_id,intent,source,relation_key,payload_hash)
    VALUES('msg','s','human_live_steer','user_message','msg','fixture')`;
  await recordSteeringDeliveryInvoker(sql as unknown as SqlClient, "msg", { actorUserId: "other@test" });
});
beforeEach(async () => {
  const { sql } = db;
  await sql`UPDATE users SET is_admin=false WHERE id=${owner}`;
  await sql`DELETE FROM role_entries WHERE role_id IN (${primary},${secondary},${veto})`;
  await sql`DELETE FROM role_assignments WHERE principal_id=${profile}`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) SELECT id,'agent_profile',${profile} FROM roles WHERE system_key='admin'`;
  await sql`UPDATE sessions SET caller_session_id=NULL WHERE session_id='s'`;
});
afterAll(async () => {
  await audit.close();
  await db.cleanup();
});
function rule(role: string, key: string | null, effect = "allow") {
  return db.sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,account_key,level,effect)
    VALUES(${role},${key ? "backend_account" : "backend"},'claude',${key},'use',${effect})`;
}
async function scope(sender = false) {
  const permission = await resolveAgentEffectivePermission(
    db.sql,
    "s",
    undefined,
    sender ? [{ kind: "user", userId: other }] : [],
  );
  return (await permission.resolveAccountScopes(resolve)).claude;
}
it("checks and audits create, resume and message with grants and a cross-role veto", async () => {
  for (const command of commands) await denied(command);
  await rule(primary, "a");
  for (const command of commands) await expect(run(command)).resolves.toBeDefined();
  await rule(veto, null, "deny");
  for (const command of commands) await denied(command);
  await audit.close();
  const rows = await db.sql`SELECT * FROM audit_entries WHERE reason='backend_account_use_denied'`;
  expect(rows).toHaveLength(6);
});
it("applies profile account permissions to an unbound launch under the existing system owner", async () => {
  const { sql } = db;
  await sql`UPDATE users SET is_admin=true WHERE id=${owner}`;
  await sql`UPDATE role_assignments SET role_id=${secondary} WHERE principal_id=${profile}`;

  const launch = {
    profileId: "test",
    callerEmail: null,
    callerSessionId: null,
    predecessorSessionId: null,
    cardId: null,
  };
  const permission = await resolveAgentEffectivePermission(sql, "unbound", launch);
  expect(permission.invokerChain).toEqual([{ sessionId: "unbound", userId: owner }]);
  expect((await permission.resolveAccountScopes(resolve)).claude).toEqual({ kind: "accounts", accountIds: [] });

  await rule(secondary, null);
  expect((await permission.resolveAccountScopes(resolve)).claude).toEqual({ kind: "all" });
});
it.each(["profile", "parent", "sender"])("intersects the %s with the owner", async (kind) => {
  const { sql } = db;
  if (kind === "profile")
    await sql`UPDATE role_assignments SET role_id=${secondary} WHERE principal_id=${profile}`;
  if (kind === "parent") await sql`UPDATE sessions SET caller_session_id='parent' WHERE session_id='s'`;
  await rule(primary, "a");
  await rule(primary, "b");
  await rule(secondary, "b");
  expect(await scope(kind === "sender")).toEqual({ kind: "accounts", accountIds: ["b"] });
  await sql`UPDATE users SET is_admin=true WHERE id=${owner}`;
  await sql`DELETE FROM role_entries WHERE role_id=${secondary}`;
  await rule(secondary, null);
  await rule(secondary, "b", "deny");
  expect(await scope(kind === "sender")).toEqual({ kind: "all_except", deniedAccountIds: ["b"] });
});
it("refuses only the disjoint message and preserves the next own turn", async () => {
  await rule(primary, "a");
  await rule(secondary, "b");
  await denied("intervene", "msg");
  await expect(run("intervene")).resolves.toBeDefined();
  expect(await scope()).toEqual({ kind: "accounts", accountIds: ["a"] });
});
it("preserves Claude for an existing non-Admin role on upgrade", async () => {
  await db.sql.unsafe(
    readFileSync(
      new URL("../../packages/db-schema/sql/migrations/038_backend_permissions.sql", import.meta.url),
      "utf8",
    ),
  );
  for (const command of commands) await expect(run(command)).resolves.toBeDefined();
});
