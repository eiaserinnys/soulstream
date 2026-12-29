import { detached } from "./detached_session.js";
import type { CardStatus } from "@soulstream/wire-schema";
import type { SessionDeliveryRow } from "@soulstream/wire-schema/session-delivery";
import { buildCanonicalDeliveryPayload } from "@soulstream/wire-schema/delivery";
import { SessionDeliveryLookupRepository } from "../control_plane/repositories/session_delivery_lookup_repository.js";
import { registerSessionDelivery } from "../control_plane/repositories/session_delivery_relation_repository.js";
import type { SqlClient as DeliverySqlClient } from "../control_plane/control_plane_types.js";
import { readCardBoardSessions } from "../session/card_board_connections.js";
import { recordSteeringDeliveryInvoker } from "../session/steering_delivery_invoker.js";
import { buildCardBlockedNotice, buildCardDoneNotice, buildCardQuestionNotice, buildCardReviewNotice, selectCardBoardNotice } from "./card_board_notice.js";
import { cardChangeDeliveryRegistration, cardChangeIntervenePayload } from "./card_change_delivery.js";
import { buildCardChangeNotification, buildCardQuestionAnswerNotice, buildCardQuestionThreadNotice, cardQuestionDeliveryTarget, type CardChangeDelivery } from "./card_change_notification.js";
import { buildDependencyReleaseNotices, mayMeetDependency, newlyMeetsDependency } from "./card_dependency_release.js";
import { readLatestDispatchedSessionId, readOwnerSession, readStartedDependents } from "./card_dispatch_repository.js";
import { readCardDispatchSettings } from "./card_dispatch_settings.js";
import { CardRepositoryRead } from "./control_plane/card_repository_read.js";
import type { CardRow, FolderOperationRow, RepositorySql, SqlClient } from "./control_plane/card_types.js";

import { refuseRepeatedAnswer, type PersonalDecision } from "./personal_answer.js";
import { fireCardLinksTx, type CardLinkQueueTarget } from "./card_links.js";

export type CardNoticeKind = "comment" | "state" | "question-comment" | "answer" | "personal-answer" | "dependencies-met" | "board";
export type RegisteredCardNotice = {
  kind: CardNoticeKind;
  sessionId: string;
  text: string;
  commentId: string | null;
  delivery: CardChangeDelivery & { registeredRow: SessionDeliveryRow };
};
export type CardNoticeChange = {
  operation: FolderOperationRow;
  previousStatus?: CardStatus;
  previousAssigneeSessionId?: string | null;
  committedCard?: CardRow;
  personal?: PersonalDecision;
  requireSteeringAttribution?: boolean;
};
type PlannedNotice = Omit<RegisteredCardNotice, "delivery"> & { delivery: CardChangeDelivery };
type QuestionRow = { id: string; session_id: string | null; text: string; title: string | null; answer: string | null; selected_option: string | null };

export async function registerCardCreatedNoticeTx(sql: RepositorySql,
  card: Pick<CardRow, "id" | "number" | "title">, creatorSessionId: string | null) {
  const deliverySql = sql as unknown as DeliverySqlClient;
  const targetSessionId = await new SessionDeliveryLookupRepository(deliverySql).coordinatorSessionId();
  if (!targetSessionId || creatorSessionId === targetSessionId) return;
  if (creatorSessionId) {
    const [linked] = await sql`SELECT 1 FROM cards c JOIN card_links l
      ON l.from_card_id=c.id OR l.to_card_id=c.id WHERE c.assignee_session_id=${creatorSessionId} LIMIT 1`;
    if (linked) return;
  }

  const deliveryId = `card:${card.id}:created`;
  const source = "card_created";
  const text = `[카드 생성] #${card.number ?? card.id} ${card.title}\n상세 내용은 get_card에서 확인하세요.`;
  await registerSessionDelivery(deliverySql, {
    deliveryId, targetSessionId, intent: "durable_next_turn", source, producerKind: "card", producerId: card.id,
    relationKey: deliveryId, completionId: deliveryId,
    ...buildCanonicalDeliveryPayload({ text, user: "system", callerInfo: { source: "system" }, source, completionId: deliveryId, relationKey: deliveryId }),
  });
}

