import { describe, expect, it } from "vitest";
import { z } from "zod";
import { cardTools, type CardVerdict } from "@soulstream/mcp-contract";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { addCardItem, reportCardItem, setCardItems } from "../src/cards/card_item_rules.js";
import { serializeCardRow } from "../src/folders/folder_contracts.js";

const at = "2026-11-30T00:00:00.000Z";
const verdict: CardVerdict = { schema: 1, mode: "review", exit_code: 0, commit: "abcdef1", spec_sha256_match: true,
  ci: { state: "success", url: null }, marks: [], sealed_at: at };
const source = { commentId: "comment-1", kind: "comment" as const, at };

describe("machine card items", () => {
  it("validates close_when on creation and rejects it on existing-card dispatch", async () => {
    const schema = z.object(cardTools.create_card.config.inputSchema);
    const base = { folder_id: "folder", title: "제목", request: "요청" };
    expect(schema.parse(base).close_when).toBe("review");
    expect(schema.parse({ ...base, close_when: "machine" }).close_when).toBe("machine");
    expect(schema.safeParse({ ...base, close_when: "other" }).success).toBe(false);
    const result = await executeMcpTool({ cards: {} } as McpHostOptions, "dispatch_work",
      { card_id: "card", request: "후속", idempotency_key: "key", close_when: "machine" },
      { principal: "internal", callerSessionId: "owner", nodeId: "node" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("새 카드");
  });

  it.each([[[]], [[{ kind: "out_of_scope" as const, target: "other.ts" }]]])("projects a seal verdict", marks => {
    const [item] = setCardItems([], ["결과"], at);
    const [reported] = reportCardItem([{ ...item!, check: "machine" }], 1,
      { state: "done", result: "확인 완료", verdict: { ...verdict, marks } }, at);
    const serialized = (serializeCardRow({ items: [reported] }).items as Record<string, unknown>[])[0];
    expect(serialized).toMatchObject(marks.length
      ? { display: "reported", machinePassed: false, effectiveCheck: "eye", confirmed: null }
      : { display: "confirmed", machinePassed: true, effectiveCheck: "machine", confirmed: null });
  });

  it("does not count passed machine items toward the six unconfirmed limit", () => {
    const pending = setCardItems([], ["하나", "둘", "셋", "넷", "다섯"], at);
    const passed = reportCardItem([{ ...pending[0]!, id: 6, check: "machine" }], 6,
      { state: "done", result: "확인 완료", verdict }, at)[0]!;
    expect(addCardItem([...pending, passed, { ...passed, id: 7 }], "새 결과", source, at)).toHaveLength(8);
    const retained = reportCardItem([passed], 6, { state:"done", result:"다시 확인" }, at)[0]!;
    const reopened = reportCardItem([{ ...passed, fixOpen:1 }], 6, { state:"done", result:"다시 확인" }, at)[0]!;
    expect((serializeCardRow({items:[reopened]}).items as Record<string,unknown>[])[0]).toMatchObject({display:"reported",machinePassed:false});
    expect(retained.verdict).toBeUndefined();
    expect(reportCardItem([passed], 6, { state:"doing", check:"eye" }, at)[0]).toMatchObject({check:"eye"});
    expect(reportCardItem([passed], 6, { state:"doing", verdict }, at)[0]?.verdict).toBeUndefined();
    expect(reportCardItem([passed], 6, { state:"dropped", result:"요청 제외" }, at)[0]?.verdict).toBeUndefined();
  });

  it("rejects non-hex commits in verdict input", () => {
    const schema = z.object(cardTools.report_card_item.config.inputSchema);
    expect(schema.safeParse({ card_id: "card", item_id: 1, state: "done", verdict: { ...verdict, commit: "not-hex" } }).success).toBe(false);
  });
});
