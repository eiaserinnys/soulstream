import { pageAllowed } from "../page/page_access.js";
import type { FastifyRequest } from "fastify";

import { isRecord } from "@soulstream/wire-schema/json-record";
import {
  folderPolicy,
  isBoardFolderAllowed,
  normalizeBoardAccess,
  visibleBoardFolderIds,
  type BoardAccess,
  type BoardAccessFolderRecord,
} from "../board/board_access.js";
import type { SessionStreamEvent } from "../sse/replay_broadcaster.js";
import { canReadSummarySession } from "./session_resource_access.js";
import type {
  SessionResourceAccessProvider,
  SessionResourceAccessRepository,
} from "./session_resource_access.js";
import {
  projectSessionFeedSummary,
  projectSessionFeedUpdate,
} from "./session_feed_projection.js";

export type SessionStreamEventFilterContext = {
  readonly feedOnly?: boolean;
};

export type SessionStreamEventFilter = (
  request: FastifyRequest,
  event: SessionStreamEvent,
  context?: SessionStreamEventFilterContext,
) => Promise<SessionStreamEvent | null>;

export type CreateSessionStreamEventFilterOptions = {
  readonly accessProvider: Pick<SessionResourceAccessProvider, "resolveAccess">;
  readonly repository: SessionResourceAccessRepository;
};

export function createSessionStreamEventFilter(
  options: CreateSessionStreamEventFilterOptions,
): SessionStreamEventFilter {
  return async (request, event, context = {}) => {
    const feedOnly = queryBool(request.query, "feed_display") ||
      (context.feedOnly ?? queryBool(request.query, "feed_only"));
    const access = normalizeBoardAccess(
      await options.accessProvider.resolveAccess({ request }),
    );
    if (event.type === "page_updated") {
      if (!access.restricted) return event;
      if (typeof event.page_id !== "string" || !event.page_id) return null;
      const target = await options.repository.pageUpdateTarget?.(event.page_id);
      if (!target?.folder) return null;
      const folders = folderPolicy(access) ? [] : await options.repository.listFoldersForAccess();
      const allowed = target.kind === "page"
        ? pageAllowed(access, target.folder, "view", folders)
        : isBoardFolderAllowed(access, folders, target.folder, "view");
      if (!allowed) return null;
      // Folder visibility permits a refresh signal without granting access to the project page.
      return target.kind === "project"
        ? { type: event.type, page_id: event.page_id, version: event.version }
        : event;
    }
    if (event.type === "catalog_updated") {
      return filterCatalogUpdatedEvent(event, access, feedOnly, options.repository);
    }

    if (event.type === "session_created" || event.type === "session_updated") {
      const scoped = await filterSessionUpsertEvent(
        event,
        access,
        feedOnly,
        options.repository,
      );
      return scoped === null ? null : projectSessionUpsertEvent(scoped);
    }

    if (event.type === "session_deleted") {
      return filterSessionDeletedEvent(event, access, feedOnly, options.repository);
    }

    if (access.restricted && (event.type === "card_updated" || event.type === "folder_updated")) {
      const folders = await options.repository.listFoldersForAccess();
      return filterFolderDeltaEvent(event, visibleBoardFolderIds(access, folders));
    }

    return event;
  };
}

function filterFolderDeltaEvent(
  event: SessionStreamEvent,
  visibleFolderIds: ReadonlySet<string>,
): SessionStreamEvent | null {
  const isVisible = (value: unknown) => typeof value === "string" && visibleFolderIds.has(value);
  if (!isVisible(event.folderId)) return null;
  if (event.type === "folder_updated") return event;

  const card = isRecord(event.card) ? event.card : null;
  if (event.removedFromScope === true || (card !== null && !isVisible(card.folderId))) {
    return {
      type: "card_updated",
      cardId: event.cardId,
      folderId: event.folderId,
      ...(event.version !== undefined ? { version: event.version } : {}),
      changeScopes: ["deleted"],
      removedFromScope: true,
      ...(event.lastEventId !== undefined ? { lastEventId: event.lastEventId } : {}),
    };
  }
  const { sourceFolderId, card: _card, ...visible } = event;
  const { dependsOn: _crossFolderDependencies, ...visibleCard } = card ?? {};
  return {
    ...visible,
    ...(isVisible(sourceFolderId) ? { sourceFolderId } : {}),
    ...(card === null ? {} : { card: visibleCard }),
  };
}

