import { describe, expect, it, vi } from "vitest";

import { FolderContentRepository } from
  "../src/board/folder_content_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

interface SqlCall {
  query: string;
  values: unknown[];
}

function createMockSql(
  resultFor: (call: SqlCall) => readonly Record<string, unknown>[],
): { sql: LivePostgresSql; calls: SqlCall[] } {
  const calls: SqlCall[] = [];
  const sql = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      const call = { query: Array.from(strings).join("?"), values };
      calls.push(call);
      return Promise.resolve(resultFor(call));
    },
    {
      array: (values: readonly unknown[]) => values,
      json: (value: unknown) => value,
      begin: async <T>(callback: (transaction: LivePostgresSql) => Promise<T>) =>
        await callback(sql as unknown as LivePostgresSql),
    },
  ) as unknown as LivePostgresSql;
  return { sql, calls };
}

describe("FolderContentRepository.listFolderItems", () => {
  it("scopes and enriches a page in one orchestrator query", async () => {
    const { sql, calls } = createMockSql(() => [{
      bi_id: "session:session-1",
      bi_folder_id: "folder-1",
      bi_membership_kind: "primary",
      bi_item_type: "session",
      bi_item_id: "session-1",
      bi_x: 10,
      bi_y: 20,
      bi_metadata: {},
      bi_created_at: new Date("2026-07-16T00:00:00.000Z"),
      bi_updated_at: new Date("2026-07-16T00:01:00.000Z"),
      item_archived: false,
      session_display_name: null,
      session_status: "running",
      session_type: "codex",
      session_created_at: new Date("2026-07-16T00:00:00.000Z"),
      session_updated_at: new Date("2026-07-16T00:02:00.000Z"),
      session_event_count: 2,
      session_away_summary: null,
      session_caller_session_id: "parent",
      session_predecessor_session_id: null,
      session_node_id: "node-a",
      session_agent_id: "agent-q_codex",
      session_last_event_id: 2,
      session_last_read_event_id: 1,
      session_last_user_preview: "최신 사용자 발화",
      markdown_id: null,
      markdown_title: null,
      markdown_body: null,
      markdown_updated_at: null,
      custom_view_id: null,
      custom_view_title: null,
      custom_view_updated_at: null,
      asset_id: null,
      asset_title: null,
      asset_updated_at: null,
      subfolder_id: null,
      subfolder_title: null,
      total_count: 1,
      session_count: 1,
      markdown_count: 0,
      subfolder_count: 0,
      asset_count: 0,
      frame_count: 0,
      custom_view_count: 0,
      scanned_items: 2000,
      search_truncated: true,
    }]);
    const repository = new FolderContentRepository({
      resolveSql: vi.fn(async () => sql),
      close: vi.fn(),
    });

    const result = await repository.listFolderItems({
      folderId: "task-1",
      query: "발화",
      includeArchived: false,
      itemTypes: ["session", "markdown"],
      limit: 50,
      cursor: 25,
      scanLimit: 2000,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.query).toContain("FROM flat_items bi");
    expect(calls[0]?.query).toContain("LEFT JOIN sessions");
    expect(calls[0]?.query).toContain("LEFT JOIN markdown_documents");
    expect(calls[0]?.values).toEqual(expect.arrayContaining([
      "task-1",
      "발화",
      false,
      ["session", "markdown"],
      50,
      25,
      2000,
      2001,
    ]));
    expect(result.total).toBe(1);
    expect(result.counts.session).toBe(1);
    expect(result.scan).toEqual({
      limit: 2000,
      scannedItems: 2000,
      truncated: true,
    });
    expect(result.items).toEqual([
      expect.objectContaining({
        archived: false,
        boardItem: expect.objectContaining({
          itemType: "session",
          itemId: "session-1",
          }),
        session: expect.objectContaining({
          agentSessionId: "session-1",
          lastUserMessagePreview: "최신 사용자 발화",
          agentId: "agent-q_codex",
          eventCount: 2,
        }),
      }),
    ]);
  });

  it("returns totals for an empty page from the sentinel row", async () => {
    const { sql } = createMockSql(() => [{
      bi_id: null,
      total_count: 275,
      session_count: 175,
      markdown_count: 100,
      subfolder_count: 0,
      asset_count: 0,
      frame_count: 0,
      custom_view_count: 0,
    }]);
    const repository = new FolderContentRepository({
      resolveSql: vi.fn(async () => sql),
      close: vi.fn(),
    });

    const result = await repository.listFolderItems({
      folderId: "folder-1",
      query: null,
      includeArchived: false,
      itemTypes: null,
      limit: 50,
      cursor: 300,
    });

    expect(result.items).toEqual([]);
    expect(result.total).toBe(275);
    expect(result.counts).toEqual({
      session: 175,
      markdown: 100,
      subfolder: 0,
      asset: 0,
      frame: 0,
      custom_view: 0,
    });
    expect(result.scan).toBeNull();
  });
});

describe("FolderContentRepository.getBoardItemsByFolder", () => {
  it("returns only rows belonging to the requested folder from the dedicated board query", async () => {
    const { sql, calls } = createMockSql((call) => [{
      id: `markdown:${call.values[0]}`, folder_id: call.values[0], membership_kind: "primary",
      item_type: "markdown", item_id: call.values[0], x: 0, y: 0, metadata: {},
      created_at: null, updated_at: null,
    }]);
    const repository = new FolderContentRepository({ resolveSql: vi.fn(async () => sql), close: vi.fn() });
    for (const folderId of ["folder-1", "folder-2"]) {
      expect(await repository.getBoardItemsByFolder(folderId)).toEqual([
        expect.objectContaining({ id: `markdown:${folderId}`, folderId }),
      ]);
    }
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.query).toContain("WITH flat_items");
      expect(call.query).toContain("WHERE md.folder_id = ?");
      expect(call.query).toContain("WHERE bi.folder_id = ?");
      expect(call.query).toContain("ORDER BY COALESCE(");
      expect(call.query).toContain("DESC NULLS LAST, bi.id ASC");
      expect(call.query).not.toContain("FROM events");
      expect(call.query).not.toContain("LEFT JOIN LATERAL");
      expect(call.query).not.toContain("event_counts");
      expect(call.query).not.toContain("markdown_body");
      expect(call.query).not.toContain("LEFT JOIN sessions");
      expect(call.query).not.toContain("LEFT JOIN folders");
      expect(call.query).not.toContain("LEFT JOIN markdown_documents");
      expect(call.query).toContain("ORDER BY s.updated_at DESC NULLS LAST, s.session_id ASC LIMIT ?");
      expect(call.values).toContain(500);
      expect(call.values.at(-1)).toBe(10000);
    }
  });
});
