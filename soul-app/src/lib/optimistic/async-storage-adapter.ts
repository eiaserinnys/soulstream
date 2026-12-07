import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import {
  SwrCacheStore,
  type CacheAuthScope,
  type OptimisticStorageAdapter,
} from '../../../../packages/soul-ui/src/shared/optimistic';
import { decodeAuthJwt } from '../../auth/jwt-payload';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { captureAuthScope, subscribeAuthScope } from '../auth-scope';

const CACHE_SCHEMA_VERSION = 1;
const LRU_LIMITS = { folder_cards: 10, card_detail: 30, chat_tail: 15 } as const;

export type SwrCacheKey = 'bootstrap' | 'feed_sessions' | 'pending_outbox';
export type SwrLruGroup = keyof typeof LRU_LIMITS;

export const asyncStorageAdapter: OptimisticStorageAdapter = {
  getItem: (key) => AsyncStorage.getItem(key),
  setItem: (key, value) => AsyncStorage.setItem(key, value),
  removeItem: (key) => AsyncStorage.removeItem(key),
  getAllKeys: () => AsyncStorage.getAllKeys(),
};

let store: SwrCacheStore | null = null;
let lruWrites: Promise<unknown> = Promise.resolve();

function report(error: unknown): void {
  console.warn('[swr-cache] storage failed', error);
}

function cacheScope(): CacheAuthScope | null {
  if (!useAuthStore.persist?.hasHydrated() || !useSettingsStore.persist?.hasHydrated()) return null;
  const { serverUrl, jwt } = captureAuthScope();
  if (!serverUrl) return null;
  return { serverOrigin: serverUrl, userScopeId: decodeAuthJwt(jwt)?.email ?? 'anonymous' };
}

function cache(): SwrCacheStore | null {
  const authScope = cacheScope();
  if (!authScope) return null;
  if (store) {
    store.setAuthScope(authScope).catch(report);
    return store;
  }
  store = new SwrCacheStore({
    storage: asyncStorageAdapter,
    config: { schemaVersion: CACHE_SCHEMA_VERSION, authScope },
    onStorageError: report,
  });
  store.init().catch(report);
  return store;
}

export async function readCache<T>(key: SwrCacheKey): Promise<T | undefined> {
  try {
    return await cache()?.get<T>(key);
  } catch (error) {
    report(error);
    return undefined;
  }
}

export function writeCache(key: SwrCacheKey, value: unknown): void {
  cache()?.set(key, value);
}

export async function readLruCache<T>(group: SwrLruGroup, id: string): Promise<T | undefined> {
  try {
    return await cache()?.getLru<T>(group, id);
  } catch (error) {
    report(error);
    return undefined;
  }
}

export function writeLruCache(group: SwrLruGroup, id: string, value: unknown): void {
  const target = cache();
  if (!target) return;
  lruWrites = Promise.all([lruWrites, target.setLru(group, id, value, LRU_LIMITS[group]).catch(report)]);
}

export async function applyMinCacheSchemaVersion(version: number): Promise<void> {
  await cache()?.applyMinCacheSchemaVersion(version).catch(report);
}

export async function flushCache(): Promise<void> {
  await lruWrites;
  await store?.flushNow().catch(report);
}

export function resetSwrCacheForTest(): void {
  store = null;
}

subscribeAuthScope(() => { if (store) cache(); });
AppState?.addEventListener?.('change', (state) => {
  if (state === 'background') void flushCache();
});
