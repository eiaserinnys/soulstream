import { invalidCardRequest, type CardItem } from "./card_item_rules.js";

export type LastUserInstruction = { commentId: string; at: string };

/** 마지막 사용자 지시 뒤에 다시 보고한 항목이 없으면 검수 요청이나 완료를 거절한다. */
export function assertFollowupReported(
  items: readonly CardItem[],
  lastInstruction: LastUserInstruction | null,
  target: "review" | "done",
): void {
  if (lastInstruction === null || items.length === 0) return;
  const instructionAt = Date.parse(lastInstruction.at);
  if (items.some((item) => item.reportedAt !== null && Date.parse(item.reportedAt) > instructionAt)) return;
  const action = target === "done" ? "완료로 옮길" : "검수를 요청할";
  invalidCardRequest(
    `마지막 사용자 지시(커멘트 ${lastInstruction.commentId}, ${lastInstruction.at}) 뒤에 다시 보고한 확인 항목이 없어 ${action} 수 없습니다. `
    + "그 지시로 바뀐 항목을 report_card_item(state: done)으로 다시 보고하고, 눈으로 보는 항목(eye, taste)에는 새 캡처나 링크를 evidence로 붙이세요. "
    + `맞는 항목이 없으면 add_card_item(from_comment_id: ${lastInstruction.commentId})으로 더해 보고한 뒤 다시 부르세요.`,
  );
}
