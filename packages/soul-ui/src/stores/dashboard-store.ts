/**
 * Soul Dashboard - Zustand Store
 *
 * 대시보드 전역 상태 관리.
 * 세션 목록, 활성 세션, 선택된 노드, SSE 이벤트 처리를 담당합니다.
 *
 * 핵심 원칙: EventTreeNode 트리가 소스 오브 트루스.
 * SSE 이벤트가 도착하면 트리에 삽입. 레이아웃 엔진은 트리를 DFS 순회하여 렌더링.
 *
 * Mutable tree + version counter 전략:
 * - 트리 노드는 in-place 변경 (text_delta가 가장 빈번, O(1) 필요)
 * - 변경 후 treeVersion++로 리렌더 트리거
 *
 * 구조:
 * - 타입 정의는 ./dashboard-store-types.ts
 * - 8개 slice로 액션 분리 (slices/)
 *   - ui / catalog / selection / draft / session
 *   - event-processing / tree-collapse / optimistic-session
 * - 본 파일은 슬라이스 합성 + reset + persist 설정만 담당
 */

import { resetChatOutbox } from "./chat-outbox";
import { create, type StateCreator } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import {
  createJSONStorage,
  persist,
  type PersistStorage,
  type StateStorage,
  type StorageValue,
} from "zustand/middleware";
import type { SessionSummary } from "@shared/types";
import { createProcessingContext } from "./processing-context";
import type { DashboardState, DashboardActions } from "./dashboard-store-types";
import { createUISlice } from "./slices/ui-slice";
import { createCatalogSlice } from "./slices/catalog-slice";
import { createSelectionSlice } from "./slices/selection-slice";
import { createDraftSlice } from "./slices/draft-slice";
import { createSessionSlice } from "./slices/session-slice";
import { createEventProcessingSlice } from "./slices/event-processing-slice";
import { createOptimisticSessionSlice } from "./slices/optimistic-session-slice";
import { createPromptSuggestionSlice } from "./slices/prompt-suggestion-slice";
import { createPendingChatSendSlice } from "./slices/pending-chat-send-slice";
import { createDeliveryFailureSlice } from "./slices/delivery-failure-slice";
import { createPersistentReportSlice } from './slices/persistent-report-slice';
import { createWallpaperSlice } from "./slices/wallpaper-slice";
import { createLiquidGlassSlice } from "./slices/liquid-glass-slice";
import { createChatTypographySlice } from "./slices/chat-typography-slice";
import { createBoardLayoutSlice } from "./slices/board-layout-slice";
import { createFlattenTreeCache, type FlattenTreeCache } from "../lib/flatten-tree";

// === Re-exports for backward compatibility ===

export type {
  FolderSortMode,
  MobileTab,
  LeftNavigationMode,
  WallpaperMode,
  WallpaperSettings,
  ChatFontSize,
  DashboardState,
  DashboardActions,
  PendingChatSend,
  PendingChatSendAttachment,
} from "./dashboard-store-types";

type DashboardStore = DashboardState & DashboardActions;

export interface ChatSessionStoreScope {
  store: StoreApi<DashboardStore>;
  flattenTree: FlattenTreeCache["flattenTree"];
  clearFlattenTreeCache: () => void;
}

// === Unread Utility ===

/** 세션이 읽지 않은 상태인지 판단한다 */
export function isSessionUnread(session: SessionSummary): boolean {
  return (session.feedLastEventId ?? session.lastEventId ?? 0)
    > getRawReadAcknowledgementEventId(session);
}

/** Detail read acknowledgement always advances on the raw event timeline. */
export function getRawReadAcknowledgementEventId(session: SessionSummary): number {
  return session.lastReadEventId ?? 0;
}

/** Raw detail position deliberately remains independent of feed unread. */
export function getRawDetailEventId(session: SessionSummary): number {
  return session.lastEventId ?? 0;
}

function createDashboardStateCreator(options: {
  flattenCache?: FlattenTreeCache;
  composerStore?: StoreApi<DashboardStore>;
} = {}): StateCreator<DashboardStore> {
  return (set, get, store) => {
    const slices = {
      ...createUISlice(set, get, store),
      ...createCatalogSlice(set, get, store),
      ...createSelectionSlice(set, get, store),
      ...createDraftSlice(set, get, store),
      ...createSessionSlice(options.flattenCache?.clear)(set, get, store),
      ...createEventProcessingSlice({
        flattenTree: options.flattenCache?.flattenTree,
        composerStore: options.composerStore,
      })(set, get, store),
      ...createOptimisticSessionSlice(set, get, store),
      ...createPromptSuggestionSlice(set, get, store),
      ...createPendingChatSendSlice(set, get, store),
      ...createDeliveryFailureSlice(set, get, store),
      ...createPersistentReportSlice(set, get, store),
      ...createWallpaperSlice(set, get, store),
      ...createLiquidGlassSlice(set, get, store),
      ...createChatTypographySlice(set, get, store),
      ...createBoardLayoutSlice(set, get, store),
    };

    const initialStateSnapshot = Object.fromEntries(
      Object.entries(slices).filter(([, value]) => typeof value !== "function"),
    ) as unknown as DashboardState;

    return {
      ...slices,
      reset: () => {
        if (!options.composerStore) resetChatOutbox();
        set({
          ...initialStateSnapshot,
          processingCtx: createProcessingContext(),
          focusEventRequestId: get().focusEventRequestId + 1,
        });
      },
    };
  };
}

