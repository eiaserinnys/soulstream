import { describe, expect, it, vi } from "vitest";
import type { CallToolResult, McpToolName } from "@soulstream/mcp-contract";

import { CardVersionConflict } from "../src/cards/control_plane/card_models.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpCallContext, McpHostOptions } from "../src/mcp/types.js";

const context: McpCallContext = { principal: "internal", callerSessionId: "session-1", nodeId: "node" };

const CASES = [
  ["report_card_item", { item_id: 1, state: "done", result: "완료" }, "reportCardItem"],
  ["add_card_note", { text: "노트" }, "addCardNote"],
  ["update_card_brief", { brief: "요약" }, "updateCardBrief"],
  ["request_card_review", { ask: "확인해 주세요", report: "보고" }, "requestCardReview"],
  ["update_card_now", { now: "반영 중", turn: "agent" }, "updateCardNow"],
] as const;

function harness() {
  const card = { id: "card-1", folder_id: "folder-1", title: "카드", status: "running", version: 3 };
  const detail = { card, reports: [], questions: [], comments: [], sessions: [], descendantSessions: [], notes: [], nowHistory: [] };
  const mutation = { snapshot: { folder: { id: "folder-1" }, card }, operation: { id: "op-1", target_kind: "card", target_id: "card-1" } };
  const service = {
    getCard: vi.fn().mockResolvedValue(detail), projectCards: vi.fn(async (rows: unknown) => rows),
    reportCardItem: vi.fn().mockResolvedValue(mutation), addCardNote: vi.fn().mockResolvedValue({ id: "note-1" }),
    updateCardBrief: vi.fn().mockResolvedValue(mutation), requestCardReview: vi.fn().mockResolvedValue(mutation),
    updateCardNow: vi.fn().mockResolvedValue(mutation),
  };
  const options = { cards: { cardServiceProvider: async () => service,
    provider: { listFolders: async () => [{ id: "folder-1" }] },
    resolveAccess: () => ({ restricted: false, allowedFolderIds: [] }) } } as unknown as McpHostOptions;
  const call = (name: McpToolName, args: Record<string, unknown>): Promise<CallToolResult> =>
    executeMcpTool(options, name, { card_id: "card-1", caller_session_id: "session-1", ...args }, context);
  return { service, call };
}

describe("card MCP expected_version", () => {
  it.each(CASES)("%s passes expected_version to the service and reports a conflict", async (name, args, method) => {
    const h = harness();
    const result = await h.call(name, { ...args, expected_version: 7 });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(h.service[method]).toHaveBeenLastCalledWith(expect.objectContaining({ expectedVersion: 7 }));

    h.service[method].mockRejectedValueOnce(new CardVersionConflict("card", "card-1", 7, 9, 1));
    const conflict = await h.call(name, { ...args, expected_version: 7 });
    expect(conflict.isError).toBe(true);
    expect(conflict.structuredContent).toMatchObject({ code: "CARD_VERSION_CONFLICT" });
  });

  it.each(CASES)("%s behaves as before without expected_version", async (name, args, method) => {
    const h = harness();
    const result = await h.call(name, { ...args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const input = h.service[method].mock.lastCall![0] as Record<string, unknown>;
    if (name === "update_card_brief") expect(input.expectedVersion).toBe(3);
    else expect(input).not.toHaveProperty("expectedVersion");
  });
});
