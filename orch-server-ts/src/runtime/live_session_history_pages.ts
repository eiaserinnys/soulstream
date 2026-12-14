import type postgres from "postgres";

import { coercedNumberOrNull } from "../http/input_helpers.js";
import type { LivePostgresSql } from "./live_db_sql.js";
import { iso } from "./live_session_serialization.js";
import { timelineToolUseIds } from "./live_timeline_serialization.js";

export type TimelineCursor = {
  readonly timestamp: string;
  readonly id: number | null;
};

export type TimelinePosition = {
  readonly timestamp: string;
  readonly id: number;
};

export type TimelinePageFilter = {
  readonly eventTypes: readonly string[];
  readonly debugKinds: readonly string[];
  readonly includeAttachmentComplete: boolean;
};

export async function readTimelinePage(
  sql: LivePostgresSql,
  sessionId: string,
  filter: TimelinePageFilter,
  cursor: TimelineCursor | null,
  limit: number,
): Promise<readonly Record<string, unknown>[]> {
  const eventFilter = timelineEventFilter(sql, filter);
  if (cursor === null) {
    return sql`
      SELECT id, parent_event_id, event_type, payload, created_at
      FROM events
      WHERE session_id = ${sessionId}
        AND ${eventFilter}
      ORDER BY created_at DESC, id DESC
      LIMIT ${limit + 1}
    `;
  }
  if (cursor.id === null) {
    return sql`
      SELECT id, parent_event_id, event_type, payload, created_at
      FROM events
      WHERE session_id = ${sessionId}
        AND ${eventFilter}
        AND created_at < ${cursor.timestamp}
      ORDER BY created_at DESC, id DESC
      LIMIT ${limit + 1}
    `;
  }
  return sql`
    SELECT id, parent_event_id, event_type, payload, created_at
    FROM events
    WHERE session_id = ${sessionId}
      AND ${eventFilter}
      AND (
        created_at < ${cursor.timestamp}
        OR (created_at = ${cursor.timestamp} AND id < ${cursor.id})
      )
    ORDER BY created_at DESC, id DESC
    LIMIT ${limit + 1}
  `;
}

export async function readTimelineRowsAscending(
  sql: LivePostgresSql,
  sessionId: string,
  filter: TimelinePageFilter,
  position: TimelinePosition,
  limit: number,
  includePosition: boolean,
): Promise<readonly Record<string, unknown>[]> {
  const eventFilter = timelineEventFilter(sql, filter);
  if (includePosition) {
    return sql`
      SELECT id, parent_event_id, event_type, payload, created_at
      FROM events
      WHERE session_id = ${sessionId}
        AND ${eventFilter}
        AND (
          created_at > ${position.timestamp}
          OR (created_at = ${position.timestamp} AND id >= ${position.id})
        )
      ORDER BY created_at ASC, id ASC
      LIMIT ${limit}
    `;
  }
  return sql`
    SELECT id, parent_event_id, event_type, payload, created_at
    FROM events
    WHERE session_id = ${sessionId}
      AND ${eventFilter}
      AND (
        created_at > ${position.timestamp}
        OR (created_at = ${position.timestamp} AND id > ${position.id})
      )
    ORDER BY created_at ASC, id ASC
    LIMIT ${limit}
  `;
}

export async function readTimelineAnchorPosition(
  sql: LivePostgresSql,
  sessionId: string,
  eventId: number,
): Promise<TimelinePosition | null> {
  const rows = await sql<{ readonly created_at: unknown; readonly id: unknown }[]>`
    SELECT created_at, id
    FROM events
    WHERE session_id = ${sessionId} AND id = ${eventId}
  `;
  const anchor = rows[0];
  if (anchor === undefined) return null;
  const timestamp = iso(anchor.created_at);
  const id = coercedNumberOrNull(anchor.id);
  return timestamp === null || id === null ? null : { timestamp, id };
}

export async function readTimelineToolResultsAfter(
  sql: LivePostgresSql,
  sessionId: string,
  toolUseIds: readonly string[],
  position: TimelinePosition,
): Promise<readonly Record<string, unknown>[]> {
  if (toolUseIds.length === 0) return [];
  return sql`
    SELECT id, parent_event_id, event_type, payload, created_at
    FROM events
    WHERE session_id = ${sessionId}
      AND event_type = 'tool_result'
      AND payload->>'tool_use_id' = ANY(${[...toolUseIds]}::text[])
      AND (
        created_at > ${position.timestamp}
        OR (created_at = ${position.timestamp} AND id > ${position.id})
      )
    ORDER BY created_at ASC, id ASC
  `;
}

