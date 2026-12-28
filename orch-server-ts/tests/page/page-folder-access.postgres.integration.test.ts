import { PageYjsHostClient } from "../../../soul-server-ts/src/page/page_host_client.js";
import { HostPageContextRepository } from "../../../soul-server-ts/src/context/page_context_repository.js";
import { AncestorPageContextResolver } from "../../../soul-server-ts/src/context/page_context_resolver.js";
import { DefaultPageContextAssembler } from "../../../soul-server-ts/src/context/page_context_assembler.js";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pageTools } from "@soulstream/mcp-contract";
import { evaluateFolders } from "../../src/board/folder_policy.js";
import { executeMcpTool } from "../../src/mcp/tool_executor.js";
import { pageHandlers, pageToolRules } from "../../src/mcp/page_handlers.js";
import type { McpHostOptions } from "../../src/mcp/types.js";
import { registerPageBrowserRoutes, pageRoutes } from "../../src/page/page_browser_routes.js";
import { registerPageYjsHostOperationRoutes } from "../../src/page/page_host_operations.js";
import { createLiveAttachmentReadOptions } from "../../src/runtime/live_attachment_read_provider.js";
import { createLiveAttachmentReadRepository } from "../../src/runtime/live_attachment_read_repository.js";
import { PageRepository } from "../../src/page/page_repository.js";
import { PageYjsService } from "../../src/page/page_service.js";
import { createLiveDbSqlResolver } from "../../src/runtime/live_db_sql.js";
import { createLiveDbCatalogRepository } from "../../src/runtime/live_db_catalog_repository.js";
import { registerSessionCommandRoutes, type SessionCommandRouteOptions } from "../../src/session/session_command_routes.js";
import { createSessionStreamEventFilter } from "../../src/session/session_stream_event_filter.js";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page_postgres_harness.js";

