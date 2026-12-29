import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { grantMoveFixtureAccess } from "./helpers/move_access_fixture.js";
import { createLiveDbSqlResolver, type LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { MarkdownDocumentService } from "../src/board/markdown_document_service.js";
import { createLiveCogitoSearchAccessProvider } from "../src/runtime/live_cogito_search_access_provider.js";
import { onTestFinished, expect, it, vi } from "vitest";
import { evaluateFolders } from "../src/board/folder_policy.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../src/mcp/types.js";

const actor = { principal: "internal", callerSessionId: "sender", nodeId: "local" } as const;
const folder = "00000000-0000-4000-8000-000000000001";
const doc = "00000000-0000-4000-8000-000000000002";
const policy = evaluateFolders("owner", [{ id: folder, kind: "normal" as const, home_user_id: null, parent_folder_id: null }], []);
const resolveOwnerAccess = vi.fn(async () => ({ restricted: true, policy, allowedFolderIds: [] }));
const options = {
  resolveOwnerAccess,
  resolveSessionOwner: async () => ({ ownerEmail: "owner@example.com", callerInfo: {} }),
  cluster: { readSession: async () => ({ folder_id: folder }) },
  board: { host: { reads: { getMarkdownDocument: async () => ({ folderId: folder }) } } },
} as unknown as McpHostOptions;

it("audits one card search with its filter and returned IDs", async () => {
  const recordSearch = vi.fn();
  const host = {
    ...options,
    resolveOwnerAccess: async () => ({ restricted: false }),
    audit: { recordSearch },
    cards: {
      provider: { listFolders: async () => [] },
      cardServiceProvider: async () => ({
        mcpRead: { allowedSearchFolders: async () => null, searchCards: async () => ({ results: [{ id: doc }] }) },
      }),
    },
  } as unknown as McpHostOptions;
  const result = await executeMcpTool(host, "search_cards", { query: "audit" }, actor);
  expect(result.isError).toBeFalsy();
  await vi.waitFor(() => expect(recordSearch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ action: "card.search", channel: "mcp", itemIds: [doc], reason: '{"query":"audit"}' }),
    "owner@example.com",
  ));
});

it("denies every central family before dispatch for an inaccessible folder", async () => {
  for (const [name, input] of [
    ["list_cards", { folder_id: folder }],
    ["get_folder", { folder_id: folder }],
    ["get_session_name", { session_id: "target" }],
    ["browse_folder", { folder_id: folder }],
    ["get_markdown_document", { document_id: doc }],
    ["search_skills", { query: "test" }],
    ["get_page", { page_id: doc }],
  ] as const) {
    const result = await executeMcpTool(options, name, input, actor);
    expect(result, name).toMatchObject({ isError: true, content: [{ text: "Folder access denied" }] });
  }
});
it("uses the external credential owner for every invocation", async () => {
  const result = await executeMcpTool(
    options,
    "get_folder",
    { folder_id: folder },
    {
      principal: "external",
      callerSessionId: null,
      nodeId: "local",
      ownedAgent: { agentId: "a", credentialId: "c", ownerEmail: "personal@example.com" },
    },
  );
  expect(resolveOwnerAccess).toHaveBeenLastCalledWith("personal@example.com");
  expect(result.isError).toBe(true);
});

it("rechecks an external owner's view grant after revocation", async () => {
  const view = evaluateFolders(
    "owner",
    [{ id: folder, kind: "normal" as const, home_user_id: null, parent_folder_id: null }],
    [{ role_id: "reader", resource_id: folder, level: "view" }],
  );
  const token = {
    principal: "external",
    callerSessionId: null,
    nodeId: "local",
    ownedAgent: { agentId: "a", credentialId: "c", ownerEmail: "personal@example.com" },
  } as const;
  const read = () => executeMcpTool(options, "get_markdown_document", { document_id: doc }, token);
  resolveOwnerAccess.mockResolvedValueOnce({ restricted: true, policy: view, allowedFolderIds: [] });
  expect(await read()).toMatchObject({ structuredContent: { folderId: folder } });
  expect(await read()).toMatchObject({ isError: true, content: [{ text: "Folder access denied" }] });
});

it("refuses draft_answer after the caller folder is reduced to view", async () => {
  const folders = [{ id: folder, kind: "normal" as const, home_user_id: null, parent_folder_id: null }];
  const draftAnswer = vi.fn(async () => ({ message: "Saved draft" }));
  const resolve = vi.fn();
  const host = {
    ...options,
    resolveOwnerAccess: resolve,
    cards: { cardServiceProvider: async () => ({ draftAnswer }) },
  } as unknown as McpHostOptions;
  const call = () => executeMcpTool(host, "draft_answer", { card_id: doc, text: "Draft" }, actor);
  for (const level of ["use", "view"] as const) {
    const policy = evaluateFolders("owner", folders, [{ role_id: "r", resource_id: folder, level }]);
    resolve.mockResolvedValueOnce({ restricted: true, policy, allowedFolderIds: [folder] });
    const result = await call();
    if (level === "use") expect(result.structuredContent).toEqual({ message: "Saved draft" });
    else expect(result).toMatchObject({ isError: true, content: [{ text: "Folder access denied" }] });
  }
  const policy = evaluateFolders("owner", folders, [{ role_id:"r",resource_id:folder,level:"view" }]);
  resolve.mockResolvedValueOnce({ restricted:true,policy,allowedFolderIds:[folder] });
  expect(await executeMcpTool(host,"offer_knowledge",{card_id:doc,title:"Title",place_node_id:doc,body:"Answer",reason:"Useful"},actor)).toMatchObject({isError:true,content:[{text:"Folder access denied"}]});
  resolve.mockResolvedValueOnce({ restricted:true,policy,allowedFolderIds:[folder] });
  expect(await executeMcpTool(host,"ask_team",{question:"Team question"},actor)).toMatchObject({isError:true,content:[{text:"Folder access denied"}]});
  expect(draftAnswer).toHaveBeenCalledTimes(1);
});

