import { createApiClient, type ApiClient } from '../../api/client';
import type { BootstrapResponse } from '../../api/bootstrapEndpoints';
import type { FeedPage } from '../../api/feedPage';
import type { Folder } from '../../api/types';
import { useSessionStore } from '../../store/sessionStore';
import { captureAuthScope } from '../auth-scope';
import { applyMinCacheSchemaVersion, readCache, writeCache } from './async-storage-adapter';
import { chatFailureResult, chatVerdictResult, restoreChatOutbox, type ChatSender } from './chat-outbox';

type FeedSnapshot = FeedPage & { folders: Folder[] };

const CACHED_FEED_LIMIT = 50;
let bootstrapRequest: { scope: string; result: Promise<BootstrapResponse | null> } | null = null;

function applyFolders({ folders, folderLevels, folderRootLevel }: NonNullable<BootstrapResponse['folders']>): void {
  const { catalog, setCatalog } = useSessionStore.getState();
  setCatalog({ ...catalog, folders, folderLevels, folderRootLevel });
}

async function fetchBootstrap(api: ApiClient): Promise<BootstrapResponse | null> {
  const scope = captureAuthScope().generation;
  let bootstrap: BootstrapResponse | null = null;
  try {
    bootstrap = await api.getBootstrap();
  } catch (error) {
    console.warn('[bootstrap] request failed', error);
  }
  if (!bootstrap || captureAuthScope().generation !== scope) return null;
  await applyMinCacheSchemaVersion(bootstrap.minCacheSchemaVersion);
  if (bootstrap.folders) applyFolders(bootstrap.folders);
  writeCache('bootstrap', bootstrap);
  return bootstrap;
}

export function loadBootstrap(api: ApiClient): Promise<BootstrapResponse | null> {
  const scope = captureAuthScope().generation;
  if (bootstrapRequest?.scope === scope) return bootstrapRequest.result;
  const result = fetchBootstrap(api).finally(() => {
    if (bootstrapRequest?.result === result) bootstrapRequest = null;
  });
  bootstrapRequest = { scope, result };
  return result;
}

export async function readCachedPersistentSessions() {
  return (await readCache<BootstrapResponse>('bootstrap'))?.persistentSessions;
}

export async function fetchPersistentSessions(api: ApiClient, startup: boolean) {
  const bootstrapped = startup ? (await loadBootstrap(api))?.persistentSessions : undefined;
  if (bootstrapped) return bootstrapped;
  const scope = captureAuthScope().generation;
  const persistentSessions = await api.listPersistentSessions();
  void readCache<BootstrapResponse>('bootstrap').then((cached) => {
    if (captureAuthScope().generation !== scope) return;
    writeCache('bootstrap', { minCacheSchemaVersion: 1, ...cached, persistentSessions });
  });
  return persistentSessions;
}

function restoredChatSender(serverUrl: string): ChatSender {
  const api = createApiClient(serverUrl);
  return async (item) => {
    try {
      return chatVerdictResult(await api.intervene(
        item.sessionId, item.text, item.attachments ? [...item.attachments] : undefined, undefined, item.deliveryId,
      ));
    } catch (error) {
      return chatFailureResult(error);
    }
  };
}

export async function hydrateFromCache(): Promise<void> {
  const { generation, serverUrl } = captureAuthScope();
  void restoreChatOutbox(restoredChatSender(serverUrl));
  const [feed, bootstrap] = await Promise.all([
    readCache<FeedSnapshot>('feed_sessions'),
    readCache<BootstrapResponse>('bootstrap'),
  ]);
  const store = useSessionStore.getState();
  if (captureAuthScope().generation !== generation || store.catalogReady) return;
  if (bootstrap?.folders && store.catalog.folders.length === 0) applyFolders(bootstrap.folders);
  if (feed) store.applyFeedSnapshot(feed);
}

export function persistFeedSessions(): () => void {
  return useSessionStore.subscribe((state, previous) => {
    if (!state.catalogReady) return;
    if (state.feedSessionIds === previous.feedSessionIds && state.sessions === previous.sessions
      && state.catalog === previous.catalog) return;
    const sessions = state.feedSessionIds
      .filter((id) => !id.startsWith('pending-') && state.sessions[id])
      .slice(0, CACHED_FEED_LIMIT)
      .map((id) => ({ ...state.sessions[id], ...state.catalog.sessions[id] }));
    writeCache('feed_sessions', {
      folders: state.catalog.folders, sessions, total: sessions.length, hasMore: false, nextCursor: null,
    } satisfies FeedSnapshot);
  });
}
