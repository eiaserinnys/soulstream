import type { SearchResultItem } from "./session_search.js";
import type { SessionSearchResult } from "./session_search_result.js";

export interface SessionSearchMatch {
  readonly event_id: number | null;
  readonly event_type: string | null;
  readonly excerpt: string;
  readonly source: string;
}

export interface SessionSearchRow {
  readonly session_id: string;
  readonly session: SessionSearchResult | null;
  readonly matches: SessionSearchMatch[];
}

export interface BuildSessionSearchRowsParams {
  readonly scope: "all" | "messages";
  readonly sessionResults: readonly SessionSearchResult[];
  readonly results: readonly SearchResultItem[];
}

export function buildSessionSearchRows(
  params: BuildSessionSearchRowsParams,
): SessionSearchRow[] {
  return params.scope === "messages"
    ? buildMessageRows(params.sessionResults, params.results)
    : buildAllRows(params.sessionResults, params.results);
}

function buildAllRows(
  sessionResults: readonly SessionSearchResult[],
  results: readonly SearchResultItem[],
): SessionSearchRow[] {
  const rows: SessionSearchRow[] = sessionResults.map((session) => ({
    session_id: session.session_id,
    session,
    matches: sessionMatches(session),
  }));
  const knownSessionIds = new Set(rows.map((row) => row.session_id));
  const extraRows = new Map<string, SessionSearchRow>();

  for (const result of results) {
    if (knownSessionIds.has(result.session_id)) continue;
    let row = extraRows.get(result.session_id);
    if (row === undefined) {
      row = { session_id: result.session_id, session: null, matches: [] };
      extraRows.set(result.session_id, row);
      rows.push(row);
    }
    appendMatch(row.matches, resultMatch(result));
  }

  return rows;
}

function buildMessageRows(
  sessionResults: readonly SessionSearchResult[],
  results: readonly SearchResultItem[],
): SessionSearchRow[] {
  const sessionById = new Map(
    sessionResults.map((session) => [session.session_id, session]),
  );
  const rows: SessionSearchRow[] = [];
  const rowsBySession = new Map<string, SessionSearchRow>();

  for (const result of results) {
    let row = rowsBySession.get(result.session_id);
    if (row === undefined) {
      row = {
        session_id: result.session_id,
        session: sessionById.get(result.session_id) ?? null,
        matches: [],
      };
      rowsBySession.set(result.session_id, row);
      rows.push(row);
    }
    appendMatch(row.matches, resultMatch(result));
  }

  return rows;
}

function sessionMatches(session: SessionSearchResult): SessionSearchMatch[] {
  const matches: SessionSearchMatch[] = [];
  appendMatch(matches, {
    event_id: session.best_match.event_id,
    event_type: session.best_match.event_type,
    excerpt: session.best_match.excerpt,
    source: session.best_match.match_source,
  });
  for (const evidence of session.evidence) {
    appendMatch(matches, {
      event_id: evidence.event_id,
      event_type: evidence.event_type,
      excerpt: evidence.excerpt,
      source: evidence.source,
    });
  }
  return matches;
}

function resultMatch(result: SearchResultItem): SessionSearchMatch {
  return {
    event_id: result.event_id,
    event_type: result.event_type,
    excerpt: result.preview,
    source: result.match_source,
  };
}

function appendMatch(
  matches: SessionSearchMatch[],
  match: SessionSearchMatch,
): void {
  const duplicated = matches.some(
    (existing) =>
      existing.source === match.source && existing.event_id === match.event_id,
  );
  if (!duplicated) matches.push(match);
}