/** Writes this mutation's card notices into the delivery ledger in the mutation's own transaction. */
export async function registerCardNoticesTx(sql: RepositorySql, change: CardNoticeChange) {
  const card = change.committedCard;
  let queueTargets: CardLinkQueueTarget[] = [];
  if (!change.personal && card && change.previousStatus !== undefined && change.previousStatus !== card.status
    && ["review", "done", "cancelled", "blocked"].includes(card.status)) {
    queueTargets = await fireCardLinksTx(sql, card, change.operation);
  }
  const registered: RegisteredCardNotice[] = [];
  for (const notice of await planCardNoticesTx(sql, change)) {
    if (await detached(sql,change.operation.target_id,notice.sessionId)) continue;
    const parsed = cardChangeIntervenePayload(notice.sessionId, notice.text, notice.delivery);
    if (!parsed.ok) throw new Error(parsed.message);
    const operation = change.operation;
    const { row, conflict, inserted } = await registerSessionDelivery(sql as unknown as DeliverySqlClient, cardChangeDeliveryRegistration(parsed.value), false,
      notice.kind === "answer" || notice.kind === "personal-answer" ? (tx, id) => recordSteeringDeliveryInvoker(tx, id, {
        actorUserId: operation.actor_user_id,
        actorSessionId: operation.actor_session_id,
      }, !!change.personal || change.requireSteeringAttribution) : undefined);
    if (change.personal?.kind === "send" && (conflict || !inserted)) refuseRepeatedAnswer(change.personal);
    registered.push({ ...notice, delivery: { ...notice.delivery, registeredRow: row } });
  }
  return { deliveries: registered, queueTargets };
}

async function planCardNoticesTx(sql: RepositorySql, change: CardNoticeChange): Promise<PlannedNotice[]> {
  const { operation: op, committedCard: card, previousStatus, previousAssigneeSessionId } = change;
  if (!card) return [];
  if (change.personal) {
    if (change.personal.kind !== "send") return [];
    const { sessionId, text, deliveryId } = change.personal.delivery;
    return [{ kind: "personal-answer", sessionId, text, commentId: null,
      delivery: { deliveryId, actorKind: "user", actorSessionId: null } }];
  }
  const notificationChange = { result: { operation: op, idempotent: false }, previousStatus, previousAssigneeSessionId, committedCard: card };
  const payload = op.payload_json;
  const actor = { actorKind: op.actor_kind, actorSessionId: op.actor_session_id };
  const notices: PlannedNotice[] = [];
  const commentId = String(payload.comment_id ?? "");
  const comment = op.operation_type === "add_card_comment" ? await readComment(sql, card.id, commentId) : undefined;
  const threadQuestion = comment?.author_kind === "user" && comment.question_id != null
    ? await readQuestion(sql, card.id, String(comment.question_id)) : undefined;
  const fallback = comment && !previousAssigneeSessionId ? await existingSessionId(sql, await readLatestDispatchedSessionId(sql, card.id)) : null;
  let notification = threadQuestion ? null : buildCardChangeNotification(notificationChange, comment, fallback);
  if (notification && comment?.author_kind === "user") {
    const itemId = comment.item_id == null ? undefined : Number(comment.item_id);
    const itemTarget = itemId === undefined ? undefined : card.items?.find(item => item.id === itemId);
    const confirmedItemIds = await new CardRepositoryRead(sql as unknown as SqlClient).listConfirmedItemsSinceLastCommentDelivery(card.id, op.created_at);
    notification = buildCardChangeNotification(notificationChange, comment, fallback, {
      ...(itemTarget ? { itemTarget: { id: itemTarget.id, title: itemTarget.title, state: itemTarget.state, confirmed: itemTarget.confirmed !== null } } : {}), confirmedItemIds,
    });
  }
  const answeredQuestion = op.operation_type === "answer_card_question" ? await readQuestion(sql, card.id, String(payload.question_id)) : undefined;
  const answerTargetSessionId = answeredQuestion ? cardQuestionDeliveryTarget(card, answeredQuestion) : null;
  const answerTarget = await existingSessionId(sql, answerTargetSessionId);
  const mergeAnswer = notification !== null && answerTargetSessionId !== null && answerTargetSessionId === notification.sessionId;
  if (notification && !mergeAnswer)
    notices.push({ kind: comment ? "comment" : "state", sessionId: notification.sessionId, text: notification.text, commentId: comment ? commentId : null, delivery: notification });
  if (threadQuestion && comment) {
    const threadTarget = cardQuestionDeliveryTarget(card, threadQuestion);
    if (threadTarget) notices.push({ kind: "question-comment", sessionId: threadTarget, commentId,
      text: buildCardQuestionThreadNotice(card, threadQuestion, String(comment.body)),
      delivery: { deliveryId: `card:${card.id}:question-comment:${op.id}:${threadTarget}`, ...actor } });
  }
  if (answeredQuestion && answerTarget) {
    const answer = buildCardQuestionAnswerNotice(card, { ...answeredQuestion, answer: String(answeredQuestion.answer) });
    notices.push(mergeAnswer
      ? { kind: "answer", sessionId: answerTarget, text: `${notification!.text}\n${answer}`, commentId: null, delivery: notification! }
      : { kind: "answer", sessionId: answerTarget, text: answer, commentId: null, delivery: { deliveryId: `card:${card.id}:answer:${op.id}:${answerTarget}`, ...actor } });
  }
  notices.push(...await dependencyNotices(sql, card, previousStatus));
  notices.push(...await boardNotices(sql, op, card, previousStatus));
  return notices;
}

