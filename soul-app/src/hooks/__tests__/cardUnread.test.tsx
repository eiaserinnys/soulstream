import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useCardUnread, cardUnreadKey } from '../useCardUnread';

const baseline = '2026-01-01T00:00:00.000Z';
const cards = [{ id: 'a', statusChangedAt: '2026-02-01T00:00:00.000Z' }];
beforeEach(async () => { await AsyncStorage.clear(); });

test('저장한 미확인 상태가 훅을 다시 올려도 남는다', async () => {
  const key = cardUnreadKey('https://one.test', 'USER@example.com');
  await AsyncStorage.setItem(key, JSON.stringify({ baseline, seen: {} }));
  const first = renderHook(() => useCardUnread('https://one.test', 'user@example.com', cards, null));
  await waitFor(() => expect(first.result.current.unreadIds.has('a')).toBe(true));
  act(() => first.result.current.markSeen('other'));
  await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(key))!).seen.other).toBeTruthy());
  first.unmount();
  const next = renderHook(() => useCardUnread('https://one.test', 'user@example.com', cards, null));
  await waitFor(() => expect(next.result.current.unreadIds.has('a')).toBe(true));
  act(() => next.result.current.markSeen('a'));
  await waitFor(() => expect(next.result.current.unreadIds.has('a')).toBe(false));
  await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(key))!).seen.a).toBeTruthy());
});

test('깨진 저장값은 현재 기준으로 새로 시작한다', async () => {
  const key = cardUnreadKey('https://one.test', 'user@example.com');
  await AsyncStorage.setItem(key, '{깨짐');
  const view = renderHook(() => useCardUnread('https://one.test', 'user@example.com', cards, null));
  await waitFor(() => expect(view.result.current.ready).toBe(true));
  expect(view.result.current.unreadIds.size).toBe(0);
  await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(key))!).baseline).toBeTruthy());
});

test('서버와 이메일에 따라 별도 키를 사용한다', () => {
  expect(cardUnreadKey('https://one.test', 'USER@example.com')).toBe(cardUnreadKey('https://one.test/', 'user@example.com'));
  expect(cardUnreadKey('https://two.test', 'user@example.com')).not.toBe(cardUnreadKey('https://one.test', 'user@example.com'));
  expect(cardUnreadKey('https://one.test', 'other@example.com')).not.toBe(cardUnreadKey('https://one.test', 'user@example.com'));
});
