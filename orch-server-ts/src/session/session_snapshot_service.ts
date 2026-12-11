import type { InMemoryNodeRegistry } from "../node/registry.js";
import type { CachedNodeSession } from "../node/session_cache.js";
import type { SessionStreamSnapshot } from "../sse/sse_replay_routes.js";
import { serializeSessionRow } from "../runtime/live_session_serialization.js";
import type { AgentPortraitUrlResolver } from "../node/agent_portrait_model.js";
import type { AgentProfileIdentityOverlay } from "../node/agent_profile_lookup.js";
import { PERSISTENT_INSTRUCTIONS_METADATA_TYPE } from "@soulstream/wire-schema/persistent-session-instructions";
import {
  projectSessionFeedSummary,
  sessionFeedActivityMs,
} from "./session_feed_projection.js";

export type SessionSnapshotQuery = {
  session_ids?: string[];
  folderId?: string;
  folder_id?: string;
  session_type?: string;
  search?: string;
  node_id?: string;
  status?: string[];
  backend?: string[];
  updated_after?: string;
  feed_only?: boolean;
  feed_display?: boolean;
  offset?: number;
  limit?: number;
  cursor?: string;
};

export type SessionSnapshotListResponse = {
  sessions: Record<string, unknown>[];
  sessionList?: Record<string, unknown>[];
  total: number;
  cursor: string | null;
  nextCursor: string | null;
  hasMore: boolean;
};

export type SessionSnapshotListResponseOptions = {
  includeDetails?: boolean;
  includeSessionList?: boolean;
};

export type SessionSnapshotRecord = Record<string, unknown> & {
  agent_session_id: string;
  agentSessionId: string;
  nodeId: string;
  connected: boolean;
  fresh: boolean;
};

export type SessionSnapshotServiceOptions = {
  registry: InMemoryNodeRegistry;
  agentProfiles?: () => readonly AgentProfileIdentityOverlay[];
  agentPortraitUrl?: AgentPortraitUrlResolver;
};

const DEFAULT_LIMIT = 50;
export const SESSION_SNAPSHOT_MAX_LIMIT = 200;
export const SESSION_SNAPSHOT_MAX_TARGET_IDS = SESSION_SNAPSHOT_MAX_LIMIT;
const SESSION_LIST_PROMPT_PREVIEW_LENGTH = 200;

export class SessionSnapshotService {
  private readonly registry: InMemoryNodeRegistry;
  private readonly agentProfiles: () => readonly AgentProfileIdentityOverlay[];
  private readonly agentPortraitUrl: AgentPortraitUrlResolver | undefined;

  constructor(options: SessionSnapshotServiceOptions) {
    this.registry = options.registry;
    this.agentPortraitUrl = options.agentPortraitUrl;
    this.agentProfiles = options.agentProfiles ?? (() => []);
  }

  listSessions(query: SessionSnapshotQuery = {}): SessionSnapshotListResponse {
    const offset = resolveSessionSnapshotOffset(query);
    const limit = resolveSessionSnapshotLimit(query.limit);
    const normalizedQuery = {
      ...query,
      session_ids: resolveSessionSnapshotIds(query.session_ids),
    };
    const filtered = this.registry.sessionCache
      .listSessions()
      .map((session) => ({
        session,
        snapshot: this.projectSession(session),
      }))
      .filter(({ snapshot }) => matchesQuery(snapshot, normalizedQuery))
      .sort((left, right) => compareSessions(
        left.session,
        right.session,
        normalizedQuery.feed_only === true || normalizedQuery.feed_display === true,
        normalizedQuery.feed_display === true,
        left.snapshot,
        right.snapshot,
      ));
    const page = filtered
      .slice(offset, offset + limit)
      .map((entry) => normalizedQuery.feed_only === true || normalizedQuery.feed_display === true
        ? {
            ...projectSessionFeedSummary(entry.snapshot),
            historyArchived: entry.snapshot.historyArchived === true,
          }
        : entry.snapshot);
    return buildSessionSnapshotListResponse(
      page,
      filtered.length,
      offset,
      limit,
      {
        includeDetails: normalizedQuery.session_ids?.length === 1,
        includeSessionList: normalizedQuery.feed_display !== true,
      },
    );
  }

