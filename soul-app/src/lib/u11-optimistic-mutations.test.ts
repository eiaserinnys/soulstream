import { createElement } from 'react';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { ApiHttpError } from '../api/clientCore';
import { CardCreateSheet } from '../components/planner/CardCreateSheet';
import { TodayCardComposer } from '../components/planner/TodayCardComposer';
import { usePlannerActions } from '../hooks/usePlannerActions';
import { useCardStore } from '../store/cardStore';
import { useSessionStore } from '../store/sessionStore';
import { useSettingsStore } from '../store/settingsStore';
import { cardFixture } from '../test-support/cards';
import { performCardTransition } from './card-transition';
import { runPlannerMutationTransaction } from './planner-mutation-transaction';

jest.mock('expo-image-picker', () => ({ requestMediaLibraryPermissionsAsync: jest.fn(), launchImageLibraryAsync: jest.fn() }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-crypto', () => {
  let serial = 0;
  return { randomUUID: jest.fn(() => `mutation-id-${++serial}`) };
});

const resetCards = () => useCardStore.setState({ rows: {}, seq: 0, rowSeq: {}, listTicket: {}, details: {}, pendingItemConfirmations: {} });

beforeEach(() => {
  resetCards();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

test('상태 전이는 상세를 먼저 읽지 않고 즉시 반영하며 지금 판을 보낸다', async () => {
  const card = cardFixture({ id: 'optimistic-card', version: 4 });
  useCardStore.getState().putCard(card);
  let finish!: (value: unknown) => void;
  const api = { getCard: jest.fn(), setCardStatus: jest.fn(() => new Promise(resolve => { finish = resolve; })) };
  const pending = performCardTransition(api as any, card, 'queued', 'op-1');
  expect(useCardStore.getState().rows[card.id].status).toBe('queued');
  await Promise.resolve();
  expect(api.setCardStatus).toHaveBeenCalledWith(card.id, 'queued', 4, 'op-1', undefined);
  finish({ card: { ...card, status: 'queued', version: 5 } });
  await expect(pending).resolves.toHaveProperty('card.version', 5);
  expect(api.getCard).not.toHaveBeenCalled();
});

test('판만 어긋난 거절은 새 판으로 한 번 다시 보낸다', async () => {
  const card = cardFixture({ id: 'conflict-card', version: 4 });
  useCardStore.getState().putCard(card);
  const api = {
    getCard: jest.fn(),
    setCardStatus: jest.fn()
      .mockRejectedValueOnce(new ApiHttpError('conflict', 409, JSON.stringify({ currentCard: { ...card, version: 6, title: '남이 바꾼 제목' } })))
      .mockResolvedValue({ card: { ...card, status: 'queued', version: 7, title: '남이 바꾼 제목' } }),
  };
  await performCardTransition(api as any, card, 'queued', 'op-2');
  expect(api.setCardStatus.mock.calls.map(call => call[2])).toEqual([4, 6]);
  expect(api.getCard).not.toHaveBeenCalled();
});

test('전이가 실패해도 그 사이 도착한 남의 갱신은 남기고 상태만 되돌린다', async () => {
  const card = cardFixture({ id: 'rollback-card', version: 4 });
  useCardStore.getState().putCard(card);
  let fail!: (error: unknown) => void;
  const api = { getCard: jest.fn(), setCardStatus: jest.fn(() => new Promise((_resolve, reject) => { fail = reject; })) };
  const pending = performCardTransition(api as any, card, 'queued', 'op-3');
  await Promise.resolve();
  useCardStore.getState().putCard({ ...card, title: '남이 바꾼 제목', version: 5 });
  expect(useCardStore.getState().rows[card.id]).toMatchObject({ title: '남이 바꾼 제목', status: 'queued' });
  fail(new ApiHttpError('rejected', 422, ''));
  await expect(pending).rejects.toThrow('rejected');
  expect(useCardStore.getState().rows[card.id]).toMatchObject({ title: '남이 바꾼 제목', status: 'todo', version: 5 });
});

test('플래너 거래 실패는 자기 변경만 되돌리고 그 사이 갱신은 남긴다', async () => {
  let state = { rows: [{ id: 'a', title: '원래' }], note: '처음' };
  await expect(runPlannerMutationTransaction({
    capture: () => state,
    project: () => { state = { ...state, rows: [...state.rows, { id: 'temp', title: '임시' }] }; },
    mutate: async () => {
      state = { note: '남의 갱신', rows: [{ id: 'a', title: '남이 바꿈' }, ...state.rows.slice(1)] };
      throw new Error('rejected');
    },
    restore: next => { state = next; },
  })).rejects.toThrow('rejected');
  expect(state).toEqual({ note: '남의 갱신', rows: [{ id: 'a', title: '남이 바꿈' }] });
});

test('폴더는 응답 전에 보이고 실패하면 임시 행만 사라진다', async () => {
  useSessionStore.getState().setCatalog({ folders: [], sessions: {} });
  let fail!: (error: unknown) => void;
  const api = { plannerMutations: { createFolder: jest.fn(() => new Promise((_resolve, reject) => { fail = reject; })) } };
  const hook = renderHook(() => usePlannerActions(api as any));
  let pending!: Promise<unknown>;
  await act(async () => { pending = hook.result.current.createFolder({ title: '새 폴더', folderId: 'parent-folder', projectPageId: 'parent-page' }).catch(() => 'failed'); });
  expect(useSessionStore.getState().catalog.folders.map(folder => folder.name)).toEqual(['새 폴더']);
  await act(async () => {
    useSessionStore.getState().setCatalog({ folders: [...useSessionStore.getState().catalog.folders, { id: 'other', name: '남의 폴더', sortOrder: 1 }], sessions: {} });
    fail(new Error('rejected'));
    await pending;
  });
  expect(useSessionStore.getState().catalog.folders.map(folder => folder.name)).toEqual(['남의 폴더']);
});

test('카드 생성은 임시 행을 먼저 넣고 실패하면 지우고 입력을 남긴다', async () => {
  let fail!: (error: unknown) => void;
  const api = {
    listNodes: jest.fn().mockResolvedValue({ nodes: [] }),
    createCard: jest.fn(() => new Promise((_resolve, reject) => { fail = reject; })),
  };
  const screen = render(createElement(CardCreateSheet, { api: api as any, folderId: 'folder-1', onClose: jest.fn() }));
  fireEvent.changeText(screen.getByLabelText('카드 제목'), '임시로 보일 카드');
  await waitFor(() => expect(screen.getByLabelText('카드 저장')).toBeEnabled());
  await act(async () => { fireEvent.press(screen.getByLabelText('카드 저장')); });
  expect(Object.values(useCardStore.getState().rows).map(card => card.title)).toEqual(['임시로 보일 카드']);
  await act(async () => { fail(new ApiHttpError('rejected', 422, '')); });
  expect(useCardStore.getState().rows).toEqual({});
  expect(screen.getByLabelText('카드 제목').props.value).toBe('임시로 보일 카드');
});

test('오늘 입력은 세션 임시 행을 먼저 넣고 실패하면 지운다', async () => {
  useSettingsStore.setState({ serverUrl: 'https://today.example.test', nodeId: 'node-1', cardAssignments: {
    'https://today.example.test': { folderId: 'folder-1', nodeId: 'node-1', agentId: 'agent-q', modelPreset: 'preset-a' },
  } });
  useSessionStore.getState().setCatalog({ folders: [{ id: 'folder-1', name: '폴더', sortOrder: 0 }], sessions: {} });
  useSessionStore.setState({ sessions: {} });
  let fail!: (error: unknown) => void;
  const api = {
    listNodes: jest.fn().mockResolvedValue({ nodes: [{ nodeId: 'node-1', status: 'connected' }] }),
    listNodeAgents: jest.fn().mockResolvedValue({ agents: [{ id: 'agent-q', name: '가상 에이전트', default_preset: 'preset-a' }] }),
    listModelPresets: jest.fn().mockResolvedValue({ model_presets: [{ id: 'preset-a', label: '가상 모델', available: true }] }),
    createSession: jest.fn(() => new Promise((_resolve, reject) => { fail = reject; })),
  };
  const screen = render(createElement(TodayCardComposer, { api: api as any }));
  fireEvent.changeText(screen.getByLabelText('세션 첫 메시지'), '오늘 할 일');
  await waitFor(() => expect(screen.getByLabelText('세션 시작')).toBeEnabled());
  await act(async () => { fireEvent.press(screen.getByLabelText('세션 시작')); });
  expect(Object.keys(useSessionStore.getState().sessions)).toEqual([expect.stringMatching(/^pending-session-/)]);
  await act(async () => { fail(new Error('rejected')); });
  expect(useSessionStore.getState().sessions).toEqual({});
  expect(screen.getByLabelText('세션 첫 메시지').props.value).toBe('오늘 할 일');
});
