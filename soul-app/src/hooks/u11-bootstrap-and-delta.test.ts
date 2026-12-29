import { act, renderHook } from '@testing-library/react-native';
import { createApiClient } from '../api/client';
import { ApiHttpError } from '../api/clientCore';
import { loadBootstrap } from '../lib/optimistic/bootstrap';
import { useCardStore, watchCard } from '../store/cardStore';
import { useSessionStore } from '../store/sessionStore';
import { cardFixture } from '../test-support/cards';
import { jsonResponse } from '../test-support/sessions-stream';
import { useCardList } from './useCardList';
import { useSessionsStream } from './useSessionsStream';

const mockStream: { options: { onEvent: (type: string, data: unknown) => void } | null } = { options: null };

jest.mock('./useSSEStream', () => ({
  CATALOG_STREAM_EVENTS: ['card_updated'],
  useSSEStream: (options: unknown) => { mockStream.options = options as typeof mockStream.options; },
}));
jest.mock('../store/settingsStore', () => require('../test-support/sessions-stream').feedSettingsStoreMock());
jest.mock('../store/authStore', () => require('../test-support/sessions-stream').signedOutAuthStoreMock());

const originalFetch = global.fetch;
const requests: string[] = [];
let respond: (url: string) => Response;

beforeEach(() => {
  jest.useFakeTimers();
  requests.length = 0;
  useCardStore.setState({ rows: {}, seq: 0, rowSeq: {}, listTicket: {}, details: {}, pendingItemConfirmations: {} });
  global.fetch = jest.fn(async (url: RequestInfo | URL) => {
    requests.push(String(url));
    return respond(String(url));
  }) as typeof fetch;
});

afterEach(() => {
  jest.useRealTimers();
  global.fetch = originalFetch;
});

const folders = [{ id: 'folder-1', name: '폴더', sortOrder: 0 }];

test('bootstrap 한 번으로 폴더를 받는다', async () => {
  respond = () => jsonResponse({ minCacheSchemaVersion: 1, folders: { folders } });
  await loadBootstrap(createApiClient('https://feed.test'));
  expect(requests).toEqual(['https://feed.test/api/bootstrap']);
  expect(useSessionStore.getState().catalog.folders).toEqual(folders);
});

test('bootstrap이 없는 서버는 null을 돌려 기존 조회를 쓰게 한다', async () => {
  respond = () => ({ ...jsonResponse({}, false), status: 404 }) as Response;
  await expect(createApiClient('https://feed.test').getBootstrap()).resolves.toBeNull();
  await expect(loadBootstrap(createApiClient('https://feed.test'))).resolves.toBeNull();
  expect(ApiHttpError).toBeDefined();
});

test('요약 델타는 목록과 열리지 않은 상세를 다시 읽지 않고 반영하며 범위 밖 카드는 지운다', async () => {
  const card = cardFixture({ brief: '긴 설명' });
  respond = url => url.includes('/api/cards?') ? jsonResponse({ cards: [card] }) : jsonResponse({ cards: [] });
  const api = createApiClient('https://feed.test');
  renderHook(() => useSessionsStream());
  const list = renderHook(() => useCardList(api, 'folder-1'));
  await act(async () => { await jest.advanceTimersByTimeAsync(10); });
  expect(requests.filter(url => url.includes('/api/cards?'))).toEqual([expect.stringContaining('view=summary')]);
  useCardStore.getState().putDetail({ card, reports: [], questions: [], sessions: [] });
  requests.length = 0;

  const { brief: _brief, ...summary } = cardFixture({ version: 2, title: '바뀐 제목' });
  await act(async () => {
    mockStream.options!.onEvent('card_updated', { cardId: card.id, folderId: 'folder-1', version: 2, actorKind: 'user', card: summary });
    await jest.advanceTimersByTimeAsync(2000);
  });
  expect(requests).toEqual([]);
  expect(list.result.current.cards).toMatchObject([{ title: '바뀐 제목', version: 2, brief: '긴 설명' }]);

  await act(async () => {
    mockStream.options!.onEvent('card_updated', { cardId: card.id, folderId: 'folder-1', removedFromScope: true, changeScopes: ['deleted'] });
    await jest.advanceTimersByTimeAsync(2000);
  });
  expect(requests).toEqual([]);
  expect(list.result.current.cards).toEqual([]);
});

test('열린 상세는 더 큰 판이 오면 다시 읽는다', async () => {
  const card = cardFixture();
  respond = url => url.endsWith('/api/cards/card-1')
    ? jsonResponse({ card: { ...card, version: 2 }, reports: [], questions: [], sessions: [] })
    : jsonResponse({ cards: [] });
  useCardStore.getState().putDetail({ card, reports: [], questions: [], sessions: [] });
  const close = watchCard(card.id);
  renderHook(() => useSessionsStream());
  await act(async () => {
    mockStream.options!.onEvent('card_updated', { cardId: card.id, folderId: 'folder-1', version: 2, actorKind: 'user', card: { ...card, version: 2 } });
    await jest.advanceTimersByTimeAsync(10);
  });
  expect(requests.some(url => url.endsWith('/api/cards/card-1'))).toBe(true);
  close();
});

test('bootstrap root access survives live replacements, deltas and feed snapshots', async () => {
  const folderLevels = { 'folder-1': 'manage' };
  respond = () => jsonResponse({ minCacheSchemaVersion: 1, folders: { folders, folderLevels, folderRootLevel: 'use' } });
  await loadBootstrap(createApiClient('https://feed.test'));
  const store = useSessionStore.getState();
  expect(store.catalog).toMatchObject({ folderLevels, folderRootLevel: 'use' });
  store.setCatalog({ folders, sessions: {} });
  store.applyCatalogDelta(folders, {});
  store.applyFeedSnapshot({ folders, sessions: [], total: 0, hasMore: false, nextCursor: null });
  expect(useSessionStore.getState().catalog).toMatchObject({ folderLevels, folderRootLevel: 'use' });
});

test.each([
  ['none', { folderLevels: {}, folderRootLevel: 'none' }, 'none'],
  ['unrestricted', { folderLevels: null, folderRootLevel: null }, null],
  ['omitted', {}, undefined],
] as const)('root access stays distinct through bootstrap and live updates: %s', async (_, fields, expected) => {
  useSessionStore.setState({ catalog: { folders, sessions: {}, folderRootLevel: 'edit' } });
  respond = () => jsonResponse({ minCacheSchemaVersion: 1, folders: { folders, ...fields } });
  await loadBootstrap(createApiClient('https://feed.test'));
  const store = useSessionStore.getState();
  expect(store.catalog.folderRootLevel).toBe(expected);
  store.setCatalog({ folders, sessions: {} });
  store.applyCatalogDelta(folders, {});
  expect(useSessionStore.getState().catalog.folderRootLevel).toBe(expected);
});
