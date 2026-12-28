import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { readFolderPolicy } from "../../src/board/folder_policy.js";
import { ensureHome } from "../../src/folders/homes.js";
import { FolderProjectIdentityService } from "../../src/folders/folder_project_identity_service.js";
import { SqlFolderProjectIdentityRepository } from "../../src/folders/folder_project_identity_repository.js";
import { registerFolderWorkspaceRoutes } from "../../src/folders/folder_workspace_routes.js";
import { CardControlPlaneService } from "../../src/cards/card_control_plane_service.js";
import { createFolderContentSqlAdapter } from "../../src/board/folder_content_sql.js";
import { executePageTool, type pageToolRules } from "../../src/mcp/page_handlers.js";
import { registerPageBrowserRoutes } from "../../src/page/page_browser_routes.js";
import { PageRepository } from "../../src/page/page_repository.js";
import { PageYjsService } from "../../src/page/page_service.js";
import { resolveAgentEffectivePermission } from "../../src/session/agent_effective_permission.js";
import { openLivePageDocument } from "./page_live_document.js";
import { createPagePostgresHarness } from "./page_postgres_harness.js";

it("isolates home instructions and defaults creation to the single run person", async () => {
  const { sql, liveSql, cleanup } = await createPagePostgresHarness({ currentSchema: true });
  const app = Fastify();
  const resolver = { resolveSql: async () => liveSql, close: async () => {} };
  const repository = new PageRepository(resolver);
  const folders = new FolderProjectIdentityService({
    repository: new SqlFolderProjectIdentityRepository(resolver),
    hydratePage: (id) => service.hydrateCommittedPage("page:" + id),
    onCommitted: async () => {},
    onPageUpdated: () => {},
  });
  const service: PageYjsService = new PageYjsService({
    repository,
    mutateFolderIdentity: (input) => folders.mutateFromPage(input),
  });
  try {
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('multi_user','{"enabled":true}','test')`;
    const users =
      await sql`INSERT INTO users(email,is_admin) VALUES ('a@test',false),('b@test',false),('admin@test',true) RETURNING id,email`;
    for (const u of users)
      await ensureHome(liveSql, u.email, {
        hydratePage: (id) => service.hydrateCommittedPage("page:" + id),
        onCommitted: async () => {},
        onPageUpdated: () => {},
      });
    const a = users[0]!.id,
      b = users[1]!.id;
    const [row] = await sql`SELECT id FROM folders WHERE home_user_id=${a}`;
    const home = String(row!.id);
    const child = await folders.create({
      name: "Inside",
      parentFolderId: home,
      actor: { actorKind: "system" },
      idempotencyKey: randomUUID(),
    });
    await sql`INSERT INTO sessions(session_id,created_by_user_id,agent_owner_user_id,metadata)
      SELECT email,id,id,'[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb FROM users WHERE email LIKE '%@test'`;
    const access = async (email: string) => {
      const policy = await readFolderPolicy(sql, email === "a@test" ? a : b);
      return { restricted: email !== "admin@test", policy, allowedFolderIds: policy.visible };
    };
    const person = (req: { headers: Record<string, unknown> }) => String(req.headers.person ?? "a@test");
    registerPageBrowserRoutes(app, {
      starSql: liveSql,
      service,
      reads: repository,
      pageAccess: () => repository.pageAccess(),
      resolveUser: async (req) => ({ email: person(req) }),
      resolveAccess: (req) => access(person(req)),
    });
    registerFolderWorkspaceRoutes(app, {
      projectIdentityService: folders,
      resolveDashboardUserId: () => "a@test",
      provider: { listFolders: async () => sql`SELECT id,parent_folder_id AS "parentFolderId" FROM folders` },
      accessProvider: { resolveAccess: () => access("a@test") },
      cardServiceProvider: async () =>
        new CardControlPlaneService(createFolderContentSqlAdapter(liveSql), { appendEventTx: async () => 0 }),
    } as never);
    const call = async (
      email: string,
      name: keyof typeof pageToolRules,
      args: Record<string, unknown>,
      session?: string,
    ) =>
      executePageTool(
        {
          pages: { service, logger: app.log },
          cards: {
            resolveAccess: async () =>
              session ? (await resolveAgentEffectivePermission(sql, session)).access : access(email),
          },
          resolveSessionOwner: async () => ({ ownerEmail: "b@test" }),
        } as never,
        name,
        { idempotency_key: name + ":" + email + ":" + randomUUID(), ...args },
        (session
          ? { principal: "internal", callerSessionId: session }
          : { principal: "external", oauthPerson: { email } }) as never,
        () => {},
      );
    const url = "/api/pages/" + home;
    const read = async () => (await app.inject(url)).json();
    const edit = async (operation: object) => {
      const current = await read();
      return app.inject({
        method: "POST",
        url: url + "/operations",
        payload: {
          expected_version: current.page.version,
          expected_state_vector: current.state_vector,
          operations: [operation],
          idempotency_key: randomUUID(),
        },
      });
    };
    expect((await app.inject(url)).statusCode).toBe(200);
    expect((await app.inject("/api/pages")).json().items).toEqual([]);
    expect((await app.inject("/api/pages/search?q=Home")).json().items).toEqual([]);
    expect((await call("a@test", "get_page", { page_id: home }, "a@test")).isError).toBeFalsy();
    expect((await call("b@test", "get_page", { page_id: home })).structuredContent?.error).toBe("Page not found");
    expect((await app.inject({ url, headers: { person: "b@test" } })).statusCode).toBe(404);
    expect((await app.inject("/api/pages/" + child.id)).statusCode).toBe(404);
    const doc = await openLivePageDocument(service, home);
    try {
      const res = await edit({
        op: "create_block",
        temp_id: "x",
        parent_id: null,
        after_block_id: null,
        block_type: "paragraph",
        properties: {},
        text: "instructions",
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(JSON.stringify(doc.document.toJSON())).toContain("instructions");
    } finally {
      await doc.close();
    }
    for (const op of [
      { op: "rename_page", title: "Changed" },
      { op: "set_page_archived", archived: true },
    ]) {
      const res = await edit(op);
      expect(res.statusCode, res.body).toBe(403);
      expect(res.body).toContain("BUILT_IN_FOLDER");
      const tool = await call(
        "a@test",
        "batch_page_operations",
        {
          page_id: home,
          expected_version: (await read()).page.version,
          operations: [op],
        },
        "a@test",
      );
      expect(tool.structuredContent?.code).toBe("BUILT_IN_FOLDER");
    }
    expect((await app.inject({ method: "PATCH", url: url + "/folder", payload: {} })).statusCode).toBe(404);
    const star = await app.inject({method:"PATCH",url:url+"/starred",payload:{starred:true,expected_version:1,idempotency_key:"home-star"}});
    expect(star.statusCode,star.body).toBe(200);
    expect(star.json()).toMatchObject({ page: { id: home, metadata: { starred: true } } });
    expect(star.json().blocks).toEqual((await read()).blocks);
    expect(star.json().blocks).toContainEqual(expect.objectContaining({ text: "instructions" }));
    await sql`UPDATE system_settings SET value='{"enabled":false}' WHERE setting_key='multi_user'`;
    expect((await call("admin@test", "create_page", { title: "Off admin" })).isError).toBeFalsy();
    expect(await sql`SELECT folder_id FROM pages WHERE title='Off admin'`).toMatchObject([{ folder_id: null }]);
    const change = await call(
      "a@test",
      "batch_page_operations",
      {
        page_id: home,
        expected_version: (await read()).page.version,
        operations: [{ op: "create_block", temp_id: "y", text: "second" }],
      },
      "a@test",
    );
    expect(change.isError, JSON.stringify(change)).toBeFalsy();
    expect(JSON.stringify(await read())).toContain("second");
    expect((await call("a@test", "create_page", { title: "Off" })).isError).toBe(true);
    await sql`UPDATE system_settings SET value='{"enabled":true}' WHERE setting_key='multi_user'`;
    await sql`INSERT INTO sessions(session_id,pas_kind,created_by_user_id) VALUES ('team','team',${a})`;
    const permissions = await repository.pageAccess();
    expect(await permissions.defaultHome("a@test", "team")).toBeNull();
    expect((await call("a@test", "create_page", { title: "Named", folder_id: child.id })).isError).toBeFalsy();
    expect(await sql`SELECT folder_id FROM pages WHERE title='Named'`).toMatchObject([{ folder_id: child.id }]);
    const [role] = await sql`INSERT INTO roles(name) VALUES ('Manager') RETURNING id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${b})`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder',${home},'manage')`;
    await sql`INSERT INTO sessions(session_id,created_by_user_id,agent_owner_user_id,metadata)
      VALUES ('both',${b},${a},'[{"type":"persistent_session","value":{"enabled":true}}]')`;
    const combined = await resolveAgentEffectivePermission(sql, "both");
    expect(combined.access.policy?.explain(home)).toMatchObject({ level: "manage" });
    expect(await permissions.defaultHome("a@test", "both")).toBeNull();
    expect((await access("b@test")).policy.allows(home, "manage")).toBe(true);
    for (const id of [home, child.id]) {
      expect((await app.inject({ url: "/api/pages/" + id, headers: { person: "b@test" } })).statusCode).toBe(404);
      for (const session of [undefined, "both"])
        expect((await call("b@test", "get_page", { page_id: id }, session)).structuredContent?.error).toBe(
          "Page not found",
        );
    }
    for (const [email, session] of [
      ["a@test", undefined],
      ["a@test", "a@test"],
      ["admin@test", undefined],
    ] as const) {
      const key = email + (session ? "-session" : "-direct");
      const headers = { person: email };
      for (const [name, args] of [
        ["create_page", { title: key + "1" }],
        [
          "batch_page_operations",
          { page: { title: key + "2" }, operations: [{ op: "create_block", temp_id: "p", text: "move" }] },
        ],
        ["upsert_page_markdown", { title: key + "3", markdown: "body" }],
      ] as const) {
        const result = await call(email, name, args, session);
        expect(result.isError, JSON.stringify(result)).toBeFalsy();
      }
      const [src] = await sql`SELECT id FROM pages WHERE title=${key + "2"}`;
      const source = (await app.inject({ url: "/api/pages/" + src!.id, headers })).json();
      const transfer = await app.inject({
        method: "POST",
        url: "/api/pages/block-transfers",
        headers,
        payload: {
          source: {
            page_id: src!.id,
            expected_version: source.page.version,
            expected_state_vector: source.state_vector,
            block_ids: [source.blocks[0].id],
          },
          target: { kind: "new", page_id: randomUUID(), title: key + "4" },
          idempotency_key: randomUUID(),
        },
      });
      expect(transfer.statusCode, transfer.body).toBe(200);
      expect(
        await sql`SELECT p.id FROM pages p JOIN folders f ON f.id=p.folder_id JOIN users u ON u.id=f.home_user_id
        WHERE u.email=${email} AND p.title LIKE ${key + "%"}`,
      ).toHaveLength(4);
    }
    const conflict = { code: "TITLE_TAKEN", message: "This title is already used. Choose another." };
    for (const title of ["a@test-direct1", "admin@test-direct1"]) {
      expect((await call("a@test", "create_page", { title })).structuredContent).toEqual({
        error: conflict.message,
        code: conflict.code,
      });
      const [page] = await sql`SELECT id,version FROM pages WHERE title='a@test-direct3'`;
      expect(
        (
          await call("a@test", "batch_page_operations", {
            page_id: page!.id,
            expected_version: Number(page!.version),
            operations: [{ op: "rename_page", title }],
          })
        ).structuredContent,
      ).toEqual({ error: conflict.message, code: conflict.code });
      for (const method of ["POST", "PUT"] as const) {
        const res = await app.inject({
          method,
          url: "/api/folders" + (method === "POST" ? "" : "/" + child.id),
          payload: {
            name: title,
            idempotencyKey: randomUUID(),
            ...(method === "POST" ? { parentFolderId: home } : { expectedVersion: 1 }),
          },
        });
        expect(res.statusCode, res.body).toBe(409);
        expect(res.json().detail.error).toEqual(conflict);
      }
    }
    const [deny] = await sql`INSERT INTO roles(name) VALUES ('Deny home') RETURNING id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${deny!.id},'user',${a})`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,effect,level) VALUES (${deny!.id},'folder',${home},'deny',NULL)`;
    expect((await app.inject(url)).statusCode).toBe(404);
    expect((await call("a@test", "get_page", { page_id: home }, "a@test")).structuredContent?.error).toBe(
      "Page not found",
    );
  } finally {
    await app.close();
    await service.close();
    await cleanup();
  }
}, 60000);
