import { afterEach, expect, it, vi } from 'vitest';
import { useCardStore } from './card-store';
import type { CardDetail, CardRow } from './card-types';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('./card-api', async original => ({ ...await original<typeof import('./card-api')>(), cardRequest: request }));
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const card = (id: string) => ({ id, version: 1, updatedAt: 'today', folderId: 'f', items: [{ id: 1, result: 'one' }, { id: 2, result: 'two' }] }) as CardRow;
const detail = (row: CardRow): CardDetail => ({ card: row, sessions: [], questions: [], reports: [], comments: [] });
afterEach(() => { useCardStore.getState().reset(); vi.clearAllMocks(); });

it('retains state and suppresses notifications for an equal list', () => {
  const row = card('a'); useCardStore.getState().putCards([row]);
  const before = useCardStore.getState(), listener = vi.fn(), unsubscribe = useCardStore.subscribe(listener);
  useCardStore.getState().putCards(clone([row]));
  expect(useCardStore.getState()).toBe(before);
  expect(useCardStore.getState().byId).toBe(before.byId);
  expect(useCardStore.getState().byId.a).toBe(before.byId.a);
  expect(listener).not.toHaveBeenCalled(); unsubscribe();
});
it('retains state and suppresses notifications for an equal detail', async () => {
  const value = detail(card('a')); request.mockImplementation(async () => clone(value));
  await useCardStore.getState().loadCard('a');
  const before = useCardStore.getState(), listener = vi.fn(), unsubscribe = useCardStore.subscribe(listener);
  await useCardStore.getState().loadCard('a');
  expect(useCardStore.getState()).toBe(before);
  expect(useCardStore.getState().details.a).toBe(before.details.a);
  expect(listener).not.toHaveBeenCalled(); unsubscribe();
});
it('keeps the last progress when refresh fails and clears the error after retry', async () => {
  const value = detail(card('a'));
  const progress = { cardId: 'a', sessionIds: [], bundles: [] };
  let fails = false;
  request.mockImplementation(async (path: string) => path.endsWith('/progress') ? (fails ? Promise.reject(new Error('offline')) : clone(progress)) : clone(value));
  await useCardStore.getState().loadCard('a');
  fails = true;
  await useCardStore.getState().loadCard('a');
  expect(useCardStore.getState().details.a).toMatchObject({ progress, progressError: true });
  fails = false;
  await useCardStore.getState().loadCard('a');
  expect(useCardStore.getState().details.a).toMatchObject({ progress, progressError: false });
});
it('retains unaffected cards and items including version-only updates', () => {
  const a = card('a'), b = card('b'); useCardStore.getState().putCards([a,b]);
  const before = useCardStore.getState().byId;
  const changed = clone(a); changed.items![0].result = 'changed';
  useCardStore.getState().putCards([changed,clone(b)]);
  const after = useCardStore.getState().byId;
  expect(after.a).not.toBe(before.a); expect(after.b).toBe(before.b);
  expect(after.a.items![0]).not.toBe(before.a.items![0]); expect(after.a.items![1]).toBe(before.a.items![1]);
  useCardStore.getState().putCards([{...clone(changed),version:2,updatedAt:'tomorrow'}]);
  const versioned = useCardStore.getState().byId.a;
  expect(versioned.items).toBe(after.a.items); expect(versioned.items![0]).toBe(after.a.items![0]);
});