function projectSessionUpsertEvent(
  event: SessionStreamEvent,
): SessionStreamEvent | null {
  if (event.type === "session_updated") {
    return projectSessionFeedUpdate(event) as SessionStreamEvent | null;
  }
  const session = isRecord(event.session) ? event.session : event;
  const projected: SessionStreamEvent = {
    type: "session_created",
    session: projectSessionFeedSummary(session),
  };
  for (const key of ["nodeId", "folder_id", "folderId"] as const) {
    if (Object.hasOwn(event, key)) projected[key] = event[key];
  }
  return projected;
}

async function filterCatalogUpdatedEvent(
  event: SessionStreamEvent,
  access: Required<BoardAccess>,
  feedOnly: boolean,
  repository: SessionResourceAccessRepository,
): Promise<SessionStreamEvent> {
  if (
    Array.isArray(event.folders)
    && isRecord(event.sessions_delta)
    && isRecord(event.board_items_delta)
  ) {
    const folders = event.folders;
    const folderRecords = folderAccessRecords(folders);
    const visibleFolderIds = access.restricted
      ? visibleBoardFolderIds(access, folderRecords)
      : undefined;
    const feedExcludedFolderIds = feedOnly
      ? excludedFromFeedFolderIds(folderRecords)
      : undefined;
    const scopedFolders = visibleFolderIds
      ? filterFoldersByVisibleIds(folders, visibleFolderIds)
      : folders;
    const items = filterCatalogDeltaEntries(event.board_items_delta, assignmentFolderId, visibleFolderIds, feedExcludedFolderIds);
    if (visibleFolderIds) {
      const targets = [];
      for (const [key, item] of Object.entries(items)) {
        if (!isRecord(item)) continue;
        const kind = stringOrNull(item.itemType) ?? stringOrNull(item.item_type);
        const id = stringOrNull(item.itemId) ?? stringOrNull(item.item_id);
        if (!kind && !id && !folderPolicy(access)) continue;
        if (!kind || !id) items[key] = null;
        else if (kind === "subfolder") {
          if (!visibleFolderIds.has(id)) items[key] = null;
        } else targets.push({key, kind, id});
      }
      if (targets.length) {
        const folders = await repository.boardTargetFolders?.(targets);
        const hidden = await repository.hiddenSummarySessionIds?.(
          targets.filter(target => target.kind === "session").map(target => target.id),
          folderPolicy(access)?.userId || null,
        );
        for (const {key, kind, id} of targets) {
          const target = folders?.get(key);
          if (!target || !visibleFolderIds.has(target) || (kind === "session" && hidden?.has(id))) items[key] = null;
        }
      }
    }
    return {
      ...event,
      folders: scopedFolders,
      sessions_delta: filterCatalogDeltaEntries(
        await hideSummaryAssignments(event.sessions_delta, access, repository),
        (value) => assignmentFolderId(value),
        visibleFolderIds,
        feedExcludedFolderIds,
      ),
      board_items_delta: items,
    };
  }

  const catalog = isRecord(event.catalog) ? event.catalog : {};
  const catalogFolders = Array.isArray(catalog.folders)
    ? catalog.folders
    : await repository.listFoldersForAccess();
  const folderRecords = folderAccessRecords(catalogFolders);
  const sessions = await hideSummaryAssignments(isRecord(catalog.sessions) ? catalog.sessions : {}, access, repository);
  const scopedFolders = access.restricted
    ? filterFoldersForAccess(access, catalogFolders)
    : catalogFolders;
  let scopedSessions = access.restricted
    ? filterSessionAssignmentsForAccess(access, folderRecords, sessions)
    : sessions;
  if (feedOnly) {
    scopedSessions = filterFeedSessionAssignments(catalogFolders, scopedSessions);
  }
  return {
    ...event,
    catalog: {
      ...catalog,
      folders: scopedFolders,
      sessions: scopedSessions,
    },
  };
}

