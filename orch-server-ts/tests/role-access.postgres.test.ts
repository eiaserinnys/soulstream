import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import Fastify, { type FastifyRequest } from "fastify";
import { expect, it } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { configWith } from "./orch_test_config.js";
import {
  createIdentityAwareAdminUsersRepository,
  createLiveAdminUsersRouteProvider,
} from "../src/runtime/live_admin_users_route_provider.js";
import { registerAdminUsersRoutes } from "../src/admin/admin_users_routes.js";
import { createLiveDashboardAccessProvider } from "../src/runtime/live_dashboard_access_provider.js";
import { registerFolderRoutes } from "../src/folders/folder_routes.js";
import { createSessionResourceAccessProvider } from "../src/session/session_resource_access.js";
import { folderPolicy } from "../src/board/board_access.js";
import { MarkdownDocumentService } from "../src/board/markdown_document_service.js";
import { resolverFor } from "./sql_test_helpers.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

it("changes direct and group permissions on the next request, including hidden subtrees and session ownership", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  const app = Fastify();
  try {
    const [admin, member] =
      await sql`INSERT INTO users(email,is_admin) VALUES('admin@example.test',true),('member@example.test',false) RETURNING id,email`;
    await sql`INSERT INTO folders(id,name,parent_folder_id,created_by_user_id) VALUES
      ('a','A',null,${admin!.id}),('b','B','a',${admin!.id}),('c','C','b',${admin!.id})`;
    await sql`INSERT INTO sessions(session_id,folder_id,created_by_user_id) VALUES ('s1','a',${member!.id}),('s2','b',${admin!.id}),('s3','c',${admin!.id}),('s4',null,${admin!.id})`;
    const sqlResolver = resolverFor(sql as unknown as LivePostgresSql);
    const repository = createIdentityAwareAdminUsersRepository({ sqlResolver });
    let current = admin!.email;
    const folders = async () =>
      await sql<
        { id: string; name: string; parentFolderId: string | null }[]
      >`SELECT id,name,parent_folder_id as "parentFolderId" FROM folders ORDER BY id`;
    let viewer = member!.email;
    const accessProvider = createLiveDashboardAccessProvider({
      repository,
      nodeCredentials: null,
      configProvider: configWith({
        environment: "production",
        dashboard_admin_password: "password",
      }),
      jwt: {
        issueToken: async () => "",
        verifyToken: async () => ({ email: viewer }),
      },
    });
    registerAdminUsersRoutes(app, {
      provider: createLiveAdminUsersRouteProvider({
        repository,
        currentEmail: () => current,
        isAdminEmail: accessProvider.isAdminEmail,
        listFolders: folders,
        broadcastAccessChange: () => {},
      }),
    });
    registerFolderRoutes(app, {
      accessProvider,
      provider: {
        listFolders: folders,
        listSessionAssignments: async () => ({}),
      },
      nodeCredentials: null,
      cardServiceProvider: async () =>
        ({
          getFolder: async (id: string) => ({ folder: { id }, cards: [] }),
        }) as never,
    });
    const headers = { cookie: "soul_dashboard_auth=fixture" };
    const read = () =>
      accessProvider.resolveAccess({ headers } as FastifyRequest);
    const list = async () =>
      (await app.inject({ url: "/api/folders", headers }))
        .json()
        .folders.map((f: { id: string }) => f.id);
    const put = async (path: string, payload: Record<string, unknown>) => {
      const r = await app.inject({
        method: path === "role-assignments" ? "PUT" : "POST",
        url: "/api/admin/" + path,
        payload,
      });
      expect(r.statusCode, r.body).toBe(200);
      return r.json().id;
    };
    expect(await list()).toEqual([]);
    const cards = new CardControlPlaneService(
      createFolderContentSqlAdapter(sql as unknown as LivePostgresSql),
      { appendEventTx: async () => 0 },
    );
    const create = () =>
      cards.createCard({
        folderId: "a",
        actorKind: "user",
        actorUserId: member!.email,
        actorSessionId: null,
        title: "Assigned",
        request: "Test",
        assignee: { kind: "human", userId: member!.id },
      });
    await expect(create()).rejects.toThrow(/at least use/);
    const name = "Team";
    const roleId = await put("roles", {
      name,
      entries: [
        { folderId: null, level: "manage" },
        { folderId: "b", level: "none" },
      ],
    });
    // Capture every backend row, including hidden fields, across ordinary and full editor saves.
    const hidden = () => sql`SELECT * FROM role_entries WHERE role_id=${roleId} AND resource_kind LIKE 'backend%' ORDER BY id`;
    expect(await hidden()).toMatchObject([{resource_kind:"backend", backend_id:"claude", level:"use", effect:"allow"}]);
    await sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,account_key,effect,level) VALUES
      (${roleId},'backend_root',null,null,'allow','manage'),
      (${roleId},'backend_root',null,null,'allow','use'),
      (${roleId},'backend','codex',null,'deny','use'),
      (${roleId},'backend_account','antigravity','node:local','allow','manage'),
      (${roleId},'backend_account','codex','node:local','deny','use')`;
    const saved = await hidden();
    const editor = async () => (await app.inject({method:"GET",url:"/api/admin/roles"})).json().roles
      .find((r: {id:string})=>r.id===roleId).entries;
    const entries = await editor();
    expect(entries).toMatchObject([{folderId:null,level:"manage"},{folderId:"b",level:"none"}]);
    const invalid = await app.inject({method:"POST",url:"/api/admin/roles",payload:{id:roleId,name,
      entries:[{kind:"backend",backendId:"codex",level:"use",folderId:null}]}});
    expect(invalid.statusCode).toBe(400);
    expect(await hidden()).toEqual(saved);
    const groupId = await put("groups", { name, memberIds: [member!.id] });
    await put("role-assignments", {
      principalKind: "group",
      principalId: groupId,
      roleIds: [roleId],
    });
    expect(await list()).toEqual(["a"]);
    expect(
      (await app.inject({ url: "/api/folders/b", headers })).statusCode,
    ).toBe(403);
    await create();
    expect(
      await sql`SELECT created_by_user_id,assignee_user_id FROM cards WHERE title='Assigned'`,
    ).toEqual([
      { created_by_user_id: member!.id, assignee_user_id: member!.id },
    ]);
    const filters = sql.json({
      visible_folder_ids: folderPolicy(await read())!.visible,
    });
    expect(await sql`SELECT session_count(${filters})::int n`).toEqual([
      { n: 2 },
    ]);
    expect(
      await sql`SELECT session_id FROM session_get_all(${filters}) ORDER BY session_id`,
    ).toEqual([{ session_id: "s1" }, { session_id: "s4" }]);
    expect(
      await sql`SELECT session_id FROM session_id_search('s',null,50,ARRAY['a','']) WHERE session_id IN ('s2','s3')`,
    ).toHaveLength(0);
    const resource = createSessionResourceAccessProvider({
      accessProvider,
      repository: {
        listFoldersForAccess: folders,
        getSessionAccessRecord: async (sessionId) => ({
          sessionId,
          folderId: "a",
          creator: sessionId === "own" ? member!.id : admin!.id,
        }),
      },
    });
    const control = (sessionId: string, route: string) =>
      resource.requireSessionAccess({
        sessionId,
        request: {
          headers,
          method: "POST",
          routeOptions: { url: "/api/sessions/:session_id/" + route },
        } as FastifyRequest,
      });
    for (const level of ["view", "use", "edit", "manage"]) {
      await put("roles", {
        id: roleId,
        name,
        entries: [{ folderId: "a", level }],
      });
      if (level === "view") {
        expect(await sql`SELECT action, result, item_id, user_id FROM audit_entries WHERE action = 'role.edit'`)
          .toEqual([expect.objectContaining({ action: "role.edit", result: "allowed", item_id: roleId, user_id: expect.any(String) })]);
      }
      if (level === "view")
        await expect(control("own", "message")).rejects.toMatchObject({
          statusCode: 403,
        });
      else await expect(control("own", "message")).resolves.toBeUndefined();
      if (["edit", "manage"].includes(level))
        await expect(control("other", "interrupt")).resolves.toBeUndefined();
      else
        await expect(control("other", "interrupt")).rejects.toMatchObject({
          statusCode: 403,
        });
      await expect(control("other", "message")).rejects.toMatchObject({
        statusCode: 403,
      });
    }
    await put("role-assignments", {
      principalKind: "group",
      principalId: groupId,
      roleIds: [],
    });
    expect(await list()).toEqual([]);
    await put("role-assignments", {
      principalKind: "user",
      principalId: member!.id,
      roleIds: [roleId],
    });
    expect(await list()).toEqual(["a", "b", "c"]);
    const users = (await app.inject({ url: "/api/admin/users" })).json();
    expect(
      users.users.find((u: { id: string }) => u.id === member!.id).roleIds,
    ).toEqual([roleId]);
    const docs = new MarkdownDocumentService(sqlResolver, async () => {});
    await docs.create({
      documentId: "d",
      folderId: "a",
      title: "Doc",
      body: "",
      createdByUserId: member!.id,
    });
    expect(
      await sql`SELECT d.created_by_user_id AS doc,b.created_by_user_id AS item FROM markdown_documents d JOIN board_items b ON b.item_id=d.id WHERE d.id='d'`,
    ).toEqual([{ doc: member!.id, item: member!.id }]);
    const beforeFolders = await list();
    const beforeEdit = await editor();
    await put("roles",{id:roleId,name,entries:beforeEdit,replaceAgentEntries:true});
    expect(await editor()).toEqual(beforeEdit);
    expect(await list()).toEqual(beforeFolders);
    expect(await hidden()).toEqual(saved);
    await sql`INSERT INTO role_entries(role_id,resource_kind,level,settings_id) VALUES
      (${roleId},'settings_tab','view','audit_log'),(${roleId},'agent_profile_root','view',null)`;
    const [team] = await sql`INSERT INTO agent_teams(name,created_by_user_id) VALUES('Test',${admin!.id}) RETURNING id`;
    const teamEntries = [{agentTeamId: team!.id, level:"use",effect:"allow"}];
    const catalogRole = async () => (await app.inject({url:"/api/admin/roles"})).json().roles.find((r:{id:string})=>r.id===roleId);
    const teamOnly = {id:roleId,name,entries:[],replaceTeamEntries:true,teamEntries};
    const missingId = await app.inject({method:"POST",url:"/api/admin/roles",payload:{...teamOnly,id:undefined,name:"Missing team role"}});
    expect(missingId.statusCode).toBe(400);
    expect(await sql`SELECT FROM roles WHERE name='Missing team role'`).toHaveLength(0);
    const others = () => sql`SELECT * FROM role_entries WHERE role_id=${roleId} AND resource_kind <> 'agent_team' ORDER BY id`;
    const previous = await others();
    await put("roles",{...teamOnly,name:"Ignored",replaceBackendEntries:true,replaceAgentEntries:true,replaceSettingsEntries:true});
    expect((await catalogRole()).name).toBe(name);
    expect(await others()).toEqual(previous);
    expect((await catalogRole()).teamEntries).toEqual(teamEntries);
    const rules = (await catalogRole()).backendEntries.map(({identityState,...rule}:Record<string,unknown>)=>rule);
    await put("roles",{id:roleId,name,entries:[...beforeEdit,...rules],replaceAgentEntries:true,replaceBackendEntries:true,
      replaceSettingsEntries:true,agentPrincipalIds:[],confirmContradictions:true});
    expect((await catalogRole()).teamEntries).toEqual(teamEntries);
    await sql`DELETE FROM agent_teams WHERE id=${team!.id}`;
    expect((await catalogRole()).teamEntries).toEqual([]);
    expect((await app.inject({method:"POST",url:"/api/admin/roles",payload:teamOnly})).statusCode).toBe(409);
    const denyId = await put("roles", { name: "Hide B", entries: [] });
    await put("role-assignments", {
      principalKind: "user", principalId: member!.id, roleIds: [roleId, denyId],
    });
    expect(await list()).toEqual(["a", "b", "c"]);
    await sql`INSERT INTO role_entries(role_id,resource_kind,level)
      VALUES(${roleId},'agent_profile_root','use')`;
    await put("roles", {
      id: roleId, name, entries: [{ folderId: "a", level: "manage" }, { folderId: "c", level: "edit" }],
    });
    expect(await sql`SELECT level FROM role_entries WHERE role_id=${roleId} AND resource_kind='agent_profile_root'`)
      .toEqual([{ level: "use" }]);
    const change = { id: denyId, name: "Hide B", entries: [{ folderId: "b", effect: "deny" }] };
    const preview = await app.inject({ method: "POST", url: "/api/admin/roles", payload: change });
    expect(preview.statusCode, preview.body).toBe(409);
    expect(preview.json().contradictions).toMatchObject([{
      kind: "deny", roleName: name, winnerRoleName: "Hide B", person: { email: member!.email },
    }]);
    expect(await sql`SELECT resource_kind,backend_id,effect,level FROM role_entries WHERE role_id=${denyId}`)
      .toEqual([{ resource_kind: 'backend', backend_id: 'claude', effect: 'allow', level: 'use' }]);
    expect(await sql`SELECT id FROM audit_entries WHERE action='permissions.contradictions.confirm'`).toEqual([]);
    expect(await list()).toEqual(["a", "b", "c"]);
    await put("roles", { ...change, confirmContradictions: true });
    const [audit] = await sql`SELECT reason FROM audit_entries WHERE action='permissions.contradictions.confirm'`;
    expect(JSON.parse(audit!.reason)).toMatchObject(preview.json().contradictions);
    const conflicts = (await app.inject({ url: "/api/admin/contradictions" })).json().contradictions;
    expect(conflicts[0].auditLinks).toHaveLength(1);
    expect((await app.inject({ url: conflicts[0].auditLinks[0] })).json().reason)
      .toMatchObject(preview.json().contradictions);
    const catalog = (await app.inject({ url: "/api/admin/roles" })).json();
    expect(catalog.roles.find((r: { id: string }) => r.id === roleId).entries)
      .toEqual([{ kind: "agent_profile_root", effect: "allow", level: "use" }, { folderId: "a", effect: "allow", level: "manage" }, { folderId: "c", effect: "allow", level: "edit" }]);
    expect(catalog.roles.find((r: { id: string }) => r.id === denyId).entries)
      .toEqual([{ folderId: "b", effect: "deny" }]);
    expect(await list()).toEqual(["a"]);
    const deniedFilters = sql.json({ visible_folder_ids: folderPolicy(await read())!.visible });
    expect(await sql`SELECT session_count(${deniedFilters})::int n`).toEqual([{ n: 1 }]);
    expect((await app.inject({ url: "/api/folders/c", headers })).statusCode).toBe(403);
    await put("role-assignments", {
      principalKind: "user", principalId: admin!.id, roleIds: [denyId],
    });
    viewer = admin!.email;
    expect(await list()).toEqual(["a", "b", "c"]);
    expect((await app.inject({ url: "/api/folders/c", headers })).statusCode).toBe(200);

    current = member!.email;
    for (const path of ["roles", "groups", "role-assignments", "contradictions", conflicts[0].auditLinks[0].replace("/api/admin/", "")])
      expect((await app.inject({ url: "/api/admin/" + path })).statusCode).toBe(
        403,
      );
  } finally {
    await app.close();
    await cleanup();
  }
}, 60000);

it("lists conflicts from manual and directory group membership for Admins only", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  const app = Fastify();
  try {
    const [admin, member, directoryMember] = await sql`
      INSERT INTO users(email,is_admin) VALUES
        ('admin@example.test',true),('member@example.test',false),('directory@example.test',false)
      RETURNING id,email`;
    const sqlResolver = resolverFor(sql as unknown as LivePostgresSql);
    const repository = createIdentityAwareAdminUsersRepository({ sqlResolver });
    let current = admin!.email;
    registerAdminUsersRoutes(app, { provider: createLiveAdminUsersRouteProvider({
      repository,
      currentEmail: () => current,
      isAdminEmail: email => email === admin!.email,
      listFolders: async () => [],
      broadcastAccessChange: () => {},
    }) });

    const [role] = await sql`INSERT INTO roles(name) VALUES ('Developers') RETURNING id`;
    const [group] = await sql`INSERT INTO groups(name) VALUES ('Engineering') RETURNING id`;
    await sql`INSERT INTO role_assignments (principal_kind, principal_id, role_id)
      VALUES ('user', ${member!.id}, ${role!.id}),
        ('user', ${directoryMember!.id}, ${role!.id}),
        ('group', ${group!.id}, ${role!.id})`;
    const payload = { id: group!.id, name: "Engineering", memberIds: [member!.id] };
    const save = (confirmContradictions: boolean) => app.inject({
      method: "POST", url: "/api/admin/groups", payload: { ...payload, confirmContradictions },
    });
    const preview = await save(false);
    expect(preview.statusCode, preview.body).toBe(409);
    expect((await save(true)).statusCode).toBe(200);
    await sql`INSERT INTO group_members(user_id, group_id, source)
      VALUES (${directoryMember!.id}, ${group!.id}, 'directory')`;

    const list = () => app.inject({ url: "/api/admin/contradictions" });
    const response = await list();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().contradictions).toMatchObject([
      { kind: "duplicate-assignment", person: { email: directoryMember!.email }, auditLinks: [] },
      { kind: "duplicate-assignment", person: { email: member!.email }, auditLinks: [expect.any(String)] },
    ]);

    const edit = (roleIds: string[], confirmContradictions = false) => app.inject({
      method: "PATCH", url: "/api/admin/users/" + encodeURIComponent(member!.email),
      payload: { displayName: roleIds.length ? "Updated" : "Before", roleIds, confirmContradictions },
    });
    expect((await edit([])).statusCode).toBe(200);
    const warning = await edit([role!.id]);
    expect(warning.statusCode, warning.body).toBe(409);
    expect(warning.json().contradictions).toMatchObject([{ kind: "duplicate-assignment", roleId: role!.id }]);
    expect((await repository.listUsers()).find(user => user.id === member!.id)?.displayName).toBe("Before");
    expect((await list()).json().contradictions).toHaveLength(1);
    expect((await edit([role!.id], true)).statusCode).toBe(200);
    expect((await repository.listUsers()).find(user => user.id === member!.id)?.displayName).toBe("Updated");
    expect((await list()).json().contradictions).toHaveLength(2);

    current = member!.email;
    expect((await list()).statusCode).toBe(403);
  } finally {
    await app.close();
    await cleanup();
  }
}, 60000);

it("applies agent roles on the next request and refuses grants above the owner's level", async () => {
  const { agentRolesTestApp } = await import("./helpers/agent_roles_test_app.js");
  const { resolveAgentEffectivePermission } = await import("../src/session/agent_effective_permission.js");
  const { app, sql, adminId, ownerId, principalId, close } = await agentRolesTestApp();
  try {
    await sql`INSERT INTO folders(id,name) VALUES ('b','Folder B')`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id) VALUES ('agent-run','test-agent',${adminId})`;
    const create = async (name: string, entries: object[]) => {
      const response = await app.inject({ method: "POST", url: "/api/admin/roles", payload: { name, entries } });
      expect(response.statusCode, response.body).toBe(200);
      return response.json().id as string;
    };
    const ownerView = await create("Owner views B", [{ folderId: "b", level: "view" }]);
    const view = await create("View B", [{ folderId: "b", level: "view" }]);
    const edit = await create("Edit B", [{ folderId: "b", level: "edit" }]);
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES(${ownerView},'user',${ownerId})`;
    const assign = (...roleIds: string[]) => app.inject({ method: "PUT", url: "/api/admin/role-assignments",
      payload: { principalKind: "agent_profile", principalId, roleIds } });
    const resolve = async () => (await resolveAgentEffectivePermission(sql, "agent-run")).explain("b").level;
    expect(await resolve()).toBe("none");
    const allowed = await assign(view);
    expect(allowed.statusCode, allowed.body).toBe(200);
    expect(await resolve()).toBe("view");
    const refused = await assign(edit);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().detail).toContain("above the agent owner's view level");
    expect(await resolve()).toBe("view");
    const raised = await app.inject({ method: "POST", url: "/api/admin/roles",
      payload: { id: view, name: "View B", entries: [{ folderId: "b", level: "edit" }] } });
    expect(raised.statusCode, raised.body).toBe(409);
    expect(await resolve()).toBe("view");
    await sql`UPDATE users SET is_admin=true WHERE id=${ownerId}`;
    expect((await assign(edit)).statusCode).toBe(200);
    expect(await resolve()).toBe("edit");
    const [category] = await sql`INSERT INTO categories(kind,name) VALUES('agent_profile','Private') RETURNING id`;
    const entry = { kind: "agent_category", categoryId: category!.id, effect: "deny" };
    const denied = await create("Deny profile category", [entry]);
    const roles = (await app.inject({ url: "/api/admin/roles" })).json().roles;
    expect(roles).toContainEqual(expect.objectContaining({ id: denied, entries: [entry] }));
    await sql`UPDATE agent_profiles SET category_id=${category!.id} WHERE agent_id='test-agent'`;
    const profileRole = await create("Use test agent", [{ kind: "agent_profile", agentProfileId: "test-agent", level: "use" }]);
    const conflicting = await app.inject({ method: "PUT", url: "/api/admin/role-assignments",
      payload: { principalKind: "agent_profile", principalId, roleIds: [edit, denied, profileRole] } });
    expect(conflicting.statusCode, conflicting.body).toBe(409);
    expect(conflicting.json().contradictions).toMatchObject([{ kind: "deny",
      person: { id: principalId }, folderName: "Test agent", winnerFolderName: "Private" }]);
    expect((await assign(edit, denied)).statusCode).toBe(200);
    await sql`UPDATE users SET is_admin=false WHERE id=${ownerId}`;
    const reduced = await assign(edit);
    expect(reduced.statusCode, reduced.body).toBe(200);
    expect(await resolve()).toBe("view");

    const replacement = await create("Another edit role", [{ folderId: "b", level: "edit" }]);
    expect((await assign(replacement)).statusCode).toBe(409);
    expect(await sql`SELECT role_id FROM role_assignments
      WHERE principal_kind='agent_profile' AND principal_id=${principalId}`).toEqual([{ role_id: edit }]);
  } finally {
    await close();
  }
});

it("allows harmless edits to inherited agent roles while capping new grants and members", async () => {
  const { agentRolesTestApp } = await import("./helpers/agent_roles_test_app.js");
  const { app, sql, ownerId, principalId, close } = await agentRolesTestApp();
  try {
    await sql`INSERT INTO folders(id,name,parent_folder_id) VALUES
      ('a','Team',null),('b','Private','a')`;
    const save = (payload: object) => app.inject({ method: "POST", url: "/api/admin/roles", payload });
    const edit = { folderId: "a", level: "edit" };
    const view = { folderId: "a", level: "view" };
    const team = await save({ name: "Team", entries: [edit, { folderId: "b", level: "none" }] });
    const deny = await save({ name: "Private folder", entries: [{ folderId: "a", effect: "deny" }] });
    expect(team.statusCode, team.body).toBe(200);
    expect(deny.statusCode, deny.body).toBe(200);
    const id = team.json().id;
    // Profiles inherit their creator's roles, including independently assigned denies.
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES
      (${id},'user',${ownerId}),(${id},'agent_profile',${principalId}),
      (${deny.json().id},'user',${ownerId}),(${deny.json().id},'agent_profile',${principalId})`;
    const rename = await save({ id, name: "Team renamed", entries: [edit, { folderId: "b", level: "none" }],
      agentPrincipalIds: [principalId] });
    expect(rename.statusCode, rename.body).toBe(200);
    const use = { folderId: "a", level: "use" };
    const overlapReduced = await save({ id, name: "Team renamed", entries: [use, { folderId: "b", level: "none" }],
      confirmContradictions: true });
    expect(overlapReduced.statusCode, overlapReduced.body).toBe(200);

    await sql`DELETE FROM role_assignments WHERE role_id=${deny.json().id}
      AND principal_kind='agent_profile' AND principal_id=${principalId}`;
    await sql`UPDATE users SET disabled=true WHERE id=${ownerId}`;
    const disabledRename = await save({ id, name: "Team archived", entries: [use, { folderId: "b", level: "none" }] });
    expect(disabledRename.statusCode, disabledRename.body).toBe(200);
    const reduced = await save({ id, name: "Team archived", entries: [view, { folderId: "b", level: "none" }] });
    expect(reduced.statusCode, reduced.body).toBe(200);

    // Removing the child override raises B through inheritance even though A's entry is unchanged.
    const inheritedIncrease = await save({ id, name: "Invalid", entries: [view] });
    expect(inheritedIncrease.statusCode, inheritedIncrease.body).toBe(409);
    expect(inheritedIncrease.json().detail).toContain("Test agent (test-agent)");
    expect(inheritedIncrease.json().detail).toContain("view on b");
    expect(await sql`SELECT name FROM roles WHERE id=${id}`).toEqual([{ name: "Team archived" }]);

    const [newAgent] = await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id)
      VALUES ('new-agent','New agent',${ownerId}) RETURNING principal_id`;
    const newMember = await save({ id, name: "Team archived", entries: [view, { folderId: "b", level: "none" }],
      agentPrincipalIds: [principalId, newAgent!.principal_id] });
    expect(newMember.statusCode, newMember.body).toBe(409);
    expect(newMember.json().detail).toContain("New agent (new-agent)");
    expect(await sql`SELECT principal_id FROM role_assignments WHERE role_id=${id} AND principal_kind='agent_profile'`)
      .toEqual([{ principal_id: principalId }]);
  } finally {
    await close();
  }
});

it("narrows an agent with built-in Admin access only on explicit Admin request", async () => {
  const { agentRolesTestApp } = await import("./helpers/agent_roles_test_app.js");
  const { resolveAgentEffectivePermission } = await import("../src/session/agent_effective_permission.js");
  const { app, sql, adminId, principalId, close, denyAdmin } = await agentRolesTestApp();
  try {
    await sql`UPDATE agent_profiles SET owner_user_id=${adminId} WHERE principal_id=${principalId}`;
    await sql`INSERT INTO role_assignments (role_id,principal_kind,principal_id)
      SELECT id,'agent_profile',${principalId} FROM roles WHERE system_key='admin'`;
    await sql`INSERT INTO folders(id,name) VALUES ('a','Allowed'),('b','Private')`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id) VALUES ('agent-run','test-agent',${adminId})`;
    const resolve = () => resolveAgentEffectivePermission(sql, "agent-run");
    const catalog = async () => (await app.inject({ url: "/api/admin/agent-categories" })).json().agents[0];
    expect((await resolve()).access.restricted).toBe(false);
    expect(await catalog()).toMatchObject({ id: principalId, builtInAdmin: true });

    const role = await app.inject({ method: "POST", url: "/api/admin/roles",
      payload: { name: "View allowed", entries: [{ folderId: "a", level: "view" }], agentPrincipalIds: [principalId] } });
    expect(role.statusCode, role.body).toBe(200);
    expect((await resolve()).access.restricted).toBe(false);

    const narrow = () => app.inject({ method: "PUT", url: "/api/admin/role-assignments",
      payload: { principalKind: "agent_profile", principalId, removeBuiltInAdmin: true } });
    const response = await narrow();
    expect(response.statusCode, response.body).toBe(200);
    expect(await catalog()).toMatchObject({ id: principalId, builtInAdmin: false });
    const effective = await resolve();
    expect(effective.access).toMatchObject({ restricted: true, allowedFolderIds: ["a"] });
    expect(effective.explain("a").level).toBe("view");
    expect(effective.explain("b").level).toBe("none");

    await sql`UPDATE users SET is_admin=false WHERE id=${adminId}`;
    expect((await resolve()).access.allowedFolderIds).toEqual([]);
    expect((await narrow()).statusCode).toBe(200);
    expect(await sql`SELECT user_id,item_id FROM audit_entries WHERE action='role.assign'
      AND reason='Removed built-in Admin role'`).toEqual([{ user_id: adminId, item_id: principalId }]);

    denyAdmin();
    expect((await narrow()).statusCode).toBe(403);
  } finally {
    await close();
  }
});

