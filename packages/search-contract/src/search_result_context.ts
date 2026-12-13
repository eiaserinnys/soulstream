import type { SessionSearchRow } from "./session_search_rows.js";

export type SearchResultDirection = "next" | "previous";

export interface SearchResultContext {
  readonly rows: readonly SessionSearchRow[];
  readonly rowIndex: number;
  readonly matchIndex: number;
}

export interface SearchResultTarget {
  readonly session_id: string;
  readonly event_id: number | null;
  readonly event_type: string | null;
}

export function createSearchResultContext(
  rows: readonly SessionSearchRow[],
): SearchResultContext {
  return {
    rows,
    rowIndex: rows.length > 0 ? 0 : -1,
    matchIndex: 0,
  };
}

export function canMoveSearchSession(
  context: SearchResultContext,
  direction: SearchResultDirection,
): boolean {
  if (context.rows.length === 0) return false;
  return direction === "next"
    ? context.rowIndex < context.rows.length - 1
    : context.rowIndex > 0;
}

export function moveSearchSession(
  context: SearchResultContext,
  direction: SearchResultDirection,
): SearchResultContext {
  if (context.rows.length === 0) return context;
  const current = context.rowIndex < 0 ? 0 : context.rowIndex;
  const rowIndex = direction === "next"
    ? Math.min(current + 1, context.rows.length - 1)
    : Math.max(current - 1, 0);
  return { ...context, rowIndex, matchIndex: 0 };
}

export function moveSearchMatch(
  context: SearchResultContext,
  direction: SearchResultDirection,
): SearchResultContext {
  const row = context.rows[context.rowIndex];
  if (row === undefined || row.matches.length === 0) return context;
  const current = Math.min(
    Math.max(context.matchIndex, 0),
    row.matches.length - 1,
  );
  const matchIndex = direction === "next"
    ? (current + 1) % row.matches.length
    : (current - 1 + row.matches.length) % row.matches.length;
  return { ...context, matchIndex };
}

export function selectSearchResult(
  context: SearchResultContext,
  rowIndex: number,
  matchIndex: number,
): SearchResultContext {
  const row = context.rows[rowIndex];
  if (row === undefined) return context;
  const matchCount = Math.max(row.matches.length, 1);
  if (!Number.isInteger(matchIndex) || matchIndex < 0 || matchIndex >= matchCount) {
    return context;
  }
  return { ...context, rowIndex, matchIndex };
}

export function currentSearchTarget(
  context: SearchResultContext,
): SearchResultTarget | null {
  const row = context.rows[context.rowIndex];
  if (row === undefined) return null;
  const match = row.matches[context.matchIndex];
  return {
    session_id: row.session_id,
    event_id: match?.event_id ?? null,
    event_type: match?.event_type ?? null,
  };
}

export function reconcileSearchResults(
  previous: SearchResultContext,
  rows: readonly SessionSearchRow[],
): SearchResultContext {
  const old = previous.rows[previous.rowIndex];
  const rowIndex = rows.findIndex(row => row.session_id === old?.session_id);
  const row = rows[rowIndex];
  if (!row || !old) return createSearchResultContext(rows);
  const selected = old.matches[previous.matchIndex];
  const matchIndex = row.matches.findIndex(match =>
    match.source === selected?.source && match.event_id === selected.event_id);
  return { rows, rowIndex, matchIndex: Math.max(0, matchIndex) };
}
