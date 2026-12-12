import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import type { SessionEvent } from '../../../api/types';
import { SearchArrivalRecordCard } from '../SearchArrivalRecordCard';

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn().mockResolvedValue(undefined) }));

function record(text: string): SessionEvent {
  return { id: '42', type: 'assistant_message', data: { text } } as unknown as SessionEvent;
}

test('단건 조회가 실패하면 다시 시도로 다시 부르고 성공하면 원문을 보인다', async () => {
  const api = {
    getSessionEvent: jest.fn()
      .mockRejectedValueOnce(new Error('failure'))
      .mockResolvedValueOnce(record('재시도 성공 본문')),
  };
  const view = render(
    <SearchArrivalRecordCard
      sessionId="session-1"
      eventId={42}
      query="도착"
      api={api}
      onFindMore={() => {}}
      defaultExpanded
    />,
  );
  await waitFor(() => expect(view.getByText('원문을 불러오지 못했어요.')).toBeTruthy());
  fireEvent.press(view.getByTestId('search-arrival-retry'));
  await waitFor(() => expect(view.getByText('재시도 성공 본문')).toBeTruthy());
  expect(api.getSessionEvent).toHaveBeenCalledTimes(2);
  expect(api.getSessionEvent).toHaveBeenLastCalledWith('session-1', 42);
});

test('[원문 보기] 대화상자의 복사를 누르면 원문 전문이 클립보드에 들어간다', async () => {
  const text = '복사할 원문 전문입니다.\n둘째 줄도 함께 들어갑니다.';
  const api = { getSessionEvent: jest.fn(async () => record(text)) };
  const view = render(
    <SearchArrivalRecordCard
      sessionId="session-1"
      eventId={42}
      query="도착"
      api={api}
      onFindMore={() => {}}
      defaultExpanded
    />,
  );
  await waitFor(() => expect(view.getByTestId('search-arrival-record-excerpt')).toBeTruthy());
  fireEvent.press(view.getByTestId('search-arrival-open-record'));
  await waitFor(() => expect(view.getByTestId('search-arrival-copy-record')).toBeTruthy());
  fireEvent.press(view.getByTestId('search-arrival-copy-record'));
  await waitFor(() => expect(Clipboard.setStringAsync).toHaveBeenCalledWith(text));
});

test.each([
  ['긴 경로', `/${'folder/'.repeat(18)}일치.tsx 다음 단계`],
  ['URL', `링크 https://example.invalid/일치/${'segment/'.repeat(15)}`],
  ['공백 없는 문장', `${'文章'.repeat(60)}일치${'文章'.repeat(60)}`],
  ['짧은 줄 JSON', JSON.stringify([...Array(30).fill(1), '일치', ...Array(30).fill(2)], null, 2)],
  ['한글 40줄', Array.from({ length: 40 }, (_, i) => i === 36 ? '일치' : '이전 대화 내용입니다').join('\n')],
])('%s 발췌에 검색어를 강조한다', async (_, text) => {
  const view = render(
    <SearchArrivalRecordCard sessionId="session-1" eventId={42} query="일치"
      api={{ getSessionEvent: async () => record(text) }} onFindMore={() => {}} defaultExpanded />
  );
  const excerpt = await view.findByTestId('search-arrival-record-excerpt');
  expect(excerpt).toHaveTextContent(/일치/);
  expect(within(excerpt).getByText('일치').props.style.backgroundColor).toBeTruthy();
});
