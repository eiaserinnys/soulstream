import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBoardRoundtripHarness } from "./board-roundtrip-harness.js";
import type { McpRequestContext } from "../../src/mcp/request_context.js";
import { createResultSerializer, customViewArgs as view, maskBoardEvents } from "../helpers/mcp_roundtrip_cases.js";

const context: McpRequestContext = { callerSessionId: "header-session" };
const patch = { custom_view_id: "cv-1", expected_revision: 1, html: "<p>after</p>", idempotency_key: "patch-view" };
// Each existing handler's explicit errors and each required production branch is listed here.
const cases: readonly [string, string, Record<string, unknown>, boolean?, McpRequestContext?][] = [
  ["folders", "list_folders", {}],
  ["mixed browse", "browse_folder", { folder_id: "00000000-0000-4000-8000-000000000001" }],
  ["browse cursors", "browse_folder", { folder_id: "00000000-0000-4000-8000-000000000001", session_cursor: 1, session_limit: 1, cursor: 1, limit: 2 }],
  ["browse archived", "browse_folder", { folder_id: "00000000-0000-4000-8000-000000000001", include_archived: true }],
  ["browse missing", "browse_folder", { folder_id: "missing" }, true],
  ["move folder", "move_folder", { folder_id: "00000000-0000-4000-8000-000000000003", parent_folder_id: "00000000-0000-4000-8000-000000000002" }],
  ["move root", "move_folder", { folder_id: "00000000-0000-4000-8000-000000000003", parent_folder_id: null }],
  ["move system", "move_folder", { folder_id: "claude" }, true],
  ["move missing", "move_folder", { folder_id: "missing" }, true],
  ["archive folder", "delete_folder", { folder_id: "00000000-0000-4000-8000-000000000003" }],
  ["archive system", "delete_folder", { folder_id: "claude" }, true],
  ["archive missing", "delete_folder", { folder_id: "missing" }, true],
  ["move sessions", "move_sessions_to_folder", { session_ids: ["header-session"], folder_id: "00000000-0000-4000-8000-000000000002" }],
  ["remove sessions", "move_sessions_to_folder", { session_ids: ["header-session"] }],
  ["create document positioned", "create_markdown_document", { folder_id: "00000000-0000-4000-8000-000000000001", title: "문서", body: "본문", x: 13, y: 31 }],
  ["create document automatic position", "create_markdown_document", { folder_id: "00000000-0000-4000-8000-000000000001", title: "문서" }],
  ["get document", "get_markdown_document", { document_id: "doc-1" }],
  ["get document missing", "get_markdown_document", { document_id: "missing" }, true],
  ["update document", "update_markdown_document", { document_id: "doc-1", expected_version: 1, title: "수정", body: "새 본문" }],
  ["document stale version", "update_markdown_document", { document_id: "doc-1", expected_version: 999, body: "새 본문" }, true],
  ["document empty update", "update_markdown_document", { document_id: "doc-1", expected_version: 1 }, true],
  ["update document missing", "update_markdown_document", { document_id: "missing", expected_version: 1, body: "본문" }, true],
  ["update orphan document", "update_markdown_document", { document_id: "orphan", expected_version: 1, body: "본문" }],
  ["delete document", "delete_markdown_document", { document_id: "doc-1" }],
  ["delete missing document", "delete_markdown_document", { document_id: "missing" }],
  ["delete orphan document", "delete_markdown_document", { document_id: "orphan" }],
  ["get prompt", "get_folder_system_prompt", { folder_id: "00000000-0000-4000-8000-000000000001" }],
  ["get missing prompt", "get_folder_system_prompt", { folder_id: "missing" }, true],
  ["set prompt", "set_folder_system_prompt", { folder_id: "00000000-0000-4000-8000-000000000001", system_prompt: "새 지침" }],
  ["clear prompt", "set_folder_system_prompt", { folder_id: "00000000-0000-4000-8000-000000000001" }],
  ["set missing prompt", "set_folder_system_prompt", { folder_id: "missing", system_prompt: "지침" }, true],
  ["search matches", "search_folder_items", { folder_id: "00000000-0000-4000-8000-000000000001", query: "찾을" }],
  ["search none", "search_folder_items", { folder_id: "00000000-0000-4000-8000-000000000001", query: "없을 단어" }],
  ["search blank", "search_folder_items", { folder_id: "00000000-0000-4000-8000-000000000001", query: " " }, true],
  ["search missing folder", "search_folder_items", { folder_id: "missing", query: "문서" }, true],
  ["create view", "create_custom_view", view],
  ["create missing folder", "create_custom_view", { ...view, folder_id: "missing" }, true],
  ["patch view", "patch_custom_view", patch],
  ["patch null title", "patch_custom_view", { ...patch, title: null }],
  ["patch missing", "patch_custom_view", { ...patch, custom_view_id: "missing" }, true],
  ["get view", "get_custom_view", { custom_view_id: "cv-1" }],
  ["get missing view returns null", "get_custom_view", { custom_view_id: "missing" }],
  ["list views", "list_custom_views", { folder_id: "00000000-0000-4000-8000-000000000001" }],
  ["list missing folder", "list_custom_views", { folder_id: "missing" }, true],
  ["internal no session", "create_custom_view", view, true, {}],
  ["explicit trimmed session", "create_custom_view", { ...view, caller_session_id: " argument-session " }],
];

