import Fastify from "fastify";
import { registerRoleRoutes } from "../../src/admin/role_routes.js";
import type { LivePostgresSql } from "../../src/runtime/live_db_sql.js";
import { openIsolatedPostgres } from "../isolated_postgres_harness.js";

export async function agentRolesTestApp() {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  const email = "agent-roles-admin@example.test";
  const [admin, owner] = await db.sql<{ id: string }[]>`
    INSERT INTO users(email,is_admin) VALUES(${email},true),('profile-owner@example.test',false) RETURNING id`;
  const [agent] = await db.sql<{ principal_id: string }[]>`
    INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES('test-agent','Test agent',${owner!.id})
    RETURNING principal_id`;
  let adminAccess = true;
  registerRoleRoutes(app, {
    currentEmail: () => email,
    isAdminEmail: () => adminAccess,
    roleSql: async () => db.sql as unknown as LivePostgresSql,
    broadcastAccessChange: () => {},
  });
  return { app, sql: db.sql, adminId: admin!.id, ownerId: owner!.id, principalId: agent!.principal_id,
    denyAdmin: () => { adminAccess = false; },
    async close() { await app.close(); await db.cleanup(); },
  };
}
