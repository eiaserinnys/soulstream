import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import {
  applyMinCacheSchemaVersion,
  flushCache,
  readCache,
  readLruCache,
  resetSwrCacheForTest,
  writeCache,
  writeLruCache,
} from './async-storage-adapter';
import { chatOutbox, resetChatOutboxForTest, restoreChatOutbox } from './chat-outbox';

const jwtFor = (email: string) => `h.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.s`;

beforeAll(async () => {
  await useAuthStore.persist.rehydrate();
  await useSettingsStore.persist.rehydrate();
});

beforeEach(async () => {
  useSettingsStore.setState({ serverUrl: 'https://cache.example.test' });
  useAuthStore.setState({ jwt: jwtFor('first@example.test') });
  resetSwrCacheForTest();
  resetChatOutboxForTest();
  await AsyncStorage.clear();
});

const ownedKeys = async () => (await AsyncStorage.getAllKeys()).filter(key => key.startsWith('ss:'));

test('논리 키마다 따로 저장하고 새 프로세스에서 다시 읽는다', async () => {
  writeCache('feed_sessions', { total: 2 });
  writeLruCache('folder_cards', 'folder-a', ['card-a']);
  await flushCache();
  resetSwrCacheForTest();
  await expect(readCache('feed_sessions')).resolves.toEqual({ total: 2 });
  await expect(readLruCache('folder_cards', 'folder-a')).resolves.toEqual(['card-a']);
  expect((await ownedKeys()).length).toBeGreaterThanOrEqual(3);
});

test('다른 계정 범위의 캐시는 보이지 않고 지워진다', async () => {
  writeCache('bootstrap', { owner: 'first' });
  await flushCache();
  useAuthStore.setState({ jwt: jwtFor('second@example.test') });
  await expect(readCache('bootstrap')).resolves.toBeUndefined();
  await expect(ownedKeys()).resolves.toEqual([]);
});

test('서버의 최소 캐시 판이 높아지면 옛 캐시를 버린다', async () => {
  writeCache('bootstrap', { owner: 'first' });
  await flushCache();
  await applyMinCacheSchemaVersion(2);
  await expect(readCache('bootstrap')).resolves.toBeUndefined();
  await expect(ownedKeys()).resolves.toEqual([]);
});

test('재시작 때 10분을 넘긴 미전송 채팅은 보내지 않고 실패로 복원한다', async () => {
  const now = Date.now();
  writeCache('pending_outbox', JSON.stringify({
    version: 1,
    items: [{ sessionId: 'session-a', deliveryId: 'delivery-old', text: '오래된 글', createdAtMs: now - 11 * 60_000, status: 'queued', attemptCount: 0 }],
  }));
  await flushCache();
  await restoreChatOutbox();
  expect(chatOutbox.getItems('session-a')).toMatchObject([{ deliveryId: 'delivery-old', status: 'failed', failureReason: 'restore_expired' }]);
});
