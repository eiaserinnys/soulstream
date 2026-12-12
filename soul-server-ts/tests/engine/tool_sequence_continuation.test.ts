import { describe, expect, it } from "vitest";

import { appendContinuationReceipt } from "../../src/engine/continuation_receipt.js";

const toolName = "mcp__soulstream__run_tool_sequence";
const input = { card_id: "#2112", card_version: 12, steps: [{ id: "spec", tool: "seal_spec" }, { id: "now", tool: "update_card_now" }] };
const worktreeId = "44444444-4444-4444-8444-444444444444";
const sha256 = "b".repeat(64);
const structured = {
  ok: false,
  sequence_id: "sequence-1",
  completed: 3,
  total: 4,
  stopped_at: { id: "now", tool: "update_card_now", status: "failed", code: "CARD_VERSION_CONFLICT", message: "판이 바뀌었습니다" },
  card: { id: "card-1", version: 14, status: "running" },
  steps: [
    { id: "spec", tool: "seal_spec", status: "ok", output: { sha256, exit_code: 0, stdout: "x".repeat(500) } },
    { id: "wt", tool: "create_worktree", status: "ok", output: { worktreeId, path: "/tmp/wt" } },
    { id: "impl", tool: "create_agent_session", status: "ok", output: { agent_session_id: "child-session-1", status: "running" } },
    { id: "now", tool: "update_card_now", status: "failed", error: { code: "CARD_VERSION_CONFLICT", message: "판이 바뀌었습니다" } },
  ],
};

describe("run_tool_sequence continuation receipt", () => {
  it("keeps the key values of successful steps and the stopped step", () => {
    const value = [{ type: "text", text: `묶음 실행 실패: 4단계 중 3단계 성공\n${JSON.stringify(structured)}` }];
    const prompt = appendContinuationReceipt("이어서", [{ toolName, input, result: { value } }]);
    for (const expected of [sha256, worktreeId, "child-session-1", "카드 판 14", "now(update_card_now)", "failed"]) {
      expect(prompt).toContain(expected);
    }
    expect(appendContinuationReceipt("이어서", [{ toolName, input, result: { value: JSON.stringify(structured) } }])).toContain(worktreeId);
  });

  it("asks to verify what was applied when the sequence has no result", () => {
    const prompt = appendContinuationReceipt("이어서", [{ toolName, input }]);
    expect(prompt).toContain("반영 확인 필요");
    expect(prompt).toContain("spec(seal_spec)");
  });
});
