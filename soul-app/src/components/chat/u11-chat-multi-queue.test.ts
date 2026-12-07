import { act, renderHook } from '@testing-library/react-native';
import { createApiClient } from '../../api/client';
import { chatOutbox, resetChatOutboxForTest } from '../../lib/optimistic/chat-outbox';
import { useChatStore } from '../../store/chatStore';
import { jsonResponse } from '../../test-support/sessions-stream';
import { useChatSendFlow } from './useChatSendFlow';

jest.mock('expo-crypto', () => {
  let serial = 0;
  return { randomUUID: jest.fn(() => `delivery-${++serial}`) };
});

const SID = 'session-multi';
const originalFetch = global.fetch;

beforeEach(() => {
  resetChatOutboxForTest();
  useChatStore.getState().clearSession(SID);
});

afterEach(() => { global.fetch = originalFetch; });

function render(intervene: jest.Mock) {
  return renderHook(() => useChatSendFlow({
    api: { intervene } as any,
    sessionId: SID,
    session: { status: 'running', nodeId: 'node-1' },
    attachments: [],
    attachmentsReady: true,
    clearAttachments: jest.fn(),
    scrollToBottom: jest.fn(),
  }));
}

const pendingTexts = () => (useChatStore.getState().outboxBySession[SID] ?? []).map(item => [item.id, item.pendingStatus]);

test('intervene은 delivery_id와 durable 확인을 싣는다', async () => {
  const bodies: unknown[] = [];
  global.fetch = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return jsonResponse({ delivered: false, outcome: 'queued', consumeWhen: 'next_turn' });
  }) as typeof fetch;
  await createApiClient('https://chat.example.test').intervene(SID, '안녕', undefined, undefined, 'delivery-x');
  expect(bodies).toEqual([expect.objectContaining({ text: '안녕', delivery_id: 'delivery-x', ack_mode: 'durable' })]);
});

test('앞 글이 전송 중이어도 이어서 보내고 하나씩 차례로 나간다', async () => {
  const finishes: Array<(value: unknown) => void> = [];
  const intervene = jest.fn(() => new Promise(resolve => { finishes.push(resolve); }));
  const hook = render(intervene);
  await act(async () => { void hook.result.current.handleSend('같은 글', jest.fn()); });
  await act(async () => { void hook.result.current.handleSend('같은 글', jest.fn()); });
  expect(hook.result.current.hasPendingOptimistic).toBe(false);
  expect(pendingTexts()).toHaveLength(2);
  expect(intervene).toHaveBeenCalledTimes(1);
  await act(async () => { finishes[0]({ delivered: false, outcome: 'queued', consumeWhen: 'next_turn' }); });
  expect(intervene).toHaveBeenCalledTimes(2);
  const deliveryIds = intervene.mock.calls.map(call => (call as unknown[])[4]);
  expect(new Set(deliveryIds).size).toBe(2);

  act(() => useChatStore.getState().mergeEvents(SID, [
    { id: '11', type: 'intervention_sent', data: { text: '같은 글', delivery_id: deliveryIds[1] } },
  ]));
  expect(chatOutbox.getItems(SID).map(item => item.deliveryId)).toEqual([deliveryIds[0]]);
  expect(pendingTexts()).toEqual([[`optimistic-user-${deliveryIds[0]}`, 'sending']]);
});

test('전달 실패 알림은 그 말풍선만 실패로 바꾸고 재시도, 입력 복원, 삭제할 수 있다', async () => {
  const intervene = jest.fn().mockResolvedValue({ delivered: false, outcome: 'queued', consumeWhen: 'next_turn' });
  const hook = render(intervene);
  await act(async () => { await hook.result.current.handleSend('첫째', jest.fn()); });
  await act(async () => { await hook.result.current.handleSend('둘째', jest.fn()); });
  const [first, second] = chatOutbox.getItems(SID).map(item => item.deliveryId);

  act(() => chatOutbox.handleDeliveryFailed(SID, second, 'node_unavailable'));
  expect(pendingTexts()).toEqual([[`optimistic-user-${first}`, 'sending'], [`optimistic-user-${second}`, 'failed']]);

  await act(async () => { await hook.result.current.retryPendingOptimistic(`optimistic-user-${second}`); });
  expect(intervene).toHaveBeenCalledTimes(3);
  expect((intervene.mock.calls[2] as unknown[])[4]).toBe(second);

  act(() => chatOutbox.handleDeliveryFailed(SID, second, 'node_unavailable'));
  let restored: unknown;
  act(() => { restored = hook.result.current.restorePendingOptimistic(`optimistic-user-${second}`, ''); });
  expect(restored).toEqual({ inputText: '둘째', attachments: [] });

  act(() => chatOutbox.handleDeliveryFailed(SID, first, 'node_unavailable'));
  act(() => useChatStore.getState().removeOutboxMessage(SID, `optimistic-user-${first}`));
  expect(chatOutbox.getItems(SID)).toEqual([]);
  expect(pendingTexts()).toEqual([]);
});
