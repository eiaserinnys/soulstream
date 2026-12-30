import { randomUUID } from "node:crypto";
import type { Action, AutomationContext, RunRow, Sql } from "../types.js";
import type { CreateLinkedCardEvent } from "./create_linked_card.js";
import { renderTemplate } from "../ast.js";

export type AskQuestionOutcome = {
  kind: "completed";
  resultRef: { questionId: string; reused: boolean };
};

export async function executeAskQuestion(input: {
  sql: Sql;
  run: RunRow;
  action: Extract<Action, { type: "ask_question" }>;
  context: AutomationContext;
  event: CreateLinkedCardEvent;
  nowMs: number;
}): Promise<AskQuestionOutcome> {
  const { sql, run, action, event } = input;
  const sourceCardId = run.card_id ?? event.cardId ?? run.subject_id;
  const [card] = await sql<{
    id: string;
    folder_id: string;
    title: string;
    number: number | null;
    assignee_session_id: string | null;
  }[]>`SELECT id,folder_id,title,number,assignee_session_id FROM cards WHERE id=${sourceCardId}`;
  if (!card) throw new Error(`카드 ${sourceCardId}를 찾을 수 없습니다`);
  const data: Record<string, unknown> = {
    ...(event.payload ?? {}),
    cardId: card.id,
    cardTitle: card.title,
    cardNumber: card.number === null ? "" : String(card.number),
    triggerId: run.trigger_id,
  };
  const title = renderTemplate(action.questionTitleTemplate, data);
  const text = renderTemplate(action.questionTextTemplate, data);
  const sessionId = action.deliverTo === "card.assignee_session" ? card.assignee_session_id : null;
  const [existing] = await sql<{ id: string }[]>`
    SELECT id FROM card_questions
    WHERE card_id=${card.id} AND answer IS NULL AND withdrawn_at IS NULL
    ORDER BY asked_at ASC, id ASC LIMIT 1`;
  if (existing) {
    return { kind: "completed", resultRef: { questionId: existing.id, reused: true } };
  }
  const questionId = randomUUID();
  await sql`
    INSERT INTO card_questions
      (id, card_id, session_id, text, options, title, kind, attachments, revision, revised_at)
    VALUES
      (${questionId}, ${card.id}, ${sessionId}, ${text}, ${sql.json(action.options)}, ${title},
       'choice', ${sql.json([])}, 1, NULL)`;
  return { kind: "completed", resultRef: { questionId, reused: false } };
}
