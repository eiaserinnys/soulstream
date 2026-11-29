import type { MainFocusKind } from '../navigation/layoutNavigationState';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { withDiagnosticStateStorage } from './diagnosticStateStorage';
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { subscribeAuthScope } from '../lib/auth-scope';
import { useSearchStore } from './searchStore';
import { PANE_SPECS } from '../components/split/paneWidths';

/**
 * 태블릿 v3 레이아웃에서 좌측 내비·중앙 플래너·우측 세션 패널의 선택 상태와
 * 업무+채팅 오버레이를 관리하고, split 레이아웃이 계산한 드래그 폭을 저장한다.
 * 폭의 한도는 배치에서 계산하며 store는 결과 값만 보관한다.
 *
 * 폰 레이아웃에서는 react-navigation의 navigation params로 세션을 전달하므로 본 store는
 * 태블릿 SplitLayout 안에서만 사용한다. 단, activeSessionId를 settingsStore와 분리해 둔
 * 이유는 재시작 시 마지막 본 세션 복원 등 향후 확장에 유연하기 위함.
 */

export type ActiveSection =
  | { kind: 'daily'; date: string }
  | { kind: 'project'; folderId: string; projectPageId: string };

export type SessionFolderResolutionState =
  | { sessionId: string; status: 'loading' }
  | { sessionId: string; status: 'unlinked' }
  | {
      sessionId: string;
      status: 'error';
      message: string;
      retryable: boolean;
    }
  | null;

interface UIState {
  lastMainFocus: MainFocusKind;
  setLastMainFocus(focus: MainFocusKind): void;
  /** 포그라운드 복귀 때 다시 계산되는 로컬 오늘 날짜. */
  todayDate: string;
  /** 좌측 사이드바에서 선택된 항목 — 중앙 메인 패널의 내용을 결정. */
  activeSection: ActiveSection;
  /** Nonpersistent middle-pane choices and the shared phone/iPad home composer measurement. */
  mainPaneViews: Record<string, 'existing' | 'board'>;
  setMainPaneView: (key: string, view: 'existing' | 'board') => void;
  floatingComposerBottomInset: number;
  setFloatingComposerBottomInset: (height: number) => void;
  /** 업무/세션 오버레이의 ChatPane에 표시할 세션. null이면 빈 상태. */
  activeSessionId: string | null;
  /** True only when a session was explicitly opened from this overlay. */
  overlaySessionExplicit: boolean;
  /** 업무 오버레이 ChatPane에서 스크롤할 이벤트 anchor. */
  focusEventId: number | null;
  /** 검색 결과가 기존 세션 스토리 패널을 펼치도록 보내는 일회성 요청. */
  storyOpenRequestId: number | null;
  /** iPad 업무 오버레이가 읽을 업무=페이지 정본 ID. */
  selectedFolderPageId: string | null;
  selectedCardId: string | null;
  pendingCardQuestionFocus: string | null;
  requestCardQuestionFocus: (cardId: string) => void;
  clearCardQuestionFocus: () => void;
  initialCardSessionId: string | null;
  cardSessionSelectionHandled: boolean;
  openCardOverlay: (cardId: string, initialSessionId?: string | null) => void;
  initializeCardSessionSelection: (cardId: string, sessionId: string | null) => void;
  clearCardOverlay: () => void;
  /** iPad 설정 모달. 사이드바와 외부 딥링크가 같은 상태를 사용한다. */
  settingsVisible: boolean;
  /** iPad 업무 문맥 또는 세션 단독 채팅 슬라이드 오버레이 표시 여부. */
  folderOverlayVisible: boolean;
  /** Expanded board's native sheet owns the existing detail overlay while mounted. Not persisted. */
  cardBoardExpanded: boolean;
  setCardBoardExpanded: (expanded: boolean) => void;
  /** cache miss 조회를 미소속과 구분하는 session→folder resolver 표시 상태. */
  sessionFolderResolution: SessionFolderResolutionState;
  /** Root search intent survives a retryable linked-folder lookup failure. */
  sessionSearchIntentId: number | null;
  completedSessionSearchIntentId: number | null;
  /** 가로 3-pane에서 좌측 사이드바 폭 (pt). 사용자 드래그 시 persist. */
  paneLeftWidth: number;
  /** 가로 3-pane에서 중앙 플래너 폭 (pt). 우측 세션 패널은 나머지를 가변 점유. */
  paneMiddleWidth: number;
  /** 세로 2-pane에서 중앙 플래너 폭. null이면 가로 폭과 창 폭 절반에서 계산. */
  paneMiddleWidthTwoPane: number | null;

