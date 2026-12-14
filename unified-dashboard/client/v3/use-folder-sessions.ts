import { folderErrorText } from "./folder-messages";
import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toSessionSummary, type SessionSummary } from "@seosoyoung/soul-ui";

import { OPTIMISTIC_SESSION_ID_PREFIX } from "../lib/session-create";
import { loadFolderSessionPage, type PlannerDataDependencies, type PlannerPage } from "./planner-data";

interface FolderSessionsState {
  folderId: string;
  items: SessionSummary[];
  nextCursor: string | null;
  loadingMore: boolean;
  loadFailed: boolean;
  hasLoadedMore: boolean;
  firstSliceIds: ReadonlySet<string>;
}

export async function loadMemberSessions(dependencies: PlannerDataDependencies, folderId: string, cursor?: string) {
  const params = new URLSearchParams({ folderId, limit: "50", omitLegacySessionList: "true" });
  if (cursor) params.set("cursor", cursor);
  const page = await dependencies.fetchPlanner(`/api/sessions?${params}`) as {
    sessions: Record<string, unknown>[];
    nextCursor?: string | null;
    total: number;
  };
  return {
    items: page.sessions.map(toSessionSummary).filter(session => session.folderId === folderId),
    nextCursor: page.nextCursor ?? null,
    total: page.total,
  };
}

export function useFolderSessions({ dependencies, folderId, initial, notify, member = false }: {
  dependencies: PlannerDataDependencies;
  folderId: string | null;
  member?: boolean;
  initial: PlannerPage<SessionSummary> | null;
  notify(message: string): void;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<FolderSessionsState | null>(() => folderId && initial
    ? firstSlice(folderId, initial)
    : null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const inFlightFolderRef = useRef<string | null>(null);

  useEffect(() => {
    if (!folderId || !initial) {
      setState(null);
      return;
    }
    setState(current => current?.folderId === folderId
      ? refreshFirstSlice(current, initial)
      : firstSlice(folderId, initial));
  }, [folderId, initial]);

  const loadMore = useCallback(async () => {
    if (!state?.nextCursor || state.folderId !== folderId || state.loadingMore
      || inFlightFolderRef.current === state.folderId) return;
    const current = state;
    inFlightFolderRef.current = current.folderId;
    setState({ ...current, loadingMore: true, loadFailed: false });
    try {
      const loadPage = member ? loadMemberSessions : loadFolderSessionPage;
      const page = await loadPage(dependencies, current.folderId, current.nextCursor ?? undefined);
      setState((latest) => latest?.folderId === current.folderId ? {
        ...latest,
        items: mergeSessions(latest.items, page.items),
        nextCursor: page.nextCursor,
        loadingMore: false,
        loadFailed: false,
        hasLoadedMore: true,
      } : latest);
    } catch (error) {
      notify(t("folders.errors.moreSessions", { detail: folderErrorText(t, error) }));
      setState((latest) => latest?.folderId === current.folderId
        ? { ...latest, loadingMore: false, loadFailed: true } : latest);
    } finally {
      if (inFlightFolderRef.current === current.folderId) inFlightFolderRef.current = null;
    }
  }, [t, dependencies, folderId, member, notify, state]);

  const removeSessions = useCallback((sessionIds: readonly string[]) => {
    const removed = new Set(sessionIds);
    setState((current) => current ? {
      ...current,
      items: current.items.filter((session) => !removed.has(session.agentSessionId)),
    } : current);
  }, []);

  const moveSession = useCallback((sessionId: string, targetFolderId: string) => {
    setState((current) => current && current.folderId !== targetFolderId ? {
      ...current,
      items: current.items.filter((session) => session.agentSessionId !== sessionId),
    } : current);
  }, []);

  const hideSessions = useCallback((sessionIds: readonly string[]) => {
    setHidden((current) => new Set([...current, ...sessionIds]));
    return () => setHidden((current) => new Set([...current].filter((id) => !sessionIds.includes(id))));
  }, []);

  const visible = useMemo(() => state && hidden.size
    ? { ...state, items: state.items.filter((session) => !hidden.has(session.agentSessionId)) }
    : state, [hidden, state]);

  return { state: visible, loadMore, removeSessions, moveSession, hideSessions };
}

function firstSlice(folderId: string, initial: PlannerPage<SessionSummary>): FolderSessionsState {
  return {
    folderId,
    items: initial.items,
    nextCursor: initial.nextCursor,
    loadingMore: false,
    loadFailed: false,
    hasLoadedMore: false,
    firstSliceIds: new Set(initial.items.map((session) => session.agentSessionId)),
  };
}

function refreshFirstSlice(current: FolderSessionsState, initial: PlannerPage<SessionSummary>): FolderSessionsState {
  const latest = new Set(initial.items.map((session) => session.agentSessionId));
  const paged = current.hasLoadedMore && initial.nextCursor !== null;
  const tail = initial.items.at(-1)?.updatedAt;
  const kept = current.items.filter(({ agentSessionId, updatedAt }) => !latest.has(agentSessionId) && (
    agentSessionId.startsWith(OPTIMISTIC_SESSION_ID_PREFIX)
    || (paged && (!current.firstSliceIds.has(agentSessionId) || Boolean(tail && updatedAt && updatedAt < tail)))
  ));
  return {
    ...current,
    items: [...initial.items, ...kept],
    nextCursor: paged ? current.nextCursor : initial.nextCursor,
    hasLoadedMore: paged,
    firstSliceIds: latest,
  };
}

function mergeSessions(current: readonly SessionSummary[], incoming: readonly SessionSummary[]): SessionSummary[] {
  const byId = new Map(current.map((session) => [session.agentSessionId, session]));
  for (const session of incoming) byId.set(session.agentSessionId, session);
  return [...byId.values()];
}
