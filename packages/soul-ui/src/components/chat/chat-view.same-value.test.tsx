/** @vitest-environment happy-dom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, forwardRef, Profiler, useEffect, useImperativeHandle, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ChatView } from './ChatView';
import { useDashboardStore } from '../../stores/dashboard-store';
import { useSessionStreamCacheSync } from '../../hooks/useSessionStreamCacheSync';
import { useSessionStreamSSE } from '../../hooks/useSessionStreamSSE';

const tracked = vi.hoisted(() => ({ commits: vi.fn() }));
vi.mock('../../hooks/useSessionStreamSSE', () => ({ useSessionStreamSSE: vi.fn() }));
vi.mock('./VirtualizedItem', async original => {
  const actual = await original<typeof import('./VirtualizedItem')>();
  const React = await import('react');
  return { ...actual, VirtualizedItem: React.memo((props: Parameters<typeof actual.VirtualizedItem>[0]) =>
    <Profiler id="row" onRender={tracked.commits}><actual.VirtualizedItem {...props} /></Profiler>, actual.arePropsEqual) };
});
vi.mock('react-virtuoso', () => ({ Virtuoso: forwardRef((props: any, ref) => {
  const scroller = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => ({ scrollToIndex: vi.fn(), scrollBy: vi.fn(), scrollTo: vi.fn() }));
  useEffect(() => { props.scrollerRef?.(scroller.current); return () => props.scrollerRef?.(null); }, [props.scrollerRef]);
  return <div ref={scroller}>{props.data.map((item: any, i: number) => <div key={props.computeItemKey(props.firstItemIndex + i, item)}>{props.itemContent(props.firstItemIndex + i, item)}</div>)}</div>;
}) }));
vi.mock('./useMessageHistoryBuffer', () => ({ VIEWPORT_FILL_MARGIN_PX: 200, useMessageHistoryBuffer: () => ({ loading: false, reachedTop: true, canLoadOlder: false, blockedReason: null, requestOlder: vi.fn(), notifyViewportGeometry: vi.fn() }) }));
vi.mock('../../providers/AuthProvider', () => ({ useAuth: () => ({ isAuthenticated: false, user: null }) }));
vi.mock('../LiquidGlassProvider', () => ({ useGlassSurface: () => false }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('C: real visible ChatView rows do not commit on repeated equal session events', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  useDashboardStore.getState().reset(); useDashboardStore.getState().setActiveSession('a');
  useDashboardStore.getState().setActiveSessionSummary({ agentSessionId: 'a', sessionType: 'claude', status: 'running', eventCount: 2 });
  useDashboardStore.getState().processEvent({ type: 'assistant_message', content: 'visible answer', timestamp: 1 }, 1);
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host); const client = new QueryClient();
  function Stream() { useSessionStreamCacheSync({ enabled: true, urlBuilder: () => '/stream', queryKey: ['sessions'] }); return <ChatView historyEnabled={false} showRuntimeStrips={false} />; }
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Stream /></QueryClientProvider>));
    expect(host.textContent).toContain('visible answer'); expect(tracked.commits).toHaveBeenCalled(); tracked.commits.mockClear();
    const update = vi.mocked(useSessionStreamSSE).mock.lastCall![0].onSessionUpdated!;
    act(() => update({ type: 'session_updated', agent_session_id: 'a', status: 'running' }));
    act(() => update({ type: 'session_updated', agent_session_id: 'a', status: 'running' }));
    expect(tracked.commits).not.toHaveBeenCalled();
  } finally { act(() => root.unmount()); host.remove(); useDashboardStore.getState().reset(); vi.unstubAllGlobals(); vi.restoreAllMocks(); }
});