  loadSessionStreamSnapshot(query: SessionSnapshotQuery = {}): Promise<SessionStreamSnapshot> {
    const feedDisplay = query.feed_display === true;
    const snapshot = this.listSessions(feedDisplay
      ? { ...query, limit: query.limit ?? 30 }
      : query);
    return Promise.resolve({
      sessions: snapshot.sessions,
      total: snapshot.total,
      ...(feedDisplay
        ? {
            hasMore: snapshot.hasMore,
            nextCursor: snapshot.nextCursor,
            folders: [],
          }
        : {}),
    });
  }

  private projectSession(session: CachedNodeSession): SessionSnapshotRecord {
    const owner = this.registry.findSessionOwner(session.agentSessionId);
    return {
      ...session.payload,
      ...serializeSessionRow(
        {
          ...session.payload,
          session_id: session.agentSessionId,
          node_id: session.nodeId,
          status: session.status,
          last_event_id: session.lastEventId,
        },
        {
          registry: this.registry,
          agentProfiles: this.agentProfiles(),
          agentPortraitUrl: this.agentPortraitUrl,
        },
      ),
      agent_session_id: session.agentSessionId,
      agentSessionId: session.agentSessionId,
      nodeId: session.nodeId,
      status: session.status,
      last_event_id: session.lastEventId,
      connected: owner?.connected ?? false,
      fresh: session.fresh,
    };
  }
}

export function resolveSessionSnapshotOffset(query: SessionSnapshotQuery): number {
  if (query.cursor !== undefined && query.cursor.length > 0) {
    const cursorOffset = Number.parseInt(query.cursor, 10);
    return Number.isFinite(cursorOffset) && cursorOffset >= 0 ? cursorOffset : 0;
  }
  return query.offset !== undefined &&
    Number.isInteger(query.offset) &&
    query.offset >= 0
    ? query.offset
    : 0;
}

export function resolveSessionSnapshotLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 0) return DEFAULT_LIMIT;
  if (limit === 0) return SESSION_SNAPSHOT_MAX_LIMIT;
  return Math.min(limit, SESSION_SNAPSHOT_MAX_LIMIT);
}

export function resolveSessionSnapshotIds(
  sessionIds: string[] | undefined,
): string[] | undefined {
  return sessionIds?.slice(0, SESSION_SNAPSHOT_MAX_TARGET_IDS);
}

export function buildSessionSnapshotListResponse(
  sessions: Record<string, unknown>[],
  total: number,
  offset: number,
  limit: number,
  options: SessionSnapshotListResponseOptions = {},
): SessionSnapshotListResponse {
  const loadedCount = offset + sessions.length;
  const hasMore = limit > 0 && loadedCount < total;
  const nextCursor = hasMore ? String(offset + limit) : null;
  const responseSessions = options.includeDetails
    ? sessions
    : sessions.map(projectSessionListSummary);
  return {
    sessions: responseSessions,
    ...(options.includeSessionList === false
      ? {}
      : { sessionList: responseSessions }),
    total,
    cursor: nextCursor,
    nextCursor,
    hasMore,
  };
}

function projectSessionListSummary(
  session: Record<string, unknown>,
): Record<string, unknown> {
  const summary = { ...session };
  if (typeof summary.prompt === "string") {
    summary.prompt = summary.prompt.slice(0, SESSION_LIST_PROMPT_PREVIEW_LENGTH);
  }
  if (Array.isArray(summary.metadata)) {
    summary.metadataCount = summary.metadata.length;
    summary.metadata = latestMetadataEntryPerType(summary.metadata);
  } else {
    delete summary.metadata;
  }
  return summary;
}

