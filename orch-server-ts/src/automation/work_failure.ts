import { automationContextSchema, type AutomationContext, type Sql } from "./types.js";
import { buildWorkFailedDedupeKey, buildWorkFailedDistinctKey, emitAutomationEventTx } from "./outbox.js";
import { resolveSessionTurnAutomationContext } from "./turn_context.js";
import {
  emitCardAdviceRecordedTx,
  emitCardReviewOutcomeTx,
  emitCardReviewRequestedTx,
} from "./review_loop.js";
import { isAssigneeError } from "../cards/card_assignee_error.js";

function isRunning(status: string): boolean {
  switch (status) {
    case "running":
      return true;
    default:
      return false;
  }
}

export type WorkFailure = {
  sessionId: string;
  terminationEventId: string;
  terminationReason: string;
  terminationDetail: string | null;
  attemptId?: string;
  distinctBy: string;
};

export function classifyWorkFailure(session: Readonly<Record<string, unknown>>): WorkFailure | null {
  if (!isAssigneeError(session) || session.termination_reason === "auth_required") return null;
  const sessionId = typeof session.session_id === "string" ? session.session_id : "";
  const eventId = Number(session.termination_event_id);
  if (!sessionId || !Number.isSafeInteger(eventId) || eventId <= 0) return null;
  const terminationEventId = String(eventId);
  const detail = typeof session.termination_detail === "string"
    ? session.termination_detail.slice(0, 200)
    : null;
  const attemptId = session.attempt_id === undefined || session.attempt_id === null || session.attempt_id === ""
    ? undefined
    : String(session.attempt_id);
  return {
    sessionId,
    terminationEventId,
    terminationReason: String(session.termination_reason ?? ""),
    terminationDetail: detail,
    ...(attemptId === undefined ? {} : { attemptId }),
    distinctBy: buildWorkFailedDistinctKey(sessionId, terminationEventId),
  };
}

export function workFailurePayload(failure: WorkFailure): Record<string, unknown> {
  return {
    session_id: failure.sessionId,
    termination_event_id: failure.terminationEventId,
    termination_reason: failure.terminationReason,
    termination_detail: failure.terminationDetail,
    terminationKey: failure.distinctBy,
    ...(failure.attemptId === undefined ? {} : { attempt_id: failure.attemptId }),
  };
}