  setActiveSection: (section: ActiveSection) => void;
  refreshTodayDate: (now?: Date) => void;
  setActiveSessionId: (id: string | null) => void;
  openSessionAtEvent: (id: string, eventId?: number | null) => void;
  clearFocusEventId: (sessionId?: string | null, eventId?: number | null) => void;
  clearStoryOpenRequestId: () => void;
  openFolderOverlay: (
    pageId: string,
    sessionId?: string | null,
    eventId?: number | null,
    storyOpenRequestId?: number | null,
  ) => void;
  openResolvingSessionOverlay: (
    sessionId: string,
    eventId?: number | null,
    storyOpenRequestId?: number | null,
  ) => void;
  openSessionOverlay: (
    sessionId: string,
    eventId?: number | null,
    storyOpenRequestId?: number | null,
  ) => void;
  openSessionResolutionError: (
    sessionId: string,
    eventId: number | null,
    message: string,
    retryable: boolean,
    storyOpenRequestId?: number | null,
  ) => void;
  setSessionSearchIntentId: (intentId: number | null) => void;
  completeSessionSearchIntent: (intentId: number) => void;
  clearSessionSearchIntent: (intentId: number) => void;
  cancelSessionResolution: (sessionId: string) => void;
  closeFolderOverlay: () => void;
  openSettings: () => void;
  closeSettings: () => void;
  setThreePaneWidths: (left: number, middle: number) => void;
  setPaneMiddleWidthTwoPane: (w: number) => void;
}

type HydrationFailureListener = () => void;

let hydrationFailed = false;
const hydrationFailureListeners = new Set<HydrationFailureListener>();

export function hasUIStoreHydrationFailed(): boolean {
  return hydrationFailed;
}

export function subscribeUIStoreHydrationFailure(
  listener: HydrationFailureListener,
): () => void {
  hydrationFailureListeners.add(listener);
  return () => hydrationFailureListeners.delete(listener);
}

function reportHydrationFailure(error: unknown) {
  hydrationFailed = true;
  console.error('[uiStore] persisted pane width hydration failed', error);
  hydrationFailureListeners.forEach((listener) => listener());
}

const PANE_LEFT_DEFAULT = PANE_SPECS.folder.default;
const PANE_LEFT_LEGACY_DEFAULT = 240;
// 중앙 플래너는 480pt를 기본으로 두고 우측 세션 패널이 남은 폭을 차지한다.
const PANE_MIDDLE_DEFAULT = 480;