describe("page folder permissions", () => {
  const app = Fastify();
  const routes: string[] = [];
  const people = ["alice", "bob", "admin"];
  const ids = ["alice", "bob", "unfiled"];
  let db: PagePostgresHarness;
  let service: PageYjsService;
  function access(person: string) {
    const policy = evaluateFolders(person, [
      { id: "parent", parent_folder_id: null, kind: "normal", home_user_id: null },
      { id: "alice", parent_folder_id: "parent", kind: "normal", home_user_id: null },
      { id: "bob", parent_folder_id: null, kind: "normal", home_user_id: null },
      { id: "alice-home", parent_folder_id: null, kind: "home", home_user_id: "alice" },
    ],
      [{ role_id: "member", resource_id: person === "reader" ? "alice" : person, level: person === "reader" ? "view" : "manage" }]);
    return { restricted: person !== "admin", policy, allowedFolderIds: policy.visible };
  }
  function call(person: string, name: keyof typeof pageTools, input: Record<string, unknown>) {
    if (input.idempotency_key) input.idempotency_key = [name, person, input.idempotency_key].join(":");
    const options = {
      pages: { service, logger: app.log }, cards: {},
      resolveOwnerAccess: () => access(person),
      resolveSessionOwner: async () => ({ ownerEmail: person === "alice" ? " Alice.Alias@Example.Test " : person + "@example.test", callerInfo: {} }),
    } as unknown as McpHostOptions;
    return executeMcpTool(options, name, input, { principal: "internal", nodeId: "test", callerSessionId: person });
  }
  beforeAll(async () => {
    db = await createPagePostgresHarness({ currentSchema: true });
    await db.sql`INSERT INTO folders(id,name) VALUES ('alice','Alice'),('bob','Bob')`;
    await db.sql`INSERT INTO sessions(session_id) VALUES ('alice'),('bob'),('admin')`;
    await db.sql`INSERT INTO users(email) VALUES ('alice@example.test'),('bob@example.test'),('admin@example.test')`;
    await db.sql`INSERT INTO user_email_aliases(email,user_id) SELECT 'alice.alias@example.test',id FROM users WHERE email='alice@example.test'`;
    const repository = new PageRepository(createLiveDbSqlResolver({ sql: db.liveSql }));
    service = new PageYjsService({ repository });
    app.addHook("onRoute", route => {
      if (route.method !== "HEAD") routes.push(route.method + " " + route.url);
    });
    registerPageBrowserRoutes(app, {
      service, reads: repository, pageAccess: () => repository.pageAccess(),
      resolveUser: async req => ({ email: req.headers.person + "@example.test" }),
      resolveAccess: req => access(String(req.headers.person)),
    });
    await app.ready();
    for (const id of ids) {
      const result = await call(id === "unfiled" ? "admin" : id, "create_page", {
        id, title: "Test " + id, folder_id: id === "unfiled" ? undefined : id, idempotency_key: "seed-" + id,
      });
      expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
      await db.sql`INSERT INTO blocks(id,page_id,position_key,block_type,text_plain,properties,collapsed)
        VALUES (${id},${id},'a','paragraph','link','{}',false)`;
    }
    await db.sql`INSERT INTO block_links(id,source_block_id,link_kind,ordinal,source_start,source_end,target_page_id,target_title,target_title_key)
      SELECT source.id || '-' || target.id, source.id,'mount',row_number() over (partition by source.id order by target.id),0,4,target.id,target.title,target.title_key
      FROM pages source CROSS JOIN pages target`;
  }, 60000);
  afterAll(async () => { await app.close(); await service?.close(); await db?.cleanup(); });

  it("covers every registered page route and tool", () => {
    expect(routes.sort()).toEqual(Object.keys(pageRoutes).sort());
    expect(Object.keys(pageHandlers).sort()).toEqual(Object.keys(pageToolRules).sort());
    expect(Object.keys(pageTools).sort()).toEqual(Object.keys(pageToolRules).sort());
  });

  for (const person of people) {
    const headers = { person };
    const visible = person === "admin" ? ids : [person];
    it("filters lists, backlinks and every page endpoint for " + person, async () => {
      for (const url of ["/api/pages", "/api/pages/search?q=Test"]) {
        const result = await app.inject({ url, headers });
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json().items.map((p: {id?: string; pageId?: string}) => p.id ?? p.pageId).sort()).toEqual(visible);
      }
      for (const id of ids) {
        const allowed = visible.includes(id);
        const base = "/api/pages/" + id;
        for (const suffix of ["", "/session-defaults", "/backlinks?include_self=true&limit=1"]) {
          const response = await app.inject({ url: base + suffix, headers });
          expect(response.statusCode, response.body).toBe(allowed ? 200 : 404);
          if (allowed && suffix.startsWith("/backlinks")) {
            expect(response.json().items).toHaveLength(1);
            expect(Boolean(response.json().nextCursor)).toBe(person === "admin");
            if (person !== "admin") expect(response.json().items[0].sourcePageId).toBe(person);
          }
        }
        for (const [method, suffix] of [["POST","operations"],["PATCH","starred"]] as const) {
          const response = await app.inject({ method, url: base + "/" + suffix, headers, payload: {} });
          expect(response.statusCode).toBe(allowed ? 422 : 404);
        }
        const move = await app.inject({ method: "PATCH", url: base + "/folder", headers, payload: { folder_id: id } });
        expect(move.statusCode).toBe(allowed && id !== "unfiled" ? 200 : 404);
        const transfer = await app.inject({ method: "POST", url: "/api/pages/block-transfers", headers, payload: {
          source: { page_id: visible[0], expected_version: 1, expected_state_vector: "!", block_ids: ["a"] },
          target: { kind: "existing", page_id: id, expected_version: 1, expected_state_vector: "!", parent_id: null, after_block_id: null },
          idempotency_key: "transfer",
        } });
        expect(transfer.statusCode).toBe(allowed ? 422 : 404);
      }
    });

    it("applies the same grants to every MCP tool for " + person, async () => {
      for (const page_id of ids) {
        const allowed = visible.includes(page_id);
        for (const tool of ["get_page", "get_page_markdown", "get_backlinks"] as const) {
          const result = await call(person, tool, { page_id, include_self: true, limit: 1 });
          expect(Boolean(result.isError), JSON.stringify(result.content)).toBe(!allowed);
          if (allowed && tool === "get_backlinks") {
            expect(result.structuredContent?.items).toHaveLength(1);
            expect(Boolean(result.structuredContent?.next_cursor)).toBe(person === "admin");
          }
        }
        const found = await call(person, "find_page", { title: "Test " + page_id });
        expect(Boolean(found.structuredContent?.page)).toBe(allowed);
        if (!allowed) {
          expect((await call(person, "batch_page_operations", { page_id, expected_version: 1,
            operations: [{ op: "rename_page", title: "bad" }], idempotency_key: "bad" })).isError).toBe(true);
          expect((await call(person, "upsert_page_markdown", { page_id, expected_version: 1,
            markdown: "bad", idempotency_key: "bad" })).isError).toBe(true);
        }
      }
      if (person !== "admin") {
        expect((await call(person, "create_page", { title: "bad", idempotency_key: "bad" })).isError).toBe(true);
      }
    });
  }

  it("keeps a viewer read-only and denies a person with no visible pages", async () => {
    const headers = { person: "reader" };
    expect((await app.inject({ url: "/api/pages/alice", headers })).statusCode).toBe(200);
    expect((await app.inject({ method: "PATCH", url: "/api/pages/alice/starred", headers,
      payload: { starred: true, expected_version: 1, idempotency_key: "star" } })).statusCode).toBe(404);
    expect((await call("reader", "create_page", { title: "bad", folder_id: "alice", idempotency_key: "bad" })).isError).toBe(true);
    const denied = await app.inject({ url: "/api/pages", headers: { person: "unknown" } });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({ detail: "Admin access required" });
  });

  it("attributes pages to the user behind a normalized email alias", async () => {
    const [row] = await db.sql`SELECT u.email FROM pages p LEFT JOIN users u ON p.created_by_user_id=u.id WHERE p.id='alice'`;
    expect(row?.email).toBe("alice@example.test");
  });

  it("cannot rebind a primary session in a hidden folder by transferring its block", async () => {
    await db.sql`UPDATE sessions SET folder_id='bob' WHERE session_id='bob'`;
    await db.sql`INSERT INTO session_page_bindings(session_id,node_id,session_type) VALUES ('bob','test','agent')`;
    const result = await call("alice", "batch_page_operations", {
      page: { id: "binding-source", title: "Binding source", folder_id: "alice" },
      operations: [{ op: "create_block", temp_id: "t", block_type: "session_ref", text: "",
        properties: { sessionId: "bob", primary: true } }], idempotency_key: "binding",
    });
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    const headers = { person: "alice" };
    const source = (await app.inject({ url: "/api/pages/binding-source", headers })).json();
    const transfer = await app.inject({ method: "POST", url: "/api/pages/block-transfers", headers, payload: {
      source: { page_id: "binding-source", expected_version: 1, expected_state_vector: source.state_vector,
        block_ids: [source.blocks[0].id] },
      target: { kind: "new", page_id: "binding-target", title: "Binding target", folder_id: "alice" },
      idempotency_key: "binding-transfer",
    } });
    expect(transfer.statusCode, transfer.body).toBe(404);
    expect(await db.sql`SELECT target_page_id FROM session_page_bindings WHERE session_id='bob'`).toMatchObject([{ target_page_id: null }]);
    expect(await db.sql`SELECT id FROM pages WHERE id='binding-target'`).toHaveLength(0);
  });

  it("records creators and checks writes and moves on both folders", async () => {
    for (const person of people) {
      const id = "write-" + person;
      const folder_id = person === "admin" ? undefined : person;
      const create = await call(person, "batch_page_operations", {
        page: { id, title: id, folder_id }, operations: [{ op: "create_block", temp_id: "t", text: "test" }],
        idempotency_key: id,
      });
      expect(create.isError, JSON.stringify(create.content)).toBeFalsy();
      const result = await call(person, "upsert_page_markdown", {
        page_id: id, markdown: "ok", expected_version: 1, idempotency_key: "edit-" + id,
      });
      expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
      const [row] = await db.sql`SELECT email, folder_id FROM pages p JOIN users u ON u.id=p.created_by_user_id WHERE p.id=${id}`;
      expect(row).toMatchObject({ email: person + "@example.test", folder_id: folder_id ?? null });
      const url = "/api/pages/" + id;
      const headers = { person };
      const read = async () => (await app.inject({ url, headers })).json();
      const page = await read();
      const star = await app.inject({ method: "PATCH", url: url + "/starred", headers, payload: {
        starred: true, expected_version: page.page.version, idempotency_key: "star",
      } });
      expect(star.statusCode, star.body).toBe(200);
      const starred = await read();
      const change = await app.inject({ method: "POST", url: url + "/operations", headers, payload: {
        expected_version: starred.page.version, expected_state_vector: starred.state_vector,
        operations: [{ op: "rename_page", title: "new-" + id }], idempotency_key: "rename",
      } });
      expect(change.statusCode, change.body).toBe(200);
      const source = await read();
      const transfer = await app.inject({ method: "POST", url: "/api/pages/block-transfers", headers, payload: {
        source: { page_id: id, expected_version: source.page.version, expected_state_vector: source.state_vector,
          block_ids: [source.blocks[0].id] },
        target: { kind: "new", page_id: "extract-" + id, title: "extract-" + id, folder_id },
        idempotency_key: "extract",
      } });
      expect(transfer.statusCode, transfer.body).toBe(200);
      expect((await app.inject({ url: "/api/pages/extract-" + id, headers })).statusCode).toBe(200);
      const move = await app.inject({ method: "PATCH", url: "/api/pages/" + id + "/folder", headers: { person },
        payload: { folder_id: person === "alice" ? "bob" : "alice" } });
      expect(move.statusCode).toBe(person === "admin" ? 200 : 404);
    }
  });

  it("tells an Admin when the destination is missing or the page belongs to a project", async () => {
    const move = (folder_id: string) => app.inject({ method: "PATCH", url: "/api/pages/unfiled/folder",
      headers: { person: "admin" }, payload: { folder_id } });
    expect((await move("missing")).body).toContain("FOLDER_NOT_FOUND");
    await db.sql`UPDATE folders SET project_page_id='unfiled' WHERE id='alice'`;
    expect((await move("bob")).body).toContain("PROJECT_PAGE");
  });

  it("prefers a hidden page over a visible document and rechecks moves on replay", async () => {
    await db.sql`ALTER TABLE markdown_documents ADD COLUMN IF NOT EXISTS folder_id text`;
    await db.sql`INSERT INTO markdown_documents(id,title,folder_id) VALUES ('alice','collision','bob'),('doc','doc','bob')`;
    const repository = createLiveDbCatalogRepository({ sql: db.liveSql }).sessionResourceAccessRepository;
    const filter = createSessionStreamEventFilter({ accessProvider: { resolveAccess: async () => access("bob") }, repository });
    const send = (page_id: string) => filter({} as never, { type: "page_updated", page_id, version: 1 });
    expect(await send("alice")).toBeNull();
    expect(await send("unfiled")).toBeNull();
    expect(await send("doc")).toBeTruthy();
    await db.sql`DELETE FROM markdown_documents WHERE id='doc'`;
    expect(await send("doc")).toBeNull();
    expect(await send("bob")).toBeTruthy();
    await db.sql`UPDATE pages SET folder_id='alice' WHERE id='bob'`;
    expect(await send("bob")).toBeNull();
  });

  it("sends only project update metadata to folder viewers while multi-user is on", async () => {
    const repository = createLiveDbCatalogRepository({ sql: db.liveSql }).sessionResourceAccessRepository;
    const send = (person: string, page_id = "project-notice") => createSessionStreamEventFilter({
      accessProvider: { resolveAccess: async () => access(person) }, repository,
    })({} as never, { type: "page_updated", page_id, version: 7, content: "private" });
    await db.sql`INSERT INTO pages(id,title) VALUES ('project-notice','Project'),('loose-notice','Loose')`;
    await db.sql`UPDATE folders SET project_page_id='project-notice' WHERE id='alice'`;
    const toggle = (enabled: boolean) => db.sql`INSERT INTO system_settings(setting_key,value,updated_by)
      VALUES ('multi_user', jsonb_build_object('enabled',${enabled}::boolean), 'test')
      ON CONFLICT (setting_key) DO UPDATE SET value=excluded.value`;
    await toggle(false);
    expect(await send("reader")).toBeNull();
    await toggle(true);
    expect(await send("reader")).toEqual({ type: "page_updated", page_id: "project-notice", version: 7 });
    expect(await send("bob")).toBeNull();
    expect(await send("reader", "loose-notice")).toBeNull();
    expect((await app.inject({ url: "/api/pages/project-notice", headers: { person: "reader" } })).statusCode).toBe(404);
    await toggle(false);
    expect(await send("reader")).toBeNull();
  });

  it("keeps home pages private across reads and session starts", async () => {
    await db.sql`INSERT INTO folders(id,name,kind,home_user_id)
      SELECT 'alice-home','Alice home','home',id FROM users WHERE email='alice@example.test'`;
    const result = await call("alice", "create_page", {
      id: "home-page", title: "Home page", folder_id: "alice-home", idempotency_key: "home-page",
    });
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    const assetId = "1aedd1b4-735b-47bc-81c7-70562839163a";
    await db.sql`INSERT INTO file_assets(id,storage_key,storage_purpose,original_name,mime_type,byte_size,upload_status)
      VALUES (${assetId},'home-attachment','attachment','home.txt','text/plain',1,'committed')`;
    await db.sql`INSERT INTO blocks(id,page_id,position_key,block_type,text_plain,properties,collapsed)
      VALUES ('home-mount','home-page','a','guidance','private guidance',
        jsonb_build_object('attachment_id', ${assetId}::text),false)`;
    await db.sql`INSERT INTO block_links(id,source_block_id,link_kind,ordinal,source_start,source_end,target_page_id,target_title,target_title_key)
      VALUES ('home-mount-link','home-mount','mount',1,0,4,'bob','Test bob','test bob')`;
    for (const id of ["parent-project", "no-folder"]) {
      const created = await call("admin", "create_page", { id, title: id, idempotency_key: id });
      expect(created.isError, JSON.stringify(created.content)).toBeFalsy();
    }
    await db.sql`INSERT INTO folders(id,name,project_page_id) VALUES ('parent','Parent','parent-project')`;
    await db.sql`UPDATE folders SET parent_folder_id='parent',project_page_id='unfiled' WHERE id='alice'`;
    const resolver = createLiveDbSqlResolver({ sql: db.liveSql });
    const permissions = await new PageRepository(resolver).pageAccess();
    const attachment = createLiveAttachmentReadOptions({
      repository: createLiveAttachmentReadRepository(resolver),
      resolveEmail: async () => null,
      resolveReadStorage: async () => null,
      readPageAttachmentEvidence: async (id) => {
        const folderId = await permissions.folder(id);
        return folderId === undefined ? null : { scope: { type: "page", id }, folderId, hasStoredRef: true };
      },
      dashboardAccessProvider: { resolveAccess: async (_request, ctx?: { accessEmail?: string | null }) => access(ctx?.accessEmail ?? "") },
      sessionResourceAccessProvider: { requireSessionAccess: async () => { throw new Error("Unexpected session read"); } },
      folderProvider: { listFolders: async () => [], listSessionAssignments: async () => ({}) },
    }).service;
    const host = Fastify();
    const token = "fixture-page-host-secret";
    registerPageYjsHostOperationRoutes(host, {
      service, authBearerToken: token, nodeCredentials: null,
      resolveContextAccess: async sessionId => [...people, "reader"].includes(sessionId) ? access(sessionId) : null,
    });
    const waitForNode = vi.fn(async () => { throw new Error("No worker in this test"); });
    registerSessionCommandRoutes(host, {
      router: { waitForNode } as unknown as SessionCommandRouteOptions["router"],
      bridge: {} as SessionCommandRouteOptions["bridge"],
      nodeCredentials: null,
      canEditPageAnchor: async (request, pageId) => permissions.can(pageId, "edit",
        access("headers" in request ? String(request.headers.person) : "")),
    });
    const request = (operation: string, session: string, page: string) => host.inject({
      method: "POST", url: "/api/page-yjs/host/" + operation, headers: { authorization: "Bearer " + token },
      payload: { context_session_id: session, page_id: page, kinds: ["mount"] },
    });
    try {
      for (const [operation, payload] of [
        ["get-page", { page_id: "home-page", include_blocks: true }],
        ["get-backlinks", { page_id: "bob", kinds: ["mount"] }],
        ["find-page", { title: "Home page" }],
      ] as const) {
        const legacy = await host.inject({ method: "POST", url: "/api/page-yjs/host/" + operation,
          headers: { authorization: "Bearer " + token }, payload });
        expect(legacy.statusCode).toBe(503);
        expect(legacy.json().detail.error.code).toBe("PAGE_CONTEXT_SESSION_REQUIRED");
      }
      for (const person of people) {
        const visible = person !== "bob";
        expect((await app.inject({ url: "/api/pages/home-page", headers: { person } })).statusCode)
          .toBe(visible ? 200 : 404);
        expect((await request("get-context-page", person, "home-page")).statusCode).toBe(visible ? 200 : 404);
        waitForNode.mockClear();
        const start = await host.inject({ method: "POST", url: "/api/sessions", headers: { person }, payload: {
          prompt: "Start here", pageAnchor: { pageId: "home-page", blockId: "home-mount", expectedVersion: 1 },
        } });
        if (visible) {
          expect(start.json().error.message).toBe("No worker in this test");
          expect(waitForNode).toHaveBeenCalledOnce();
        } else {
          expect(start.statusCode).toBe(403);
          expect(waitForNode).not.toHaveBeenCalled();
        }
        const read = attachment.metadata({ kind: "user", email: person }, assetId, { type: "page", id: "home-page" });
        if (visible) await expect(read).resolves.toMatchObject({ upload_status: "committed" });
        else await expect(read).rejects.toMatchObject({ statusCode: 403 });
      }
      await db.sql`UPDATE pages SET folder_id='bob' WHERE id='bob'`;
      const guide = await call("admin", "batch_page_operations", {
        page_id: "unfiled", expected_version: 1, idempotency_key: "project-guide",
        operations: [{ op: "create_block", temp_id: "guide", block_type: "guidance",
          text: "Folder instructions", properties: { enabled: true, scope: "folder" } }],
      });
      expect(guide.isError, JSON.stringify(guide.content)).toBeFalsy();
      const baseUrl = await host.listen({ host: "127.0.0.1", port: 0 });
      const client = new PageYjsHostClient({
        orch: { baseUrl, headers: { authorization: "Bearer " + token } }, logger: host.log as never,
      });
      const worker = new AncestorPageContextResolver(
        new HostPageContextRepository({ get: async () => null }, client),
        new DefaultPageContextAssembler(), host.log,
      );
      for (const person of ["reader", "bob"]) {
        const result = await worker.resolve({ agentSessionId: person } as never, {} as never, undefined,
          { pageIds: ["unfiled"], guidanceOnly: true });
        if (person === "reader") expect(JSON.stringify(result)).toContain("Folder instructions");
        else expect(result).toEqual({ kind: "no-page-anchor" });
        expect((await app.inject({ url: "/api/pages/unfiled", headers: { person } })).statusCode).toBe(404);
      }
      for (const operation of ["get-context-page", "get-context-backlinks"]) {
        expect((await request(operation, "reader", "unfiled")).statusCode).toBe(200);
        expect((await request(operation, "bob", "unfiled")).statusCode).toBe(404);
        expect((await request(operation, "reader", "parent-project")).statusCode).toBe(404);
        expect((await request(operation, "reader", "no-folder")).statusCode).toBe(404);
      }
      const projectBacklinks = await request("get-context-backlinks", "reader", "unfiled");
      expect(projectBacklinks.json().items.map((item: { source_page_id: string }) => item.source_page_id))
        .toEqual(["alice"]);
      expect((await app.inject({ url: "/api/pages/unfiled", headers: { person: "reader" } })).statusCode).toBe(404);
      expect((await call("reader", "get_page", { page_id: "unfiled" })).isError).toBe(true);
      const backlinks = await request("get-context-backlinks", "bob", "bob");
      expect(backlinks.statusCode).toBe(200);
      expect(backlinks.json().items).not.toContainEqual(expect.objectContaining({ source_page_id: "home-page" }));
      expect((await request("get-context-backlinks", "admin", "bob")).json().items)
        .toContainEqual(expect.objectContaining({ source_page_id: "home-page" }));
    } finally {
      await host.close();
    }
  });
});