import { registerRoleRoutes } from "../src/admin/role_routes.js";
it("round trips backend actions independently and keeps legacy edits safe", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  const app = Fastify();
  try {
    await sql`INSERT INTO users(email,is_admin) VALUES('editor@test',true)`;
    let admin = true;
    registerRoleRoutes(app, {
      currentEmail: () => "editor@test",
      isAdminEmail: async () => admin,
      roleSql: async () => sql as unknown as LivePostgresSql,
      broadcastAccessChange: () => {},
    });
    const url = "/api/admin/roles";
    const post = (entries: unknown[], extra = {}) =>
      app.inject({ method: "POST", url, payload: { name: "API", entries, ...extra } });
    const created = await post(
      [
        { folderId: null, level: "view" },
        { kind: "agent_profile_root", level: "use" },
      ],
      { replaceBackendEntries: true },
    );
    expect(created.statusCode, created.body).toBe(200);
    const { id, entries } = created.json();
    expect(created.json().backendEntries).toEqual([]);
    const root = { kind: "backend_root", level: "use", effect: "allow" };
    const wide = { ...root, kind: "backend", backendId: "codex" };
    const one = {
      ...wide,
      kind: "backend_account",
      backendId: "claude",
      accountKey: "A",
      accountLabel: "Personal",
    };
    const rules = [
      root,
      { ...root, level: "manage" },
      wide,
      { ...wide, level: "manage", effect: "deny" },
      one,
      { ...one, level: "manage", effect: "deny" },
      { ...one, backendId: "codex", accountKey: "node:Local", effect: "deny" },
      { ...one, backendId: "antigravity", accountKey: "node:Local" },
    ];
    expect((await post(rules, { id })).json().entries).toEqual(entries);
    expect((await post(entries, { id })).statusCode).toBe(200);
    const role = (await app.inject(url)).json().roles.find((r: { id: string }) => r.id === id);
    expect(role.backendEntries).toHaveLength(rules.length);
    expect(role.backendEntries).toEqual(
      expect.arrayContaining(
        rules.map((r) =>
          "accountKey" in r && "backendId" in r && r.backendId === "claude" ? { ...r, accountKey: "a" } : r,
        ),
      ),
    );
    const claude = { ...wide, backendId: "claude" };
    const backendOnly = await post([claude], { id, replaceBackendEntries: true });
    expect(backendOnly.json()).toMatchObject({ entries, backendEntries: [claude] });
    const clearBackend = await post([], { id, replaceBackendEntries: true });
    expect(clearBackend.json()).toMatchObject({ entries, backendEntries: [] });
    const full = await post([claude], { id, replaceBackendEntries: true, replaceAgentEntries: true });
    expect(full.statusCode, full.body).toBe(200);
    const saved = (await app.inject(url)).json().roles.find((r: { id: string }) => r.id === id);
    expect(saved).toMatchObject({ entries: [], backendEntries: [claude] });
    const [system] = await sql`SELECT id FROM roles WHERE system_key='admin'`;
    expect((await post([root], { id: system!.id })).statusCode).toBe(400);
    for (const invalid of [
      [{ ...root, effect: "deny" }],
      [{ ...root, backendId: "claude" }],
      [{ ...wide, backendId: "other" }],
      [{ ...wide, backendId: undefined }],
      [{ ...one, accountKey: " " }],
      [{ ...one, accountKey: undefined }],
      [{ ...one, backendId: "codex" }],
      [{ ...one, backendId: "antigravity", accountKey: "node:" }],
      [one, { ...one, accountKey: "a", effect: "deny" }],
      [
        { ...one, backendId: "antigravity", accountKey: "node:Local" },
        { ...one, backendId: "antigravity", accountKey: "node:local", effect: "deny" },
      ],
      [wide, wide],
    ])
      expect((await post(invalid, { id })).statusCode).toBe(400);
    const refused = await post([{ ...one, backendId: "codex", accountKey: "node:n" }], { id });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe("codex_identity_unavailable");
    expect((await post(entries, { id, replaceBackendEntries: true })).json().backendEntries).toEqual([]);
    await expect(
      sql`INSERT INTO role_entries(role_id,resource_kind,level,effect) VALUES(${id},'backend_root','manage','deny')`,
    ).rejects.toMatchObject({ code: "23514" });
    const [member] = await sql`INSERT INTO users(email) VALUES('roles@test') RETURNING id`;
    const [group] = await sql`INSERT INTO groups(name) VALUES('Office') RETURNING id`;
    await sql`INSERT INTO group_members(group_id,user_id) VALUES(${group!.id},${member!.id})`;
    const blocked = await post([{ ...wide, backendId: "claude", effect: "deny" }], { name: "Blocked" });
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES
      (${blocked.json().id},'group',${group!.id}),(${id},'user',${member!.id})`;
    const warning = await post([one], { id });
    expect(warning.statusCode, warning.body).toBe(409);
    expect(warning.json().contradictions).toMatchObject([
      {
        person: { email: "roles@test" },
        roleName: "API",
        winnerRoleName: "Blocked",
        winnerGroupNames: ["Office"],
        folderName: "Personal",
        action: "use",
      },
    ]);
    expect((await post([one], { id, confirmContradictions: true })).statusCode).toBe(200);
    admin = false;
    expect((await post([root], { id })).statusCode).toBe(403);
  } finally {
    await app.close();
    await cleanup();
  }
});

it("round trips only per-page Settings view grants and audits removal", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  const app = Fastify();
  try {
    const email = "settings-admin@example.test";
    await sql`INSERT INTO users(email,is_admin) VALUES(${email},true)`;
    registerAdminUsersRoutes(app, {
      provider: createLiveAdminUsersRouteProvider({
        repository: createIdentityAwareAdminUsersRepository({ sqlResolver: resolverFor(sql as unknown as LivePostgresSql) }),
        currentEmail: () => email, isAdminEmail: () => true, listFolders: async () => [],
        broadcastAccessChange: () => {},
      }),
    });
    const pages = ["audit_log", "contradictions", "access_explain", "session_review", "card_dispatch", "summaries", "node_placement", "usage_view_all"];
    const entries = pages.map(settingsId => ({ kind: "settings_tab", settingsId, level: "view", effect: "allow" }));
    const save = (payload: Record<string, unknown>) => app.inject({
      method: "POST", url: "/api/admin/roles", payload: { name: "Readers", ...payload },
    });
    for (const override of [
      { level: "manage" }, { effect: "deny" }, { kind: "settings_group" }, { kind: "settings_root" },
      { settingsId: "users" }, { settingsId: "future_page" },
    ]) {
      expect((await save({ entries: [{ ...entries[0], ...override }] })).statusCode).toBe(400);
    }
    const folder = { folderId: null, effect: "allow", level: "view" };
    const agent = { kind: "agent_profile_root", effect: "allow", level: "view" };
    const backend = { kind: "backend", backendId: "claude", effect: "allow", level: "use" };
    const created = await save({ entries: [folder, agent, backend, ...entries], replaceSettingsEntries: true });
    expect(created.statusCode, created.body).toBe(200);
    const { id } = created.json();
    const read = async () => {
      const catalog = (await app.inject({ url: "/api/admin/users" })).json();
      expect(catalog.settingsPages).toEqual(pages);
      return catalog.roles.find((role: { id: string }) => role.id === id).settingsEntries;
    };
    expect(await read()).toEqual(expect.arrayContaining(entries));
    expect((await save({ id, entries: [entries[0]] })).statusCode).toBe(200);
    expect(await read()).toHaveLength(pages.length);
    const cleared = await save({ id, entries: [], replaceSettingsEntries: true });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(cleared.json()).toMatchObject({
      entries: expect.arrayContaining([folder, agent]), backendEntries: [backend], settingsEntries: [],
    });
    expect(await read()).toEqual([]);
    expect(await sql`SELECT action FROM audit_entries WHERE item_id=${id} AND result='allowed' ORDER BY id`)
      .toEqual([{ action: "role.create" }, { action: "role.edit" }, { action: "role.edit" }]);
  } finally {
    await app.close();
    await cleanup();
  }
});
