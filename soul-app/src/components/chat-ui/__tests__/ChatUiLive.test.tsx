import { StyleSheet } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { ChatUiControllerProvider } from '../ChatUiControllerProvider';
import { ChatUiMessage } from '../ChatUiMessage';
import { chatUiFixtureEvent } from '../../../component-review/chat-ui-fixtures';
import { liveCardRows, liveDeletedCardId, liveDeletedCardRow, liveDocuments, liveFixtureResponse, liveMissingCardId, liveNodeRows, type LiveDocumentKey } from '../../../../../packages/chat-ui/fixtures/live-documents';
import { useSettingsStore } from '../../../store/settingsStore';
import { useAuthStore } from '../../../store/authStore';
import { useCardStore } from '../../../store/cardStore';
import type { CardDto } from '../../../api/cardTypes';
import { useLiveSignalStore } from '../../../store/liveSignalStore';

jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve()) }));
const mockOpenLink = jest.fn(() => Promise.resolve());
jest.mock('../../../hooks/useOpenContentLink', () => ({ useOpenContentLink: () => mockOpenLink }));

let requests: string[] = [];
beforeEach(() => {
  requests = [];
  const attempts = new Map<string, number>();
  useSettingsStore.setState({ serverUrl: 'https://soul.example.test' });
  useAuthStore.setState({ jwt: 'token' });
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    const attempt = (attempts.get(url) ?? 0) + 1;
    attempts.set(url, attempt);
    const answer = liveFixtureResponse(url, attempt, { now: Date.now() });
    if (!answer) throw new Error(`unexpected ${url}`);
    return { ok: answer.status < 400, status: answer.status, statusText: String(answer.status), headers: new Headers({ 'Content-Type': 'application/json' }),
      json: async () => answer.body, text: async () => JSON.stringify(answer.body) } as Response;
  }) as typeof fetch;
});
afterEach(() => {
  jest.clearAllMocks();
  useCardStore.setState({ rows: {}, details: {} });
  useLiveSignalStore.getState().reset();
});

function mount(key: LiveDocumentKey) {
  return render(<ChatUiControllerProvider sessionId="session-one" appendGeneratedText={() => ({ ok: true })}>
    <ChatUiMessage event={chatUiFixtureEvent('normal', { document: liveDocuments[key] })} />
  </ChatUiControllerProvider>);
}
const titles = liveCardRows(Date.now()).map(row => row.title);
const cardReads = () => requests.filter(url => url.includes('/api/cards?')).length;

test('카드 목록 묶음이 행을 그리고 카드 변경 알림 뒤 다시 읽는다', async () => {
  const screen = mount('cardList');
  await waitFor(() => expect(screen.getByText(titles[0]!, { exact: false })).toBeTruthy());
  expect(screen.getByText('2/6')).toBeTruthy();
  expect(screen.getByTestId('chat-ui-live-indicator')).toBeTruthy();
  expect(cardReads()).toBe(1);
  act(() => useLiveSignalStore.getState().cardUpdated('folder-live'));
  await waitFor(() => expect(cardReads()).toBe(2));
});

test('카드 행을 누르면 카드를 연다', async () => {
  const screen = mount('cardList');
  await waitFor(() => expect(screen.getByText(titles[0]!, { exact: false })).toBeTruthy());
  fireEvent.press(screen.getByLabelText(titles[0]!));
  expect(mockOpenLink).toHaveBeenCalledWith('/?card=card-1961');
});

test('볼 수 없는 폴더는 권한 안내만 보인다', async () => {
  const screen = mount('locked');
  await waitFor(() => expect(screen.getByText('이 폴더를 볼 권한이 없습니다')).toBeTruthy());
  for (const title of titles) expect(screen.queryByText(title, { exact: false })).toBeNull();
  expect(screen.queryByTestId('chat-ui-live-indicator')).toBeNull();
});

test('빈 목록 안내와 실시간 표시를 함께 둔다', async () => {
  const screen = mount('empty');
  await waitFor(() => expect(screen.getByText('열린 카드 없음')).toBeTruthy());
  expect(screen.getByTestId('chat-ui-live-indicator')).toBeTruthy();
});

test('조회 실패 뒤 다시 불러오기가 다시 읽는다', async () => {
  const screen = mount('flaky');
  await waitFor(() => expect(screen.getByText('카드 목록을 불러오지 못했습니다')).toBeTruthy());
  fireEvent.press(screen.getByText('다시 불러오기'));
  await waitFor(() => expect(screen.getByText(titles[0]!, { exact: false })).toBeTruthy());
});

test('끊기면 값을 두고 마지막으로 받은 때를 쓴다', async () => {
  const screen = mount('cardList');
  await waitFor(() => expect(screen.getByText(titles[0]!, { exact: false })).toBeTruthy());
  act(() => useLiveSignalStore.getState().disconnected());
  await waitFor(() => expect(screen.getByText(/\d\d:\d\d 기준/)).toBeTruthy());
  expect(screen.getByText(titles[0]!, { exact: false })).toBeTruthy();
  act(() => useLiveSignalStore.getState().connected());
  await waitFor(() => expect(cardReads()).toBe(2));
});

test('지워진 카드는 취소선 제목과 지워짐 배지로 남는다', async () => {
  useCardStore.getState().putCard(liveDeletedCardRow(Date.now()) as CardDto);
  const screen = mount('cards');
  await waitFor(() => expect(screen.getByText('지워짐')).toBeTruthy());
  const gone = screen.getByTestId('chat-ui-live-deleted-title');
  expect(StyleSheet.flatten(gone.props.style)).toMatchObject({ textDecorationLine: 'line-through' });
  expect(screen.getByText(liveDeletedCardRow(Date.now()).title, { exact: false })).toBeTruthy();
});

describe('화면 검수 반려 회차', () => {
  test('처음부터 404인 카드는 행에 카드 ID 없이 지워진 카드로 쓴다', async () => {
    const screen = mount('cards');
    await waitFor(() => expect(screen.getByText(titles[0]!, { exact: false })).toBeTruthy());
    await waitFor(() => expect(screen.getAllByText('지워진 카드')).toHaveLength(2));
    expect(screen.queryByText(liveMissingCardId, { exact: false })).toBeNull();
    expect(screen.queryByText(liveDeletedCardId, { exact: false })).toBeNull();
  });

  test('표시 이름 없는 세션 행은 보조 글에 에이전트 이름을 되풀이하지 않는다', async () => {
    const screen = mount('sessions');
    await waitFor(() => expect(screen.getByText('🔨 #1964', { exact: false })).toBeTruthy());
    expect(screen.getAllByText('서소영', { exact: false })).toHaveLength(1);
  });

  test('노드 행 보조 글에는 호스트가 없다', async () => {
    const screen = mount('nodes');
    await waitFor(() => expect(screen.getByText('eias-linegames-wsl')).toBeTruthy());
    for (const node of liveNodeRows(Date.now())) expect(screen.queryByText(new RegExp(`(^|\\s)${node.host}(\\s|$)`))).toBeNull();
    expect(screen.getByText('세션 12')).toBeTruthy();
  });
});
