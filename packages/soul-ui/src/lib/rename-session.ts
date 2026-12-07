import {
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import type { SessionSummary } from "../shared/types";
import { useDashboardStore } from "../stores/dashboard-store";
import { failureDetail, toastActionFailure } from "./action-failure-toast";

export interface RenameSessionApiConfig {
  /** 세션 ID를 받아 URL을 반환하는 함수 */
  url: (sessionId: string) => string;
  method?: "PUT" | "PATCH";
}

export interface RenameSessionOperations {
  renameSessionOptimistic: (
    sessionId: string,
    displayName: string | null,
    options?: RenameSessionOptimisticOptions,
  ) => Promise<void>;
}

export interface RenameSessionOptimisticOptions {
  queryClient?: QueryClient;
  onFailure?: (error: unknown) => void;
}

interface SessionPage {
  sessions: SessionSummary[];
  total: number;
}

interface ReviewQueueResult {
  sessions: SessionSummary[];
  total: number;
  hasMore?: boolean;
}

export function createRenameSessionOperation(config: RenameSessionApiConfig): RenameSessionOperations {
  const method = config.method ?? "PUT";

  async function renameSessionOptimistic(
    sessionId: string,
    displayName: string | null,
    options: RenameSessionOptimisticOptions = {},
  ): Promise<void> {
    const storeState = useDashboardStore.getState();
    const { catalog } = storeState;
    const prevDisplayName = catalog?.sessions[sessionId]?.displayName ?? null;
    const prevCatalogSummary = catalog?.sessionList?.find(
      (session) => session.agentSessionId === sessionId,
    );
    const prevActiveSummary = storeState.activeSessionSummary?.agentSessionId === sessionId
      ? storeState.activeSessionSummary
      : undefined;
    const previousInPages = (options.queryClient?.getQueriesData<InfiniteData<SessionPage>>({
      queryKey: ["sessions"],
      exact: false,
    }) ?? []).map(([queryKey, data]) => [
      queryKey,
      findSummary(data?.pages.flatMap((page) => page.sessions), sessionId),
    ] as const);
    const previousInReviews = (options.queryClient?.getQueriesData<ReviewQueueResult>({
      queryKey: ["v3-review-queue"],
      exact: false,
    }) ?? []).map(([queryKey, data]) => [queryKey, findSummary(data?.sessions, sessionId)] as const);

    updateStoreSessionDisplayName(sessionId, displayName);
    updateSessionQueryNames(options.queryClient, sessionId, displayName);
    updateReviewQueueDisplayName(options.queryClient, sessionId, displayName);

    try {
      const res = await fetch(config.url(sessionId), {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName }),
      });
      if (!res.ok) throw new Error(`Rename failed: ${res.status}`);
    } catch (err) {
      restoreStoreSessionDisplayName(sessionId, displayName, prevDisplayName, prevCatalogSummary, prevActiveSummary);
      for (const [queryKey, previous] of previousInPages) {
        if (!previous) continue;
        options.queryClient?.setQueryData<InfiniteData<SessionPage>>(queryKey, (current) => current && ({
          ...current,
          pages: current.pages.map((page) => ({
            ...page,
            sessions: restoreSessionSummaryName(page.sessions, sessionId, displayName, previous),
          })),
        }));
      }
      for (const [queryKey, previous] of previousInReviews) {
        if (!previous) continue;
        options.queryClient?.setQueryData<ReviewQueueResult>(queryKey, (current) => current && ({
          ...current,
          sessions: restoreSessionSummaryName(current.sessions, sessionId, displayName, previous),
        }));
      }
      if (options.onFailure) options.onFailure(err);
      else toastActionFailure((t) => t("sessions.writeFailure", { action: t("folders.planner.renameSession"), detail: failureDetail(err) }));
      throw err;
    }
  }

  return { renameSessionOptimistic };
}

function updateStoreSessionDisplayName(
  sessionId: string,
  displayName: string | null,
): void {
  useDashboardStore.getState().renameSession(sessionId, displayName);
  const state = useDashboardStore.getState();
  if (state.catalog?.sessionList) {
    const sessionList = updateSessionSummaryName(
      state.catalog.sessionList,
      sessionId,
      displayName,
    );
    if (sessionList !== state.catalog.sessionList) {
      state.setCatalog({ ...state.catalog, sessionList });
    }
  }
  const activeSummary = state.activeSessionSummary;
  if (activeSummary?.agentSessionId === sessionId && activeSummary.displayName !== displayName) {
    state.setActiveSessionSummary({ ...activeSummary, displayName });
  }
}