/** Creates an in-memory transcript store for a second ChatView instance. */
export function createChatSessionStore(sessionId: string | null): ChatSessionStoreScope {
  const flattenCache = createFlattenTreeCache();
  const store = createStore<DashboardStore>()(createDashboardStateCreator({
    flattenCache,
    composerStore: useDashboardStore,
  }));
  if (sessionId !== null) store.getState().setActiveSession(sessionId);
  return {
    store,
    flattenTree: flattenCache.flattenTree,
    clearFlattenTreeCache: flattenCache.clear,
  };
}

// === Store ===

type DashboardPersistedState = Pick<
  DashboardState,
  "drafts" | "folderSortMode" | "leftNavigationMode" | "folderBoardLayouts"
>;

const dashboardMemoryStorage = (() => {
  const store = new Map<string, string>();
  return {
    getItem: (name: string) => store.get(name) ?? null,
    setItem: (name: string, value: string) => {
      store.set(name, value);
    },
    removeItem: (name: string) => {
      store.delete(name);
    },
  } satisfies StateStorage;
})();

function getDashboardPersistStorage(): StateStorage {
  if (typeof window === "undefined") return dashboardMemoryStorage;
  try {
    return window.localStorage;
  } catch {
    return dashboardMemoryStorage;
  }
}

function isSameDashboardPersistedState(
  previous: StorageValue<DashboardPersistedState>,
  next: StorageValue<DashboardPersistedState>,
): boolean {
  return (
    previous.version === next.version
    && previous.state.drafts === next.state.drafts
    && previous.state.folderSortMode === next.state.folderSortMode
    && previous.state.leftNavigationMode === next.state.leftNavigationMode
    && previous.state.folderBoardLayouts === next.state.folderBoardLayouts
  );
}

// zustand persist는 영속 필드와 무관한 set()에도 매번 partialize -> JSON.stringify
// -> localStorage.setItem을 실행한다. 스트리밍 플러시처럼 set()이 쏟아질 때를
// 막기 위해, 직전 성공 쓰기와 영속 필드 참조 및 저장 버전이 모두 같으면
// 직렬화와 쓰기를 건너뛴다. 실패한 쓰기는 기억하지 않고, removeItem과 재수화
// 시점에는 캐시를 비워 저장소와의 정합을 맞춘다.
function createDashboardPersistStorage(): PersistStorage<DashboardPersistedState> {
  const jsonStorage = createJSONStorage<DashboardPersistedState>(getDashboardPersistStorage);
  if (jsonStorage === undefined) {
    throw new Error("dashboard persist storage is unavailable");
  }
  let lastWritten: StorageValue<DashboardPersistedState> | null = null;
  return {
    getItem: (name) => {
      lastWritten = null;
      return jsonStorage.getItem(name);
    },
    setItem: (name, value) => {
      if (lastWritten !== null && isSameDashboardPersistedState(lastWritten, value)) return;
      jsonStorage.setItem(name, value);
      lastWritten = value;
    },
    removeItem: (name) => {
      lastWritten = null;
      jsonStorage.removeItem(name);
    },
  };
}

export const useDashboardStore = create<DashboardState & DashboardActions>()(
  persist(
    createDashboardStateCreator(),
    {
      name: "soul-dashboard-storage",
      storage: createDashboardPersistStorage(),
      // 입력창 draft + 폴더 정렬 영속화 (세션 데이터는 제외)
      // wallpaper는 요구사항상 별도 localStorage 키(soul-wallpaper)를 사용한다.
      partialize: (state) => ({
        drafts: state.drafts,
        folderSortMode: state.folderSortMode,
        leftNavigationMode: state.leftNavigationMode,
        folderBoardLayouts: state.folderBoardLayouts,
      }),
    },
  ),
);

// === 진단 후크 (영구 노출) ===
//
// e2e/Playwright/브라우저 콘솔에서 store 상태를 직접 조회할 수 있도록 window에 노출한다.
// 사용 예:
//   const state = window.__SOULSTREAM_STORE__.getState();
//   const tree = state.tree;
//   const nodeMapKeys = Array.from(state.processingCtx.nodeMap.keys());
//
// 보안: 인증된 사용자만 대시보드 접근 가능하므로 노출에 따른 추가 위험 없음.
if (typeof window !== "undefined") {
  (window as unknown as { __SOULSTREAM_STORE__?: typeof useDashboardStore })
    .__SOULSTREAM_STORE__ = useDashboardStore;
}
