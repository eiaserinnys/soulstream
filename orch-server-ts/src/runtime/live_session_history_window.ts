import { asRecord } from "@soulstream/wire-schema/json-record";

import { coercedNumberOrNull, nonEmptyStringOrNull } from "../http/input_helpers.js";
import type { SessionTimelineWindow } from "../session/session_history_service.js";
import type { LivePostgresSql } from "./live_db_sql.js";
import {
  addPairedToolStarts,
  compareTimelinePositions,
  decodeTimelinePosition,
  readTimelineAnchorPosition,
  readTimelinePage,
  readTimelineRowsAscending,
  readTimelineToolResultsAfter,
  sortTimelineRowsDesc,
  timelineCursorOf,
  timelinePositionOf,
  type TimelinePageFilter,
  type TimelinePosition,
} from "./live_session_history_pages.js";
import { serializeTimelineRows } from "./live_timeline_serialization.js";

export type TimelineWindowPage = {
  readonly messages: Record<string, unknown>[];
  readonly nextCursor: string | null;
  readonly newerCursor: string | null;
};

export async function readTimelineWindowPage(
  sql: LivePostgresSql,
  sessionId: string,
  filter: TimelinePageFilter,
  limit: number,
  window: SessionTimelineWindow,
): Promise<TimelineWindowPage | null> {
  if ("after" in window) {
    const cursor = decodeTimelinePosition(window.after);
    if (cursor === null) return null;
    const rows = await readTimelineRowsAscending(
      sql,
      sessionId,
      filter,
      cursor,
      limit + 1,
      false,
    );
    const pageRows = rows.slice(0, limit);
    const newest = newestRow(pageRows);
    const newerCursor = rows.length > limit && newest !== null
      ? timelineCursorOf(newest.position)
      : null;
    const messages = await finishWindowPage(
      sql,
      sessionId,
      pageRows,
      newest?.position ?? null,
    );
    return { messages, nextCursor: null, newerCursor };
  }

  const anchor = await readTimelineAnchorPosition(sql, sessionId, window.around);
  if (anchor === null) return null;
  const newerLimit = Math.ceil(limit / 2);
  const olderLimit = limit - newerLimit;
  const newerRows = await readTimelineRowsAscending(
    sql,
    sessionId,
    filter,
    anchor,
    newerLimit + 1,
    true,
  );
  const olderRows = await readTimelinePage(sql, sessionId, filter, anchor, olderLimit + 1);
  const newerPage = newerRows.slice(0, newerLimit);
  const olderPage = olderRows.slice(0, olderLimit);
  const pageRows = [...newerPage, ...olderPage];
  const newest = newestRow(pageRows);
  const newerCursor = newerRows.length > newerLimit && newest !== null
    ? timelineCursorOf(newest.position)
    : null;
  const oldest = olderPage[olderPage.length - 1];
  const oldestPosition = oldest === undefined ? null : timelinePositionOf(oldest);
  const nextCursor = olderRows.length > olderLimit && oldestPosition !== null
    ? timelineCursorOf(oldestPosition)
    : null;
  const boundary = newest !== null && compareTimelinePositions(newest.position, anchor) > 0
    ? newest.position
    : anchor;
  const messages = await finishWindowPage(sql, sessionId, pageRows, boundary);
  return { messages, nextCursor, newerCursor };
}

async function finishWindowPage(
  sql: LivePostgresSql,
  sessionId: string,
  pageRows: readonly Record<string, unknown>[],
  boundary: TimelinePosition | null,
): Promise<Record<string, unknown>[]> {
  const withToolStarts = await addPairedToolStarts(sql, sessionId, pageRows);
  const newest = newestRow(pageRows);
  if (boundary === null || newest === null || newest.row.event_type !== "tool_start") {
    return serializeTimelineRows(sortTimelineRowsDesc(withToolStarts));
  }
  const toolUseId = rowToolUseId(newest.row);
  if (toolUseId === null) {
    return serializeTimelineRows(sortTimelineRowsDesc(withToolStarts));
  }
  const results = await readTimelineToolResultsAfter(sql, sessionId, [toolUseId], boundary);
  const seenIds = new Set(withToolStarts.map((row) => coercedNumberOrNull(row.id)));
  const merged = [...withToolStarts];
  for (const result of results) {
    const id = coercedNumberOrNull(result.id);
    if (id !== null && !seenIds.has(id)) {
      merged.push(result);
      seenIds.add(id);
    }
  }
  return serializeTimelineRows(sortTimelineRowsDesc(merged));
}

function newestRow(
  rows: readonly Record<string, unknown>[],
): { readonly row: Record<string, unknown>; readonly position: TimelinePosition } | null {
  let best: { row: Record<string, unknown>; position: TimelinePosition } | null = null;
  for (const row of rows) {
    const position = timelinePositionOf(row);
    if (position === null) continue;
    if (best === null || compareTimelinePositions(position, best.position) > 0) {
      best = { row, position };
    }
  }
  return best;
}

function rowToolUseId(row: Record<string, unknown>): string | null {
  const payload = typeof row.payload === "string"
    ? parsePayloadRecord(row.payload)
    : asRecord(row.payload) ?? {};
  return nonEmptyStringOrNull(payload.tool_use_id);
}

function parsePayloadRecord(payload: string): Record<string, unknown> {
  try {
    return asRecord(JSON.parse(payload) as unknown) ?? {};
  } catch {
    return {};
  }
}
