import type {
  CatalogBoardItem,
  CatalogBoardItemsDelta,
  CatalogFolder,
  CatalogState,
  SessionSummary,
} from "../shared/types";
import type { CatalogSessionsDelta } from "@soulstream/wire-schema/catalog";
import { applyCatalogSessionDisplayName } from "../shared/session-projections";
import { retainEqualValue } from "../lib/structural-sharing";

export function mergeCatalogSessionsDelta(
  current: CatalogState | null,
  folders: CatalogFolder[],
  delta: CatalogSessionsDelta,
  boardItemsDelta: CatalogBoardItemsDelta = {},
): CatalogState {
  const currentSessions = current?.sessions ?? {};
  let sessions = currentSessions;

  for (const [sessionId, assignment] of Object.entries(delta)) {
    const existing = sessions[sessionId];
    if (assignment === null) {
      if (!Object.prototype.hasOwnProperty.call(sessions, sessionId)) continue;
      if (sessions === currentSessions) sessions = { ...currentSessions };
      delete sessions[sessionId];
      continue;
    }
    if (
      existing?.folderId === assignment.folderId
      && existing.displayName === assignment.displayName
    ) {
      continue;
    }
    if (sessions === currentSessions) sessions = { ...currentSessions };
    sessions[sessionId] = assignment;
  }

  const boardItems = mergeCatalogBoardItemsDelta(
    current?.boardItems ?? [],
    boardItemsDelta,
  );

  // Live catalog rows are shared. Their missing star says nothing about this viewer.
  const previousFolders = new Map(current?.folders.map((folder) => [folder.id, folder]));
  const mergedFolders = folders.map((folder) => {
    const previous = previousFolders.get(folder.id);
    if (folder.starred !== undefined || previous?.starred === undefined
      || previous.projectPageId !== folder.projectPageId) return folder;
    return { ...folder, starred: previous.starred };
  });

  return retainEqualValue(current ?? undefined, current
    ? { ...current, folders: mergedFolders, sessions, ...(current.boardItems || Object.keys(boardItemsDelta).length ? { boardItems } : {}) }
    : { folders, sessions, boardItems });
}

export function mergeCatalogBoardItemsDelta(
  current: CatalogBoardItem[],
  delta: CatalogBoardItemsDelta,
): CatalogBoardItem[] {
  const entries = Object.entries(delta);
  if (entries.length === 0) return current;

  const seen = new Set<string>();
  let changed = false;
  const boardItems = current.flatMap((item) => {
    if (!Object.prototype.hasOwnProperty.call(delta, item.id)) return [item];
    seen.add(item.id);
    const incoming = delta[item.id];
    if (incoming === null) {
      changed = true;
      return [];
    }
    const retained = retainEqualValue(item, incoming);
    if (retained !== item) changed = true;
    return [retained];
  });

  for (const [boardItemId, incoming] of entries) {
    if (seen.has(boardItemId) || incoming === null) continue;
    boardItems.push(incoming);
    changed = true;
  }

  return changed ? boardItems : current;
}

export function applyCatalogDisplayName(
  session: SessionSummary,
  catalog: CatalogState,
): SessionSummary {
  return applyCatalogSessionDisplayName(
    session,
    catalog.sessions[session.agentSessionId],
  );
}

function shallowSessionSummaryEqual(left: SessionSummary, right: SessionSummary): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    const typedKey = key as keyof SessionSummary;
    if (left[typedKey] !== right[typedKey]) return false;
  }
  return true;
}

export function mergeSessionCreatedSummary(
  current: SessionSummary,
  incoming: SessionSummary,
): SessionSummary {
  const definedIncoming = Object.fromEntries(
    Object.entries(incoming).filter(([, value]) => value !== undefined),
  ) as Partial<SessionSummary>;
  return retainEqualValue(current, { ...current, ...definedIncoming });
}

