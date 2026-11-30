import React from 'react';
import { act, render, renderHook } from '@testing-library/react-native';
import { LayoutContinuityProvider } from '../../../navigation/LayoutContinuityContext';
import { useSessionStore } from '../../../store/sessionStore';
import type { PersistentReportEntry } from '../../../../../packages/wire-schema/src/persistent_report';
import { usePersistentReport } from '../usePersistentReport';

const board: PersistentReportEntry[] = Array.from({ length: 25 }, (_, i) => ({
  key: `report_${i}`, kind: 'see', title: `보고 ${i}`, card_numbers: [], context: '', action: '',
  options: [], state: 'open', answer: '', updated_at: '2026-11-30T11:00:00.000Z',
}));
const question = (id: string, updated_at: string): PersistentReportEntry => ({
  key: `cq_${id}`, kind: 'ask', title: '비용 질문', card_numbers: [1954], context: '비용을 확인할까요?',
  action: '', options: ['확인', '보류'], state: 'open', answer: '', updated_at,
  card_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', card_status: 'blocked', question_id: id,
  question_title: '비용 질문', question_text: '비용을 확인할까요?', question_kind: 'choice',
  question_option_details: [{ label: '확인' }, { label: '보류' }],
  question_attachments: [
    { type: 'image', label: '화면', url: 'https://example.test/screen.png' },
    { type: 'link', label: '문서', url: 'https://example.test/report.md' },
  ], question_revision: 1, question_revised_at: null,
});
const newest = question('11111111-1111-4111-8111-111111111111', '2026-11-30T11:24:00.000Z');
const older = question('22222222-2222-4222-8222-222222222222', '2026-11-30T11:23:00.000Z');
const fireState = (state: string) => act(() => {
  (globalThis as unknown as { __appStateListeners: Array<(state: string) => void> }).__appStateListeners.forEach(listener => listener(state));
});
const wrapper = ({ children }: { children: React.ReactNode }) => <LayoutContinuityProvider>{children}</LayoutContinuityProvider>;
const selected = (report: ReturnType<typeof usePersistentReport>) => report.entries[report.index]?.key;

beforeEach(() => useSessionStore.setState({ persistentReportsBySession: {} }));

test.each(['before', 'after'] as const)('focuses a new question when the board arrives %s foreground', timing => {
  act(() => useSessionStore.getState().applyPersistentReport('pas', board));
  const hook = renderHook(() => usePersistentReport('pas', true, null, undefined, undefined), { wrapper });
  act(() => hook.result.current.select(2));
  fireState('inactive');
  fireState('background');
  if (timing === 'before') act(() => useSessionStore.getState().applyPersistentReport('pas', [...board, newest]));
  fireState('inactive');
  fireState('active');
  if (timing === 'after') act(() => useSessionStore.getState().applyPersistentReport('pas', [...board, newest]));
  expect(selected(hook.result.current)).toBe(newest.key);
});

test('keeps the current sheet when a card rather than a question is added', () => {
  act(() => useSessionStore.getState().applyPersistentReport('pas', board));
  const hook = renderHook(() => usePersistentReport('pas', true, null, undefined, undefined), { wrapper });
  act(() => hook.result.current.select(2));
  fireState('background');
  act(() => useSessionStore.getState().applyPersistentReport('pas', [...board, { ...board[0], key: 'card_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }]));
  fireState('active');
  expect(selected(hook.result.current)).toBe(board[2].key);
});

test('focuses a new question after an unchanged board is redelivered on return', () => {
  const hook = renderHook(({ snapshot }: { snapshot: PersistentReportEntry[] }) =>
    usePersistentReport('pas', true, null, snapshot, undefined),
  { wrapper, initialProps: { snapshot: board } });
  act(() => hook.result.current.select(2));
  fireState('background');
  fireState('active');
  hook.rerender({ snapshot: [...board] });
  expect(selected(hook.result.current)).toBe(board[2].key);
  hook.rerender({ snapshot: [...board, newest] });
  expect(selected(hook.result.current)).toBe(newest.key);
});

test('first opening selects the latest open question, or the first sheet when there is none', () => {
  act(() => useSessionStore.getState().applyPersistentReport('pas', [...board, newest, older]));
  const first = renderHook(() => usePersistentReport('pas', true, null, undefined, undefined), { wrapper });
  expect(selected(first.result.current)).toBe(newest.key);
  first.unmount();
  act(() => useSessionStore.getState().applyPersistentReport('pas', board));
  const second = renderHook(() => usePersistentReport('pas', true, null, undefined, undefined), { wrapper });
  expect(selected(second.result.current)).toBe(board[0].key);
});

test('manual or notification selection wins over a later board', () => {
  act(() => useSessionStore.getState().applyPersistentReport('pas', board));
  const hook = renderHook(({ notification }: { notification: boolean }) =>
    usePersistentReport('pas', true, null, undefined, undefined, undefined, notification),
  { wrapper, initialProps: { notification: false } });
  fireState('background');
  fireState('active');
  act(() => hook.result.current.select(2));
  act(() => useSessionStore.getState().applyPersistentReport('pas', [...board, newest]));
  expect(selected(hook.result.current)).toBe(board[2].key);
  fireState('background');
  act(() => useSessionStore.getState().applyPersistentReport('pas', [...board, newest, older]));
  hook.rerender({ notification: true });
  fireState('active');
  act(() => hook.result.current.select(1));
  hook.rerender({ notification: false });
  expect(selected(hook.result.current)).toBe(board[1].key);
});

test('when question timestamps tie, the later sheet wins', () => {
  const tied = { ...older, updated_at: newest.updated_at };
  act(() => useSessionStore.getState().applyPersistentReport('pas', [...board, newest, tied]));
  const hook = renderHook(() => usePersistentReport('pas', true, null, undefined, undefined), { wrapper });
  expect(selected(hook.result.current)).toBe(tied.key);
});

test('does not move to a board arriving more than 30 seconds after return', () => {
  jest.useFakeTimers();
  try {
    act(() => useSessionStore.getState().applyPersistentReport('pas', board));
    const hook = renderHook(() => usePersistentReport('pas', true, null, undefined, undefined), { wrapper });
    act(() => hook.result.current.select(2));
    fireState('background');
    fireState('active');
    act(() => jest.advanceTimersByTime(30_001));
    act(() => useSessionStore.getState().applyPersistentReport('pas', [...board, newest]));
    expect(selected(hook.result.current)).toBe(board[2].key);
  } finally { jest.useRealTimers(); }
});

test('remount compares the last viewed board and saves the automatic selection', () => {
  let current!: ReturnType<typeof usePersistentReport>;
  function Probe() { current = usePersistentReport('pas', true, null, undefined, undefined); return null; }
  const tree = (show: boolean) => <LayoutContinuityProvider>{show && <Probe />}</LayoutContinuityProvider>;
  act(() => useSessionStore.getState().applyPersistentReport('pas', board));
  const screen = render(tree(true));
  act(() => current.select(2));
  screen.rerender(tree(false));
  act(() => useSessionStore.getState().applyPersistentReport('pas', [...board, newest]));
  screen.rerender(tree(true));
  expect(selected(current)).toBe(newest.key);
  screen.rerender(tree(false));
  screen.rerender(tree(true));
  expect(selected(current)).toBe(newest.key);
});