export async function addPairedToolStarts(
  sql: LivePostgresSql,
  sessionId: string,
  pageRows: readonly Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  const toolUseIds = timelineToolUseIds(pageRows);
  if (toolUseIds.length === 0) return [...pageRows];
  const pairedStarts = await sql`
    SELECT id, parent_event_id, event_type, payload, created_at
    FROM events
    WHERE session_id = ${sessionId}
      AND event_type = 'tool_start'
      AND payload->>'tool_use_id' = ANY(${toolUseIds}::text[])
    ORDER BY created_at DESC, id DESC
  `;
  const seenIds = new Set(pageRows.flatMap((row) => maybeNumber(row.id)));
  const merged = [...pageRows];
  for (const row of pairedStarts) {
    const id = coercedNumberOrNull(row.id);
    if (id !== null && !seenIds.has(id)) {
      merged.push(row);
      seenIds.add(id);
    }
  }
  return merged;
}

export function pageRowsAndCursor(
  rows: readonly Record<string, unknown>[],
  limit: number,
): { pageRows: Record<string, unknown>[]; nextCursor: string | null } {
  const hasMore = rows.length > limit;
  const pageRows = rows.slice(0, limit);
  if (!hasMore || pageRows.length === 0) {
    return { pageRows: [...pageRows], nextCursor: null };
  }
  const last = pageRows[pageRows.length - 1];
  const position = last === undefined ? null : timelinePositionOf(last);
  return {
    pageRows: [...pageRows],
    nextCursor: position === null ? null : timelineCursorOf(position),
  };
}

export function decodeTimelineCursor(cursor: string): TimelineCursor {
  const index = cursor.lastIndexOf(",");
  if (index < 0) return { timestamp: cursor, id: null };
  const id = Number.parseInt(cursor.slice(index + 1), 10);
  return {
    timestamp: cursor.slice(0, index),
    id: Number.isInteger(id) ? id : null,
  };
}

export function decodeTimelinePosition(cursor: string): TimelinePosition | null {
  const decoded = decodeTimelineCursor(cursor);
  return decoded.id === null
    ? null
    : { timestamp: decoded.timestamp, id: decoded.id };
}

export function timelinePositionOf(row: Record<string, unknown>): TimelinePosition | null {
  const timestamp = iso(row.created_at);
  const id = coercedNumberOrNull(row.id);
  return timestamp === null || id === null ? null : { timestamp, id };
}

export function timelineCursorOf(position: TimelinePosition): string {
  return `${position.timestamp},${position.id}`;
}

export function compareTimelinePositions(
  left: TimelinePosition,
  right: TimelinePosition,
): number {
  const timeDifference = timestampMs(left.timestamp) - timestampMs(right.timestamp);
  return timeDifference !== 0 ? timeDifference : left.id - right.id;
}

export function sortTimelineRowsDesc(
  rows: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  return [...rows].sort((left, right) => {
    const leftTime = timestampMs(left.created_at);
    const rightTime = timestampMs(right.created_at);
    if (leftTime !== rightTime) return rightTime - leftTime;
    return (coercedNumberOrNull(right.id) ?? 0) - (coercedNumberOrNull(left.id) ?? 0);
  });
}

function timelineEventFilter(
  sql: LivePostgresSql,
  filter: TimelinePageFilter,
): postgres.Fragment {
  const attachmentCompleteClause = filter.includeAttachmentComplete
    ? sql`
        /* complete_attachment_clause */
        OR (
          event_type = 'complete'
          AND (
            (jsonb_typeof(payload->'attachment_ids') = 'array' AND payload->'attachment_ids' <> '[]'::jsonb)
            OR (jsonb_typeof(payload->'attachments') = 'array' AND payload->'attachments' <> '[]'::jsonb)
            OR (jsonb_typeof(payload->'attachment_paths') = 'array' AND payload->'attachment_paths' <> '[]'::jsonb)
          )
        )
      `
    : sql`/* complete_attachment_clause */`;
  return sql`
    /* timeline_event_filter_fragment */
    (
      event_type = ANY(${filter.eventTypes}::text[])
      ${attachmentCompleteClause}
    )
    AND (event_type <> 'debug' OR payload->>'kind' = ANY(${filter.debugKinds}::text[]))
  ` as unknown as postgres.Fragment;
}

function timestampMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

function maybeNumber(value: unknown): number[] {
  const parsed = coercedNumberOrNull(value);
  return parsed === null ? [] : [parsed];
}
