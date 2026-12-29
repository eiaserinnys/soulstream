/** @vitest-environment happy-dom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, memo, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useDashboardStore } from '../../stores/dashboard-store';
import { useSessionStreamCacheSync } from '../../hooks/useSessionStreamCacheSync';
import { useSessionStreamSSE } from '../../hooks/useSessionStreamSSE';
import { useLlmContext } from './hooks';
import { MarkdownContent } from '../MarkdownContent';
import { ChatMessageItem } from './ChatMessageItem';
vi.mock('../../hooks/useSessionStreamSSE', () => ({ useSessionStreamSSE: vi.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('C: identical session updates do not commit visible chat rows', () => {
  const summary = { agentSessionId: 'a', sessionType: 'claude' as const, status: 'running' as const, eventCount: 0 };
  useDashboardStore.getState().reset(); useDashboardStore.getState().setActiveSession('a'); useDashboardStore.getState().setActiveSessionSummary(summary);
  const message = { id: 'message-1', treeNodeId: 'message-1', role: 'assistant', content: 'visible answer', treeNodeType: 'text' } as const;
  const commits = vi.fn(); const Row = memo(({ context }: { context: ReturnType<typeof useLlmContext> }) => <Profiler id="row" onRender={commits}><ChatMessageItem msg={message as never} sessionId="a" llmContext={context} /></Profiler>);
  function Chat() { const context = useLlmContext(); return <Row context={context} />; }
  function Stream() { useSessionStreamCacheSync({ enabled: true, urlBuilder: () => '/stream', queryKey: ['sessions'] }); return <Chat />; }
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host); const client = new QueryClient();
  try {
    act(() => root.render(<QueryClientProvider client={client}><Stream /></QueryClientProvider>)); commits.mockClear();
    const update = vi.mocked(useSessionStreamSSE).mock.lastCall![0].onSessionUpdated!;
    act(() => update({ type: 'session_updated', agent_session_id: 'a', status: 'running' }));
    act(() => update({ type: 'session_updated', agent_session_id: 'a', status: 'running' }));
    expect(commits).not.toHaveBeenCalled();
  } finally { act(() => root.unmount()); host.remove(); useDashboardStore.getState().reset(); }
});

it('C: parent rerenders preserve markdown image and code DOM nodes', () => {
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const render = () => <MarkdownContent content={'![sample](https://example.com/a.png)\n\n```text\ncode\n```'} chatImages={{ role: 'assistant', readContext: { type: 'session', id: 'a' } }} />;
  try {
    act(() => root.render(render())); const image = host.querySelector('img'); const code = host.querySelector('pre'); expect(image).not.toBeNull(); expect(code).not.toBeNull();
    act(() => root.render(render())); expect(host.querySelector('img')).toBe(image); expect(host.querySelector('pre')).toBe(code);
  } finally { act(() => root.unmount()); host.remove(); }
});
