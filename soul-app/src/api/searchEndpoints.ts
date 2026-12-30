import type { ApiRequestContext } from './clientCore';
import { toSession } from './mappers';
import type { Session } from './types';
import type { SearchMatchSource } from '../../../packages/search-contract/src/search_core';
import {
  buildCogitoSearchQuery,
  buildCardSearchQuery,
  type CardSearchHit,
  type CardSearchParams,
  buildSessionListSearchQuery,
  type SessionMessageSearchParams,
  type SessionMetadataSearchParams,
} from '../../../packages/search-contract/src/search_model';
import type { SearchResultItem } from '../../../packages/search-contract/src/session_search';
import type { SessionSearchResult } from '../../../packages/search-contract/src/session_search_result';
import { asRecord } from '../../../packages/wire-schema/src/json_record';

export interface SessionMetadataSearchPage {
  sessions: Session[];
  total: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export interface SessionMessageSearchResponse {
  session_results: SessionSearchResult[];
  results: SearchResultItem[];
  search_status: SessionMessageSearchStatus | null;
}

export interface SessionMessageSearchStatus {
  search?: {
    status: 'partial';
    stage: 'lexical' | 'semantic' | 'navigation';
    reason: 'timeout' | 'cancelled';
  };
  queryExpansion: {
    status: 'expanded' | 'skipped' | 'partial';
    reason?: 'configuration' | 'timeout' | 'cancelled' | 'model_error';
    latencyMs: number;
  };
  searchLatencyMs: number | null;
  dbCancelFailed: boolean;
}

type SessionListPayload = {
  sessions?: Array<Record<string, unknown>>;
  sessionList?: Array<Record<string, unknown>>;
  total?: number;
  hasMore?: boolean;
  nextCursor?: string | null;
};

type MessageSearchPayload = {
  results?: Array<Record<string, unknown>>;
  session_results?: Array<Record<string, unknown>>;
  search_status?: Record<string, unknown>;
};

export function createSearchEndpoints({
  base,
  authFetch,
  readJson,
}: ApiRequestContext) {
  return {
    searchCards: async (params: CardSearchParams, signal?: AbortSignal) => {
      const query = buildCardSearchQuery(params);
      const response = await authFetch(`${base}/api/cards/search?${query}`, { signal });
      if (response.status === 403) return { results: [], truncated: false };
      return readJson<{ results: CardSearchHit[]; truncated: boolean }>(response, "searchCards");
    },

    searchSessions: async (
      params: SessionMetadataSearchParams,
      signal?: AbortSignal,
    ): Promise<SessionMetadataSearchPage> => {
      const query = buildSessionListSearchQuery(params);
      const response = await authFetch(`${base}/api/sessions?${query.toString()}`, {
        signal,
      });
      const payload = await readJson<SessionListPayload>(response, 'searchSessions');
      const rows = Array.isArray(payload.sessions)
        ? payload.sessions
        : Array.isArray(payload.sessionList)
          ? payload.sessionList
          : [];
      const sessions = rows
        .map(toSession)
        .filter((session) => Boolean(session.agentSessionId));
      return {
        sessions,
        total: typeof payload.total === 'number' ? payload.total : sessions.length,
        hasMore: payload.hasMore === true,
        nextCursor: typeof payload.nextCursor === 'string' ? payload.nextCursor : null,
      };
    },

    searchSessionMessages: async (
      params: SessionMessageSearchParams,
      signal?: AbortSignal,
    ): Promise<SessionMessageSearchResponse> => {
      const query = buildCogitoSearchQuery(params);
      const response = await authFetch(`${base}/cogito/search?${query.toString()}`, {
        signal,
      });
      const payload = await readJson<MessageSearchPayload>(
        response,
        'searchSessionMessages',
      );
      return {
        session_results: (payload.session_results ?? [])
          .flatMap(toSessionSearchResult),
        results: (payload.results ?? []).flatMap(toSearchResultItem),
        search_status: toSessionMessageSearchStatus(payload.search_status),
      };
    },
  };
}

function toSearchResultItem(
  row: Record<string, unknown>,
): SearchResultItem[] {
  const sessionId = stringValue(row.session_id);
  const eventId = numberValue(row.event_id);
  if (!sessionId || eventId === null) return [];
  return [{
    session_id: sessionId,
    event_id: eventId,
    score: numberValue(row.score) ?? 0,
    preview: stringValue(row.preview) ?? '',
    event_type: stringValue(row.event_type) ?? 'message',
    match_source: normalizeSearchMatchSource(
      row.match_source,
      typeof __DEV__ !== 'undefined' && __DEV__,
    ),
  }];
}

function toSessionSearchResult(
  row: Record<string, unknown>,
): SessionSearchResult[] {
  const result = row as unknown as SessionSearchResult;
  if (!stringValue(result.session_id)) return [];
  return [result];
}

function toSessionMessageSearchStatus(
  value: unknown,
): SessionMessageSearchStatus | null {
  const status = asRecord(value) ?? {};
  const expansion = asRecord(status.query_expansion) ?? {};
  const expansionStatus = expansion.status;
  if (
    expansionStatus !== 'expanded'
    && expansionStatus !== 'skipped'
    && expansionStatus !== 'partial'
  ) return null;
  const reason = expansion.reason;
  const validReason = reason === 'configuration'
    || reason === 'timeout'
    || reason === 'cancelled'
    || reason === 'model_error';
  return {
    ...(validSearchStatus(status.search) ? { search: validSearchStatus(status.search)! } : {}),
    queryExpansion: {
      status: expansionStatus,
      ...(validReason ? { reason } : {}),
      latencyMs: numberValue(expansion.latency_ms) ?? 0,
    },
    searchLatencyMs: numberValue(status.search_latency_ms),
    dbCancelFailed: status.db_cancel === 'failed',
  };
}

function validSearchStatus(value: unknown): SessionMessageSearchStatus['search'] | null {
  const search = asRecord(value) ?? {};
  if (search.status !== 'partial') return null;
  const stage = search.stage;
  if (stage !== 'lexical' && stage !== 'semantic' && stage !== 'navigation') return null;
  const reason = search.reason;
  if (reason !== 'timeout' && reason !== 'cancelled') return null;
  return { status: 'partial', stage, reason };
}

export function normalizeSearchMatchSource(
  value: unknown,
  strict: boolean,
): SearchMatchSource {
  if (value === undefined || value === null) {
    return 'message';
  }
  if (
    value === 'message'
    || value === 'turn_summary'
    || value === 'highlight'
    || value === 'story'
  ) {
    return value;
  }
  if (strict) {
    throw new Error(`[searchEndpoints] invalid match_source: ${String(value)}`);
  }
  return 'message';
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