function findSummary(sessions: SessionSummary[] | undefined, sessionId: string): SessionSummary | undefined {
  return sessions?.find((session) => session.agentSessionId === sessionId);
}

function restoreStoreSessionDisplayName(
  sessionId: string,
  optimistic: string | null,
  previousDisplayName: string | null,
  previousCatalogSummary: SessionSummary | undefined,
  previousActiveSummary: SessionSummary | undefined,
): void {
  const assignment = useDashboardStore.getState().catalog?.sessions[sessionId];
  if (assignment && assignment.displayName === optimistic) {
    useDashboardStore.getState().renameSession(sessionId, previousDisplayName);
  }
  const state = useDashboardStore.getState();
  if (previousCatalogSummary && state.catalog?.sessionList) {
    const sessionList = restoreSessionSummaryName(
      state.catalog.sessionList,
      sessionId,
      optimistic,
      previousCatalogSummary,
    );
    if (sessionList !== state.catalog.sessionList) {
      state.setCatalog({ ...state.catalog, sessionList });
    }
  }
  const activeSummary = state.activeSessionSummary;
  if (previousActiveSummary && activeSummary?.agentSessionId === sessionId && activeSummary.displayName === optimistic) {
    const restored = restoreDisplayName(activeSummary, previousActiveSummary);
    if (restored !== activeSummary) state.setActiveSessionSummary(restored);
  }
}

function updateSessionQueryNames(
  queryClient: QueryClient | undefined,
  sessionId: string,
  displayName: string | null,
): void {
  queryClient?.setQueriesData<InfiniteData<SessionPage>>(
    { queryKey: ["sessions"], exact: false },
    (current) => {
      if (!current) return current;
      const pages = current.pages.map((page) => {
        const sessions = updateSessionSummaryName(page.sessions, sessionId, displayName);
        return sessions === page.sessions ? page : { ...page, sessions };
      });
      return pages.every((page, index) => page === current.pages[index])
        ? current
        : { ...current, pages };
    },
  );
}

function updateReviewQueueDisplayName(
  queryClient: QueryClient | undefined,
  sessionId: string,
  displayName: string | null,
): void {
  queryClient?.setQueriesData<ReviewQueueResult>(
    { queryKey: ["v3-review-queue"], exact: false },
    (current) => {
      if (!current) return current;
      const sessions = updateSessionSummaryName(current.sessions, sessionId, displayName);
      return sessions === current.sessions ? current : { ...current, sessions };
    },
  );
}

function updateSessionSummaryName(
  sessions: SessionSummary[],
  sessionId: string,
  displayName: string | null,
): SessionSummary[] {
  let changed = false;
  const updated = sessions.map((session) => {
    if (session.agentSessionId !== sessionId || session.displayName === displayName) {
      return session;
    }
    changed = true;
    return { ...session, displayName };
  });
  return changed ? updated : sessions;
}

function restoreSessionSummaryName(
  sessions: SessionSummary[],
  sessionId: string,
  optimistic: string | null,
  previous: SessionSummary,
): SessionSummary[] {
  let changed = false;
  const restored = sessions.map((session) => {
    if (session.agentSessionId !== sessionId || session.displayName !== optimistic) return session;
    const result = restoreDisplayName(session, previous);
    if (result !== session) changed = true;
    return result;
  });
  return changed ? restored : sessions;
}

function restoreDisplayName<T extends SessionSummary>(
  current: T,
  previous: SessionSummary,
): T {
  if (current.displayName === previous.displayName) return current;
  if (previous.displayName === undefined) {
    const { displayName: _displayName, ...withoutDisplayName } = current;
    return withoutDisplayName as T;
  }
  return { ...current, displayName: previous.displayName };
}

const defaultRenameOperation = createRenameSessionOperation({
  url: (sessionId) => `/api/sessions/${sessionId}/display-name`,
  method: "PATCH",
});

export const renameSessionOptimistic = defaultRenameOperation.renameSessionOptimistic;