describe("folder-board-custom-view MCP roundtrip", () => {
  let h: Awaited<ReturnType<typeof createBoardRoundtripHarness>>;
  beforeAll(async () => { h = await createBoardRoundtripHarness(); }, 60_000);
  afterAll(async () => { await h?.cleanup(); });
  async function roundtrip(name: string, args: Record<string, unknown>, requestContext = context, fails = false) {
    await h.seed(); const next = await h.call(name, args, requestContext);
    expect(next.isError === true, name).toBe(fails);
    expect(serialize(name, next)).toMatchSnapshot(name);
    expect(JSON.stringify(maskBoardEvents(mask, name, h.events))).toMatchSnapshot(`${name} events`);
    return next;
  }
  it.each(cases)("preserves %s", async (_label, name, args, fails = false, requestContext = context) => {
    await roundtrip(name, args, requestContext, fails);
  });
  it.each(["browse_folder", "search_folder_items"])("uses the owning node's profile for %s", async name => {
    await h.seed(); h.distinguishRemoteNames(true);
    const args = { folder_id: "00000000-0000-4000-8000-000000000001", ...(name === "search_folder_items" ? { query: "원격" } : {}) };
    try {
      const next = await h.call(name, args, context);
      const items = (result: Awaited<ReturnType<typeof h.call>>) => (result.structuredContent as { items: { agent_session_id?: string; agent?: { id: string; name: string } }[] }).items;
      expect(items(next).find(item => item.agent_session_id === "remote")?.agent?.name).toBe("다른 노드 이름");
      if (name === "browse_folder") expect(items(next).find(item => item.agent_session_id === "header-session")?.agent?.name).toBe("라온빈");
    } finally { h.distinguishRemoteNames(false); }
  });
  it("creates documents with an exact ID and replays identical requests", async () => {
    await h.seed();
    const args = {
      folder_id: "00000000-0000-4000-8000-000000000001",
      document_id: "decision:example",
      title: "Decision",
      body: "Original content",
    };
    const create = (input: Record<string, unknown>) => h.call("create_markdown_document", input, context);
    const first = await create(args);
    expect(first.structuredContent).toMatchObject({
      document: { id: args.document_id, body: args.body },
      boardItem: { itemId: args.document_id },
    });
    expect((await create(args)).structuredContent).toEqual(first.structuredContent);
    const conflict = await create({ ...args, body: "Different content" });
    expect(conflict.isError).toBe(true);
    expect(JSON.stringify(conflict.content)).toContain("Document ID already exists with different contents");

    const generated = await create({ ...args, document_id: undefined });
    expect(generated.structuredContent).toMatchObject({
      document: { id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/) },
    });
  });

  it("appends markdown with optimistic concurrency and publishes the updated preview", async () => {
    await h.seed();
    const document_id = "append-test-doc";
    const created = await h.call("create_markdown_document", {
      document_id,
      folder_id: "00000000-0000-4000-8000-000000000001",
      title: "문서",
      body: "찾을 본문",
    }, context);
    expect(created.isError).toBeUndefined();
    const update = (fields: Record<string, unknown>) => h.call("update_markdown_document", { document_id, ...fields }, context);
    const first = await update({ expected_version: 1, append: "\n\nFirst entry" });
    expect(first.structuredContent).toMatchObject({ title: "문서", body: "찾을 본문\n\nFirst entry", version: 2 });
    expect((await update({ expected_version: 1, append: "stale" })).isError).toBe(true);
    expect((await update({ expected_version: 2, append: "", body: "" })).isError).toBe(true);
    const second = await update({ expected_version: 2, title: "Renamed", append: "\nSecond entry" });
    expect(second.structuredContent).toMatchObject({ title: "Renamed", body: "찾을 본문\n\nFirst entry\nSecond entry", version: 3 });
    const audit = await h.h.sql`SELECT item_version FROM audit_entries
      WHERE action = 'document.update' AND item_id = ${document_id} ORDER BY item_version`;
    expect(audit.map(entry => Number(entry.item_version))).toEqual([2, 3]);
    expect(h.events).toContainEqual(expect.objectContaining({ type: "page_updated", page_id: document_id, version: 3 }));
    expect(h.events).toContainEqual(expect.objectContaining({
      type: "catalog_updated",
      board_items_delta: expect.objectContaining({
        [`markdown:${document_id}`]: expect.objectContaining({ metadata: {
          title: "Renamed", preview: "찾을 본문 First entry Second entry", version: 3,
        } }),
      }),
    }));
  });

  it("moves markdown documents together and preserves their IDs", async () => {
    await h.seed();
    const source = "00000000-0000-4000-8000-000000000001";
    const target = "00000000-0000-4000-8000-000000000002";
    const items = async (folder_id: string) =>
      ((await h.call("browse_folder", { folder_id, limit: 100 }, context)).structuredContent as { items: unknown[] }).items;
    const get = async (document_id: string) =>
      (await h.call("get_markdown_document", { document_id }, context)).structuredContent as Record<string, unknown>;
    const move = (document_ids: string[]) => h.call("move_markdown_documents", { document_ids, folder_id: target }, context);
    const listing = (id: string) => expect.objectContaining({ type: "markdown", id });

    expect(await items(source)).toContainEqual(listing("doc-1"));
    const before = await get("doc-1");
    expect((await move(["doc-1", "missing"])).isError).toBe(true);
    expect(await items(source)).toContainEqual(listing("doc-1"));
    expect(await items(target)).not.toContainEqual(listing("doc-1"));

    expect((await move(["doc-1", "orphan"])).structuredContent).toEqual({
      ok: true, folder_id: target, document_ids: ["doc-1", "orphan"],
    });
    expect(await items(source)).not.toContainEqual(listing("doc-1"));
    expect(await items(target)).toEqual(expect.arrayContaining([listing("doc-1"), listing("orphan")]));
    expect(await get("doc-1")).toEqual({ ...before, folderId: target });
  });
  it("queries agent profiles once per node within each tool call", async () => {
    await h.seed(); h.listAgentProfiles.mockClear();
    const args = { folder_id: "00000000-0000-4000-8000-000000000001" };
    const first = await h.call("browse_folder", args, context);
    expect(first.isError).not.toBe(true);
    const sessions = (first.structuredContent as { items: { type: string; node_id?: string }[] }).items.filter(item => item.type === "session");
    expect(sessions.filter(item => item.node_id === "test-node").length).toBeGreaterThan(1);
    expect(h.listAgentProfiles.mock.calls.map(([nodeId]) => nodeId).sort()).toEqual(["other-node", "test-node"]);
    await h.call("browse_folder", args, context);
    expect(h.listAgentProfiles.mock.calls.map(([nodeId]) => nodeId).sort()).toEqual(["other-node", "other-node", "test-node", "test-node"]);
  });
  it("records the legacy revision conflict and reports the actual revision on the new path", async () => {
    const args = { ...patch, expected_revision: 999 };
    await h.seed(); const next = await h.call("patch_custom_view", args, context);
    const actualMessage = "custom view revision conflict for cv-1: expected 999, actual 1";
    expect(next.isError).toBe(true);
    expect(next.content).toEqual([{ type: "text", text: actualMessage }]);
    expect(next.structuredContent).toEqual({ error: actualMessage });
  });
  it("includes archived views only when requested", async () => {
    await h.seed(); await h.h.sql`UPDATE board_custom_views SET archived=TRUE WHERE id='cv-1'`;
    {
      const hidden = await h.call("browse_folder", { folder_id: "00000000-0000-4000-8000-000000000001" }, context);
      const shown = await h.call("browse_folder", { folder_id: "00000000-0000-4000-8000-000000000001", include_archived: true }, context);
      const items = (result: typeof hidden) => (result.structuredContent as { items: { type: string; archived: boolean }[] }).items;
      expect(items(hidden).some(item => item.type === "custom_view")).toBe(false);
      expect(items(shown).find(item => item.type === "custom_view")).toMatchObject({ archived: true });
    }
  });
  it("creates once for the same custom-view key and emits no duplicate notification", async () => {
    const run = async () => {
      await h.seed(); const first = await h.call("create_custom_view", view, context);
      const count = h.events.length;
      const second = await h.call("create_custom_view", view, context);
      expect(second.structuredContent).toHaveProperty("idempotent", true);
      expect(h.events).toHaveLength(count);
      return [first, second];
    };
    const next = await run();
    next.forEach((result, index) => {
      expect(serialize("create_custom_view", result)).toMatchSnapshot(`create_custom_view ${index}`);
    });
  });
  it("preserves the 2000-item search scan boundary", async () => {
    const run = async () => {
      await h.seed();
      await h.h.sql`INSERT INTO markdown_documents(id,title,body,version)
        SELECT 'bulk-'||n,'bulk','검색',1 FROM generate_series(1,2001) n`;
      await h.h.sql`INSERT INTO board_items(id,folder_id,item_type,item_id,x,y,metadata)
        SELECT 'markdown:bulk-'||n,'00000000-0000-4000-8000-000000000001','markdown','bulk-'||n,0,0,'{}'::jsonb FROM generate_series(1,2001) n`;
      return h.call("search_folder_items", { folder_id: "00000000-0000-4000-8000-000000000001", query: "검색", limit: 80 }, context);
    };
    const next = await run();
    expect(serialize("search_folder_items", next)).toMatchSnapshot("search_folder_items");
    expect(next.structuredContent).toMatchObject({ truncated: true, scan_limit: 2000, scanned_items: 2000, page: { limit: 50 } });
  });
});

// Exact relative paths in parsed text/structuredContent/events; no blanket UUID masking.
// The created document and compatibility item share a generated identifier.
const { mask, serialize } = createResultSerializer({ create_markdown_document: ["document.id", "boardItem.id", "boardItem.itemId"] });
describe("board result masking", () => {
  it("masks only document generation fields and time", () => {
    const value = { document: { id: "generated", createdAt: "now" }, boardItem: { id: "markdown:generated", itemId: "generated" }, existingId: "keep" };
    expect(mask("create_markdown_document", value)).toEqual({ document: { id: "<random-id>", createdAt: "<time>" }, boardItem: { id: "<random-id>", itemId: "<random-id>" }, existingId: "keep" });
    expect(mask("get_markdown_document", value)).toEqual({ ...value, document: { id: "generated", createdAt: "<time>" } });
  });
});
