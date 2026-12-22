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
    const denyId = await put("roles", { name: "Hide B", entries: [] });
    await put("role-assignments", {
      principalKind: "user", principalId: member!.id, roleIds: [roleId, denyId],
    });
    expect(await list()).toEqual(["a", "b", "c"]);
    await put("roles", {
      id: denyId, name: "Hide B", entries: [{ folderId: "b", effect: "deny" }],
    });
    const catalog = (await app.inject({ url: "/api/admin/roles" })).json();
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
    for (const path of ["roles", "groups", "role-assignments"])
      expect((await app.inject({ url: "/api/admin/" + path })).statusCode).toBe(
        403,
      );
  } finally {
    await app.close();
    await cleanup();
  }
}, 60000);
