import { cardFixture } from '../../test-support/cards';
import type { CardDetail } from '../../api/cardTypes';
import {useAuthStore} from '../../store/authStore';
import {ApiHttpError} from '../../api/clientCore';
import { useCardStore } from '../../store/cardStore';
import { applyLanguage } from '../../i18n/appI18n';
import { cardExecutionProblem, cardExecutionState, cardTransitionProblem, performCardTransition } from '../card-transition';

beforeEach(() => { useCardStore.setState({ rows: {}, seq: 0, rowSeq: {}, listTicket: {}, details: {}, pendingItemConfirmations: {} }); });
const detail = (overrides: Partial<CardDetail> = {}): CardDetail => ({ card: cardFixture(), reports: [], questions: [], sessions: [], ...overrides });

test('보고 없이 보관·완료 카드도 사유 없이 이동한다', () => {
  const archived = detail({ card: cardFixture({ status: 'done', archived: true }) });
  for (const next of ['todo', 'queued', 'running', 'blocked', 'review', 'on_hold', 'cancelled'] as const)
    expect(cardTransitionProblem(archived, next)).toBeNull();
  expect(cardTransitionProblem(detail({card:cardFixture({status:'review'})}), 'running')).toBeNull();
});

test.each(['todo', 'queued', 'running', 'review', 'on_hold', 'done', 'cancelled'] as const)('미답 질문이 있어도 %s 상태를 저장한다', async (next) => {
  const source = cardFixture({ status: 'blocked', blockedKind: 'question' });
  const latest = detail({ card: source, reports: [], questions: [{ answer: null } as any] });
  const api = { getCard: jest.fn().mockResolvedValue(latest), setCardStatus: jest.fn().mockResolvedValue({ card: { ...source, status: next } }),executeCard:jest.fn().mockResolvedValue({card:{...source,status:next},execution:{requestId:'req',state:'started'}}) };
  expect(cardTransitionProblem(latest, next)).toBeNull();
  await performCardTransition(api as any, source, next, `question-${next}`);
  if(next==='running')expect(api.executeCard).toHaveBeenCalledWith(source.id,source.version,`question-${next}`);
  else expect(api.setCardStatus).toHaveBeenCalledWith(source.id, next, source.version, `question-${next}`, undefined);
});

test('명시 조작 때 최신 버전으로 저장하고 중복 호출은 쓰지 않는다', async () => {
  let finish!: (value: any) => void;
  useCardStore.getState().putCard(cardFixture({ version: 7 }));
  const api = { setCardStatus: jest.fn(() => new Promise((resolve) => { finish = resolve; })) };
  const first = performCardTransition(api as any, cardFixture(), 'queued', 'operation');
  await Promise.resolve();
  await expect(performCardTransition({ ...api } as any, cardFixture(), 'queued', 'duplicate')).rejects.toThrow('저장 중');
  await expect(performCardTransition(api as any, cardFixture(), 'running', 'different-intent')).rejects.toThrow('저장 중');
  expect(api.setCardStatus).toHaveBeenCalledWith('card-1', 'queued', 7, 'operation', undefined);
  finish({ card: cardFixture({ version: 8, status: 'queued' }), folderId: 'folder-1' });
  await first;
});

test('시작 확인을 기다리는 동안 취소·unmount되면 쓰지 않는다', async () => {
  let accept!: (value: boolean) => void;
  const source = cardFixture({ id: 'late-start', assigneeSessionId: 'owner',
    dependsOn: [{ id: 'dep', number: 1, title: '선행', status: 'running', archived: false, met: false }] });
  const api = { executeCard: jest.fn() };
  let active = true;
  const pending = performCardTransition(api as any, source, 'running', 'late', undefined, () => active,
    () => new Promise<boolean>((resolve) => { accept = resolve; }));
  await Promise.resolve();
  active = false; accept(true);
  await expect(pending).rejects.toThrow('취소');
  expect(api.executeCard).not.toHaveBeenCalled();
});

test('변경된 출발 상태는 write를 막고 실패 뒤 다시 시도할 수 있다', async () => {
  useCardStore.getState().putCard(cardFixture({ status: 'running', version: 2 }));
  const api = { setCardStatus: jest.fn() };
  await expect(performCardTransition(api as any, cardFixture(), 'queued', 'a')).rejects.toThrow('상태가 바뀌');
  expect(api.setCardStatus).not.toHaveBeenCalled();
  const source = cardFixture({ version: 2 });
  useCardStore.setState({ rows: {}, details: {} });
  api.setCardStatus.mockRejectedValueOnce(new Error('저장 실패')).mockResolvedValue({ card: cardFixture({ status: 'queued', version: 3 }) });
  await expect(performCardTransition(api as any, source, 'queued', 'b')).rejects.toThrow('저장 실패');
  await expect(performCardTransition(api as any, source, 'queued', 'c')).resolves.toHaveProperty('card.status', 'queued');
});


