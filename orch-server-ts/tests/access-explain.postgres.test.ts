import Fastify from "fastify";
import { afterAll, beforeAll, expect, it } from "vitest";
import { registerAccessExplainRoutes } from "../src/admin/access_explain_routes.js";
import type { AdminUsersRouteProvider } from "../src/admin/admin_users_routes.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { levels, readFolderPolicy } from "../src/board/folder_policy.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";

const app = Fastify();
let db: IsolatedPostgres;
let member: string;
let admin: string;
let denyRole: string;
const folders = ["access-parent", "access-child", "access-other"] as const;
const explain = "/api/admin/access/explain";
const reach = "/api/admin/access/reach";

beforeAll(async () => {
  db = await openIsolatedPostgres();
  const { sql } = db;
  const [person] = await sql`INSERT INTO users(email) VALUES ('access-person@example.test') RETURNING id`;
  const [owner] = await sql`INSERT INTO users(email,is_admin) VALUES ('access-admin@example.test',TRUE) RETURNING id`;
  member = person!.id;
  admin = owner!.id;
  await sql`INSERT INTO folders(id,name,parent_folder_id) VALUES
    (${folders[0]},'Parent',NULL),(${folders[1]},'Child',${folders[0]}),(${folders[2]},'Other',NULL)`;
  await sql`UPDATE folders SET archived = TRUE WHERE id IN (${folders[0]}, ${folders[2]})`;
  await sql`INSERT INTO markdown_documents(id,folder_id,title) VALUES ('access-doc',${folders[1]},'Document')`;
  const [deny] = await sql`INSERT INTO roles(name) VALUES ('Stop at Parent') RETURNING id`;
  const [allow] = await sql`INSERT INTO roles(name) VALUES ('All folders') RETURNING id`;
  denyRole = deny!.id;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES
    (${denyRole},'user',${member}),(${allow!.id},'user',${member})`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,effect,level) VALUES
    (${denyRole},'folder',${folders[0]},'deny',NULL),
    (${denyRole},'folder',${folders[1]},'allow','edit'),
    (${allow!.id},'folder_root',NULL,'allow','edit')`;
  const provider: Pick<AdminUsersRouteProvider, "roleSql" | "currentEmail" | "isAdminEmail"> = {
    roleSql: async () => sql as unknown as LivePostgresSql,
    currentEmail: request => request.headers["x-member"] ? "access-person@example.test" : "access-admin@example.test",
    isAdminEmail: email => email === "access-admin@example.test",
  };
  registerAccessExplainRoutes(app, provider);
}, 60_000);

afterAll(async () => {
  await app.close();
  await db?.cleanup();
}, 60_000);

it("explains the ancestor deny and agrees with enforcement on every folder", async () => {
  const policy = await readFolderPolicy(db.sql, member);
  for (const folderId of folders) {
    const response = await app.inject({ url: explain, query: { userId: member, folderId } });
    expect(response.statusCode).toBe(200);
    const result = response.json();
    expect(result.level).toBe([...levels].reverse().find(level => level !== "none" && policy.allows(folderId, level)) ?? "none");
    expect(result.roles).toHaveLength(2);
    if (folderId !== folders[2]) {
      expect(result.decidingEntry).toMatchObject({ role_id: denyRole, resource_id: folders[0], effect: "deny" });
      expect(result.entryFolders).toContainEqual({ id: folders[0], name: "Parent" });
    }
    if (folderId === folders[1]) {
      expect(result.roles).toContainEqual(expect.objectContaining({
        id: denyRole,
        nearestEntry: expect.objectContaining({ resource_id: folders[1], effect: "allow" }),
      }));
      expect(result.entryFolders).toContainEqual({ id: folders[1], name: "Child" });
    }
  }
  const item = await app.inject({ url: explain, query: { userId: member, itemId: "access-doc" } });
  expect(item.json()).toMatchObject({ folderId: folders[1], level: "none" });
  const bypass = await app.inject({ url: explain, query: { userId: admin, folderId: folders[1] } });
  expect(bypass.json()).toMatchObject({ adminSkipsEvaluation: true, decidingEntry: null, level: "manage" });
  const audit = await db.sql`SELECT subject_user_id,item_id FROM audit_entries
    WHERE entry_type='read' AND action='access.explain' AND user_id=${admin}`;
  expect(audit).toHaveLength(folders.length + 2);
});

it("matches both reach lists to enforcement and refuses non-Admins", async () => {
  const policy = await readFolderPolicy(db.sql, member);
  const byUser = await app.inject({ url: reach, query: { userId: member } });
  expect(byUser.statusCode).toBe(200);
  expect(byUser.json().folders).toContainEqual({ id: folders[2], name: "Other", level: "edit" });
  expect(byUser.json().folders.map((row: { id: string; level: string }) => [row.id, row.level]))
    .toEqual(folders.filter(id => policy.allows(id, "view")).map(id => [id, "edit"]));
  for (const folderId of folders) {
    const byFolder = await app.inject({ url: reach, query: { folderId } });
    expect(byFolder.statusCode).toBe(200);
    expect(byFolder.json().users).toContainEqual({ id: admin, level: "manage" });
    expect(byFolder.json().users.find((row: { id: string }) => row.id === member))
      .toEqual(policy.allows(folderId, "view") ? { id: member, level: "edit" } : undefined);
  }
  for (const url of [reach, explain]) {
    const response = await app.inject({ url, headers: { "x-member": "1" }, query: { userId: member } });
    expect(response.statusCode).toBe(403);
  }
  const audit = await db.sql`SELECT item_id FROM audit_entries WHERE entry_type='read' AND action='access.reach'`;
  expect(audit).toHaveLength(folders.length + 1);
});
