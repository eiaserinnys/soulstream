import { useCardStore } from "../cards/card-store";
/**
 * useSessionStreamCacheSync
 *
 * SSE delta 이벤트를 받아 TanStack Query 캐시와 dashboard store를
 * 동기화하는 훅. EventSource 연결 자체는 useSessionStreamSSE가 관리한다.
 *
 * useSessionListProvider의 상세 로직(이벤트별 콜백)을 이쪽으로 옮겨
 * Provider 훅은 useInfiniteQuery 설정과 public API 반환에 집중한다.
 */

import { useCallback, useEffect, useRef } from "react";
import {
  useQueryClient,
  type InfiniteData,
  type QueryKey,
} from "@tanstack/react-query";
import { retainEqualValue } from "../lib/structural-sharing";
import { useDashboardStore } from "../stores/dashboard-store";
import { failChatDelivery } from "../stores/chat-outbox";
import { toSessionSummary } from "../shared/mappers";
import type { PersistentReportEntry, PersistentReportMachineClosed } from "@soulstream/wire-schema/persistent-report";
import type {
  CatalogState,
  SessionSummary,
} from "../shared/types";
import type {
  CatalogUpdatedStreamEvent,
  PageUpdatedStreamEvent,
  CustomViewUpdatedStreamEvent,
  ReplayGapStreamEvent,
  FolderUpdatedStreamEvent,
  CardUpdatedStreamEvent,
  SessionDeliveryFailedStreamEvent,
  SessionListStreamEvent,
  SessionCreatedStreamEvent,
  SessionDeletedStreamEvent,
  SessionUpdatedStreamEvent,
  SessionStreamEvent,
  StreamMetaStreamEvent,
} from "../shared/stream-events";
import {
  applySessionSummarySnapshot,
  applySessionSummarySnapshotToList,
  applySessionCreated,
  mergeSessionCreatedSummary,
  applySessionDeleted,
  applySessionUpdatedEvent,
  buildSessionUpdates,
  findSessionInPages,
  mergeCatalogSessionsDelta,
  preserveCatalogSessionList,
  reconcileSessionPagesForCatalog,
  removeSessionFromCatalogSessionList,
  shouldApplySessionCreatedToCache,
  updateSessionInCatalogSessionList,
  upsertSessionAssignmentInCatalog,
  upsertSessionInCatalogSessionList,
} from "./session-stream-helpers";
import { useSessionStreamSSE } from "./useSessionStreamSSE";
import {
  applySessionFeedDelta,
  hydrateNoticeBaseline,
  takeLiveSessionNotices,
  type NoticeBaseline,
} from "./session-feed-projection";
import { appendBrowserNotices } from "../shared/browser-notices";

interface SessionPage {
  sessions: SessionSummary[];
  total: number;
}

const MAX_RECOVERY_EVENT_QUEUE = 10_000;
const RECOVERY_RETRY_BASE_MS = 1_000;
const RECOVERY_RETRY_MAX_MS = 30_000;

interface StreamRecovery {
  events: SessionStreamEvent[];
  restart: boolean;
  postInFlightRefetch: boolean;
  inFlight: boolean;
  retryAttempt: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
}

export interface UseSessionStreamCacheSyncOptions {
  /** 구독 활성화 여부. false면 연결하지 않는다. */
  enabled: boolean;
  /**
   * 매 connect 시 호출되어 SSE URL을 반환한다 (Last-Event-ID/instance_id 동적 부착용).
   * 이 옵션은 useSessionStreamSSE에 그대로 패스스루된다.
   */
  urlBuilder: () => string;
  queryKey: QueryKey;
  onEventIdAdvance?: (lastEventId: string) => void;
  onStreamMeta?: (event: StreamMetaStreamEvent) => boolean | void;
  /** replay_gap 수신 시 호출 (풀 refetch 트리거용). */
  onReplayGap?: (event: ReplayGapStreamEvent) => boolean | void;
  /** folder_updated 수신 시 호출 (폴더 snapshot projection 갱신용). */
  onCardUpdated?: (event: CardUpdatedStreamEvent) => void;
  onFolderUpdated?: (event: FolderUpdatedStreamEvent) => void;
  /** session_deleted 캐시 반영 뒤 detail cursor 같은 외부 projection을 회수한다. */
  onSessionDeleted?: (event: SessionDeletedStreamEvent) => void;
  /** custom_view_updated 수신 시 호출 (커스텀 뷰 projection 갱신용). */
  onCustomViewUpdated?: (event: CustomViewUpdatedStreamEvent) => void;
  /** 모든 stream event의 타입별 캐시 처리가 끝난 뒤 호출한다. */
  onStreamEvent?: (event: SessionStreamEvent) => void;
  /** 실제 catalog stream 연결 오류에서 인증 상태를 다시 확인한다. */
  onConnectionError?: () => void;
  /** scoped surface가 catalog projection을 제한할 때만 결과를 반환한다. */
  transformCatalogUpdate?: (
    incoming: CatalogState,
    current: CatalogState | null,
  ) => CatalogState | undefined;
}

