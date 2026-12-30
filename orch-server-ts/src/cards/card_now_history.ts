import type { RepositorySql } from "./control_plane/card_types.js";
import { encodeSectionCursor, parseSectionCursor } from "./card_mcp_read.js";

const KIND = "web_now_history";
type HistoryRow = { id: string; payload_json: Record<string, unknown>; created_at: Date | string; cursor_time: string };

function historyItem({ id, payload_json, created_at }: HistoryRow) {
  return { id, text: payload_json.text, turn: payload_json.turn, ask: payload_json.ask ?? null,
    ...(payload_json.system != null && { system: payload_json.system }), at: new Date(created_at).toISOString() };
}

export async function cardNowHistoryLatest(sql: RepositorySql, cardId: string) {
  const rows = await nowHistoryQuery(sql, cardId);
  return projectNowHistory(cardId, rows);
}

export function projectNowHistory(cardId: string, rows: readonly (HistoryRow & { total: number })[]) {
  const total = rows[0]?.total ?? 0;
  const last = rows.at(-1);
  const cursor = total > 20 && last ? encodeSectionCursor(cardId, KIND, { timestamp: last.cursor_time, id: last.id }) : null;
  return { items: [...rows].reverse().map(historyItem), total, cursor };
}

export async function cardNowHistoryPage(sql: RepositorySql, cardId: string, cursor: string, limit: number) {
  const position = parseSectionCursor(cursor, cardId, KIND);
  if (!("timestamp" in position)) throw Object.assign(new Error("Invalid card history cursor"), { statusCode: 400 });
  const rows = await sql<HistoryRow[]>`SELECT id,payload_json,created_at,created_at::text AS cursor_time FROM folder_operations
    WHERE target_kind='card' AND target_id=${cardId} AND operation_type='update_card_now'
      AND (created_at,id)<(${position.timestamp}::text::timestamptz,${position.id}::text)
    ORDER BY created_at DESC,id DESC LIMIT ${limit + 1}`;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { items: page.reverse().map(historyItem), nextCursor: rows.length > limit && last
    ? encodeSectionCursor(cardId, KIND, { timestamp: last.cursor_time, id: last.id }) : null };
}

export function nowHistoryQuery(sql: RepositorySql, cardId: string) {
  return sql<(HistoryRow & { total: number })[]>`SELECT id,payload_json,created_at,created_at::text AS cursor_time,
      count(*) OVER()::int AS total FROM folder_operations
    WHERE target_kind='card' AND target_id=${cardId} AND operation_type='update_card_now'
    ORDER BY created_at DESC,id DESC LIMIT 20`;
}