test('running intent is available even when status is running',()=>{
  expect(cardTransitionProblem(detail({card:cardFixture({status:'running'})}),'running')).toBeNull();
});


test('pending is accepted and later observes the same request without another POST',async()=>{
 jest.useFakeTimers();
 const source=cardFixture({id:'pending-start',status:'todo',assigneeSessionId:'owner'});
 const accepted={card:{...source,status:'running',version:2},execution:{requestId:'fixed-request',sessionId:'owner',state:'pending'}};
 const api={getCard:jest.fn().mockResolvedValue(detail({card:source})),executeCard:jest.fn().mockResolvedValue(accepted),getCardExecution:jest.fn().mockResolvedValue({...accepted,execution:{...accepted.execution,state:'started'}})};
 await expect(performCardTransition(api as any,source,'running','first')).resolves.toEqual(accepted);
 await jest.advanceTimersByTimeAsync(1000);
 expect(api.executeCard).toHaveBeenCalledTimes(1);expect(api.getCardExecution).toHaveBeenCalledWith(source.id,'fixed-request');
 jest.useRealTimers();
});

test('thirty-second delay checks the same request again, while auth changes stop observation',async()=>{
 jest.useFakeTimers();
 const source=cardFixture({id:'delayed-app',assigneeSessionId:'owner'});
 const result={card:source,execution:{requestId:'delay-request',sessionId:'owner',state:'pending'}};
 const api={getCard:jest.fn().mockResolvedValue(detail({card:source})),executeCard:jest.fn().mockResolvedValue(result),getCardExecution:jest.fn().mockResolvedValue(result)};
 await performCardTransition(api as any,source,'running','first');await jest.advanceTimersByTimeAsync(30000);
 expect(cardExecutionState(source.id)?.phase).toBe('delayed');
 await performCardTransition(api as any,source,'running','confirm');expect(api.executeCard).toHaveBeenCalledTimes(1);expect(api.getCardExecution).toHaveBeenLastCalledWith(source.id,'delay-request');
 useAuthStore.setState({jwt:'changed-auth'});const count=api.getCardExecution.mock.calls.length;
 await jest.advanceTimersByTimeAsync(30000);expect(api.getCardExecution).toHaveBeenCalledTimes(count);expect(cardExecutionState(source.id)).toBeUndefined();jest.useRealTimers();
});
test('a real execution failure stops observation with an everyday reason',async()=>{
 jest.useFakeTimers();
 const source=cardFixture({id:'failed-app',assigneeSessionId:'owner'});
 const result={card:source,execution:{requestId:'fail-request',sessionId:'owner',state:'pending'}};
 const api={getCard:jest.fn().mockResolvedValue(detail({card:source})),executeCard:jest.fn().mockResolvedValue(result),getCardExecution:jest.fn().mockRejectedValue(new ApiHttpError('internal idempotency delivery',422,''))};
 await performCardTransition(api as any,source,'running','first');await jest.advanceTimersByTimeAsync(1000);
 expect(cardExecutionState(source.id)).toMatchObject({phase:'error',message:'카드를 시작하지 못했습니다. 다시 시도해 주세요.'});
 await jest.advanceTimersByTimeAsync(30000);expect(api.getCardExecution).toHaveBeenCalledTimes(1);jest.useRealTimers();
});

test('영어 앱의 실행 거부 글은 서버 사유 코드로 만든 영어다', () => {
  applyLanguage('en');
  const refused = (error: Record<string, unknown>) => cardExecutionProblem(new ApiHttpError('x', 422, JSON.stringify({ detail: { error } })));
  const settings = refused({ code: 'CARD_EXECUTION_SETTINGS_REQUIRED', message: '폴더·노드·에이전트·모델을 선택한 뒤 실행하세요.', reason: 'settings_missing' });
  const status = refused({ code: 'CARD_EXECUTION_ERROR', message: '현재 상태: done', reason: 'status_not_runnable', params: { status: 'done' } });

  for (const message of [settings, status]) expect(message).not.toMatch(/[가-힣]/);
  expect(settings).toMatch(/folder/i);
  expect(status).toContain('Done');
  applyLanguage('ko');
});
