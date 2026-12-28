import type { FolderOperationActorKind } from "@soulstream/mcp-contract";
import type { CardRow } from "./control_plane/card_types.js";
import type { CardStatus } from "@soulstream/wire-schema";
import type { CardOwnerSession } from "./card_dispatch_repository.js";
import { cardItemStateLabels } from "./card_change_notification.js";
import { isMachineClosedCard } from "./card_item_rules.js";
import { CARD_NOTICE_TAGS, CARD_NOTICE_LEAD } from "../../../packages/wire-schema/src/conversation_visibility.js";

type NoticeCard = Pick<CardRow, "id" | "number" | "title">;

export function selectCardBoardNotice({operationType, actorKind, previousStatus, committed, payload}: {
  operationType: string; actorKind: FolderOperationActorKind; previousStatus?: CardStatus; committed: CardRow;
  payload?: Readonly<Record<string, unknown>>;
}): "blocked" | "question" | "review" | "done" | null {
  if (committed.archived) return null;
  if (operationType === "ask_card_question") return payload?.is_update === true ? null : "question";
  if (operationType !== "set_card_status") return null;
  if (previousStatus !== "blocked" && committed.status === "blocked"
      && (actorKind === "agent" || (actorKind === "system"
        && (committed.blocked_kind === "limit" || committed.blocked_kind === "no_report")))) return "blocked";
  if (previousStatus !== committed.status && (committed.status === "review" || committed.status === "supervisor_review")) return "review";
  if (previousStatus !== "done" && committed.status === "done") return "done";
  return null;
}

export function buildCardBlockedNotice(
  card: Pick<CardRow, "id" | "number" | "title" | "blocked_detail" | "blocked_kind" | "assignee_session_id" | "node_id" | "assignee_agent_id" | "model_preset">,
  owner: Pick<CardOwnerSession, "node_id" | "agent_id" | "model_preset"> & { termination_reason?: string | null } | null,
): string {
  if (card.blocked_kind === "no_report" && owner?.termination_reason === "auth_required") {
    return `${CARD_NOTICE_TAGS[0]}${CARD_NOTICE_LEAD}${card.number} 「${card.title}」(${card.id})의 제공업체 로그인이 만료되었습니다. 다시 로그인하면 자동으로 이어집니다. 기다릴 수 없을 때만 dispatch_work에 card_id와 replace_assignee=true를 보내세요.`;
  }
  const node = card.assignee_session_id ? owner?.node_id : card.node_id;
  const agent = card.assignee_session_id ? owner?.agent_id : card.assignee_agent_id;
  const model = card.assignee_session_id ? owner?.model_preset : card.model_preset;
  const reason = card.blocked_detail ?? "없음";
  const kind = card.blocked_kind ? `(${card.blocked_kind})` : "";
  const recovery = card.blocked_kind
    ? " 담당이 이어 가지 못하는 막힘입니다. 다른 모델이나 노드로 담당을 바꿔 이어 가려면 dispatch_work에 card_id와 replace_assignee=true를 보내세요."
    : "";
  return `${CARD_NOTICE_TAGS[0]}${CARD_NOTICE_LEAD}${card.number} 「${card.title}」(${card.id})가 막혔습니다. 사유: ${reason}${kind}. 담당 세션 ${card.assignee_session_id ?? "없음"}, 노드 ${node ?? "?"}, 에이전트 ${agent ?? "?"}, 모델 ${model ?? "?"}.${recovery}`;
}

export function buildCardQuestionNotice(card: NoticeCard, text: string, options: string[], questionId?: string): string {
  return `${CARD_NOTICE_TAGS[1]}${CARD_NOTICE_LEAD}${card.number} 「${card.title}」(${card.id})에 담당이 질문을 열었습니다. 질문${questionId ? ` ${questionId}` : ""}: ${text} 선택지: ${options.length ? options.join(" / ") : "없음"}. 사용자 판에 질문 장이 올라 있습니다.`;
}

export function buildCardReviewNotice(card: NoticeCard & Pick<CardRow, "now" | "items" | "status">): string {
  const items = card.items;
  const state = card.status === "supervisor_review" ? "감독 검수" : "검수 대기";
  return `${CARD_NOTICE_TAGS[2]}${CARD_NOTICE_LEAD}${card.number} 「${card.title}」(${card.id})가 ${state}가 됐습니다. 볼 것: ${card.now?.ask || card.now?.text || "없음"}. 확인 항목: ${items.length ? items.map(item => `${item.id}. ${item.title}(${cardItemStateLabels[item.state]})`).join(", ") : "없음"}.`;
}

export function buildCardDoneNotice(card: NoticeCard & Pick<CardRow, "status" | "close_when" | "items" | "completed_kind" | "completed_session_id" | "assignee_session_id">): string {
  const completedBy = isMachineClosedCard(card) ? "담당 세션(기계 확인)" : card.completed_kind === "user" ? "사람"
    : card.completed_kind === "agent" ? card.completed_session_id !== card.assignee_session_id ? "감독 세션" : "담당 세션"
    : "시스템";
  return `${CARD_NOTICE_TAGS[3]}${CARD_NOTICE_LEAD}${card.number} 「${card.title}」(${card.id})가 완료됐습니다. 완료한 쪽: ${completedBy}.`;
}