export function mergeSessionAssignmentsFromSummaries(
  catalog: CatalogState,
  sessions: readonly SessionSummary[],
): CatalogState {
  let changed = false;
  const updatedSessions = { ...catalog.sessions };
  let updatedSessionList = catalog.sessionList;

  for (const session of sessions) {
    if (updatedSessionList) {
      const index = updatedSessionList.findIndex(
        (entry) => entry.agentSessionId === session.agentSessionId,
      );
      if (index === -1) {
        updatedSessionList = [...updatedSessionList, session];
        changed = true;
      } else {
        const current = updatedSessionList[index];
        const merged = mergeSessionCreatedSummary(current, session);
        if (!shallowSessionSummaryEqual(current, merged)) {
          updatedSessionList = updatedSessionList.map((entry, entryIndex) =>
            entryIndex === index ? merged : entry,
          );
          changed = true;
        }
      }
    } else {
      updatedSessionList = [session];
      changed = true;
    }

    if (session.folderId === undefined && session.displayName === undefined) continue;
    const current = updatedSessions[session.agentSessionId];
    const next = {
      folderId: session.folderId !== undefined ? session.folderId : current?.folderId ?? null,
      displayName:
        session.displayName !== undefined
          ? session.displayName ?? null
          : current?.displayName ?? null,
    };
    if (
      !current ||
      current.folderId !== next.folderId ||
      current.displayName !== next.displayName
    ) {
      updatedSessions[session.agentSessionId] = next;
      changed = true;
    }
  }

  return changed ? { ...catalog, sessions: updatedSessions, sessionList: updatedSessionList } : catalog;
}

export function upsertSessionAssignmentInCatalog(
  catalog: CatalogState,
  agentSessionId: string,
  folderId: string | null,
  session?: SessionSummary,
): CatalogState {
  const nextCatalog = session
    ? upsertSessionInCatalogSessionList(catalog, session)
    : catalog;
  return {
    ...nextCatalog,
    sessions: {
      ...nextCatalog.sessions,
      [agentSessionId]: { folderId, displayName: null },
    },
  };
}

export function upsertSessionInCatalogSessionList(
  catalog: CatalogState,
  session: SessionSummary,
): CatalogState {
  const current = catalog.sessionList ?? [];
  const exists = current.some((item) => item.agentSessionId === session.agentSessionId);
  return {
    ...catalog,
    sessionList: exists
      ? current.map((item) =>
          item.agentSessionId === session.agentSessionId
            ? mergeSessionCreatedSummary(item, session)
            : item,
        )
      : [session, ...current],
  };
}

export function updateSessionInCatalogSessionList(
  catalog: CatalogState,
  agentSessionId: string,
  updates: Partial<SessionSummary>,
): CatalogState {
  if (!catalog.sessionList) return catalog;
  const target = catalog.sessionList.find(
    (session) => session.agentSessionId === agentSessionId,
  );
  if (!target) return catalog;
  const updated = retainEqualValue(target, { ...target, ...updates });
  if (updated === target) return catalog;
  return {
    ...catalog,
    sessionList: catalog.sessionList.map((session) =>
      session.agentSessionId === agentSessionId ? updated : session,
    ),
  };
}

export function removeSessionFromCatalogSessionList(
  catalog: CatalogState,
  agentSessionId: string,
): CatalogState {
  if (!catalog.sessionList) return catalog;
  return {
    ...catalog,
    sessionList: catalog.sessionList.filter((session) => session.agentSessionId !== agentSessionId),
  };
}

export function preserveCatalogSessionList(
  incoming: CatalogState,
  current: CatalogState | null,
): CatalogState {
  if (current?.folderLevels !== undefined) incoming = { ...incoming, folderLevels: current.folderLevels };
  if (current?.folderRootLevel !== undefined) incoming = { ...incoming, folderRootLevel: current.folderRootLevel };
  if (current?.homeFolderId !== undefined) {
    incoming = { ...incoming, homeFolderId: current.homeFolderId };
  }
  if (incoming.sessionList) return incoming;
  if (!current?.sessionList) return incoming;
  return { ...incoming, sessionList: current.sessionList };
}
