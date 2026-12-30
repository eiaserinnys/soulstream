import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { ThreePaneLayout } from '../ThreePaneLayout';
import { TwoPaneWithDrawer } from '../TwoPaneWithDrawer';
import { useSearchStore } from '../../../store/searchStore';
import { useUIStore } from '../../../store/uiStore';
import { useSettingsStore } from '../../../store/settingsStore';
import { useAuthStore } from '../../../store/authStore';
import { applySearchKeyboardCommand } from '../../../store/searchKeyboardCommands';
import type {
  SessionSearchMatch,
  SessionSearchRow,
} from '../../../../../packages/search-contract/src/session_search_rows';
import type { SessionSearchResult } from '../../../../../packages/search-contract/src/session_search_result';

let mockMainPaneMounts = 0;
let mockListeners = new Set<() => void>();
let mockSearchHookState = createSearchState([]);

jest.mock('../../../navigation/TabletPersistentEntry', () => ({
  TabletPersistentEntry: () => require('react').createElement(require('react-native').View, {
    testID: 'tablet-persistent-entry',
  }),
}));
jest.mock('../SidebarPane', () => ({
  SidebarPane: () => require('react').createElement(require('react-native').View, {
    testID: 'planner-navigation',
  }),
}));
jest.mock('../MainListPane', () => ({
  MainListPane: () => {
    const ReactModule = require('react');
    ReactModule.useEffect(() => {
      mockMainPaneMounts += 1;
    }, []);
    return ReactModule.createElement(require('react-native').View, { testID: 'planner-main' });
  },
}));
jest.mock('../Splitter', () => ({
  Splitter: ({ onWidthChange }: { onWidthChange: (width: number) => void }) =>
    require('react').createElement(require('react-native').View, { testID: 'splitter', onWidthChange }),
}));
jest.mock('../../../screens/SessionFeedScreen', () => ({
  SessionFeedScreen: () => require('react').createElement(require('react-native').View, { testID: 'planner-sessions' }),
}));
jest.mock('../../../screens/SearchScreen', () => ({
  SearchScreen: () => require('react').createElement(require('react-native').View, { testID: 'duo-search-screen' }),
}));
jest.mock('../../planner/FolderWorkspaceReadOverlay', () => ({
  FolderWorkspaceReadOverlay: () => null,
}));
jest.mock('../TabletHomeComposerHost', () => ({
  TabletHomeComposerHost: () => require('react').createElement(require('react-native').View, {
    testID: 'tablet-home-composer-host',
  }),
}));
jest.mock('../ChatPane', () => ({
  ChatPane: (props: {
    sessionId?: string | null;
    focusEventId?: number | null;
    storyOpenRequestId?: number | null;
    active?: boolean;
    ownsSessionConnection?: boolean;
  }) => require('react').createElement(require('react-native').View, {
    testID: `desk-chat-${props.sessionId}`,
    focusEventId: props.focusEventId ?? null,
    storyOpenRequestId: props.storyOpenRequestId ?? null,
    active: props.active,
    ownsSessionConnection: props.ownsSessionConnection,
  }),
}));
jest.mock('../../../lib/planner-folder-workspace', () => ({
  openPlannerSessionWorkspace: jest.fn(),
  recordPlannerSessionView: jest.fn(),
}));
jest.mock('../../../hooks/useSessionSearch', () => ({
  useSessionSearch: () => {
    const { useSyncExternalStore } = require('react');
    return useSyncExternalStore(
      (listener: () => void) => {
        mockListeners.add(listener);
        return () => {
          mockListeners.delete(listener);
        };
      },
      () => mockSearchHookState,
    );
  },
}));

const ROWS: SessionSearchRow[] = [
  sessionRow('session-a', '첫 번째 세션', [
    match(11, 'message', 'user_message'),
    match(12, 'message', 'assistant_message'),
  ]),
  sessionRow('session-b', '두 번째 세션', [match(21, 'message', 'user_message')]),
  sessionRow('session-c', '줄거리 세션', [match(null, 'story', null)]),
];

beforeEach(() => {
  mockMainPaneMounts = 0;
  mockListeners = new Set();
  mockSearchHookState = createSearchState(ROWS);
  useSearchStore.getState().reset();
  useUIStore.setState({
    folderOverlayVisible: false,
    activeSessionId: null,
    activeSection: { kind: 'daily', date: '2026-12-13' },
    mainPaneViews: {},
    paneLeftWidth: 240,
    paneMiddleWidth: 480,
    paneMiddleWidthTwoPane: null,
    settingsVisible: false,
    cardBoardExpanded: false,
  });
});

