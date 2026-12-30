import { randomUUID } from "node:crypto";
import { events, type Sql, type AutomationContext, type EventRow } from "./types.js";
export function buildWorkFailedDistinctKey(sessionId: string, terminationEventId: string | number) {
  return `${sessionId}:${terminationEventId}`;
}
export function buildWorkFailedDedupeKey(
  cardId: string,
  sessionId: string,
  terminationEventId: string | number,
) {
  return `card.work_failed:${cardId}:${buildWorkFailedDistinctKey(sessionId, terminationEventId)}`;
}
type EventInput = {
  sourceDedupeKey: string;
  eventType: keyof typeof events;
  source?: "core" | "engine" | "external";
  subjectKind: string;
  subjectId: string;
  folderId?: string | null;
  cardId?: string | null;
  sessionId?: string | null;
  unitKey?: string | null;
  actorKind: "user" | "agent" | "system" | "llm" | "rule";
  actorId?: string;
  actorUserId?: string;
  actorSessionId?: string;
  context?: AutomationContext | null;
  payload?: Record<string, unknown>;
};
export async function emitAutomationEventTx(sql: Sql, e: EventInput) {
  const uuid = randomUUID();
  const ctx = events[e.eventType].lineage === "inherit" ? e.context : null;
  const [row] = await sql<EventRow[]>`INSERT INTO automation_events
(event_uuid, source_dedupe_key, event_type, source, subject_kind, subject_id, folder_id, card_id, session_id, unit_key,
actor_kind, actor_id, actor_user_id, actor_session_id, root_event_id, causation_run_id, hop, terminal_reached, rule_lineage, payload)
VALUES (${uuid},${e.sourceDedupeKey},${e.eventType},${e.source ?? "core"},${e.subjectKind},${e.subjectId},${e.folderId ?? null},${e.cardId ?? null},${e.sessionId ?? null},${e.unitKey ?? null},
${e.actorKind},${e.actorId ?? null},${e.actorUserId ?? null},${e.actorSessionId ?? null},${ctx?.rootEventId ?? uuid},${ctx?.causationRunId ?? null},${ctx?.hop ?? 0},${ctx?.terminalReached ?? false},${sql.json(ctx?.ruleLineage ?? [])},${JSON.stringify(e.payload ?? {})}::text::jsonb)
ON CONFLICT (source_dedupe_key) DO NOTHING RETURNING *`;
  return row;
}
