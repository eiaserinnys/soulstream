import * as SecureStore from 'expo-secure-store';
import { DEFAULT_SEARCH_FILTERS } from '../../../../packages/search-contract/src/search_model';
import { migrateSearchPersistedState, useSearchStore } from '../searchStore';

beforeEach(() => {
  useSearchStore.getState().reset();
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('기본 메시지 검색은 사용자·에이전트 응답만 포함하고 도구는 제외한다', () => {
  expect(DEFAULT_SEARCH_FILTERS.eventCategories).toEqual([
    'messages',
    'responses',
  ]);
  expect(DEFAULT_SEARCH_FILTERS).toMatchObject({
    includeTurnSummaries: false,
    includeHighlight: false,
    includeStory: false,
  });
});

test('최근 검색과 최근 본 세션은 중복을 앞으로 옮기고 상한을 지킨다', () => {
  for (let index = 0; index < 10; index += 1) {
    useSearchStore.getState().rememberQuery(`query-${index}`);
    useSearchStore.getState().rememberSession(`session-${index}`);
  }
  useSearchStore.getState().rememberQuery('query-7');
  useSearchStore.getState().rememberSession('session-7');

  expect(useSearchStore.getState().recentQueries).toEqual([
    'query-7',
    'query-9',
    'query-8',
    'query-6',
    'query-5',
    'query-4',
    'query-3',
    'query-2',
  ]);
  expect(useSearchStore.getState().recentSessionIds).toEqual([
    'session-7',
    'session-9',
    'session-8',
    'session-6',
    'session-5',
  ]);
});

test('최근 검색어 하나를 지우면 그것만 사라지고 나머지 순서는 그대로다', () => {
  useSearchStore.getState().rememberQuery('alpha');
  useSearchStore.getState().rememberQuery('beta');
  useSearchStore.getState().rememberQuery('gamma');

  useSearchStore.getState().removeRecentQuery('beta');

  expect(useSearchStore.getState().recentQueries).toEqual(['gamma', 'alpha']);
});

test('저장 스코프와 전체 필터를 한 정본에서 갱신·초기화한다', () => {
  useSearchStore.getState().setScope('messages');
  useSearchStore.getState().setFilters({
    folderId: 'folder-a',
    nodeId: 'node-a',
    statuses: ['completed'],
    backends: ['codex'],
    period: '7d',
    eventCategories: ['responses', 'thinking'],
    includeTurnSummaries: true,
    includeHighlight: true,
    includeStory: true,
  });

  expect(useSearchStore.getState()).toMatchObject({
    scope: 'messages',
    filters: {
      folderId: 'folder-a',
      nodeId: 'node-a',
      statuses: ['completed'],
      backends: ['codex'],
      period: '7d',
      eventCategories: ['responses', 'thinking'],
      includeTurnSummaries: true,
      includeHighlight: true,
      includeStory: true,
    },
  });

  useSearchStore.getState().resetFilters();
  expect(useSearchStore.getState().filters).toEqual(DEFAULT_SEARCH_FILTERS);
});

test('저장된 필터의 tools 범주는 다시 읽어도 남고 모르는 값과 중복은 버린다', () => {
  const migrated = migrateSearchPersistedState({
    scope: 'messages',
    filters: {
      ...DEFAULT_SEARCH_FILTERS,
      eventCategories: ['tools', 'thinking', 'future-category', 'tools'],
    },
  }) as {
    filters: { eventCategories: string[] };
  };

  expect(migrated.filters.eventCategories).toEqual(['tools', 'thinking']);
});

test('옛 persisted 필터에 없던 포함 범위는 모두 꺼진 상태로 이관한다', () => {
  const migrated = migrateSearchPersistedState({
    scope: 'messages',
    filters: {
      folderId: null,
      nodeId: null,
      statuses: [],
      backends: [],
      period: 'all',
      eventCategories: ['messages', 'responses'],
    },
  }) as {
    filters: {
      includeTurnSummaries: boolean;
      includeHighlight: boolean;
      includeStory: boolean;
    };
  };

  expect(migrated.filters).toMatchObject({
    includeTurnSummaries: false,
    includeHighlight: false,
    includeStory: false,
  });
});

test('대화가 열린 동안 앞쪽에 결과가 끼어들면 같은 세션을 가리킨 채 번호만 바뀐다', () => {
  const match = (eventId: number) => ({
    event_id: eventId,
    event_type: 'user_message',
    excerpt: `일치 ${eventId}`,
    source: 'message' as const,
  });
  const row = (sessionId: string, eventIds: number[]) => ({
    session_id: sessionId,
    session: null,
    matches: eventIds.map(match),
  });
  const rows = [
    row('session-a', [1]),
    row('session-b', [2]),
    row('session-c', [3, 4]),
  ];
  useSearchStore.getState().startSearchExploration({
    query: '검색어',
    flowId: 'flow-1',
    context: { rows, rowIndex: 2, matchIndex: 1 },
  });

  const nextRows = [row('session-x', [0]), ...rows];
  useSearchStore.getState().reconcileSearchExploration(nextRows);

  const context = useSearchStore.getState().searchExploration?.context;
  expect(context?.rows).toBe(nextRows);
  expect(context?.rowIndex).toBe(3);
  expect(context?.matchIndex).toBe(1);
  expect(context?.rows[context.rowIndex]?.session_id).toBe('session-c');

  useSearchStore.getState().reconcileSearchExploration([row('session-y', [9])]);
  expect(useSearchStore.getState().searchExploration?.context).toBe(context);
});

test('tools 전용 persisted 필터를 hydration해도 tools를 유지한다', async () => {
  jest.spyOn(SecureStore, 'getItemAsync').mockResolvedValue(JSON.stringify({
    state: {
      scope: 'messages',
      filters: {
        ...DEFAULT_SEARCH_FILTERS,
        eventCategories: ['tools'],
      },
      recentQueries: ['needle'],
      recentSessionIds: [],
    },
    version: 1,
  }));
  jest.spyOn(SecureStore, 'setItemAsync').mockResolvedValue();

  await useSearchStore.persist.rehydrate();

  expect(useSearchStore.getState()).toMatchObject({
    scope: 'messages',
    filters: {
      eventCategories: ['tools'],
    },
    recentQueries: ['needle'],
  });
});
