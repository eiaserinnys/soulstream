import type { AdmittedAttachmentInput } from "../attachments/attachment_input_admission.js";
import { CARD_STATUS_LABELS } from "@soulstream/wire-schema/card-status-labels";
import type { CardMutationChange } from "./card_control_plane_service.js";
import type { CardMutationResult } from "./control_plane/card_types.js";
import type { CardStatus } from "@soulstream/wire-schema";
import type { CardItemState } from "./card_item_rules.js";
import type { SessionDeliveryRow } from "@soulstream/wire-schema/session-delivery";

export type CardChangeDelivery = { preparedAttachments?: AdmittedAttachmentInput; deliveryId:string; actorKind:string; actorSessionId:string | null; registeredRow?:SessionDeliveryRow; verification?:{cardId:string;version:number;generation:string|null;wakeAt:string} };
export type CardCommentNotificationDetails = { itemTarget?:{id:number;title:string;state:CardItemState;confirmed:boolean}; confirmedItemIds?:number[] };
export const cardItemStateLabels:Record<CardItemState,string>={todo:"아직",doing:"하는 중",done:"결과 있음",dropped:"뺌"};
const cardCommentInstruction="수정 지시면 항목을 하는 중으로 알리고 카드를 진행 중으로 옮긴 뒤 진행한다. 질문이면 답 커멘트만 남긴다.";

/** 답과 되묻기의 전달 대상. 배달 시점 카드의 현재 담당이 있으면 그 세션, 없으면 질문을 만든 세션이다. */
export function cardQuestionDeliveryTarget(card:{assignee_session_id:string|null},question:{session_id:string|null}):string|null {
  return card.assignee_session_id ?? question.session_id;
}

/** 선택 답은 고른 안과 덧붙임을, 글 답은 글 자체를 전달한다. 덧붙임이 없으면 answer와 selected_option이 같다. */
export function buildCardQuestionAnswerNotice(card:{id:string;title:string;status:string},
  question:{id:string;text:string;title?:string|null;answer:string;selected_option?:string|null}):string {
  const lines=[`[카드 질문 답변] 카드 「${card.title}」(${card.id})`,
    `질문: ${question.title ?? question.text}`,
    `질문 ID: ${question.id}`];
  if (question.selected_option != null) {
    lines.push(`고른 안: ${question.selected_option}`);
    lines.push(`덧붙임: ${question.answer === question.selected_option ? "없음" : question.answer}`);
  } else lines.push(`글 답: ${question.answer}`);
  lines.push(`카드 상태: ${CARD_STATUS_LABELS[card.status as CardStatus]}`);
  return lines.join("\n");
}

/** 되묻기는 열린 질문, 덧붙이기는 닫힌 질문의 글타래에 사용자가 남긴 글을 담당 세션에 전달한다. */
export function buildCardQuestionThreadNotice(card:{id:string;title:string;status:string},
  question:{id:string;text:string;title?:string|null;answer?:string|null;selected_option?:string|null},body:string):string {
  const open=question.answer==null;
  const lines=[`${open?"[카드 질문 되묻기]":"[카드 질문 덧붙임]"} 카드 「${card.title}」(${card.id})`,
    `질문: ${question.title ?? question.text}`,
    `질문 ID: ${question.id}`];
  if (!open) {
    lines.push(`받은 답: ${question.selected_option != null ? `고른 안: ${question.selected_option}` : `글 답: ${question.answer}`}`);
    if (question.selected_option != null && question.answer !== question.selected_option) lines.push(`덧붙임: ${question.answer}`);
  }
  lines.push(open ? `되물은 글: ${body}` : `덧붙인 글: ${body}`);
  lines.push(`질문은 ${open ? "아직 열려" : "닫혀"} 있습니다. 카드 상태는 ${CARD_STATUS_LABELS[card.status as CardStatus]}입니다.`);
  lines.push(open
    ? `add_card_comment에 mode="reply", question_id="${question.id}"를 붙여 답하세요.`
    : `답이 필요하면 add_card_comment에 mode="reply", question_id="${question.id}"를 붙여 답하세요.`);
  if (open) lines.push(`필요하면 ask_card_question에 question_id="${question.id}"를 붙여 질문을 제자리에서 고치세요.`);
  return lines.join("\n");
}

type CardChangeNotificationChange = Omit<CardMutationChange,"result"> & {
  result: Pick<CardMutationResult,"operation" | "idempotent">;
};

/** Uses transaction-captured state, rather than a newer read or the comment's spoken author projection. */
export function buildCardChangeNotification(change:CardChangeNotificationChange,comment?:Record<string,unknown>,fallbackSessionId?:string | null,
  details?:CardCommentNotificationDetails) {
  if (change.result.operation.operation_type === "execute_card" || change.result.idempotent || !change.committedCard) return null;
  const {result,committedCard:card,previousStatus,previousAssigneeSessionId}=change;
  const op=result.operation;
  const kind=op.operation_type === "add_card_comment" ? "comment" : "state";
  const sessionId=previousAssigneeSessionId ?? (kind === "comment" ? fallbackSessionId : null);
  // A session that just ran into its quota gains nothing from the block itself, and a limit resume
  // already delivered the wake-up message; either one would only run it back into the same limit.
  if (kind === "state" && op.actor_kind === "system" && ((card.status === "blocked" && (card.blocked_kind === "limit" || card.blocked_kind === "no_report"))
    || (op.operation_type === "resume_card" && card.status === "running"))) return null;
  if (!sessionId || op.actor_session_id === sessionId || kind === "state" && (card.status === "done" || card.status === "on_hold" && previousStatus !== "running")) return null;
  const actor=op.actor_kind === "user" ? "사용자" : op.actor_session_id ? `세션 ${op.actor_session_id}` : op.actor_kind === "system" ? "시스템" : op.actor_kind;
  const target=`카드 「${card.title}」(${card.id})`;
  let text:string;
  if (kind === "comment") {
    if (!comment || comment.author_kind !== "user" || comment.delivered_at) return null;
    text=`[카드 커멘트] ${actor}가 ${target}에 커멘트를 남겼습니다: ${String(comment.body)}`;
    text+=`\n커멘트 ID: ${String(comment.id ?? op.payload_json.comment_id ?? "")}`;
    text+=`\n카드 상태: ${CARD_STATUS_LABELS[card.status]}`;
    if (details?.itemTarget) {
      const itemStatus=details.itemTarget.confirmed ? "사용자 확인" : cardItemStateLabels[details.itemTarget.state];
      text+=`\n대상 항목: ${details.itemTarget.id}번 ${details.itemTarget.title} (지금 ${itemStatus})`;
    }
    if (details?.confirmedItemIds?.length) text+=`\n그동안 확인한 항목: ${details.confirmedItemIds.map(id=>`${id}번`).join(", ")}`;
    text+=`\n${cardCommentInstruction}`;
  } else {
    if (!previousStatus || previousStatus === card.status) return null;
    const ending = card.status === "on_hold" ? "로" : "으로";
    text=`${actor}가 ${target}를 ${CARD_STATUS_LABELS[previousStatus]}→${CARD_STATUS_LABELS[card.status]}${ending} 변경했습니다`;
    if (op.reason) text+=`: ${op.reason}`;
  }
  return {sessionId,text,deliveryId:`card:${card.id}:${kind}:${op.id}:${sessionId}`,actorKind:op.actor_kind,actorSessionId:op.actor_session_id};
}
