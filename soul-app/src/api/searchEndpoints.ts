import type { ApiRequestContext } from './clientCore';
import { toSession } from './mappers';
import type { Session } from './types';
import type { SearchMatchSource } from '../../../packages/search-contract/src/search_core';
import {
  buildCogitoSearchQuery,
  buildSessionListSearchQuery,
  type SessionMessageSearchParams,
  type SessionMetadataSearchParams,
} from '../../../packages/search-contract/src/search_model';
import type { SessionSearchResult } from '../../../packages/search-contract/src/session_search_result';
import { asRecord } from '../../../packages/wire-schema/src/json_record';

export interface SessionMetadataSearchPage {
  sessions: Session[];
  total: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export interface SessionMessageSearchResult {
  sessionId: string;
  eventId: number;
  eventType: string;
  matchSource: SearchMatchSource;
  preview: string;
  score: number;
}

export interface SessionMessageSearchResponse {
  results: SessionMessageSearchResult[];
  navigationResults: SearchNavigationResult[];
  sessionResults: SessionSearchProjection[];
  searchStatus: SessionMessageSearchStatus | null;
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

export interface SessionSearchEvidence {
  source: string;
  eventId: number | null;
  eventType: string | null;
  excerpt: string;
}

export interface SessionSearchProjection {
  sessionId: string;
  title: string | null;
  excerpt: string;
  folderId: string | null;
  folderName: string | null;
  nodeId: string | null;
  status: string | null;
  backend: string | null;
  updatedAt: string | null;
  parentSessionId: string | null;
  cardNumber: number | null;
  cardTitle: string | null;
  cardStatus: string | null;
  agentName: string | null;
  reviewRequired: boolean;
  bestMatch: {
    eventId: number | null;
    matchSource: string;
    excerpt: string;
    eventType: string | null;
  };
  evidence: SessionSearchEvidence[];
  sessionUrl: string;
}

export type SearchNavigationResult = {
    kind: 'folder';
    id: string;
    title: string;
    folderId: string;
    projectPageId: string;
  };

type SessionListPayload = {
  sessions?: Array<Record<string, unknown>>;
  sessionList?: Array<Record<string, unknown>>;
  total?: number;
  hasMore?: boolean;
  nextCursor?: string | null;
};

type MessageSearchPayload = {
  results?: Array<Record<string, unknown>>;
  navigation_results?: Array<Record<string, unknown>>;
  session_results?: Array<Record<string, unknown>>;
  search_status?: Record<string, unknown>;
};

export function createSearchEndpoints({
  base,
  authFetch,
  readJson,
}: ApiRequestContext) {
  return {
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
        results: (payload.results ?? []).flatMap(toMessageSearchResult),
        navigationResults: (payload.navigation_results ?? [])
          .flatMap(toNavigationSearchResult),
        sessionResults: (payload.session_results ?? [])
          .flatMap(toSessionSearchProjection),
        searchStatus: toSessionMessageSearchStatus(payload.search_status),
      };
    },
  };
}

function toNavigationSearchResult(
  row: Record<string, unknown>,
): SearchNavigationResult[] {
  const kind = stringValue(row.kind);
  const id = stringValue(row.id);
  const title = stringValue(row.title);
  const folderId = stringValue(row.folder_id ?? row.folderId);
  const projectPageId = stringValue(row.project_page_id ?? row.projectPageId);
  if (!id || !title || !folderId || !projectPageId) return [];
  if (kind !== 'folder') return [];
  return [{ kind, id, title, folderId, projectPageId }];
}

function toMessageSearchResult(
  row: Record<string, unknown>,
): SessionMessageSearchResult[] {
  const sessionId = stringValue(row.session_id ?? row.sessionId);
  const eventId = numberValue(row.event_id ?? row.eventId);
  if (!sessionId || eventId === null) return [];
  return [{
    sessionId,
    eventId,
    eventType: stringValue(row.event_type ?? row.eventType) ?? 'message',
    matchSource: normalizeSearchMatchSource(
      row.match_source ?? row.matchSource,
      typeof __DEV__ !== 'undefined' && __DEV__,
    ),
    preview: stringValue(row.preview) ?? '',
    score: numberValue(row.score) ?? 0,
  }];
}

function toSessionSearchProjection(
  row: Record<string, unknown>,
): SessionSearchProjection[] {
  const result = row as unknown as SessionSearchResult;
  const sessionId = stringValue(result.session_id);
  if (!sessionId) return [];
  const bestMatch = result.best_match;
  return [{
    sessionId,
    title: stringValue(result.title),
    excerpt: stringValue(result.excerpt) ?? '',
    folderId: stringValue(result.folder_id),
    folderName: stringValue(result.folder_name),
    nodeId: stringValue(result.node_id),
    status: stringValue(result.status),
    backend: stringValue(result.backend),
    updatedAt: stringValue(result.updated_at),
    parentSessionId: stringValue(result.parent_session_id),
    cardNumber: numberValue(result.card_number),
    cardTitle: stringValue(result.card_title),
    cardStatus: stringValue(result.card_status),
    agentName: stringValue(result.agent_name),
    reviewRequired: result.review_required === true,
    bestMatch: {
      eventId: numberValue(bestMatch?.event_id),
      matchSource: stringValue(bestMatch?.match_source) ?? 'session',
      excerpt: stringValue(bestMatch?.excerpt) ?? stringValue(result.excerpt) ?? '',
      eventType: stringValue(bestMatch?.event_type),
    },
    evidence: toSessionSearchEvidence(result.evidence),
    sessionUrl: stringValue(result.session_url) ?? '',
  }];
}

function toSessionSearchEvidence(
  evidence: SessionSearchResult['evidence'] | undefined,
): SessionSearchEvidence[] {
  if (!Array.isArray(evidence)) return [];
  return evidence.map((item) => ({
    source: stringValue(item.source) ?? '',
    eventId: numberValue(item.event_id),
    eventType: stringValue(item.event_type),
    excerpt: stringValue(item.excerpt) ?? '',
  }));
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
