/** @vitest-environment happy-dom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useDashboardStore } from '../stores/dashboard-store';
import { useFolderCardStore } from '../stores/folder-card-store';
import { useCustomViewStore } from '../stores/custom-view-store';
import { useSessionStreamCacheSync } from './useSessionStreamCacheSync';
import { useSessionStreamSSE } from './useSessionStreamSSE';
import { useInitialCatalogLoad } from './useInitialCatalogLoad';
import { resynchronizeDashboard } from '../lib/orchestrator-connection';
import { useLiveNodes } from '../components/chat-ui/live/use-live-binding';

vi.mock('./useSessionStreamSSE', () => ({ useSessionStreamSSE: vi.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const summary = { agentSessionId: 'a', status: 'running' as const, sessionType: 'claude' as const, eventCount: 0 };
const folder = { id: 'f', name: 'Folder', sortOrder: 0, status: 'open' as const, version: 1, archived: false };
function Stream() { useSessionStreamCacheSync({ enabled: true, urlBuilder: () => '/stream', queryKey: ['sessions'] }); return null; }
function mount(element: React.ReactNode) {
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  act(() => root.render(element));
  return () => { act(() => root.unmount()); host.remove(); };
}
afterEach(() => { useDashboardStore.getState().reset(); useFolderCardStore.getState().reset(); useCustomViewStore.getState().reset(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('A: retains equal active summaries and catalog state without notifying', () => {
  const store = useDashboardStore.getState(); store.setActiveSession('a'); store.setActiveSessionSummary(summary);
  store.setCatalog({ folders: [folder], sessions: {}, sessionList: [summary] });
  const previous = useDashboardStore.getState(); const listener = vi.fn(); const unsubscribe = useDashboardStore.subscribe(listener);
  store.setActiveSessionSummary({ ...summary }); store.setCatalog(structuredClone(previous.catalog!));
  expect(useDashboardStore.getState()).toBe(previous); expect(listener).not.toHaveBeenCalled();
  store.setActiveSessionSummary({ ...summary, status: 'completed' });
  expect(useDashboardStore.getState().activeSessionSummary?.status).toBe('completed'); unsubscribe();
});

it('B: ignores equal catalog_updated snapshots and deltas without invalidating session queries', () => {
  const client = new QueryClient(); const invalidate = vi.spyOn(client, 'invalidateQueries');
  useDashboardStore.getState().setCatalog({ folders: [folder], sessions: {}, sessionList: [summary] });
  const dispose = mount(<QueryClientProvider client={client}><Stream /></QueryClientProvider>);
  try {
    const onCatalog = vi.mocked(useSessionStreamSSE).mock.lastCall![0].onCatalogUpdated!;
    const before = useDashboardStore.getState(); const listener = vi.fn(); const unsub = useDashboardStore.subscribe(listener);
    act(() => { onCatalog({ type: 'catalog_updated', folders: [{ ...folder }], sessions_delta: {}, board_items_delta: {} }); });
    expect(useDashboardStore.getState()).toBe(before); expect(listener).not.toHaveBeenCalled(); expect(invalidate).not.toHaveBeenCalled();
    act(() => { onCatalog({ type: 'catalog_updated', folders: [{ ...folder, name: 'Changed' }], sessions_delta: {}, board_items_delta: {} }); });
    expect(useDashboardStore.getState().catalog?.folders[0].name).toBe('Changed'); expect(invalidate).toHaveBeenCalledOnce(); unsub();
  } finally { dispose(); }
});

it('A: repeated folder and custom view refreshes preserve projections without notifications', async () => {
  let folderData = { folder: { id: 'f', name: 'Folder' }, cards: [] };
  let viewData = { id: 'v', title: 'View' };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('custom-views') ? viewData : folderData), { status: 200 })));
  await useFolderCardStore.getState().loadFolder('f'); await useCustomViewStore.getState().loadCustomView('v');
  const f = useFolderCardStore.getState().byId.f; const v = useCustomViewStore.getState().byId.v;
  const fl = vi.fn(), vl = vi.fn(); const fu = useFolderCardStore.subscribe(fl), vu = useCustomViewStore.subscribe(vl);
  await useFolderCardStore.getState().handleFolderUpdated({ folderId: 'f' });
  await useCustomViewStore.getState().handleCustomViewUpdated({ type: 'custom_view_updated', customViewId: 'v' } as never);
  expect(useFolderCardStore.getState().byId.f).toBe(f); expect(fl).not.toHaveBeenCalled();
  expect(useCustomViewStore.getState().byId.v).toBe(v); expect(vl).not.toHaveBeenCalled();
  folderData = { ...folderData, folder: { ...folderData.folder, name: 'Changed' } }; viewData = { ...viewData, title: 'Changed' };
  await useFolderCardStore.getState().handleFolderUpdated({ folderId: 'f' }); await useCustomViewStore.getState().handleCustomViewUpdated({ type: 'custom_view_updated', customViewId: 'v' } as never);
  expect(useFolderCardStore.getState().byId.f.snapshot?.folder.name).toBe('Changed'); expect(useCustomViewStore.getState().byId.v.document?.title).toBe('Changed'); fu(); vu();
});

it('A: equal live node reads keep the read reference and avoid rendering', async () => {
  let data = [{ nodeId: 'one', connected: true }];
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ nodes: data }), { status: 200 })));
  let latest: ReturnType<typeof useLiveNodes>; const renders = vi.fn();
  function Live() { latest = useLiveNodes(); renders(); return null; }
  const dispose = mount(<Live />);
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(latest!.read.phase).toBe('ready');
    const previous = latest!.read; renders.mockClear();
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(latest!.read).toBe(previous); expect(renders).not.toHaveBeenCalled();
    data = [{ nodeId: 'one', connected: false }];
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(latest!.read).not.toBe(previous);
  } finally { dispose(); }
});

it('A: connection monitor does not publish an unchanged snapshot', async () => {
  const monitorPath = '../../../../unified-dashboard/client/connection/connection-monitor.ts';
  const { createConnectionMonitor } = await import(monitorPath);
  const monitor = createConnectionMonitor({ buildId: 'dev', fetch: vi.fn(async () => new Response(JSON.stringify({ healthy: true, ready: true, draining: false, build_id: 'dev' }))), recover: async () => {}, reload: async () => true });
  monitor.start(); await monitor.check(); const previous = monitor.snapshot(); const listener = vi.fn(); const unsubscribe = monitor.subscribe(listener);
  try { await monitor.check(); expect(monitor.snapshot()).toBe(previous); expect(listener).not.toHaveBeenCalled(); } finally { unsubscribe(); monitor.stop(); }
});

it('A: repeated last-message and notice events keep both session rows, while a change replaces only its row', () => {
  const notice = { id: 'a:10', sessionId: 'a', sourceEventId: 10, kind: 'message', title: 'notice' };
  const lastMessage = { type: 'assistant_message' as const, preview: 'hello', timestamp: '2026-11-29T00:00:00Z' };
  const first = { ...summary, lastMessage, recentNotices: [notice], notificationWatermark: 10 };
  const second = { ...summary, agentSessionId: 'b' };
  useDashboardStore.getState().setCatalog({ folders: [folder], sessions: {}, sessionList: [first, second] } as never);
  useDashboardStore.getState().setActiveSession('a'); useDashboardStore.getState().setActiveSessionSummary(first as never);
  const client = new QueryClient(); const dispose = mount(<QueryClientProvider client={client}><Stream /></QueryClientProvider>);
  try {
    const onUpdate = vi.mocked(useSessionStreamSSE).mock.lastCall![0].onSessionUpdated!;
    act(() => onUpdate({ type: 'session_updated', agent_session_id: 'a', last_message: { ...lastMessage }, notices: [{ ...notice }], notification_watermark: 10 } as never));
    const before = useDashboardStore.getState(); const listener = vi.fn(); const unsubscribe = useDashboardStore.subscribe(listener);
    act(() => onUpdate({ type: 'session_updated', agent_session_id: 'a', last_message: { ...lastMessage }, notices: [{ ...notice }], notification_watermark: 10 } as never));
    expect(useDashboardStore.getState()).toBe(before); expect(listener).not.toHaveBeenCalled();
    act(() => onUpdate({ type: 'session_updated', agent_session_id: 'a', last_message: { ...lastMessage, preview: 'changed' } } as never));
    const after = useDashboardStore.getState();
    expect(after.catalog!.sessionList![0]).not.toBe(first); expect(after.catalog!.sessionList![1]).toBe(second);
    expect(after.catalog!.sessionList![0].recentNotices).toBe(first.recentNotices); unsubscribe();
  } finally { dispose(); }
});

it('A: catalog recovery keeps the session list and board items', async () => {
  const list = [summary]; const boardItems = [{ id: 'item' }] as never[];
  useDashboardStore.getState().setCatalog({ folders: [folder], sessions: {}, sessionList: list, boardItems });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ folders: [folder], sessions: {} }), { status: 200 })));
  function Catalog() { useInitialCatalogLoad(true); return null; }
  const dispose = mount(<Catalog />);
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(useDashboardStore.getState().catalog?.sessionList).toBe(list); expect(useDashboardStore.getState().catalog?.boardItems).toBe(boardItems);
    await act(async () => { await resynchronizeDashboard(); });
    expect(useDashboardStore.getState().catalog?.sessionList).toBe(list); expect(useDashboardStore.getState().catalog?.boardItems).toBe(boardItems);
  } finally { dispose(); }
});