async function hideSummaryAssignments(sessions: Record<string, unknown>, access: BoardAccess, repository: SessionResourceAccessRepository) {
  if (!access.restricted || !repository.hiddenSummarySessionIds) return sessions;
  const hidden = await repository.hiddenSummarySessionIds(Object.keys(sessions), folderPolicy(access)?.userId || null);
  return Object.fromEntries(Object.entries(sessions).filter(([id]) => !hidden.has(id)));
}

function filterCatalogDeltaEntries(
  delta: Record<string, unknown>,
  resolveFolderId: (value: unknown) => string | null,
  visibleFolderIds: ReadonlySet<string> | undefined,
  feedExcludedFolderIds: ReadonlySet<string> | undefined,
): Record<string, unknown> {
  return Object.fromEntries(Object.entries(delta).map(([id, value]) => {
    if (value === null) return [id, null];
    const folderId = resolveFolderId(value);
    if (
      (visibleFolderIds !== undefined
        && !visibleFolderIds.has(folderId ?? ""))
      || (folderId !== null && feedExcludedFolderIds?.has(folderId) === true)
    ) {
      return [id, null];
    }
    return [id, value];
  }));
}

function filterFoldersByVisibleIds<T>(
  folders: readonly T[],
  visibleFolderIds: ReadonlySet<string>,
): T[] {
  return folders.filter((folder) => {
    const id = folderId(folder);
    return id !== null && visibleFolderIds.has(id);
  });
}

function excludedFromFeedFolderIds(
  folders: readonly BoardAccessFolderRecord[],
): Set<string> {
  return new Set(folders.flatMap((folder) =>
    isRecord(folder.settings) && folder.settings.excludeFromFeed === true
      ? [folder.id]
      : []
  ));
}

async function filterSessionUpsertEvent(
  event: SessionStreamEvent,
  access: Required<BoardAccess>,
  feedOnly: boolean,
  repository: SessionResourceAccessRepository,
): Promise<SessionStreamEvent | null> {
  const session = isRecord(event.session) ? event.session : event;
  let folderId =
    stringOrNull(event.folder_id) ??
    stringOrNull(event.folderId) ??
    stringOrNull(session.folder_id) ??
    stringOrNull(session.folderId);
  let sessionType =
    stringOrNull(event.session_type) ??
    stringOrNull(event.sessionType) ??
    stringOrNull(session.session_type) ??
    stringOrNull(session.sessionType);
  const sessionId =
    stringOrNull(event.agent_session_id) ??
    stringOrNull(event.agentSessionId) ??
    stringOrNull(session.agent_session_id) ??
    stringOrNull(session.agentSessionId);
  const hasNotices = carriesNotificationPayload(event);

  if (!access.restricted && !feedOnly && !hasNotices) return event;

  if (
    sessionId !== null &&
    (access.restricted ||
      (feedOnly && (folderId === null || sessionType === null)) ||
      (folderId === null && hasNotices))
  ) {
    const row = await repository.getSessionAccessRecord(sessionId);
    if (row !== null) {
      if (row.summaryRun) return canReadSummarySession(access, row) ? event : null;
      folderId = row.folderId;
      sessionType = row.sessionType ?? null;
    } else if (access.restricted) {
      return null;
    }
  }

  if (!access.restricted && folderId === null) {
    return feedOnly && sessionType === "llm" ? null : event;
  }
  const folders = await repository.listFoldersForAccess();
  if (access.restricted && !isBoardFolderAllowed(access, folders, folderId)) {
    return null;
  }
  if (feedOnly && (folderExcludesFeed(folders, folderId) || sessionType === "llm")) {
    return null;
  }
  return folderExcludesNotifications(folders, folderId)
    ? stripNotificationPayload(event)
    : event;
}

function carriesNotificationPayload(event: SessionStreamEvent): boolean {
  if (Array.isArray(event.notices) && event.notices.length > 0) return true;
  const session = isRecord(event.session) ? event.session : event;
  return Array.isArray(session.recentNotices) && session.recentNotices.length > 0;
}

