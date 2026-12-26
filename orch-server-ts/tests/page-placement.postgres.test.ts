import Fastify from "fastify";
import { expect, it } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { registerPlacement } from "../src/admin/page_placement_routes.js";
import { registerAccessExplainRoutes } from "../src/admin/access_explain_routes.js";
import { createAgentAccessProvider } from "../src/admin/agent_access.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import { createLiveDbSqlResolver, type LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createLiveAttachmentReadOptions } from "../src/runtime/live_attachment_read_provider.js";
import { createLiveAttachmentReadRepository } from "../src/runtime/live_attachment_read_repository.js";
import { PageRepository } from "../src/page/page_repository.js";

it("restricts suggestions and changes page and attachment access only on Admin placement", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  const app = Fastify();
  try {
    const admin = "admin@example.test";
    const people = await sql<
      { id: string; email: string; admin: boolean }[]
    >`INSERT INTO users(email,is_admin) VALUES
   (${admin},true),('reader@example.test',false),('other@example.test',false) RETURNING id,email,is_admin AS admin`;
    const reader = people[1]!.id;
    await sql`INSERT INTO sessions(session_id, metadata) SELECT id,
      '[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb FROM unnest(ARRAY['full','limited']) id`;
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('coordinator','{"session_id":"full"}','test')
      ON CONFLICT (setting_key) DO UPDATE SET value=EXCLUDED.value`;
    await sql`INSERT INTO pages(id,title,archived) VALUES ('a','Secret A',false),('b','Secret B',false),
 ('project','Project',false),('archived','Old',true),('placed','Filed',false)`;
    await sql`INSERT INTO folders(id,name,project_page_id) VALUES ('ordinary','Team','project')`;
    await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES ('home','Home','home',${reader})`;
    await sql`UPDATE pages SET folder_id='ordinary' WHERE id='placed'`;
    const [role] = await sql`INSERT INTO roles(name) VALUES ('Reader') RETURNING id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${reader})`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,settings_id,effect,level) VALUES (${role!.id},'settings_tab','audit_log','allow','view')`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,effect,level) VALUES (${role!.id},'folder','ordinary','allow','view')`;
    const resolveSessionOwner = async (id: string) => ({
      ownerEmail: admin,
      callerInfo: {},
      access: { restricted: id !== "full", allowedFolderIds: [] },
    });
    const live = sql as unknown as LivePostgresSql;
    const provider = createAgentAccessProvider({
      provider: {
        roleSql: async () => live,
        currentEmail: (req) => String(req.headers.person ?? admin),
        isAdminEmail: (e) => e === admin,
      },
      auth: { configuredToken: "token", environment: "test", nodeCredentials: null },
      resolveSessionOwner,
    });
    registerPlacement(app, {
      ...provider,
      unrestricted: async (id) => !(await resolveSessionOwner(id)).access.restricted,
    });
    registerAccessExplainRoutes(app, provider);
    const root = "/api/admin/page-placement";
    const items = [
      { pageId: "a", folderId: "ordinary" },
      { pageId: "b", folderId: "home" },
    ];
    const post = async (action: string, batch = items) =>
      (await app.inject({ url: root + action, method: "POST", payload: { items: batch } })).json();
    const call = async (id: string, path: string, batch = items) =>
      executeMcpTool(
        { app, authBearerToken: "token", resolveSessionOwner } as unknown as McpHostOptions,
        "call_settings_api",
        {
          path: root + path,
          method: path ? "POST" : "GET",
          ...(path ? { body: { items: batch.map((i) => ({ ...i, reason: "match" })) } } : {}),
        },
        { principal: "internal", nodeId: "test", callerSessionId: id },
      );
    for (const path of ["", "/suggestions", "/place", "/undo"]) {
      for (const person of people.slice(1))
        expect(
          (
            await app.inject({
              url: root + path,
              method: path ? "POST" : "GET",
              headers: { person: person.email },
            })
          ).statusCode,
        ).toBe(403);
      expect((await call("limited", path)).isError).toBe(true);
      if (path === "/place" || path === "/undo") expect(JSON.stringify(await call("full", path))).toContain("403");
    }
    expect((await call("full", "")).isError).toBeFalsy();
    await Promise.all(
      items.map(async (i) => expect((await call("full", "/suggestions", [i])).isError).toBeFalsy()),
    );
    const list = await app.inject({ url: root });
    expect(list.json()).toMatchObject({
      total: 2,
      assistants: [{id: "full", preferred: true}],
      pages: items.map((i) => ({ id: i.pageId, suggestion: { ...i, sessionId: "full" } })),
    });
    const resolver = createLiveDbSqlResolver({ sql: live });
    const access = await new PageRepository(resolver).pageAccess();
    const asset = "1aedd1b4-735b-47bc-81c7-70562839163a";
    await sql`INSERT INTO file_assets(id,storage_key,storage_purpose,original_name,mime_type,byte_size,upload_status)
 VALUES (${asset},'attachment','attachment','file.txt','text/plain',1,'committed')`;
    for (const person of people) {
      const policy = await readFolderPolicy(live, person.id);
      const permissions = { restricted: !person.admin, policy, allowedFolderIds: policy.visible };
      const service = createLiveAttachmentReadOptions({
        repository: createLiveAttachmentReadRepository(resolver),
        resolveEmail: async () => null,
        resolveReadStorage: async () => null,
        readPageAttachmentEvidence: async (id) => ({
          scope: { type: "page", id },
          folderId: (await access.folder(id)) ?? null,
          hasStoredRef: true,
        }),
        dashboardAccessProvider: { resolveAccess: async () => permissions },
        sessionResourceAccessProvider: {
          requireSessionAccess: async () => {
            throw Error();
          },
        },
        folderProvider: { listFolders: async () => [], listSessionAssignments: async () => ({}) },
      }).service;
      for (const { pageId, folderId } of items) {
        const preview = (await app.inject({ url: "/api/admin/access/reach?folderId=" + folderId })).json();
        const visible = preview.users.some((u: { id: string }) => u.id === person.id);
        expect(visible).toBe(person.admin || person.id === reader);
        const check = async (ok: boolean) => {
          expect(await access.can(pageId, "view", permissions)).toBe(ok);
          const read = service.metadata({ kind: "user", email: person.email }, asset, {
            type: "page",
            id: pageId,
          });
          if (ok) await expect(read).resolves.toMatchObject({ upload_status: "committed" });
          else await expect(read).rejects.toMatchObject({ statusCode: 403 });
        };
        await check(person.admin);
        expect(await post("/place", [{ pageId, folderId }])).toMatchObject({ results: [{ ok: true }] });
        await check(visible);
        expect(await post("/undo", [{ pageId, folderId }])).toMatchObject({ results: [{ ok: true }] });
        await check(person.admin);
      }
    }
    await post("/place");
    await sql`UPDATE pages SET folder_id='home' WHERE id='a'`;
    expect(await post("/undo")).toMatchObject({ results: [{ ok: false }, { ok: true }] });
    expect(await access.folder("a")).toBe("home");
    const audit =
      await sql`SELECT item_id,item_title,reason FROM audit_entries WHERE action IN ('page.place','page.undo')`;
    expect(audit).toHaveLength(15);
    for (const row of audit)
      expect(row).toMatchObject({ item_title: null, reason: row.item_id === "a" ? "ordinary" : "home" });
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 60000);