describe('검색대 두 칸', () => {
  it.each([
    ['834 세로', TwoPaneWithDrawer],
    ['1210 가로', ThreePaneLayout],
  ])('%s에서 검색을 열면 목록과 미리보기 두 칸이 보이고 닫으면 원래 화면이 돌아온다', (_label, Layout) => {
    const screen = render(React.createElement(Layout));
    expect(mockMainPaneMounts).toBe(1);

    act(() => {
      useSearchStore.getState().openTabletSearch();
    });

    expect(screen.getByTestId('search-desk')).toBeTruthy();
    expect(screen.getByTestId('search-list-panel')).toBeTruthy();
    expect(screen.getByTestId('search-conversation-panel')).toBeTruthy();
    expect(screen.getByTestId('search-list-header')).toBeTruthy();
    expect(screen.getByTestId('session-search-input')).toBeTruthy();
    expect(screen.getByTestId('search-preview-title')).toHaveTextContent('첫 번째 세션');
    expect(screen.getByTestId('search-desk-origin', { includeHiddenElements: true }).props.accessibilityElementsHidden).toBe(true);
    expect(screen.getByTestId('search-desk-origin', { includeHiddenElements: true }).props.pointerEvents).toBe('none');

    act(() => {
      useSearchStore.getState().closeTabletSearch();
    });

    expect(screen.queryByTestId('search-desk')).toBeNull();
    expect(screen.getByTestId('search-desk-origin', { includeHiddenElements: true }).props.accessibilityElementsHidden).toBe(false);
    expect(mockMainPaneMounts).toBe(1);
  });

  it('결과 행을 누르면 미리보기의 세션만 바뀌고 대화도 덮개도 열리지 않는다', () => {
    const screen = render(<ThreePaneLayout />);
    act(() => {
      useSearchStore.getState().openTabletSearch();
    });
    expect(screen.getByTestId('search-preview-title')).toHaveTextContent('첫 번째 세션');

    fireEvent.press(screen.getAllByTestId('search-session-row')[1]);

    expect(screen.getByTestId('search-preview-title')).toHaveTextContent('두 번째 세션');
    expect(screen.queryByTestId('desk-chat-session-b')).toBeNull();
    expect(useUIStore.getState().folderOverlayVisible).toBe(false);
    expect(useSearchStore.getState().selectedTarget?.id).toBe('session-b');
  });

  it('대화 열기는 첫 일치로, 둘째 일치는 그 일치로, 줄거리 일치는 줄거리 열기로 오른쪽 칸에 열린다', () => {
    const screen = render(<ThreePaneLayout />);
    act(() => {
      useSearchStore.getState().openTabletSearch();
    });

    fireEvent.press(screen.getByTestId('search-preview-open'));
    expect(screen.getByTestId('desk-chat-session-a').props.focusEventId).toBe(11);
    expect(screen.getByTestId('desk-chat-session-a').props.storyOpenRequestId).toBeNull();
    expect(screen.getAllByTestId('search-session-row')).toHaveLength(3);
    expect(useUIStore.getState().folderOverlayVisible).toBe(false);

    act(() => {
      useSearchStore.getState().closeSearchConversation();
    });
    fireEvent.press(screen.getAllByTestId('search-preview-match')[1]);
    expect(screen.getByTestId('desk-chat-session-a').props.focusEventId).toBe(12);

    act(() => {
      useSearchStore.getState().closeSearchConversation();
    });

    fireEvent.press(screen.getAllByTestId('search-session-row')[2]);
    fireEvent.press(screen.getByTestId('search-preview-match'));
    expect(screen.getByTestId('desk-chat-session-c').props.storyOpenRequestId).toEqual(
      expect.any(Number),
    );
    expect(screen.getByTestId('desk-chat-session-c').props.focusEventId).toBeNull();
    expect(screen.getAllByTestId('search-session-row')).toHaveLength(3);
    expect(useUIStore.getState().folderOverlayVisible).toBe(false);
  });

  it('대화가 열린 동안 추가 결과가 와도 남고 다른 행이나 검색어를 바꾸면 미리보기로 돌아간다', () => {
    const screen = render(<ThreePaneLayout />);
    act(() => {
      useSearchStore.getState().openTabletSearch();
    });
    fireEvent.press(screen.getByTestId('search-preview-open'));
    expect(screen.getByTestId('desk-chat-session-a')).toBeTruthy();
    expect(useSearchStore.getState().arrival?.sessionId).toBe('session-a');

    act(() => {
      setMockSearch({
        rows: [...ROWS, sessionRow('session-d', '늦게 온 세션', [match(31, 'message', 'user_message')])],
      });
    });
    expect(screen.getByTestId('desk-chat-session-a')).toBeTruthy();

    fireEvent.press(screen.getAllByTestId('search-session-row')[3]);
    expect(screen.queryByTestId('desk-chat-session-a')).toBeNull();
    expect(screen.getByTestId('search-preview-title')).toHaveTextContent('늦게 온 세션');
    expect(useSearchStore.getState().arrival).toBeNull();

    fireEvent.press(screen.getByTestId('search-preview-open'));
    expect(screen.getByTestId('desk-chat-session-d')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('session-search-input'), '다른 검색어');
    expect(screen.queryByTestId('desk-chat-session-d')).toBeNull();
    expect(useSearchStore.getState().arrival).toBeNull();
  });

  it('834에서 1210으로 바뀌어도 검색어, 고른 행, 펼친 행, 열린 대화가 같다', () => {
    useSearchStore.getState().openTabletSearch();
    const portrait = render(<TwoPaneWithDrawer />);
    fireEvent.changeText(portrait.getByTestId('session-search-input'), '검색어');
    fireEvent.press(portrait.getAllByTestId('search-session-row')[1]);
    fireEvent.press(portrait.getAllByTestId('search-session-row-expand')[1]);
    fireEvent.press(portrait.getByTestId('search-preview-open'));
    expect(portrait.getByTestId('desk-chat-session-b')).toBeTruthy();
    portrait.unmount();

    const landscape = render(<ThreePaneLayout />);

    expect(landscape.getByTestId('session-search-input').props.value).toBe('검색어');
    expect(landscape.getAllByTestId('search-session-row')[1].props.accessibilityState.selected).toBe(true);
    expect(landscape.getAllByTestId('search-session-row-expand')[1].props.accessibilityState.expanded).toBe(true);
    expect(landscape.getByTestId('desk-chat-session-b')).toBeTruthy();
    expect(landscape.getByTestId('desk-chat-session-b').props.focusEventId).toBe(21);
  });
});

