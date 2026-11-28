import AsyncStorage from '@react-native-async-storage/async-storage';
import { useUIStore } from '../uiStore';

const STORAGE_KEY = 'soul-app-ui';

async function rehydrateFrom(state: Record<string, unknown>, version: number) {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ state, version }));
  await useUIStore.persist.rehydrate();
  return useUIStore.getState().paneLeftWidth;
}

beforeEach(async () => {
  await AsyncStorage.clear();
});

test('사이드바 폭을 저장한 적 없으면 280으로 시작한다', () => {
  expect(useUIStore.getInitialState().paneLeftWidth).toBe(280);
});

test('옛 기본값 240으로 저장된 사이드바 폭은 280으로 읽는다', async () => {
  await expect(rehydrateFrom({ paneLeftWidth: 240, paneMiddleWidth: 480 }, 1)).resolves.toBe(280);
});

test('사용자가 끌어 바꾼 사이드바 폭은 그대로 읽는다', async () => {
  await expect(rehydrateFrom({ paneLeftWidth: 300, paneMiddleWidth: 480 }, 1)).resolves.toBe(300);
});
