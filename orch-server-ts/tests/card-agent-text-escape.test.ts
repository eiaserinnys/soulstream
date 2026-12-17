import { describe, expect, it, vi } from "vitest";
import type { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { executeCardOperation } from "../src/cards/card_operations.js";

const agent = { actorKind: "agent" as const, actorSessionId: "session-a" };
const user = { actorKind: "user" as const, actorSessionId: null, actorUserId: "director" };
const escaped = "\\uD55C";

function fakeService() {
  const addCardNote = vi.fn(async () => ({ id: "note-1" }));
  const reportCardItem = vi.fn(async () => ({
    idempotent: false,
    operation: { target_kind: "card", target_id: "card-1" },
    snapshot: { folder: { id: "folder-1" }, card: { id: "card-1" } },
  }));
  return {
    service: { addCardNote, reportCardItem } as unknown as CardControlPlaneService,
    addCardNote,
    reportCardItem,
  };
}

describe("에이전트 카드 글의 유니코드 이스케이프 거절", () => {
  it("에이전트 노트에 한글 유니코드 이스케이프가 있으면 거절한다", async () => {
    const { service, addCardNote } = fakeService();
    await expect(executeCardOperation(service, "add_card_note", { idempotencyKey: "k-1", text: escaped }, "card-1", agent))
      .rejects.toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST", message: expect.stringContaining("글자를 그대로") });
    expect(addCardNote).not.toHaveBeenCalled();
  });

  it("에이전트 항목 결과에 한글 유니코드 이스케이프가 있으면 거절한다", async () => {
    const { service, reportCardItem } = fakeService();
    await expect(executeCardOperation(service, "report_card_item", { idempotencyKey: "k-2", itemId: 1, state: "done", result: escaped }, "card-1", agent))
      .rejects.toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST", message: expect.stringContaining("글자를 그대로") });
    expect(reportCardItem).not.toHaveBeenCalled();
  });

  it("인라인 코드 안의 같은 글은 통과한다", async () => {
    const { service, addCardNote } = fakeService();
    const text = `\`${escaped}\``;
    await executeCardOperation(service, "add_card_note", { idempotencyKey: "k-3", text }, "card-1", agent);
    expect(addCardNote).toHaveBeenCalledWith(expect.objectContaining({ text }));
  });

  it("사용자 actor의 같은 글은 통과한다", async () => {
    const { service, addCardNote } = fakeService();
    await executeCardOperation(service, "add_card_note", { idempotencyKey: "k-4", text: escaped }, "card-1", user);
    expect(addCardNote).toHaveBeenCalledWith(expect.objectContaining({ text: escaped }));
  });

  it("한글을 그대로 쓴 글과 코드값 0x80 미만의 이스케이프는 통과한다", async () => {
    const { service, addCardNote } = fakeService();
    const text = "한글 글자 \\u0041";
    await executeCardOperation(service, "add_card_note", { idempotencyKey: "k-5", text }, "card-1", agent);
    expect(addCardNote).toHaveBeenCalledWith(expect.objectContaining({ text }));
  });
});