function setMockSearch(next: Partial<ReturnType<typeof createSearchState>>) {
  mockSearchHookState = { ...mockSearchHookState, ...next };
  for (const listener of [...mockListeners]) listener();
}

function createSearchState(rows: SessionSearchRow[]) {
  return {
    rows,
    sessionResults: [],
    searchStatus: null,
    titlePendingSessionIds: [] as string[],
    loading: false,
    expansionPending: false,
    expansionFailed: false,
    error: null,
    hasMore: false,
    loadMore: () => undefined,
    retry: () => undefined,
    searchFlowId: 'search-flow-1',
  };
}

function sessionRow(
  sessionId: string,
  title: string,
  matches: SessionSearchMatch[],
): SessionSearchRow {
  return { session_id: sessionId, session: sessionResult(sessionId, title), matches };
}

function sessionResult(sessionId: string, title: string): SessionSearchResult {
  return {
    session_id: sessionId,
    card_id: null,
    card_number: null,
    card_title: '카드 제목',
    card_status: null,
    folder_id: null,
    node_id: null,
    status: 'running',
    created_at: null,
    backend: null,
    agent_name: '로젤린',
    review_required: false,
    title,
    excerpt: '',
    updated_at: null,
    folder_name: '폴더',
    parent_session_id: null,
    best_match: {
      event_id: 11,
      match_source: 'message',
      excerpt: '대표 발췌',
      event_type: 'user_message',
    },
    evidence: [],
    session_url: 'https://example.test/session',
  };
}

function match(
  eventId: number | null,
  source: string,
  eventType: string | null,
): SessionSearchMatch {
  return {
    event_id: eventId,
    event_type: eventType,
    excerpt: `${source} 발췌 ${eventId ?? 'none'}`,
    source,
  };
}

