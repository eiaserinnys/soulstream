import {
  DEFAULT_SEARCH_CATEGORIES,
  type SearchEventCategory,
} from "./search_core.js";

export type SearchScope = "all" | "cards" | "sessions" | "messages";
export type SearchPeriod = "today" | "7d" | "30d" | "all";

export interface SearchFilters {
  folderId: string | null;
  nodeId: string | null;
  statuses: string[];
  backends: string[];
  period: SearchPeriod;
  eventCategories: SearchEventCategory[];
  includeTurnSummaries: boolean;
  includeHighlight: boolean;
  includeStory: boolean;
}

export const DEFAULT_SEARCH_FILTERS: SearchFilters = {
  folderId: null,
  nodeId: null,
  statuses: [],
  backends: [],
  period: "all",
  eventCategories: [...DEFAULT_SEARCH_CATEGORIES],
  includeTurnSummaries: false,
  includeHighlight: false,
  includeStory: false,
};

export interface SessionSearchFilters {
  folderId?: string | null;
  nodeId?: string | null;
  statuses?: readonly string[];
  backends?: readonly string[];
  updatedAfter?: string | null;
}

export interface SessionMetadataSearchParams extends SessionSearchFilters {
  query: string;
  limit?: number;
  offset?: number;
}

export interface SessionMessageSearchParams {
  query: string;
  topK?: number;
  eventCategories?: readonly string[] | null;
  searchSessionId?: boolean;
  includeTurnSummaries?: boolean;
  includeHighlight?: boolean;
  includeStory?: boolean;
  includeSessionResults?: boolean;
  sessionSearchMode?: "lexical" | "expanded";
  sessionFilters?: SessionSearchFilters;
}

const MAX_RECENT_QUERIES = 8;
const MAX_RECENT_SESSIONS = 5;

export function rememberRecentQuery(
  values: readonly string[],
  query: string,
): string[] {
  const normalized = query.trim();
  if (!normalized) return [...values];
  return moveToFront(values, normalized, MAX_RECENT_QUERIES);
}

export function rememberRecentSession(
  values: readonly string[],
  sessionId: string,
): string[] {
  return moveToFront(values, sessionId, MAX_RECENT_SESSIONS);
}

export function removeRecentQuery(
  values: readonly string[],
  query: string,
): string[] {
  return values.filter((item) => item !== query);
}

function moveToFront(
  values: readonly string[],
  value: string,
  limit: number,
): string[] {
  return [value, ...values.filter((item) => item !== value)].slice(0, limit);
}

export function searchUpdatedAfter(
  period: SearchPeriod,
  now: Date,
): string | null {
  if (period === "all") return null;
  const start = period === "today"
    ? new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    : now.getTime() - (period === "7d" ? 7 : 30) * 24 * 60 * 60 * 1000;
  return new Date(start).toISOString();
}

export function countActiveSearchFilters(
  filters: SearchFilters,
  scope: SearchScope = "all",
): number {
  let count = 0;
  if (filters.folderId !== null) count += 1;
  if (filters.nodeId !== null) count += 1;
  if (filters.statuses.length > 0) count += 1;
  if (filters.backends.length > 0) count += 1;
  if (filters.period !== "all") count += 1;
  if (scope !== "sessions") {
    if (!sameCategories(
      filters.eventCategories,
      DEFAULT_SEARCH_FILTERS.eventCategories,
    )) {
      count += 1;
    }
    if (filters.includeTurnSummaries) count += 1;
    if (filters.includeHighlight) count += 1;
    if (filters.includeStory) count += 1;
  }
  return count;
}

function sameCategories(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return left.length === right.length
    && left.every((value) => right.includes(value));
}

export function buildSessionListSearchQuery(
  params: SessionMetadataSearchParams,
): URLSearchParams {
  const query = new URLSearchParams({ search: params.query });
  if (params.folderId) query.set("folder_id", params.folderId);
  if (params.nodeId) query.set("node_id", params.nodeId);
  if (params.statuses && params.statuses.length > 0) {
    query.set("status", params.statuses.join(","));
  }
  if (params.backends && params.backends.length > 0) {
    query.set("backend", params.backends.join(","));
  }
  if (params.updatedAfter) query.set("updated_after", params.updatedAfter);
  if (params.limit !== undefined) query.set("limit", String(params.limit));
  if (params.offset !== undefined) query.set("offset", String(params.offset));
  return query;
}