it("allows tools in the caller's use folder and only its own deliveries", async () => {
  const policy = evaluateFolders("owner", [{ id: folder, kind: "normal" as const, home_user_id: null, parent_folder_id: null }],
    [{ role_id: "r", resource_id: folder, level: "use" }]);
  const host = { ...options, resolveOwnerAccess: async () => ({ restricted: true, policy, allowedFolderIds: [folder] }),
    skills: { enabled: true, nodeId: folder, catalogsNodeId: doc, serverUrl: "https://atom.example.test", apiKey: "fixture", logger: { warn: vi.fn() },
      httpClient: { get: async () => ({ statusCode: 200, body: { markdown: "## test\ndescription: Example.\nbody_node_id: " + doc + "\n" } }) } } as unknown as McpHostOptions["skills"],
    deliveries: { get: async (id: string) => ({ source_session_id: id, target_session_id: "other" }), list: async () => [] } };
  const call = (name: Parameters<typeof executeMcpTool>[1], args: Record<string, unknown>) =>
    executeMcpTool(host, name, args, actor);
  expect((await call("search_skills", { query: "test" })).isError).toBeFalsy();
  expect((await call("list_external_llm_recipients", {})).isError).toBeFalsy();
  expect((await call("get_delivery", { delivery_id: "sender" })).isError).toBeFalsy();
  expect((await call("get_delivery", { delivery_id: "another" })).isError).toBe(true);
  expect((await call("list_deliveries", { source_session_id: "sender" })).isError).toBeFalsy();
  expect((await call("list_deliveries", { source_session_id: "another" })).isError).toBe(true);
});

it("rechecks Cogito results with the live owner's folder scope", async () => {
  const grant = evaluateFolders("owner", [{ id: folder, kind: "normal" as const, home_user_id: null, parent_folder_id: null }],
    [{ role_id: "r", resource_id: folder, level: "view" }]);
  const search = vi.fn(async () => ({ results: [], navigation_results: [], session_results: [{session_id:"visible", folder_id:folder}, {session_id:"hidden", folder_id:doc}] }));
  const host = { ...options, sessions: { cogito: { searchProvider: { search },
    accessProvider: createLiveCogitoSearchAccessProvider({ accessProvider: { resolveAccess: async () => ({ restricted: true, allowedFolderIds: [] }) } as never, repository: { listFoldersForAccess: async () => [] } as never }) } },
    resolveOwnerAccess: async () => ({ restricted: true, policy: grant, allowedFolderIds: [folder] }),
  } as unknown as McpHostOptions;
  const result = await executeMcpTool(host, "search_sessions", { query: "member" }, actor);
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  expect(search).toHaveBeenCalledWith(expect.objectContaining({ allowedFolderIds: [folder] }));
  expect(result).toMatchObject({ structuredContent: { results: [{ session_id: "visible" }] } });
});

it("refuses an MCP document move until its access loss is confirmed", async () => {
  const db = await openIsolatedPostgres();
  onTestFinished(() => db.cleanup());
  const { sql } = db;
  await sql`INSERT INTO folders(id,name) VALUES ('source','Source'), ('target','Target')`;
  const person = await grantMoveFixtureAccess(sql, "source");
  await sql`INSERT INTO sessions(session_id,folder_id,node_id) VALUES ('sender','source','local')`;
  await sql`INSERT INTO markdown_documents(id,folder_id,title) VALUES (${doc},'source','Document')`;
  const documents = new MarkdownDocumentService(createLiveDbSqlResolver({ sql: sql as unknown as LivePostgresSql }), async () => {});
  const host = {
    ...options,
    resolveOwnerAccess: async () => ({ restricted: false }),
    board: { host: { documents } },
  } as unknown as McpHostOptions;
  const move = (confirm_access_loss?: boolean) => executeMcpTool(host, "move_markdown_documents", {
    document_ids: [doc], folder_id: "target", confirm_access_loss,
  }, actor);
  expect(await move()).toMatchObject({
    isError: true, structuredContent: { code: "ACCESS_LOSS", details: { people: [person] } },
  });
  expect(await sql`SELECT folder_id FROM markdown_documents WHERE id = ${doc}`).toEqual([{ folder_id: "source" }]);
  expect((await move(true)).structuredContent).toMatchObject({ ok: true, folder_id: "target" });
  expect(await sql`SELECT folder_id FROM markdown_documents WHERE id = ${doc}`).toEqual([{ folder_id: "target" }]);
  const [audit] = await sql`SELECT reason FROM audit_entries WHERE action = 'document.move' AND item_id = ${doc}`;
  expect(audit?.reason).toContain(person.userId);
}, 20_000);