function stripNotificationPayload(event: SessionStreamEvent): SessionStreamEvent {
  const { notices: _notices, ...withoutDeltaNotices } = event;
  if (!isRecord(event.session)) return withoutDeltaNotices;
  const { recentNotices: _recentNotices, ...session } = event.session;
  return {
    ...withoutDeltaNotices,
    session: {
      ...session,
      recentNotices: [],
      noticesTruncated:
        session.noticesTruncated === true ||
        (Array.isArray(_recentNotices) && _recentNotices.length > 0),
    },
  };
}

async function filterSessionDeletedEvent(
  event: SessionStreamEvent,
  access: Required<BoardAccess>,
  feedOnly: boolean,
  repository: SessionResourceAccessRepository,
): Promise<SessionStreamEvent | null> {
  const sessionId =
    stringOrNull(event.agent_session_id) ?? stringOrNull(event.agentSessionId);
  if (sessionId === null) return null;

  const row = await repository.getSessionAccessRecord(sessionId);
  if (row === null) return access.restricted ? null : event;
  if (row.summaryRun) return canReadSummarySession(access, row) ? event : null;

  const folders = await repository.listFoldersForAccess();
  if (access.restricted && !isBoardFolderAllowed(access, folders, row.folderId)) {
    return null;
  }
  if (
    feedOnly &&
    (folderExcludesFeed(folders, row.folderId) || row.sessionType === "llm")
  ) {
    return null;
  }
  return event;
}

function filterFoldersForAccess<T>(
  access: Required<BoardAccess>,
  folders: readonly T[],
): T[] {
  const records = folderAccessRecords(folders);
  return folders.filter((folder) => {
    const id = folderId(folder);
    return id !== null && isBoardFolderAllowed(access, records, id);
  });
}

function filterSessionAssignmentsForAccess(
  access: Required<BoardAccess>,
  folders: readonly BoardAccessFolderRecord[],
  sessions: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(sessions).filter(([, assignment]) =>
      isBoardFolderAllowed(access, folders, assignmentFolderId(assignment))
    ),
  );
}

function filterFeedSessionAssignments(
  folders: readonly unknown[],
  sessions: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(sessions).filter(([, assignment]) =>
      !folderExcludesFeed(folders, assignmentFolderId(assignment))
    ),
  );
}

function folderExcludesFeed(folders: readonly unknown[], folderId: string | null): boolean {
  if (folderId === null) return false;
  const folder = folders.find((item) => folderIdFromRecord(item) === folderId);
  if (!isRecord(folder)) return false;
  const settings = folder.settings;
  return isRecord(settings) && settings.excludeFromFeed === true;
}

function folderExcludesNotifications(
  folders: readonly unknown[],
  folderId: string | null,
): boolean {
  if (folderId === null) return false;
  const folder = folders.find((item) => folderIdFromRecord(item) === folderId);
  if (!isRecord(folder)) return false;
  return isRecord(folder.settings) && folder.settings.excludeFromNotification === true;
}

function folderAccessRecords(folders: readonly unknown[]): BoardAccessFolderRecord[] {
  return folders.flatMap((folder) => {
    const id = folderIdFromRecord(folder);
    if (id === null) return [];
    return [{
      id,
      parentFolderId: parentFolderIdFromRecord(folder),
      settings: isRecord(folder) ? folder.settings : undefined,
    }];
  });
}

function folderId(value: unknown): string | null {
  return folderIdFromRecord(value);
}

function folderIdFromRecord(value: unknown): string | null {
  if (!isRecord(value)) return null;
  return stringOrNull(value.id);
}

function parentFolderIdFromRecord(value: unknown): string | null {
  if (!isRecord(value)) return null;
  return stringOrNull(value.parentFolderId) ?? stringOrNull(value.parent_folder_id);
}

function assignmentFolderId(value: unknown): string | null {
  if (!isRecord(value)) return null;
  return stringOrNull(value.folderId) ?? stringOrNull(value.folder_id);
}

function queryBool(query: unknown, key: string): boolean {
  if (typeof query !== "object" || query === null || !(key in query)) return false;
  const value = (query as Record<string, unknown>)[key];
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" && ["1", "true", "yes", "on"].includes(raw.toLowerCase());
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}
