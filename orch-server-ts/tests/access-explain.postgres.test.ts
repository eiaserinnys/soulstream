import Fastify from "fastify";
import { afterAll, beforeAll, expect, it } from "vitest";
import { registerAccessExplainRoutes } from "../src/admin/access_explain_routes.js";
import type { AdminUsersRouteProvider } from "../src/admin/admin_users_routes.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { levels, readFolderPolicy } from "../src/board/folder_policy.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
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

it("explains owner and starter limits using the enforced decisions", async () => {
  const { sql } = db;
  const [owner] = await sql`INSERT INTO users(email) VALUES ('limited-owner@example.test') RETURNING id`;
  const [starter] = await sql`INSERT INTO users(email) VALUES ('starter@example.test') RETURNING id`;
  const [view] = await sql`INSERT INTO roles(name) VALUES ('Owner view') RETURNING id`;
  const [use] = await sql`INSERT INTO roles(name) VALUES ('Starter use') RETURNING id`;
  const [manage] = await sql`INSERT INTO roles(name) VALUES ('Profile manage') RETURNING id`;
  const [profile] = await sql`
    INSERT INTO agent_profiles(agent_id,name,owner_user_id)
    VALUES ('limited-agent','Limited agent',${owner!.id}) RETURNING principal_id`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES
    (${view!.id},'user',${owner!.id}),(${use!.id},'user',${starter!.id}),
    (${manage!.id},'agent_profile',${profile!.principal_id})`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,level) VALUES
    (${view!.id},'folder_root','view'),(${use!.id},'folder_root','use'),(${manage!.id},'folder_root','manage')`;
  await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,status,display_name)
    VALUES ('limited-session','limited-agent',${starter!.id},'running','Limited session')`;
  const profileQuery = {agentProfileId: "limited-agent"};
  const sessionQuery = {sessionId: "limited-session"};
  const agent = await app.inject({url: explain, query: {...profileQuery, folderId: folders[2]}});
  expect(agent.json()).toMatchObject({level: "view", decidingTerm: "owner", terms: [
    {kind: "owner", level: "view"}, {kind: "profile", level: "manage", decidingEntry: {role_id: manage!.id}},
  ], entryRoles: expect.arrayContaining([{id: manage!.id, name: "Profile manage"}])});
  const byFolder = await app.inject({url: reach, query: {folderId: folders[2]}});
  expect(byFolder.json().agentProfiles).toContainEqual({id: "limited-agent", name: "Limited agent", level: "view"});
  const subjects = await app.inject({url: "/api/admin/access/subjects"});
  expect(subjects.json()).toMatchObject({
    agentProfiles: [{id: "limited-agent", name: "Limited agent"}],
    sessions: [{id: "limited-session", name: "Limited session"}],
  });
  const denied = await app.inject({url: explain, headers: {"x-member": "1"}, query: {...sessionQuery, folderId: folders[2]}});
  expect(denied.statusCode).toBe(403);
  const [delegate] = await sql`
    INSERT INTO agent_profiles(agent_id,name,owner_user_id)
    VALUES ('delegate-agent','Delegate agent',${admin}) RETURNING principal_id`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
    VALUES (${manage!.id},'agent_profile',${delegate!.principal_id})`;
  await sql`INSERT INTO sessions(session_id,agent_id,caller_session_id,status)
    VALUES ('delegate-session','delegate-agent','limited-session','running')`;
  const delegated = await app.inject({url: explain, query: {sessionId: "delegate-session", folderId: folders[2]}});
  expect(delegated.statusCode).toBe(200);
  expect(delegated.json()).toMatchObject({
    level: "view", decidingTerm: "owner", decidingSessionId: "limited-session",
    terms: [
      {kind: "owner", level: "manage", sessionId: "delegate-session"},
      {kind: "profile", level: "manage", sessionId: "delegate-session"},
      {kind: "owner", level: "view", sessionId: "limited-session"},
      {kind: "profile", level: "manage", sessionId: "limited-session"},
      {kind: "starter", level: "use", sessionId: "limited-session"},
    ],
  });
  await sql`UPDATE role_entries SET level='manage' WHERE role_id=${view!.id}`;
  const enforcement = await resolveAgentEffectivePermission(sql, "limited-session");
  for (const folderId of folders) {
    const session = await app.inject({url: explain, query: {...sessionQuery, folderId}});
    expect(session.json()).toMatchObject({level: "use", decidingTerm: "starter",
      invokerChain: [{sessionId: "limited-session", userId: starter!.id}]});
    expect(session.json().level).toBe([...levels].reverse().find(level =>
      level !== "none" && enforcement.access.policy?.allows(folderId, level)));
  }
  await sql`UPDATE users SET disabled=true WHERE id=${owner!.id}`;
  const disabled = await app.inject({url: explain, query: {...sessionQuery, folderId: folders[2]}});
  expect(disabled.json()).toMatchObject({level: "none", decidingTerm: "owner", unavailable: "disabled"});
  const reads = await sql`SELECT reason, item_id FROM audit_entries
    WHERE entry_type='read' AND action='access.explain' AND user_id=${admin} AND reason IS NOT NULL`;
  expect(reads).toEqual(expect.arrayContaining([
    {reason: "Explained agent profile limited-agent", item_id: folders[2]},
    {reason: "Explained session limited-session", item_id: folders[2]},
  ]));
});

it("evaluates access to a profile item through the profile-use policy", async () => {
  const { sql } = db;
  const [role] = await sql`INSERT INTO roles(name) VALUES ('Profile use') RETURNING id`;
  await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id)
    VALUES ('profile-item','Profile item',${admin})`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
    VALUES (${role!.id},'user',${member})`;
  const query = {userId: member, profileItemId: "profile-item"};
  const denied = await app.inject({url: explain, query});
  expect(denied.json()).toEqual({profileItemId: "profile-item", allowed: false});
  await sql`INSERT INTO role_entries(role_id,resource_kind,agent_profile_id,level)
    VALUES (${role!.id},'agent_profile','profile-item','use')`;
  const granted = await app.inject({url: explain, query});
  expect(granted.json()).toEqual({profileItemId: "profile-item", allowed: true});
  const unknown = await app.inject({url: explain, query: {sessionId: "unknown", profileItemId: "profile-item"}});
  expect(unknown.statusCode).toBe(404);
});