export function buildCogitoSearchQuery(
  params: SessionMessageSearchParams,
): URLSearchParams {
  const query = new URLSearchParams({
    q: params.query,
    top_k: String(params.topK ?? 20),
    search_session_id: String(params.searchSessionId ?? true),
    include_session_results: String(params.includeSessionResults ?? true),
  });
  if (params.sessionSearchMode) {
    query.set("session_search_mode", params.sessionSearchMode);
  }
  if (params.sessionFilters) {
    const filters = params.sessionFilters;
    if (filters.folderId) query.set("session_folder_id", filters.folderId);
    if (filters.nodeId) query.set("session_node_id", filters.nodeId);
    if (filters.statuses && filters.statuses.length > 0) {
      query.set("session_statuses", filters.statuses.join(","));
    }
    if (filters.backends && filters.backends.length > 0) {
      query.set("session_backends", filters.backends.join(","));
    }
    if (filters.updatedAfter) {
      query.set("session_updated_after", filters.updatedAfter);
    }
  }
  if (params.eventCategories !== undefined && params.eventCategories !== null) {
    query.set("event_categories", params.eventCategories.join(","));
  }
  if (params.includeTurnSummaries) {
    query.set("include_turn_summaries", "true");
  }
  if (params.includeHighlight) {
    query.set("include_highlight", "true");
  }
  if (params.includeStory) {
    query.set("include_story", "true");
  }
  return query;
}

export function readToolIndexRetentionDays(payload: unknown): number | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  const nested = record.value && typeof record.value === "object"
    ? record.value as Record<string, unknown>
    : null;
  const raw = record.toolIndexRetentionDays ?? nested?.toolIndexRetentionDays;
  return typeof raw === "number"
    && Number.isInteger(raw)
    && raw >= 1
    && raw <= 3650
    ? raw
    : null;
}

export type CardSearchMatchSource =
  | "number" | "title" | "items" | "outcome" | "request" | "brief"
  | "now" | "questions" | "notes" | "reports" | "comments";

export interface CardSearchHit {
  id: string;
  number: number | null;
  folderId: string;
  folderName: string;
  title: string;
  status: string;
  archived: boolean;
  now: { text: string; turn?: string; ask?: string | null } | null;
  assigneeKind: string | null;
  assigneeAgentId: string | null;
  assigneeSessionId: string | null;
  updatedAt: string;
  matchSource: CardSearchMatchSource;
  exactNumberPin: boolean;
  snippet: string;
}

const cardNumberPattern = /^#?([1-9]\d{0,8})$/;

export function parseCardSearchQuery(raw: string) {
  const query = raw.normalize("NFKC").trim();
  if (!query) return null;

  const exactMatch = cardNumberPattern.exec(query);
  const numericTokens = new Set<number>();
  const tokens = new Set<string>();
  for (const token of query.split(/\s+/)) {
    const match = cardNumberPattern.exec(token);
    if (match) numericTokens.add(Number(match[1]));
    tokens.add(match?.[1] ?? token);
  }

  return {
    query,
    tokens: [...tokens],
    numericTokens: [...numericTokens],
    exactNumber: exactMatch ? Number(exactMatch[1]) : null,
    isPureNumberIntent: exactMatch !== null,
    isExplicitHashNumber: exactMatch !== null && query.startsWith("#"),
  };
}

export interface CardSearchParams {
  q: string;
  limit: number;
  folderId?: string | null;
  statuses?: readonly string[];
  includeClosed?: boolean;
  includeArchived?: boolean;
}

export function buildCardSearchQuery(params: CardSearchParams): URLSearchParams {
  const query = new URLSearchParams({ q: params.q.trim(), limit: String(params.limit) });
  if (params.folderId != null) query.set("folderId", params.folderId);
  if (params.statuses?.length) query.set("status", params.statuses.join(","));
  if (params.includeClosed === false) query.set("includeClosed", "false");
  if (params.includeArchived !== undefined) query.set("includeArchived", String(params.includeArchived));
  return query;
}