function latestMetadataEntryPerType(metadata: unknown[]): unknown[] {
  const latestByType = new Map<string, { entry: unknown; index: number }>();
  metadata.forEach((entry, index) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return;
    const type = (entry as Record<string, unknown>).type;
    if (typeof type !== "string" || type.length === 0) return;
    if (type === PERSISTENT_INSTRUCTIONS_METADATA_TYPE) return;
    latestByType.set(type, { entry, index });
  });
  return [...latestByType.values()]
    .sort((left, right) => left.index - right.index)
    .map(({ entry }) => entry);
}

function matchesQuery(
  session: SessionSnapshotRecord,
  query: SessionSnapshotQuery,
): boolean {
  if (
    query.session_ids !== undefined &&
    !query.session_ids.includes(session.agentSessionId)
  ) {
    return false;
  }
  const folderId = query.folder_id ?? query.folderId;
  if (
    folderId !== undefined &&
    fieldValue(session, "folder_id", "folderId") !== folderId
  ) {
    return false;
  }
  if (
    query.session_type !== undefined &&
    fieldValue(session, "session_type", "sessionType") !== query.session_type
  ) {
    return false;
  }
  if (
    query.node_id !== undefined &&
    fieldValue(session, "node_id", "nodeId") !== query.node_id
  ) {
    return false;
  }
  if (
    query.status !== undefined &&
    !query.status.includes(String(fieldValue(session, "status", "status") ?? ""))
  ) {
    return false;
  }
  if (
    query.backend !== undefined &&
    !query.backend.includes(String(fieldValue(session, "backend", "backend") ?? ""))
  ) {
    return false;
  }
  if (query.updated_after !== undefined) {
    const updatedAt = Date.parse(String(fieldValue(session, "updated_at", "updatedAt") ?? ""));
    const updatedAfter = Date.parse(query.updated_after);
    if (!Number.isFinite(updatedAt) || !Number.isFinite(updatedAfter) || updatedAt < updatedAfter) {
      return false;
    }
  }
  if (
    (query.feed_only === true || query.feed_display === true) &&
    fieldValue(session, "session_type", "sessionType") === "llm"
  ) {
    return false;
  }
  if (
    query.feed_display === true &&
    fieldValue(session, "status", "status") !== "running" &&
    fieldValue(session, "review_state", "reviewState") !== "needs_review"
  ) {
    return false;
  }
  if (query.search !== undefined && !matchesMetadataSearch(session, query.search)) {
    return false;
  }
  return true;
}

function matchesMetadataSearch(
  session: SessionSnapshotRecord,
  search: string,
): boolean {
  const normalized = search.trim().toLocaleLowerCase();
  if (normalized.length === 0) return true;
  return [
    fieldValue(session, "display_name", "displayName"),
    session.title,
    session.agentSessionId,
    fieldValue(session, "folder_name", "folderName"),
    fieldValue(session, "folder_id", "folderId"),
    fieldValue(session, "node_id", "nodeId"),
  ].some((value) =>
    typeof value === "string" &&
    value.toLocaleLowerCase().includes(normalized)
  );
}

function fieldValue(
  session: SessionSnapshotRecord,
  snakeKey: string,
  camelKey: string,
): unknown {
  return session[snakeKey] ?? session[camelKey];
}

function compareSessions(
  left: CachedNodeSession,
  right: CachedNodeSession,
  feedOnly: boolean,
  feedDisplay: boolean,
  leftSnapshot: Record<string, unknown>,
  rightSnapshot: Record<string, unknown>,
): number {
  if (feedOnly) {
    if (feedDisplay) {
      const runningDiff = Number(right.status === "running") - Number(left.status === "running");
      if (runningDiff !== 0) return runningDiff;
    }
    const activityDiff = sessionFeedActivityMs(rightSnapshot) -
      sessionFeedActivityMs(leftSnapshot);
    if (activityDiff !== 0) return activityDiff;
    return right.agentSessionId.localeCompare(left.agentSessionId);
  }
  const updatedDiff = right.updatedAtMs - left.updatedAtMs;
  if (updatedDiff !== 0) return updatedDiff;
  return left.agentSessionId.localeCompare(right.agentSessionId);
}
