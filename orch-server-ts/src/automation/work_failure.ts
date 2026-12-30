import type { AutomationContext, Sql } from "./types.js";
import { automationContextSchema } from "./types.js";
import { buildWorkFailedDedupeKey, buildWorkFailedDistinctKey, emitAutomationEventTx } from "./outbox.js";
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
  if (value === null || value === undefined) return null;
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

type CardEventTarget = { id: string; folder_id: string; status: string; automation_context?: unknown };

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
    context: readAutomationContext(card.automation_context),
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
  },
): Promise<void> {
  if (!(await automationTablesAvailable(sql))) return;
  const { card } = input;
  const context = readAutomationContext(card.automation_context);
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
}