export const useUIStore = create<UIState>()(
  persist(
    (set) => ({
      lastMainFocus: 'cards',
      setLastMainFocus: (lastMainFocus) => set({ lastMainFocus }),
      todayDate: localDate(),
      activeSection: { kind: 'daily', date: localDate() },
      mainPaneViews: { global: 'board' },
      setMainPaneView: (key, view) => set(state => ({ mainPaneViews: { ...state.mainPaneViews, [key]: view } })),
      floatingComposerBottomInset: 0,
      setFloatingComposerBottomInset: (floatingComposerBottomInset) => set({ floatingComposerBottomInset }),
      activeSessionId: null,
      overlaySessionExplicit: false,
      focusEventId: null,
      storyOpenRequestId: null,
      selectedFolderPageId: null,
      selectedCardId: null,
      pendingCardQuestionFocus: null,
      requestCardQuestionFocus: (pendingCardQuestionFocus) => set({ pendingCardQuestionFocus }),
      clearCardQuestionFocus: () => set({ pendingCardQuestionFocus: null }),
      initialCardSessionId: null,
      cardSessionSelectionHandled: false,
      settingsVisible: false,
      folderOverlayVisible: false,
      cardBoardExpanded: false,
      setCardBoardExpanded: (cardBoardExpanded) => set({ cardBoardExpanded }),
      sessionFolderResolution: null,
      sessionSearchIntentId: null,
      completedSessionSearchIntentId: null,
      paneLeftWidth: PANE_LEFT_DEFAULT,
      paneMiddleWidth: PANE_MIDDLE_DEFAULT,
      paneMiddleWidthTwoPane: null,

      setActiveSection: (section) => set({ activeSection: section, lastMainFocus: section.kind === 'daily' ? 'cards' : 'folder' }),
      refreshTodayDate: (now = new Date()) => set((state) => {
        const nextToday = localDate(now);
        if (nextToday === state.todayDate) return state;
        return {
          todayDate: nextToday,
          activeSection: state.activeSection.kind === 'daily'
            && state.activeSection.date === state.todayDate
            ? { kind: 'daily', date: nextToday }
            : state.activeSection,
        };
      }),
      setActiveSessionId: (id) => set({
        activeSessionId: id,
        overlaySessionExplicit: Boolean(id),
        focusEventId: null,
        storyOpenRequestId: null,
      }),
      openSessionAtEvent: (id, eventId) =>
        set({
          activeSessionId: id,
          overlaySessionExplicit: Boolean(id),
          focusEventId: eventId ?? null,
          storyOpenRequestId: null,
        }),
      clearFocusEventId: (sessionId, eventId) => set((state) => {
        if (sessionId !== undefined && state.activeSessionId !== sessionId) return state;
        if (eventId !== undefined && state.focusEventId !== eventId) return state;
        return { focusEventId: null };
      }),
      clearStoryOpenRequestId: () => set({ storyOpenRequestId: null }),
      openCardOverlay: (cardId, initialSessionId) => set({
        lastMainFocus: 'cards',
        selectedCardId: cardId,
        initialCardSessionId: initialSessionId ?? null,
        cardSessionSelectionHandled: false,
        folderOverlayVisible: true,
        activeSessionId: initialSessionId ?? null,
        overlaySessionExplicit: Boolean(initialSessionId),
      }),
      initializeCardSessionSelection: (cardId, sessionId) => set((state) => {
        if (
          !state.folderOverlayVisible
          || state.selectedCardId !== cardId
          || state.cardSessionSelectionHandled
        ) return state;
        return {
          cardSessionSelectionHandled: true,
          ...(sessionId ? {
            activeSessionId: sessionId,
            focusEventId: null,
            storyOpenRequestId: null,
          } : {}),
        };
      }),
      clearCardOverlay: () => set({
        overlaySessionExplicit: false,
        selectedCardId: null,
        initialCardSessionId: null,
        cardSessionSelectionHandled: false,
      }),
      openFolderOverlay: (pageId, sessionId, eventId, storyOpenRequestId) => set((state) => ({
        lastMainFocus: 'folder',
        selectedFolderPageId: pageId,
        selectedCardId: null,
        initialCardSessionId: null,
        cardSessionSelectionHandled: false,
        folderOverlayVisible: true,
        activeSessionId: sessionId === undefined ? state.activeSessionId : sessionId,
        overlaySessionExplicit: Boolean(sessionId),
        focusEventId: eventId ?? null,
        storyOpenRequestId: storyOpenRequestId ?? null,
        sessionFolderResolution: null,
      })),
      openResolvingSessionOverlay: (sessionId, eventId, storyOpenRequestId) => set({
        lastMainFocus: 'feed',
        selectedFolderPageId: null,
        selectedCardId: null,
        initialCardSessionId: null,
        cardSessionSelectionHandled: false,
        folderOverlayVisible: true,
        activeSessionId: sessionId,
        overlaySessionExplicit: Boolean(sessionId),
        focusEventId: eventId ?? null,
        storyOpenRequestId: storyOpenRequestId ?? null,
        sessionFolderResolution: { sessionId, status: 'loading' },
      }),
      openSessionOverlay: (sessionId, eventId, storyOpenRequestId) => set({
        lastMainFocus: 'feed',
        selectedFolderPageId: null,
        selectedCardId: null,
        initialCardSessionId: null,
        cardSessionSelectionHandled: false,
        folderOverlayVisible: true,
        activeSessionId: sessionId,
        overlaySessionExplicit: Boolean(sessionId),
        focusEventId: eventId ?? null,
        storyOpenRequestId: storyOpenRequestId ?? null,
        sessionFolderResolution: { sessionId, status: 'unlinked' },
      }),
      openSessionResolutionError: (
        sessionId,
        eventId,
        message,
        retryable,
        storyOpenRequestId,
      ) => set({
        selectedFolderPageId: null,
        selectedCardId: null,
        initialCardSessionId: null,
        cardSessionSelectionHandled: false,
        folderOverlayVisible: true,
        activeSessionId: sessionId,
        overlaySessionExplicit: Boolean(sessionId),
        focusEventId: eventId,
        storyOpenRequestId: storyOpenRequestId ?? null,
        sessionFolderResolution: { sessionId, status: 'error', message, retryable },
      }),
      setSessionSearchIntentId: (intentId) => set({
        sessionSearchIntentId: intentId,
        completedSessionSearchIntentId: null,
      }),
      completeSessionSearchIntent: (intentId) => set((state) => (
        state.sessionSearchIntentId === intentId
          ? { completedSessionSearchIntentId: intentId }
          : state
      )),
      clearSessionSearchIntent: (intentId) => set((state) => (
        state.sessionSearchIntentId === intentId
          ? { sessionSearchIntentId: null, completedSessionSearchIntentId: null }
          : state
      )),
      cancelSessionResolution: (sessionId) => set((state) => {
        if (
          state.activeSessionId !== sessionId
          || state.sessionFolderResolution?.sessionId !== sessionId
          || state.sessionFolderResolution.status !== 'loading'
        ) return state;
        return {
          selectedFolderPageId: null,
          selectedCardId: null,
          initialCardSessionId: null,
          cardSessionSelectionHandled: false,
          folderOverlayVisible: false,
          activeSessionId: null,
          overlaySessionExplicit: false,
          focusEventId: null,
          storyOpenRequestId: null,
          sessionFolderResolution: null,
          sessionSearchIntentId: null,
          completedSessionSearchIntentId: null,
        };
      }),
      closeFolderOverlay: () => set({
        overlaySessionExplicit: false,
        selectedCardId: null,
        initialCardSessionId: null,
        cardSessionSelectionHandled: false,
        folderOverlayVisible: false,
        storyOpenRequestId: null,
      }),
      openSettings: () => set({ settingsVisible: true }),
      closeSettings: () => set({ settingsVisible: false }),
      setThreePaneWidths: (left, middle) => set({
        paneLeftWidth: Math.round(left),
        paneMiddleWidth: Math.round(middle),
      }),
      setPaneMiddleWidthTwoPane: (w) => set({ paneMiddleWidthTwoPane: Math.round(w) }),
    }),
    {
      name: 'soul-app-ui',
      storage: createJSONStorage(() => withDiagnosticStateStorage(AsyncStorage, 'ui')),
      // 패널 폭만 persist하고 화면·업무·세션 선택은 다음 실행에서 초기화한다.
      partialize: (state) => ({
        paneLeftWidth: state.paneLeftWidth,
        paneMiddleWidth: state.paneMiddleWidth,
        paneMiddleWidthTwoPane: state.paneMiddleWidthTwoPane,
      }),
      // v1: paneMiddleWidth 옛 기본값 360을 480으로, v2: paneLeftWidth 옛 기본값 240을 280으로 읽는다.
      // 사용자가 끌어 바꾼 다른 값은 그대로 둔다.
      version: 2,
      migrate: (persistedState: any, fromVersion: number) => {
        if (fromVersion < 1 && persistedState?.paneMiddleWidth === 360) {
          persistedState.paneMiddleWidth = PANE_MIDDLE_DEFAULT;
        }
        if (fromVersion < 2 && persistedState?.paneLeftWidth === PANE_LEFT_LEGACY_DEFAULT) {
          persistedState.paneLeftWidth = PANE_LEFT_DEFAULT;
        }
        return persistedState;
      },
      onRehydrateStorage: () => (_state, error) => {
        if (error) reportHydrationFailure(error);
      },
    }
  )
);

subscribeAuthScope(() => {
  const todayDate = localDate();
  useUIStore.setState({
    lastMainFocus: 'cards',
    todayDate,
    activeSection: { kind: 'daily', date: todayDate },
    mainPaneViews: { global: 'board' },
    floatingComposerBottomInset: 0,
    activeSessionId: null,
    overlaySessionExplicit: false,
    focusEventId: null,
    selectedFolderPageId: null,
    selectedCardId: null,
    settingsVisible: false,
    folderOverlayVisible: false,
    sessionFolderResolution: null,
  });
});

useUIStore.subscribe((state, previousState) => {
  if (
    state.activeSessionId &&
    state.activeSessionId !== previousState.activeSessionId
  ) {
    useSearchStore.getState().rememberSession(state.activeSessionId);
  }
});

function localDate(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
