import type { IsolatedPostgres } from "../isolated_postgres_harness.js";

export async function grantMoveFixtureAccess(sql: IsolatedPostgres["sql"], folderId: string) {
  const [user] = await sql`INSERT INTO users(email, display_name) VALUES ('teammate@example.test', 'Teammate') RETURNING id`;
  const [role] = await sql`INSERT INTO roles(name) VALUES ('move fixture reader') RETURNING id`;
  await sql`INSERT INTO role_assignments(role_id, principal_kind, principal_id) VALUES (${role!.id}, 'user', ${user!.id})`;
  await sql`INSERT INTO role_entries(role_id, resource_kind, resource_id, level) VALUES (${role!.id}, 'folder', ${folderId}, 'view')`;
  return { userId: user!.id, name: "Teammate", level: "view" };
}