export type HydrateSessionSnapshots = (
  sessions: readonly SessionSummary[],
  /**
   * REST 요청을 시작하기 전의 판 값. 응답이 오는 사이 SSE가 새 판을 썼으면
   * 응답의 판으로 덮지 않도록 비교 쓰기의 기준으로 쓴다.
   */
  reportBaselines: Readonly<Record<string, PersistentReportEntry[] | undefined>>,
  machineClosedBaselines: Readonly<Record<string, PersistentReportMachineClosed[] | undefined>>,
) => void;

export function useSessionStreamCacheSync(
  options: UseSessionStreamCacheSyncOptions,
): HydrateSessionSnapshots {
  const {
    enabled,
    urlBuilder,
    onEventIdAdvance,
    onStreamMeta: onStreamMetaOption,
    onReplayGap: onReplayGapOption,
    onCardUpdated: onCardUpdatedOption,
    onFolderUpdated: onFolderUpdatedOption,
    onSessionDeleted: onSessionDeletedOption,
    onCustomViewUpdated: onCustomViewUpdatedOption,
    onStreamEvent,
    onConnectionError,
    transformCatalogUpdate,
  } = options;
  const queryClient = useQueryClient();
  const setActiveSessionSummary = useDashboardStore(
    (s) => s.setActiveSessionSummary,
  );
  const noticeBaselinesRef = useRef<Map<string, NoticeBaseline>>(new Map());
  const recoveryRef = useRef<StreamRecovery | null>(null);
  const runRecoveryRef = useRef<(recovery: StreamRecovery) => void>(() => undefined);

  useEffect(() => {
    if (!enabled) {
      const recovery = recoveryRef.current;
      if (recovery?.retryTimer) clearTimeout(recovery.retryTimer);
      recoveryRef.current = null;
    }
    return () => {
      const recovery = recoveryRef.current;
      if (recovery?.retryTimer) clearTimeout(recovery.retryTimer);
      recoveryRef.current = null;
    };
  }, [enabled]);

  const hydrateSessionSnapshots = useCallback((
    sessions: readonly SessionSummary[],
    reportBaselines: Readonly<Record<string, PersistentReportEntry[] | undefined>>,
    machineClosedBaselines: Readonly<Record<string, PersistentReportMachineClosed[] | undefined>>,
  ) => {
    const snapshots = new Map(
      sessions.map((session) => [session.agentSessionId, session] as const),
    );
    for (const session of snapshots.values()) {
      hydrateNoticeBaseline(noticeBaselinesRef.current, session);
      const state = useDashboardStore.getState();
      if (session.persistentReport !== undefined) {
        state.setPersistentReport(session.agentSessionId, session.persistentReport, {
          current: reportBaselines[session.agentSessionId],
        });
      }
      if (session.persistentReportMachineClosed !== undefined) {
        state.setPersistentReportMachineClosed(session.agentSessionId, session.persistentReportMachineClosed, {
          current: machineClosedBaselines[session.agentSessionId],
        });
      }
    }

    const state = useDashboardStore.getState();
    const activeSessionKey = state.activeSessionKey;
    if (activeSessionKey === null) return;
    const snapshot = snapshots.get(activeSessionKey);
    if (!snapshot) return;
    if (!state.activeSessionSummary) {
      setActiveSessionSummary(snapshot);
      return;
    }
    const [summary] = applySessionSummarySnapshotToList(
      [state.activeSessionSummary],
      snapshots,
    );
    if (summary !== state.activeSessionSummary) {
      setActiveSessionSummary(summary);
    }
  }, [setActiveSessionSummary]);

  const onSessionCreated = useCallback(
    (event: SessionCreatedStreamEvent) => {
      if (event.lastEventId) onEventIdAdvance?.(event.lastEventId);
      const newSession = toSessionSummary(
        event.session as unknown as Record<string, unknown>,
      );
      hydrateNoticeBaseline(noticeBaselinesRef.current, newSession);
      // 서버가 folder_id를 함께 실어주는 경우가 있어 동적으로 읽는다.
      const eventRecord = event as unknown as Record<string, unknown>;
      const folderId = (eventRecord.folder_id ?? eventRecord.folderId) as
        | string
        | null
        | undefined;

      const state = useDashboardStore.getState();
      let catalogForCache = state.catalog;
      if (state.catalog) {
        catalogForCache = folderId !== undefined
          ? upsertSessionAssignmentInCatalog(
              state.catalog,
              newSession.agentSessionId,
              folderId,
              newSession,
            )
          : upsertSessionInCatalogSessionList(state.catalog, newSession);
        state.setCatalog(catalogForCache);
      }

      // F-A(2026-05-17): onSessionUpdated/onSessionDeleted와 대칭으로 모든
      // ["sessions", ...] 캐시에 적용. queryKey 차원(viewMode, folderId)별
      // 적합성을 predicate가 결정적으로 검사 — 변경 전 store-state 폴더 분기는
      // 같은 invariant를 중복 검사하던 이중 가드(design-principles §5)라 제거.
      // queryKey 구조: ["sessions", viewMode, effectiveFolderId]
      // (useSessionListProvider.ts).
      // 회귀 진단 정본: analysis/20260516-1707-dashboard-feed-realtime-regression §5.2 F-A.
      queryClient.setQueriesData<InfiniteData<SessionPage>>(
        {
          queryKey: ["sessions"],
          exact: false,
          predicate: (query) =>
            shouldApplySessionCreatedToCache(
              query.queryKey,
              newSession.sessionType,
              folderId,
              catalogForCache,
              newSession.agentSessionId,
            ),
        },
        (old) => {
          if (!old) return old;
          // predicate가 cache 차원 적합성을 결정적으로 검사 — applySessionCreated는
          // prepend·dedup만 책임 (design-principles §3 정본 하나, §5 제어의 단일 경로).
          return applySessionCreated(old, newSession);
        },
      );

      // activeSessionSummary 동기화 (사이클 A — 낙관적 세션 ↔ 서버 정본 race fix):
      // URL 직접 진입 또는 새 세션 생성 직후 active가 임시 세션인 상태에서 server
      // `session_created`가 도착하면 *정의된 server 필드로 덮어쓴다*. session_updated와
      // 대칭으로 onSessionCreated에도 active 동기화. 분석 캐시
      // `20260518-1405-cycle-a-optimistic-session-merge.md`.
      //
      // onSessionUpdated와의 의미 수준 대칭 (spec-reviewer P2-4): session_created는
      // newSession 자체가 *정본 전체*이므로 활성 summary 부재 시 `newSession`을 그대로 박는다.
      // session_updated는 *diff(updates)*만 운반하므로 캐시 폴백(findSessionInPages)으로 baseline을
      // 합쳐야 한다 — 두 분기 구조가 다른 것은 wire 의미 차이의 정합.
      const storeState = useDashboardStore.getState();
      if (storeState.activeSessionKey === newSession.agentSessionId) {
        if (storeState.activeSessionSummary) {
          setActiveSessionSummary(
            mergeSessionCreatedSummary(storeState.activeSessionSummary, newSession),
          );
        } else {
          setActiveSessionSummary(newSession);
        }
      }
    },
    [queryClient, setActiveSessionSummary, onEventIdAdvance],
  );

  const onSessionUpdated = useCallback(
    (event: SessionUpdatedStreamEvent) => {
      if (event.lastEventId) onEventIdAdvance?.(event.lastEventId);
      const updates = buildSessionUpdates(event);
      const liveNotices = takeLiveSessionNotices(noticeBaselinesRef.current, event);
      if (liveNotices.length > 0) {
        useDashboardStore.setState((current) => ({
          pendingNotifications: appendBrowserNotices(
            current.pendingNotifications,
            // Keep the in-app feed backlog separate from OS delivery.
            liveNotices.map(notice => ({ ...notice, feedOnly: true })),
          ),
        }));
      }
      const state = useDashboardStore.getState();
      if (state.catalog?.sessionList) {
        const current = state.catalog.sessionList.find(
          (session) => session.agentSessionId === event.agent_session_id,
        );
        state.setCatalog(updateSessionInCatalogSessionList(
          state.catalog,
          event.agent_session_id,
          current ? { ...updates, ...applySessionFeedDelta(current, event) } : updates,
        ));
      }

      queryClient.setQueriesData<InfiniteData<SessionPage>>(
        { queryKey: ["sessions"], exact: false },
        (old) => {
          if (!old) return old;
          return applySessionUpdatedEvent(old, event, updates);
        },
      );

      // activeSessionSummary 동기화
      const storeState = useDashboardStore.getState();
      if (event.agent_session_id !== storeState.activeSessionKey) return;
      if (storeState.activeSessionSummary) {
        setActiveSessionSummary({
          ...storeState.activeSessionSummary,
          ...updates,
          ...applySessionFeedDelta(storeState.activeSessionSummary, event),
        });
        return;
      }
      // ⚠️ URL 직접 진입 시 current가 null → 쿼리 캐시에서 bootstrap
      const allQueries = queryClient.getQueriesData<InfiniteData<SessionPage>>({
        queryKey: ["sessions"],
        exact: false,
      });
      const found = findSessionInPages(allQueries, event.agent_session_id);
      if (found) setActiveSessionSummary({
        ...found,
        ...updates,
        ...applySessionFeedDelta(found, event),
      });
    },
    [queryClient, setActiveSessionSummary, onEventIdAdvance],
  );

  const onSessionDeleted = useCallback(
    (event: SessionDeletedStreamEvent) => {
      if (event.lastEventId) onEventIdAdvance?.(event.lastEventId);
      const state = useDashboardStore.getState();
      if (state.catalog?.sessionList) {
        state.setCatalog(removeSessionFromCatalogSessionList(
          state.catalog,
          event.agent_session_id,
        ));
      }
      queryClient.setQueriesData<InfiniteData<SessionPage>>(
        { queryKey: ["sessions"], exact: false },
        (old) => {
          if (!old) return old;
          return applySessionDeleted(old, event.agent_session_id);
        },
      );
      noticeBaselinesRef.current.delete(event.agent_session_id);
      onSessionDeletedOption?.(event);
    },
    [queryClient, onEventIdAdvance, onSessionDeletedOption],
  );

  const onCatalogUpdated = useCallback(
    (event: CatalogUpdatedStreamEvent) => {
      if (event.lastEventId) onEventIdAdvance?.(event.lastEventId);
      const store = useDashboardStore.getState();
      const incoming = event.catalog
        ?? (
          Array.isArray(event.folders)
          && event.sessions_delta !== undefined
          && event.board_items_delta !== undefined
            ? mergeCatalogSessionsDelta(
                store.catalog,
                event.folders,
                event.sessions_delta,
                event.board_items_delta,
              )
            : undefined
        );
      if (!incoming) return;
      const catalog = retainEqualValue(store.catalog ?? undefined, transformCatalogUpdate?.(incoming, store.catalog)
        ?? preserveCatalogSessionList(incoming, store.catalog));
      if (catalog === store.catalog) return;
      store.setCatalog(catalog);
      if (catalog.folders === store.catalog?.folders && catalog.sessions === store.catalog?.sessions) return;
      for (const [cacheQueryKey, data] of queryClient.getQueriesData<
        InfiniteData<SessionPage>
      >({ queryKey: ["sessions"], exact: false })) {
        if (!data) continue;
        queryClient.setQueryData(
          cacheQueryKey,
          reconcileSessionPagesForCatalog(data, cacheQueryKey, catalog),
        );
      }
      void queryClient.invalidateQueries({
        queryKey: ["sessions"],
        exact: false,
        predicate: (query) => query.queryKey[1] !== "ids",
      });
    },
    [queryClient, onEventIdAdvance, transformCatalogUpdate],
  );

  const onCardUpdated = useCallback((event: CardUpdatedStreamEvent) => {
    if (event.lastEventId) onEventIdAdvance?.(event.lastEventId);
    onCardUpdatedOption?.(event);
  }, [onEventIdAdvance, onCardUpdatedOption]);

  const onFolderUpdated = useCallback(
    (event: FolderUpdatedStreamEvent) => {
      if (event.lastEventId) onEventIdAdvance?.(event.lastEventId);
      onFolderUpdatedOption?.(event);
    },
    [onEventIdAdvance, onFolderUpdatedOption],
  );

  const onSessionDeliveryFailed = useCallback(
    (event: SessionDeliveryFailedStreamEvent) => {
      if (event.lastEventId) onEventIdAdvance?.(event.lastEventId);
      // 열려 있는 채팅이 스스로 자기 세션 몫만 다시 읽는다. 다른 세션의 신호는
      // 그 채팅을 열 때 첫 조회가 덮으므로 여기서는 횟수만 올린다.
      if (event.delivery_id) {
        failChatDelivery(event.agent_session_id, event.delivery_id, event.reason ?? "");
      }
      useDashboardStore.getState().requestDeliveryFailureRefresh(event.agent_session_id);
    },
    [onEventIdAdvance],
  );

  const onCustomViewUpdated = useCallback(
    (event: CustomViewUpdatedStreamEvent) => {
      if (event.lastEventId) onEventIdAdvance?.(event.lastEventId);
      onCustomViewUpdatedOption?.(event);
    },
    [onCustomViewUpdatedOption, onEventIdAdvance],
  );

  const onPageUpdated = useCallback(
    (event: PageUpdatedStreamEvent) => {
      if (event.lastEventId) onEventIdAdvance?.(event.lastEventId);
    },
    [onEventIdAdvance],
  );

  const onSessionList = useCallback((event: SessionListStreamEvent) => {
    const sessionSnapshots = new Map(
      event.sessions.map((rawSession) => {
        const session = toSessionSummary(
          rawSession as unknown as Record<string, unknown>,
        );
        return [session.agentSessionId, session] as const;
      }),
    );
    for (const session of sessionSnapshots.values()) {
      hydrateNoticeBaseline(noticeBaselinesRef.current, session);
    }
    const state = useDashboardStore.getState();
    if (state.catalog?.sessionList) {
      const sessionList = applySessionSummarySnapshotToList(
        state.catalog.sessionList,
        sessionSnapshots,
      );
      if (sessionList !== state.catalog.sessionList) {
        state.setCatalog({ ...state.catalog, sessionList });
      }
    }

    queryClient.setQueriesData<InfiniteData<SessionPage>>(
      { queryKey: ["sessions"], exact: false },
      (old) => old
        ? applySessionSummarySnapshot(old, sessionSnapshots)
        : old,
    );

    const storeState = useDashboardStore.getState();
    const activeSessionKey = storeState.activeSessionKey;
    if (activeSessionKey === null || !sessionSnapshots.has(activeSessionKey)) return;
    if (storeState.activeSessionSummary) {
      const [summary] = applySessionSummarySnapshotToList(
        [storeState.activeSessionSummary],
        sessionSnapshots,
      );
      if (summary !== storeState.activeSessionSummary) {
        setActiveSessionSummary(summary);
      }
      return;
    }

    const allQueries = queryClient.getQueriesData<InfiniteData<SessionPage>>({
      queryKey: ["sessions"],
      exact: false,
    });
    const found = findSessionInPages(allQueries, activeSessionKey);
    if (found) setActiveSessionSummary(found);
  }, [queryClient, setActiveSessionSummary]);

  const applyDataEvent = useCallback((event: SessionStreamEvent) => {
    switch (event.type) {
      case "session_list":
        onSessionList(event);
        break;
      case "session_created":
        useCardStore.getState().handleSessionCreated(event);
        onSessionCreated(event);
        break;
      case "session_updated":
        useCardStore.getState().handleSessionUpdated(event);
        onSessionUpdated(event);
        break;
      case "session_deleted":
        onSessionDeleted(event);
        break;
      case "catalog_updated":
        onCatalogUpdated(event);
        break;
      case "card_updated":
        onCardUpdated(event);
        break;
      case "session_delivery_failed":
        onSessionDeliveryFailed(event);
        break;
      case "folder_updated":
        onFolderUpdated(event);
        break;
      case "custom_view_updated":
        onCustomViewUpdated(event);
        break;
      case "page_updated":
        onPageUpdated(event);
        break;
      case "stream_meta":
      case "replay_gap":
        break;
    }
  }, [
    onCatalogUpdated,
    onCustomViewUpdated,
    onPageUpdated,
    onSessionCreated,
    onSessionDeleted,
    onSessionList,
    onSessionUpdated,
    onCardUpdated,
    onSessionDeliveryFailed,
    onFolderUpdated,
  ]);

  const runRecovery = useCallback(async (recovery: StreamRecovery) => {
    if (recovery.inFlight || recoveryRef.current !== recovery) return;
    recovery.inFlight = true;
    try {
      do {
        recovery.restart = false;
        const allSessionFilters = {
          queryKey: ["sessions"],
          exact: false,
          type: "all" as const,
        };
        const filters = recovery.postInFlightRefetch
          ? allSessionFilters
          : {
              ...allSessionFilters,
              predicate: (query: { state: { data: unknown } }) => query.state.data === undefined,
            };
        const hadInitialFetchInFlight = queryClient.getQueryCache()
          .findAll(filters)
          .some((query) => query.state.fetchStatus === "fetching");
        await queryClient.refetchQueries({
          ...filters,
        }, {
          cancelRefetch: !hadInitialFetchInFlight,
          throwOnError: true,
        });
        // A gap can arrive during first-mount hydration. TanStack Query shares
        // that in-flight request instead of starting another one when there is
        // no cached data yet, so take the actual post-gap baseline afterward.
        if (
          recovery.postInFlightRefetch
          && hadInitialFetchInFlight
          && recoveryRef.current === recovery
          && !recovery.restart
        ) {
          await queryClient.refetchQueries(allSessionFilters, { throwOnError: true });
        }
        if (
          !recovery.postInFlightRefetch
          && queryClient.getQueryCache()
            .findAll({ queryKey: ["sessions"], exact: false })
            .some((query) => (
              query.state.data === undefined
              && query.state.fetchStatus === "fetching"
            ))
        ) {
          // A view/folder switch can create another first-load query while the
          // prior one is pending. Include it in the same initial barrier before
          // replaying the stream tail into every cache.
          recovery.restart = true;
        }
      } while (recoveryRef.current === recovery && recovery.restart);
    } catch {
      recovery.inFlight = false;
      if (recoveryRef.current !== recovery) return;
      const delay = Math.min(
        RECOVERY_RETRY_BASE_MS * 2 ** Math.min(recovery.retryAttempt, 5),
        RECOVERY_RETRY_MAX_MS,
      );
      recovery.retryAttempt += 1;
      recovery.retryTimer = setTimeout(() => {
        recovery.retryTimer = null;
        if (recoveryRef.current === recovery) runRecoveryRef.current(recovery);
      }, delay);
      return;
    }

    if (recoveryRef.current !== recovery) return;
    recovery.inFlight = false;
    recovery.retryAttempt = 0;
    const queued = recovery.events.splice(0);
    recoveryRef.current = null;
    for (const event of queued) {
      applyDataEvent(event);
      onStreamEvent?.(event);
    }
  }, [applyDataEvent, onStreamEvent, queryClient]);
  runRecoveryRef.current = (recovery) => {
    void runRecovery(recovery);
  };

  const requestRecovery = useCallback(() => {
    const current = recoveryRef.current;
    if (current) {
      // A later gap supersedes both the in-flight baseline and deltas queued
      // before that gap. Keep the barrier closed and take a fresh baseline.
      current.events.length = 0;
      current.restart = true;
      current.postInFlightRefetch = true;
      if (current.retryTimer) {
        clearTimeout(current.retryTimer);
        current.retryTimer = null;
        runRecoveryRef.current(current);
      }
      return;
    }
    const recovery: StreamRecovery = {
      events: [],
      restart: false,
      postInFlightRefetch: true,
      inFlight: false,
      retryAttempt: 0,
      retryTimer: null,
    };
    recoveryRef.current = recovery;
    void runRecovery(recovery);
  }, [runRecovery]);

  const routeDataEvent = useCallback((event: SessionStreamEvent) => {
    // Report ownership is independent of the session-query hydration barrier.
    // Capture the SSE identity now so a slower PAS REST read cannot replace it.
    const state = useDashboardStore.getState();
    if (event.type === 'session_updated') {
      if (event.persistent_report !== undefined) state.setPersistentReport(event.agent_session_id, event.persistent_report);
      if (event.persistent_report_machine_closed !== undefined) state.setPersistentReportMachineClosed(event.agent_session_id, event.persistent_report_machine_closed);
    } else if (event.type === 'session_created' || event.type === 'session_list') {
      const sessions = event.type === 'session_list' ? event.sessions : [event.session];
      for (const raw of sessions) {
        const session = toSessionSummary(raw as unknown as Record<string, unknown>);
        if (session.persistentReport !== undefined) state.setPersistentReport(session.agentSessionId, session.persistentReport);
        if (session.persistentReportMachineClosed !== undefined) state.setPersistentReportMachineClosed(session.agentSessionId, session.persistentReportMachineClosed);
      }
    }
    let recovery = recoveryRef.current;
    if (!recovery) {
      const hasUnhydratedSessionQuery = queryClient.getQueryCache()
        .findAll({ queryKey: ["sessions"], exact: false })
        .some((query) => (
          query.state.data === undefined
          && query.state.fetchStatus === "fetching"
        ));
      if (hasUnhydratedSessionQuery) {
        // The EventSource may deliver its initial snapshot/tail before the
        // first REST query commits. Queue that tail so the delayed REST value
        // cannot overwrite newer lifecycle/feed projections.
        recovery = {
          events: [],
          restart: false,
          postInFlightRefetch: false,
          inFlight: false,
          retryAttempt: 0,
          retryTimer: null,
        };
        recoveryRef.current = recovery;
        runRecoveryRef.current(recovery);
      }
    }
    if (recovery) {
      // Cursor ownership is independent from projection visibility. Advancing
      // it now prevents a reconnect from enqueueing the same buffered tail.
      if ("lastEventId" in event && event.lastEventId) {
        onEventIdAdvance?.(event.lastEventId);
      }
      if (recovery.events.length >= MAX_RECOVERY_EVENT_QUEUE) {
        // The current REST response can no longer be paired with a complete
        // delta tail. Drop that tail and require one more full baseline.
        recovery.events.length = 0;
        recovery.restart = true;
        recovery.postInFlightRefetch = true;
      }
      recovery.events.push(event);
      return;
    }
    applyDataEvent(event);
  }, [applyDataEvent, onEventIdAdvance, queryClient]);

  const onStreamMeta = useCallback((event: StreamMetaStreamEvent) => {
    if (onStreamMetaOption?.(event) === true) requestRecovery();
  }, [onStreamMetaOption, requestRecovery]);

  const onReplayGap = useCallback((event: ReplayGapStreamEvent) => {
    if (onReplayGapOption?.(event) === true) requestRecovery();
  }, [onReplayGapOption, requestRecovery]);

  const observeStreamEvent = useCallback((event: SessionStreamEvent) => {
    if (event.type === "stream_meta" || event.type === "replay_gap") {
      onStreamEvent?.(event);
      return;
    }
    // Type-specific dispatch queued this event while the REST barrier was
    // active. Observation is replayed with the event after hydration.
    if (!recoveryRef.current) onStreamEvent?.(event);
  }, [onStreamEvent]);

  useSessionStreamSSE({
    enabled,
    urlBuilder,
    onSessionList: routeDataEvent,
    onSessionCreated: routeDataEvent,
    onSessionUpdated: routeDataEvent,
    onSessionDeleted: routeDataEvent,
    onCatalogUpdated: routeDataEvent,
    onCardUpdated: routeDataEvent,
    onSessionDeliveryFailed: routeDataEvent,
    onFolderUpdated: routeDataEvent,
    onCustomViewUpdated: routeDataEvent,
    onPageUpdated: routeDataEvent,
    onStreamMeta,
    onReplayGap,
    onEvent: observeStreamEvent,
    onConnectionError,
  });
  return hydrateSessionSnapshots;
}