export function readAutomationContext(value: unknown): AutomationContext | null {
  const parsed = automationContextSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export async function automationTablesAvailable(sql: Sql): Promise<boolean> {
  try {
    const [row] = await sql<{ ok: boolean }[]>`SELECT to_regclass('automation_events') IS NOT NULL AS ok`;
    return Boolean(row?.ok);
  } catch {
    return false;
  }
}

type CardEventTarget = {
  id: string;
  folder_id: string;
  status: string;
  automation_context?: unknown;
  assignee_kind?: string | null;
  assignee_session_id?: string | null;
  outcome?: string | null;
  external_refs?: unknown;
};

async function resolveActorTurnContext(sql: Sql, sessionId: string): Promise<AutomationContext | null> {
  const resolved = await resolveSessionTurnAutomationContext(sql, sessionId);
  return resolved ? { ...resolved, hop: resolved.hop + 1 } : null;
}

async function resolveWorkFailureContext(
  sql: Sql,
  sessionId: string,
  cardContext: unknown,
): Promise<AutomationContext | null> {
  const resolved = await resolveSessionTurnAutomationContext(sql, sessionId);
  if (resolved) return { ...resolved, hop: resolved.hop + 1 };
  const [table] = await sql<{ present: boolean }[]>`
    SELECT to_regclass('steering_active_turns') IS NOT NULL AS present`;
  if (table?.present) {
    const [turn] = await sql`SELECT 1 FROM steering_active_turns WHERE session_id=${sessionId} LIMIT 1`;
    if (turn) return null;
  }
  return readAutomationContext(cardContext);
}

export async function emitWorkFailedEventTx(
  sql: Sql,
  card: CardEventTarget,
  failure: WorkFailure,
): Promise<void> {
  await emitAutomationEventTx(sql, {
    sourceDedupeKey: buildWorkFailedDedupeKey(card.id, failure.sessionId, failure.terminationEventId),
    eventType: "card.work_failed",
    subjectKind: "card",
    subjectId: card.id,
    folderId: card.folder_id,
    cardId: card.id,
    sessionId: failure.sessionId,
    actorKind: "system",
    context: await resolveWorkFailureContext(sql, failure.sessionId, card.automation_context),
    payload: workFailurePayload(failure),
  });
}

export async function emitCardStatusAutomationTx(
  sql: Sql,
  input: {
    operationId: string;
    previousStatus: string | undefined;
    card: CardEventTarget;
    actorKind: "user" | "agent" | "system" | "llm" | "rule";
    actorId?: string | null;
    actorSessionId?: string | null;
    workFailure?: WorkFailure | null;
    directPerson?: boolean;
    operationType?: string;
    operationPayload?: Record<string, unknown>;
  },
): Promise<void> {
  if (!(await automationTablesAvailable(sql))) return;
  const { card } = input;
  const context = input.actorSessionId
    ? await resolveActorTurnContext(sql, input.actorSessionId)
    : readAutomationContext(card.automation_context);
  const base = {
    subjectKind: "card",
    subjectId: card.id,
    folderId: card.folder_id,
    cardId: card.id,
    actorKind: input.actorKind,
    ...(input.actorId ? { actorId: input.actorId } : {}),
    ...(input.actorSessionId ? { actorSessionId: input.actorSessionId } : {}),
    context,
  };
  const opKey = `op:${input.operationId}`;
  const from = input.previousStatus;
  const to = card.status;
  if (from !== undefined && from !== to) {
    await emitAutomationEventTx(sql, {
      ...base,
      sourceDedupeKey: opKey,
      eventType: "card.status_entered",
      payload: { from, to },
    });
    if (to === "done") {
      await emitAutomationEventTx(sql, {
        ...base,
        sourceDedupeKey: `${opKey}:card.completed`,
        eventType: "card.completed",
        payload: { from, to },
      });
    }
    if (to === "cancelled") {
      await emitAutomationEventTx(sql, {
        ...base,
        sourceDedupeKey: `${opKey}:card.cancelled`,
        eventType: "card.cancelled",
        payload: { from, to },
      });
    }
    if ((from === "done" || from === "cancelled") && to !== "done" && to !== "cancelled") {
      await emitAutomationEventTx(sql, {
        ...base,
        sourceDedupeKey: `${opKey}:card.reopened`,
        eventType: "card.reopened",
        payload: { from, to, reopened_from: from },
      });
    }
    if (to === "review" || to === "supervisor_review") {
      await emitCardReviewRequestedTx(sql, {
        operationId: input.operationId,
        previousStatus: from,
        card,
        actorKind: input.actorKind,
        actorId: input.actorId ?? null,
        actorSessionId: input.actorSessionId ?? null,
        context,
      });
    }
    if (to === "done") {
      await emitCardReviewOutcomeTx(sql, { previousStatus: from, card });
      await emitCardAdviceRecordedTx(sql, { previousStatus: from, card });
    }
    if (isRunning(from) && ["review", "supervisor_review", "awaiting_verification", "done"].includes(to)) {
      await emitAutomationEventTx(sql, {
        ...base,
        sourceDedupeKey: `${opKey}:card.attempt_succeeded`,
        eventType: "card.attempt_succeeded",
        payload: { from, to },
      });
    }
  }
  if (input.workFailure) await emitWorkFailedEventTx(sql, card, input.workFailure);
  const refs = Array.isArray(card.external_refs) ? card.external_refs : [];
  const atomQuestion = refs.some(
    (ref) => typeof ref === "object" && ref !== null
      && (ref as Record<string, unknown>).kind === "question"
      && (ref as Record<string, unknown>).system === "atom",
  );
  if (
    input.directPerson && atomQuestion
    && (input.operationType === "add_card_comment" || input.operationType === "answer_card_question")
  ) {
    const payload = input.operationPayload ?? {};
    await emitAutomationEventTx(sql, {
      ...base,
      sourceDedupeKey: `${opKey}:librarian.reply_recorded`,
      eventType: "librarian.reply_recorded",
      payload: {
        comment_id: typeof payload.comment_id === "string" ? payload.comment_id : null,
        question_id: typeof payload.question_id === "string" ? payload.question_id : null,
      },
    });
  }
}
