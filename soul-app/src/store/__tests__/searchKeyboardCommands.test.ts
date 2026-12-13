import { applySearchKeyboardCommand } from '../searchKeyboardCommands';
import { useSearchStore } from '../searchStore';

beforeEach(() => {
  useSearchStore.getState().reset();
});

test('⌘K, 방향키, Return, Esc가 검색 상태의 단일 경로를 쓴다', () => {
  applySearchKeyboardCommand({ input: 'k', command: true });
  expect(useSearchStore.getState().tabletActive).toBe(true);
  expect(useSearchStore.getState().focusRequestId).toBe(1);

  useSearchStore.getState().setResultSessionIds(['session-a', 'session-b', 'session-c']);
  applySearchKeyboardCommand({ input: 'ArrowDown', command: false });
  expect(useSearchStore.getState().selectedRowSessionId).toBe('session-a');
  expect(useSearchStore.getState().scrollSelectionRequestId).toBe(1);
  applySearchKeyboardCommand({ input: 'ArrowDown', command: false });
  expect(useSearchStore.getState().selectedRowSessionId).toBe('session-b');
  applySearchKeyboardCommand({ input: 'ArrowUp', command: false });
  expect(useSearchStore.getState().selectedRowSessionId).toBe('session-a');

  const beforeActivation = useSearchStore.getState().activationRequestId;
  applySearchKeyboardCommand({ input: 'Enter', command: false });
  expect(useSearchStore.getState().activationRequestId).toBe(beforeActivation + 1);

  useSearchStore.getState().setQuery('alpha');
  applySearchKeyboardCommand({ input: 'Escape', command: false });
  expect(useSearchStore.getState().query).toBe('');
  applySearchKeyboardCommand({ input: 'Escape', command: false });
  expect(useSearchStore.getState().tabletActive).toBe(false);
});

test('대화가 열리고 커서가 검색 입력 칸에 없으면 위아래, Enter, Esc가 검색을 바꾸지 않는다', () => {
  const store = useSearchStore.getState();
  store.openTabletSearch();
  store.setQuery('검색어');
  store.setResultSessionIds(['session-a', 'session-b']);
  store.selectRowSession('session-a');
  store.openSearchConversation({
    sessionId: 'session-a',
    focusEventId: 11,
    storyOpenRequestId: null,
  });

  applySearchKeyboardCommand({ input: 'ArrowDown', command: false });
  expect(useSearchStore.getState().selectedRowSessionId).toBe('session-a');
  const beforeActivation = useSearchStore.getState().activationRequestId;
  applySearchKeyboardCommand({ input: 'Enter', command: false });
  expect(useSearchStore.getState().activationRequestId).toBe(beforeActivation);
  applySearchKeyboardCommand({ input: 'Escape', command: false });
  expect(useSearchStore.getState().query).toBe('검색어');
  expect(useSearchStore.getState().tabletActive).toBe(true);

  const beforeFocus = useSearchStore.getState().focusRequestId;
  applySearchKeyboardCommand({ input: 'k', command: true });
  expect(useSearchStore.getState().focusRequestId).toBe(beforeFocus + 1);

  useSearchStore.getState().setSearchInputFocused(true);
  applySearchKeyboardCommand({ input: 'ArrowDown', command: false });
  expect(useSearchStore.getState().selectedRowSessionId).toBe('session-b');

  useSearchStore.getState().setSearchFilterModalOpen(true);
  applySearchKeyboardCommand({ input: 'ArrowUp', command: false });
  expect(useSearchStore.getState().selectedRowSessionId).toBe('session-b');
});