describe('filtered tablet card lookup', () => {
  const card = {
    id: 'card-result',
    number: 42,
    title: 'Tablet search result',
    folderId: 'folder-a',
    folderName: 'Project',
    status: 'running',
    archived: false,
    now: null,
    assigneeKind: null,
    assigneeAgentId: null,
    assigneeSessionId: null,
    updatedAt: '2026-12-29T00:00:00.000Z',
    matchSource: 'number',
    exactNumberPin: true,
    snippet: 'Search result for #42',
  };
  let fetchMock: jest.SpyInstance;
  let resolveCards: (results: object[]) => void;
  let cardSignal: AbortSignal;
  const sendEnter = () => applySearchKeyboardCommand({ input: 'Enter', command: false });

  beforeEach(() => {
    jest.useFakeTimers();
    useSettingsStore.setState({ serverUrl: 'https://search.test' });
    useAuthStore.setState({ jwt: 'search-jwt' });
    useUIStore.setState({ selectedCardId: null });
    fetchMock = jest.spyOn(global, 'fetch').mockImplementation((url, init) => {
      if (!String(url).includes('/api/cards/search')) return Promise.reject(new Error('Unused fixture endpoint'));
      cardSignal = init!.signal!;
      return new Promise<Response>((resolve) => {
        resolveCards = (results) => resolve(new Response(JSON.stringify({ results, truncated: false }), {
          headers: { 'Content-Type': 'application/json' },
        }));
      });
    });
  });

  afterEach(() => {
    fetchMock.mockRestore();
    useSettingsStore.setState({ serverUrl: '' });
    useAuthStore.setState({ jwt: null });
    jest.useRealTimers();
  });

  const cardRequests = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/cards/search'));

  it.each([
    ['debounce', undefined, 'pin'],
    ['loading', undefined, 'empty'],
    ['debounce', undefined, 'reference'],
    ['loading', false, 'empty'],
    ['debounce', false, 'reference'],
  ] as const)('handles %s Enter with includeArchived=%s and %s response', async (phase, archived, outcome) => {
    const view = render(<ThreePaneLayout />);
    act(() => {
      const store = useSearchStore.getState();
      store.openTabletSearch();
      store.setFilters({ folderId: 'folder-a', cardStatuses: ['running'], includeClosed: false, includeArchived: archived });
      store.setQuery('#42');
    });
    if (phase === 'loading') await act(async () => { jest.advanceTimersByTime(250); });
    expect(cardRequests()).toHaveLength(phase === 'loading' ? 1 : 0);

    await act(async () => { sendEnter(); });
    await act(async () => { sendEnter(); jest.advanceTimersByTime(250); });
    expect(cardRequests()).toHaveLength(1);
    const [url, init] = cardRequests()[0];
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
      q: '#42', limit: '5', folderId: 'folder-a', status: 'running', includeClosed: 'false',
      ...(archived === undefined ? {} : { includeArchived: 'false' }),
    });
    expect(init.headers.get('Authorization')).toBe('Bearer search-jwt');
    await act(async () => resolveCards(outcome === 'empty' ? [] :
      [{ ...card, number: outcome === 'pin' ? 42 : 99, exactNumberPin: outcome === 'pin' }]));
    expect(useUIStore.getState().selectedCardId).toBe(outcome === 'pin' ? card.id : null);
    if (outcome === 'reference') {
      fireEvent.press(view.getByTestId('card-search-row-card-result'));
      expect(view.getByTestId('search-card-preview')).toBeTruthy();
    }
    if (outcome === 'empty') expect(view.queryByTestId('card-search-row-card-result')).toBeNull();
  });


  it('keeps ArrowDown and Enter working after pressing the active scope tab', () => {
    const view = render(<ThreePaneLayout />);
    act(() => useSearchStore.getState().openTabletSearch());
    fireEvent.press(view.getAllByRole('tab', { selected: true })[0]);
    act(() => applySearchKeyboardCommand({ input: 'ArrowDown', command: false }));
    act(sendEnter);
    expect(view.getByTestId('desk-chat-session-b')).toBeTruthy();
  });

  it('offers session retry when semantic expansion fails and only cards are found', async () => {
    const retry = jest.fn();
    setMockSearch({ rows: [], expansionFailed: true, retry });
    const view = render(<ThreePaneLayout />);
    act(() => {
      useSearchStore.getState().openTabletSearch();
      useSearchStore.getState().setQuery('search');
    });
    await act(async () => { jest.advanceTimersByTime(250); });
    await act(async () => resolveCards([card]));
    expect(view.getByTestId('card-search-row-card-result')).toBeTruthy();
    fireEvent.press(view.getByText('일부 검색을 끝내지 못했습니다. 다시 검색해 주세요.'));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('opens the explicitly selected session when Enter is pressed during #42 lookup', async () => {
    const view = render(<ThreePaneLayout />);
    act(() => {
      useSearchStore.getState().openTabletSearch();
      useSearchStore.getState().setQuery('#42');
    });
    await act(async () => { jest.advanceTimersByTime(250); });
    fireEvent.press(view.getAllByTestId('search-session-row')[1]);
    act(sendEnter);
    expect(view.getByTestId('desk-chat-session-b')).toBeTruthy();
    await act(async () => resolveCards([card]));
    expect(useUIStore.getState().selectedCardId).toBeNull();
  });

  it('submits normal text without opening a result and jumps on #42 submit', async () => {
    const view = render(<ThreePaneLayout />);
    act(() => {
      useSearchStore.getState().openTabletSearch();
      useSearchStore.getState().setQuery('search');
    });
    fireEvent(view.getByTestId('session-search-input'), 'submitEditing');
    expect(view.queryByTestId('desk-chat-session-a')).toBeNull();
    expect(useUIStore.getState().selectedCardId).toBeNull();

    fireEvent.changeText(view.getByTestId('session-search-input'), '#42');
    fireEvent(view.getByTestId('session-search-input'), 'submitEditing');
    await act(async () => resolveCards([card]));
    expect(useUIStore.getState().selectedCardId).toBe(card.id);
  });

  it('aborts a pending jump when Escape clears the query', async () => {
    render(<ThreePaneLayout />);
    act(() => {
      useSearchStore.getState().openTabletSearch();
      useSearchStore.getState().setQuery('#42');
    });
    await act(async () => { sendEnter(); });
    act(() => applySearchKeyboardCommand({ input: 'Escape', command: false }));
    expect(cardSignal.aborted).toBe(true);
    await act(async () => resolveCards([card]));
    expect(useUIStore.getState().selectedCardId).toBeNull();
  });

  it('keeps the session preview selected when late card results arrive', async () => {
    const view = render(<ThreePaneLayout />);
    act(() => {
      useSearchStore.getState().openTabletSearch();
      useSearchStore.getState().setQuery('search');
    });
    fireEvent.press(view.getAllByTestId('search-session-row')[1]);
    await act(async () => { jest.advanceTimersByTime(250); });
    await act(async () => resolveCards([card]));
    expect(view.getByTestId('card-search-row-card-result')).toBeTruthy();
    expect(useSearchStore.getState().selectedTarget).toEqual({ kind: 'session', id: 'session-b' });
    expect(view.getByTestId('search-preview-title')).toHaveTextContent('두 번째 세션');
  });

  it('cancels a pending card jump when a direct session match opens', async () => {
    const view = render(<ThreePaneLayout />);
    act(() => {
      useSearchStore.getState().openTabletSearch();
      useSearchStore.getState().setQuery('#42');
    });
    await act(async () => { sendEnter(); });
    fireEvent.press(view.getAllByTestId('search-session-row-expand')[0]);
    fireEvent.press(view.getAllByTestId('search-session-match')[0]);
    expect(view.getByTestId('desk-chat-session-a')).toBeTruthy();
    await act(async () => resolveCards([card]));
    expect(useUIStore.getState().selectedCardId).toBeNull();
    expect(view.getByTestId('desk-chat-session-a')).toBeTruthy();
  });

  it('recovers keyboard selection after changing filters and clearing the query', async () => {
    const view = render(<ThreePaneLayout />);
    act(() => {
      const store = useSearchStore.getState();
      store.openTabletSearch();
      store.setQuery('#42');
    });
    await act(async () => { sendEnter(); });
    const staleSignal = cardSignal;
    const resolveStale = resolveCards;
    await act(async () => { useSearchStore.getState().setFilters({ folderId: 'folder-b' }); });
    expect(staleSignal.aborted).toBe(true);
    await act(async () => resolveStale([card]));
    expect(useUIStore.getState().selectedCardId).toBeNull();

    await act(async () => { applySearchKeyboardCommand({ input: 'Escape', command: false }); });
    expect(useSearchStore.getState().query).toBe('');
    await act(async () => { useSearchStore.getState().setQuery('#42'); });
    expect(useSearchStore.getState().tabletActive).toBe(true);
    const previousActivation = useSearchStore.getState().activationRequestId;
    expect(view.getByTestId("session-search-input").props.value).toBe("#42");
    await act(async () => { sendEnter(); });
    expect(useSearchStore.getState().activationRequestId).toBe(previousActivation + 1);
    expect(cardRequests()).toHaveLength(2);
    expect(new URL(cardRequests()[1][0]).searchParams.get('folderId')).toBe('folder-b');
    await act(async () => resolveCards([card]));
    expect(useUIStore.getState().selectedCardId).toBe(card.id);
  });
});
