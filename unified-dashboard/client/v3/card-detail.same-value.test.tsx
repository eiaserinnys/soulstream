/** @vitest-environment jsdom */
import { act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useCardStore } from '@seosoyoung/soul-ui/cards/card-store';
import { InternalLinkProvider } from '@seosoyoung/soul-ui/components/InternalLinkProvider';
import { CardDetailPane } from './CardDetailPane';
import { PasCardExpansion } from './PasCardExpansion';
import { reviewCard, reviewCardItems, reviewDetail } from './components-review-fixtures';

const counts = vi.hoisted(() => ({ lists: 0, rows: {} as Record<number, number> }));
vi.mock('@seosoyoung/soul-ui', async original => ({ ...await original<typeof import('@seosoyoung/soul-ui')>(), useAuth: () => ({ user: null }), useSessionListProvider: () => ({ sessions: [], loading: false }) }));
vi.mock('./useCardSessionPages', async original => ({ ...await original<typeof import('./useCardSessionPages')>(), useCardSessionPages: () => ({ sessions: [], loading: false }) }));
vi.mock('./CardCheckItems', async original => {
  const actual = await original<typeof import('./CardCheckItems')>();
  return { CardCheckItems: (props: Parameters<typeof actual.CardCheckItems>[0]) => <Profiler id="list" onRender={() => counts.lists++}><actual.CardCheckItems {...props}/></Profiler> };
});
vi.mock('./CardCheckItemRow', async original => {
  const actual = await original<typeof import('./CardCheckItemRow')>();
  return { ...actual, CardCheckItemRow: (props: Parameters<typeof actual.CardCheckItemRow>[0]) => <Profiler id={`${props.item.id}`} onRender={() => { counts.rows[props.item.id] = (counts.rows[props.item.id] ?? 0) + 1; }}><actual.CardCheckItemRow {...props}/></Profiler> };
});
const card = { ...reviewCard, id: 'a', number: 1, items: reviewCardItems.slice(0, 3) };
const other = { ...card, id: 'b', number: 2 };
const detail = { ...reviewDetail, card };
const entry = { key: 'card_a', kind: 'see' as const, title: '카드', card_numbers: [1], card_id: 'a', context: '', action: '', options: [], state: 'open' as const, answer: '', updated_at: 'now' };
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; useCardStore.getState().reset(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

for (const surface of ['detail', 'expansion'] as const) it(`${surface}: equal and unrelated updates do not commit the list; only a changed item renders`, async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  cleanup = async () => { await act(() => root.unmount()); host.remove(); };
  useCardStore.getState().putCards([card, other]);
  useCardStore.setState({ details: { a: detail }, loadCard: vi.fn().mockResolvedValue(detail) });
  await act(async () => root.render(<InternalLinkProvider internalOrigins={['http://localhost']} openTarget={vi.fn()}>{surface === 'detail'
    ? <CardDetailPane cardId="a" folders={[]} onClose={vi.fn()} onOpenSession={vi.fn()}/>
    : <PasCardExpansion entry={entry} lookupCards={vi.fn().mockResolvedValue(undefined)}/>}</InternalLinkProvider>));
  expect(host.querySelectorAll('[data-item-id]').length).toBe(surface === 'detail' ? 6 : 3);
  counts.lists = 0; counts.rows = {};
  await act(() => useCardStore.getState().putCards(clone([card])));
  expect(counts.lists).toBe(0);
  await act(() => useCardStore.getState().putCards([{...clone(other), version: 2}]));
  expect(counts.lists).toBe(0);
  counts.rows = {};
  const updated = clone(card); updated.items![1].result = '바뀐 결과';
  await act(() => useCardStore.getState().putCards([updated]));
  expect(host.querySelector('[data-item-id="2"]')?.textContent).toContain('바뀐 결과');
  expect(counts.rows[2]).toBe(surface === 'detail' ? 2 : 1); expect(counts.rows[1] ?? 0).toBe(0); expect(counts.rows[3] ?? 0).toBe(0);
});

it('keeps item rows mounted when the internal-link provider refreshes', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  cleanup = async () => { await act(() => root.unmount()); host.remove(); };
  useCardStore.getState().putCards([card]);
  useCardStore.setState({ details: { a: detail }, loadCard: vi.fn().mockResolvedValue(detail) });
  const child = <CardDetailPane cardId="a" folders={[]} onClose={vi.fn()} onOpenSession={vi.fn()}/>;
  const draw = () => root.render(<InternalLinkProvider internalOrigins={['http://localhost']} openTarget={vi.fn()}>{child}</InternalLinkProvider>);
  await act(async () => draw());
  counts.rows = {};
  await act(async () => draw());
  expect(counts.rows).toEqual({});
});

it('updates a comment target when only its detail item title changes', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  cleanup = async () => { await act(() => root.unmount()); host.remove(); };
  const { CardTimeline } = await import('./CardTimeline');
  const comments = [{ id: 'comment', cardId: card.id, authorKind: 'user' as const, authorId: 'user', sessionId: null, kind: 'comment' as const, itemId: 1, body: '확인할 내용', createdAt: card.createdAt }];
  const initial = { ...detail, comments };
  const updated = { ...initial, card: { ...initial.card, items: initial.card.items!.map(item => item.id === 1 ? { ...item, title: '새 항목 제목' } : item) } };
  const draw = (current: typeof initial) => root.render(<CardTimeline card={card} detail={current} portraitUrl={null} pending={false} onAnswer={() => {}} />);
  await act(async () => draw(initial));
  expect(host.textContent).toContain(card.items[0].title);
  await act(async () => draw(updated));
  expect(host.textContent).toContain('새 항목 제목');
});
