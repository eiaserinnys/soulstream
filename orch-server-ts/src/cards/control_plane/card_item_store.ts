import type { RepositorySql } from "./card_types.js";
import type { CardItemSource } from "../card_item_rules.js";
import type { LastUserInstruction } from "../card_followup_gate.js";

export async function readCardItemSourceTx(
  sql: RepositorySql,
  cardId: string,
  commentId: string,
): Promise<CardItemSource | null> {
  const row = (await sql<{ id: string; kind: "comment" | "spoken"; created_at: Date }[]>`
    SELECT id,kind,created_at FROM card_comments
    WHERE card_id=${cardId} AND id=${commentId} AND author_kind='user' AND kind IN ('comment','spoken')
  `)[0];
  return row ? { commentId: row.id, kind: row.kind, at: row.created_at.toISOString() } : null;
}

/** 카드에 남은 사용자 지시(커멘트, 채팅 직접 글, 후속 지시) 가운데 가장 늦은 글을 읽는다. 질문 글타래 글은 뺀다. */
export async function readLastUserInstructionTx(sql: RepositorySql, cardId: string): Promise<LastUserInstruction | null> {
  const row = (await sql<{ id: string; created_at: Date }[]>`
    SELECT id, created_at FROM card_comments
    WHERE card_id=${cardId} AND author_kind='user' AND kind IN ('comment','spoken') AND question_id IS NULL
    ORDER BY created_at DESC, id DESC LIMIT 1
  `)[0];
  return row ? { commentId: row.id, at: row.created_at.toISOString() } : null;
}

export async function hasUserInputAfterLastReplyTx(sql: RepositorySql, cardId: string): Promise<boolean> {
  const row = (await sql<{ has_user_input: boolean }[]>`
    WITH last_reply AS (
      SELECT MAX(created_at) AS at FROM card_comments
      WHERE card_id=${cardId} AND question_id IS NULL AND author_kind='agent' AND kind='comment'
    )
    SELECT EXISTS (
      SELECT 1 FROM last_reply
      WHERE EXISTS (
        SELECT 1 FROM card_comments c
        WHERE c.card_id=${cardId} AND c.question_id IS NULL AND c.author_kind='user' AND c.kind IN ('comment','spoken')
          AND (last_reply.at IS NULL OR c.created_at > last_reply.at)
      ) OR EXISTS (
        SELECT 1 FROM card_questions q
        WHERE q.card_id=${cardId} AND q.answer IS NOT NULL
          AND (last_reply.at IS NULL OR q.answered_at > last_reply.at)
      )
    ) AS has_user_input
  `)[0];
  return row?.has_user_input === true;
}

/** 질문 글타래 안에서 사용자의 마지막 글 뒤에 담당 답이 아직 없을 때만 참이다. */
export async function hasQuestionThreadUserInputAfterLastReplyTx(sql: RepositorySql, cardId: string, questionId: string): Promise<boolean> {
  const row = (await sql<{ has_user_input: boolean }[]>`
    WITH last_reply AS (
      SELECT MAX(created_at) AS at FROM card_comments
      WHERE card_id=${cardId} AND question_id=${questionId} AND author_kind='agent' AND kind='comment'
    )
    SELECT EXISTS (
      SELECT 1 FROM last_reply
      WHERE EXISTS (
        SELECT 1 FROM card_comments c
        WHERE c.card_id=${cardId} AND c.question_id=${questionId} AND c.author_kind='user' AND c.kind IN ('comment','spoken')
          AND (last_reply.at IS NULL OR c.created_at > last_reply.at)
      )
    ) AS has_user_input
  `)[0];
  return row?.has_user_input === true;
}
