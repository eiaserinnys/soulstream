import { expect, it } from "vitest";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import { createBackendPermissionResolver } from "../src/session/backend_permission.js";
import { requireWorkerScope } from "../src/session/session_command_router.js";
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