const systemActor = { actorKind: "system", actorSessionId: null };

async function dependencyNotices(sql: RepositorySql, card: CardRow, previousStatus: CardStatus | undefined): Promise<PlannedNotice[]> {
  if (!mayMeetDependency(previousStatus, card.status)) return [];
  const notices = buildDependencyReleaseNotices(await readStartedDependents(sql, card.id));
  if (!notices.length) return [];
  const settings = await readCardDispatchSettings(sql as unknown as SqlClient);
  if (!newlyMeetsDependency(previousStatus, card.status, settings.reviewMeetsDependency)) return [];
  return notices.map(notice => ({
    kind: "dependencies-met", sessionId: notice.sessionId, text: notice.text, commentId: null,
    delivery: { deliveryId: notice.deliveryId, ...systemActor },
  }));
}

async function boardNotices(sql: RepositorySql, op: FolderOperationRow, card: CardRow, previousStatus: CardStatus | undefined): Promise<PlannedNotice[]> {
  const payload = op.payload_json;
  const kind = selectCardBoardNotice({ operationType: op.operation_type, actorKind: op.actor_kind, previousStatus, committed: card, payload });
  if (!kind) return [];
  let text: string | null;
  if (kind === "blocked") {
    const owner = card.assignee_session_id ? await readOwnerSession(sql, card.assignee_session_id) : null;
    const autoResume = card.blocked_kind === "limit" && card.limit_resume_session_id === card.assignee_session_id ? card.limit_resume_at : null;
    text = autoResume ? null : buildCardBlockedNotice(card, owner);
  } else if (kind === "question") {
    const question = typeof payload.text === "string" ? (await sql<{ id: string }[]>`SELECT id FROM card_questions
      WHERE card_id=${card.id} AND answer IS NULL AND withdrawn_at IS NULL
        AND session_id IS NOT DISTINCT FROM ${op.actor_session_id} AND text=${payload.text}
      ORDER BY asked_at DESC,id DESC LIMIT 1`)[0] : undefined;
    text = buildCardQuestionNotice(card, payload.text as string, payload.options as string[], question?.id);
  } else if (kind === "review") text = buildCardReviewNotice(card);
  else text = buildCardDoneNotice(card);
  if (text === null) return [];
  const notices: PlannedNotice[] = [];
  for (const sessionId of await readCardBoardSessions(sql, card.id)) {
    if (sessionId === card.assignee_session_id || sessionId === op.actor_session_id) continue;
    notices.push({ kind: "board", sessionId, text, commentId: null, delivery: { deliveryId: `card-${kind}:${card.id}:${op.id}:${sessionId}`, ...systemActor } });
  }
  return notices;
}

async function readComment(sql: RepositorySql, cardId: string, commentId: string): Promise<Record<string, unknown> | undefined> {
  return (await sql<Record<string, unknown>[]>`SELECT * FROM card_comments WHERE card_id=${cardId} AND id=${commentId} AND kind<>'note'`)[0];
}

async function readQuestion(sql: RepositorySql, cardId: string, questionId: string): Promise<QuestionRow | undefined> {
  return (await sql<QuestionRow[]>`SELECT id,session_id,text,title,answer,selected_option FROM card_questions WHERE card_id=${cardId} AND id=${questionId}`)[0];
}

async function existingSessionId(sql: RepositorySql, sessionId: string | null): Promise<string | null> {
  if (!sessionId) return null;
  return (await sql<{ session_id: string }[]>`SELECT session_id FROM sessions WHERE session_id=${sessionId}`)[0]?.session_id ?? null;
}
