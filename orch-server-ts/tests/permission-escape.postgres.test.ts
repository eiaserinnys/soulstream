import { expect, it, vi } from "vitest";
import { evaluateFolders } from "../src/board/folder_policy.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardMcpReadService } from "../src/cards/card_mcp_read.js";
import { mutateCardRouteBody } from "../src/cards/card_route_body.js";
import { authorizeTool, ownerScope } from "../src/mcp/owner_access.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { createAuthAudit } from "../src/audit/auth_audit.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

const actor = { principal: "internal", callerSessionId: "A", nodeId: "local" } as const;
const folders = ["A", "B"].map(id => ({ id, parent_folder_id: null }));
const denied = { statusCode: 403 };

it.each(["view", "use"] as const)("limits %s to A across central tools and card writes", async level => {
  const db = await openIsolatedPostgres();
  try {
    const { sql } = db;
    const [member] = await sql`INSERT INTO users(email) VALUES ('member@example.test') RETURNING id`;
    const audit = createAuthAudit({ resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {} });
    for (const { id } of folders) {
      await sql`INSERT INTO folders(id,name) VALUES (${id},${id})`;
      await sql`INSERT INTO cards(id,title,folder_id,position_key) VALUES (${id},${"card-"+id},${id},'a')`;
    }
    const policy = evaluateFolders("member", folders, [{ role_id: "r", resource_id: "A", level }]);
    const access = { restricted: true, policy, allowedFolderIds: policy.visible };
    const session = async (id: string) => ({
      session_id: id, display_name: "session-"+id, folder_id: id === "B" ? "B" : "A",
      created_by_user_id: id === "A" ? "member" : "admin",
    });
    const service = {
      mcpRead: new CardMcpReadService(createFolderContentSqlAdapter(sql as never)),
      getCardAccessMeta: session,
      setCardStatus: vi.fn(async () => ({ snapshot: { folder: { id: "A" } }, operation: null })),
    };
    const host = {
      audit,
      resolveOwnerAccess: async () => access,
      resolveSessionOwner: async () => ({ ownerEmail: "member@example.test" }),
      cards: { provider: { listFolders: async () => folders }, cardServiceProvider: async () => service },
      cluster: { readSession: session },
      sessions: { repositoryProvider: async () => ({ sessionReads: {
        getSession: session,
        getSessionCallerChain: async (id: string) => ({ root: await session(id), ancestors: [] }),
      } }) },
      board: { host: { reads: { getMarkdownDocument: async (id: string) => ({ folderId: id, title: "doc-"+id }) } } },
    } as unknown as McpHostOptions;
    const scoped = await ownerScope(host, actor);
    const call = (name: Parameters<typeof executeMcpTool>[1], args: Record<string, unknown>) =>
      executeMcpTool(host, name, args, actor);
    const cards = await call("list_cards", {});
    expect(JSON.stringify("structuredContent" in cards && cards.structuredContent)).toContain("card-A");
    expect(JSON.stringify(cards)).not.toContain("card-B");
    expect(await call("get_session_name", { session_id: "A" })).toMatchObject({ structuredContent: { display_name: "session-A" } });
    expect(await call("get_markdown_document", { document_id: "A" })).toMatchObject({ structuredContent: { title: "doc-A" } });
    for (const [name, args] of [
      ["list_cards", { folder_id: "B" }], ["get_session_name", { session_id: "B" }],
      ["list_session_events", { session_id: "B" }], ["get_markdown_document", { document_id: "B" }],
      ["browse_folder", { folder_id: "B" }], ["get_page", { page_id: "B" }],
      ["update_markdown_document", { document_id: "B", expected_version: 1, body: "edit" }], ["run_card", { card_id: "B" }],
    ] as const) {
      expect(await call(name, args), name).toMatchObject({ isError: true, content: [{ text: "Folder access denied" }] });
    }
    // Skills follow the calling session folder, not a folder argument.
    expect(await executeMcpTool(host, "search_skills", { query: "hidden" }, { ...actor, callerSessionId: "B" }))
      .toMatchObject({ isError: true, content: [{ text: "Folder access denied" }] });
    const start = (folder_id: string) => authorizeTool(scoped, "create_agent_session", { folder_id }, actor);
    const message = (target_session_id: string) => authorizeTool(scoped, "send_message_to_session", { target_session_id }, actor);
    const mutate = (op: Parameters<typeof mutateCardRouteBody>[1], id: string) =>
      mutateCardRouteBody(scoped.cards, op, id, op === "create_card" ? { folderId: id, title: "new", request: "test", idempotencyKey: "create" } : { status: "running", expectedVersion: 1, idempotencyKey: "escape" },
        () => access, () => ({ actorKind: "agent", actorId: "A" } as never));
    await expect(start("B")).rejects.toMatchObject(denied);
    await expect(message("admin-pas")).rejects.toMatchObject(denied);
    await expect(mutate("answer_card_question", "admin-pas")).rejects.toMatchObject(denied);
    await expect(mutate("create_card", "B")).rejects.toMatchObject(denied);
    await expect(mutate("set_card_status", "B")).rejects.toMatchObject(denied);
    if (level === "view") {
      await expect(start("A")).rejects.toMatchObject(denied);
      await expect(mutate("create_card", "A")).rejects.toMatchObject(denied);
      await expect(mutate("set_card_status", "A")).rejects.toMatchObject(denied);
      for (const name of ["run_card", "update_markdown_document"] as const)
        await expect(authorizeTool(scoped, name, name === "run_card" ? { card_id: "A" } : { document_id: "A" }, actor)).rejects.toMatchObject(denied);
    } else {
      await start("A");
      await message("A");
      await mutate("set_card_status", "A");
      expect(service.setCardStatus).toHaveBeenCalledOnce();
    }
    await vi.waitFor(async () => {
      const rows = await sql`SELECT user_id, reason, action FROM audit_entries WHERE entry_type = 'refused'`;
      expect(rows).toHaveLength(level === "view" ? 19 : 14);
      for (const row of rows) {
        expect(row.user_id).toBe(member!.id);
        const expected = row.action === "mcp.get_page" ? "restricted_mcp_tool"
          : row.action === "mcp.send_message_to_session" ? "SESSION_ACCESS_DENIED" : "FOLDER_ACCESS_DENIED";
        expect(row.reason).toBe(expected);
      }
    }, { timeout: 3000 });
    await audit.close();
  } finally { await db.cleanup(); }
}, 60000);
