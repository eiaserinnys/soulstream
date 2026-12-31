import { asRecord } from "@soulstream/wire-schema/json-record";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import {
  coercedPositiveIntegerOrNull,
  parseJsonOrKeep,
} from "../http/input_helpers.js";

export const TURN_EVENT_TYPES = [
  "user_message",
  "intervention_sent",
  "session_notification",
  "assistant_message",
  "error",
  "complete",
] as const;

export const TURN_START_EVENT_TYPES = new Set<string>([
  "user_message",
  "intervention_sent",
  "session_notification",
]);

export interface TurnSummaryEventRow {
  readonly id: number;
  readonly eventType: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt: Date;
}

export async function loadTurnEvents(
  sql: LivePostgresSql,
  sessionId: string,
  completeEventId: number,
): Promise<TurnSummaryEventRow[]> {
  const rows = await sql`
    SELECT id, event_type, payload, created_at
    FROM events
    WHERE session_id = ${sessionId}
      AND id <= ${completeEventId}
      AND id >= COALESCE((
        SELECT MAX(previous.id)
        FROM events previous
        WHERE previous.session_id = ${sessionId}
          AND previous.event_type = 'complete'
          AND previous.id < ${completeEventId}
      ), 0)
      AND event_type = ANY(${TURN_EVENT_TYPES}::text[])
    ORDER BY id ASC
  `;
  const windowEvents = rows.map(normalizeEventRow).filter(isDefined);
  const queuedEvents = await loadQueuedTurnEvents(
    sql,
    sessionId,
    windowEvents,
    completeEventId,
  );
  if (queuedEvents.length === 0) return windowEvents;
  return mergeEventsById(windowEvents, queuedEvents);
}

async function loadQueuedTurnEvents(
  sql: LivePostgresSql,
  sessionId: string,
  windowEvents: readonly TurnSummaryEventRow[],
  completeEventId: number,
): Promise<TurnSummaryEventRow[]> {
  const complete = windowEvents.find(
    (row) => row.id === completeEventId && row.eventType === "complete",
  );
  if (complete === undefined) return [];
  const inputId = trimmedString(complete.payload.input_id);
  if (inputId === null) return [];
  const hasWindowStart = windowEvents.some(
    (row) =>
      TURN_START_EVENT_TYPES.has(row.eventType) &&
      row.id < completeEventId,
  );
  if (hasWindowStart) return [];
  const startRows = await sql`
    SELECT id, event_type, payload, created_at
    FROM (
      (SELECT id, event_type, payload, created_at
       FROM events
       WHERE session_id = ${sessionId}
         AND event_type = 'user_message'
         AND id < ${completeEventId}
         AND payload->>'input_id' = ${inputId}
       ORDER BY id DESC
       LIMIT 1)
      UNION ALL
      (SELECT id, event_type, payload, created_at
       FROM events
       WHERE session_id = ${sessionId}
         AND event_type = 'intervention_sent'
         AND id < ${completeEventId}
         AND payload->>'input_id' = ${inputId}
       ORDER BY id DESC
       LIMIT 1)
    ) candidates
    ORDER BY id DESC
    LIMIT 1
  `;
  const start = startRows.map(normalizeEventRow).filter(isDefined)[0];
  if (start === undefined) return [];
  const completeRows = await sql`
    SELECT id, event_type, payload, created_at
    FROM events
    WHERE session_id = ${sessionId}
      AND event_type = 'complete'
      AND id > ${start.id}
      AND id < ${completeEventId}
      AND payload->>'input_id' = ${inputId}
    ORDER BY id ASC
  `;
  return [
    start,
    ...completeRows.map(normalizeEventRow).filter(isDefined),
  ];
}

function mergeEventsById(
  windowEvents: readonly TurnSummaryEventRow[],
  supplementalEvents: readonly TurnSummaryEventRow[],
): TurnSummaryEventRow[] {
  const byId = new Map<number, TurnSummaryEventRow>();
  for (const row of windowEvents) byId.set(row.id, row);
  for (const row of supplementalEvents) byId.set(row.id, row);
  return [...byId.values()].sort((left, right) => left.id - right.id);
}

export function trimmedString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function normalizeEventRow(row: Record<string, unknown>): TurnSummaryEventRow | null {
  const id = coercedPositiveIntegerOrNull(row.id);
  if (id === null) return null;
  return {
    id,
    eventType: String(row.event_type ?? ""),
    payload: asRecord(parseJsonOrKeep(row.payload)) ?? {},
    createdAt: dateValue(row.created_at),
  };
}

function dateValue(value: unknown): Date {
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? new Date(0) : date;
}

function isDefined<T>(value: T | null): value is T {
  return value !== null;
}
