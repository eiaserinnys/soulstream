import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import { usePersistentReportSend } from '../usePersistentReportSend';
import { reportReviewEntries } from '../../../component-review/persistent-report-fixtures';
import { useChatStore, createOptimisticUserEvent } from '../../../store/chatStore';
import type { PersistentReportEntry } from '../../../../../packages/wire-schema/src/persistent_report';
import type { ApiClient } from '../../../api/client';
import { useChatSendFlow } from '../../chat/useChatSendFlow';
import { PersistentReportPager } from '../PersistentReportPager';
import { measurePersistentReports } from '../../../test-utils/persistent-report-layout';
import { ChatUiControllerProvider } from '../../chat-ui/ChatUiControllerProvider';

jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');

const entry = reportReviewEntries[1];
const base = [entry];
function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; }
beforeEach(() => useChatStore.setState({ pendingOptimisticBySession: {}, eventsBySession: {} }));
function setup(intervene = jest.fn().mockResolvedValue({ delivered: true })) {
  const notice = jest.fn();
  const api = { intervene } as unknown as ApiClient;
  const hook = renderHook(({ entries, server }: { entries: PersistentReportEntry[]; server: PersistentReportEntry[] }) => usePersistentReportSend('pas', api, entries, server, 'completed', notice), { initialProps: { entries: base, server: base } });
  return { ...hook, intervene, notice };
}
test('direct reply uses the existing pending slot, reply context and no composer mutations', async () => {
  const response = deferred<{ delivered: boolean }>();
  const h = setup(jest.fn(() => response.promise));
  let send!: Promise<void>;
  act(() => { send = h.result.current.sendOption(entry, '응'); });
  expect(h.result.current.entries[0].state).toBe('answered');
  expect(h.result.current.canCancel(entry)).toBe(false);
  expect(h.result.current.busy).toBe(true);
  expect(h.intervene).toHaveBeenCalledWith('pas', `${entry.title}: 응`, undefined,
    [{ key: 'persistent_report_reply', content: { key: entry.key, option: '응' } }]);
  expect(useChatStore.getState().pendingOptimisticBySession.pas.attachmentItems).toEqual([]);
  await act(async () => { response.resolve({ delivered: true }); await send; });
  expect(h.result.current.canCancel(entry)).toBe(false);
  expect(h.result.current.busy).toBe(false);
  const answered = { ...entry, state: 'answered' as const, answer: '응', updated_at: 'server-answered' };
  h.rerender({ entries: [answered], server: [answered] });
  expect(h.result.current.canCancel(answered)).toBe(true);
});
test('failure reopens options; the same failed reply retries in the same pending slot', async () => {
  const intervene = jest.fn().mockRejectedValueOnce(Error('fail')).mockResolvedValueOnce({ delivered: true });
  const h = setup(intervene);
  await act(async () => h.result.current.sendOption(entry, '응'));
  const first = useChatStore.getState().pendingOptimisticBySession.pas;
  expect(first.pendingStatus).toBe('failed'); expect(h.result.current.entries[0].state).toBe('open');
  await act(async () => h.result.current.sendOption(entry, '응'));
  expect(useChatStore.getState().pendingOptimisticBySession.pas.id).toBe(first.id);
  expect(h.result.current.entries[0].state).toBe('answered'); expect(h.notice).not.toHaveBeenCalled();
});
test('close acknowledgement uses the pending slot with only closed context and retries its own failed send', async () => {
  const intervene = jest.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce({ delivered: true });
  const h = setup(intervene);
  let started = false;
  await act(async () => { started = h.result.current.close(entry); });
  expect(started).toBe(true);
  expect(intervene).toHaveBeenCalledWith('pas', `${entry.title}: 확인했어`, undefined,
    [{ key: 'persistent_report_closed', content: { key: entry.key, title: entry.title } }]);
  expect(useChatStore.getState().pendingOptimisticBySession.pas).toMatchObject({ pendingStatus: 'failed', originalText: `${entry.title}: 확인했어`,
    contextItems: [{ key: 'persistent_report_closed', content: { key: entry.key, title: entry.title } }] });
  await act(async () => { started = h.result.current.close(entry); });
  expect(started).toBe(true);
  expect(intervene).toHaveBeenCalledTimes(2);
});
test.each(['card_531', 'cq_question-1'])('%s acknowledgement only dismisses the server card entry', async key => {
  const cardEntry = { ...entry, key, kind: 'see' as const, options: [], card_id: 'card-531', card_status: 'review' };
  const h = setup(jest.fn().mockResolvedValue({ delivered: true }));
  h.rerender({ entries: [cardEntry], server: [cardEntry] });
  let started = false;
  await act(async () => { started = h.result.current.close(cardEntry); await Promise.resolve(); });
  expect(started).toBe(true);
  expect(h.intervene).not.toHaveBeenCalled();
  expect(useChatStore.getState().pendingOptimisticBySession.pas).toBeUndefined();
});
test('close acknowledgement is rejected when another message is sending or an unrelated failure remains', async () => {
  const h = setup();
  const other = { ...createOptimisticUserEvent('다른 글', 'user_message'), pendingStatus: 'sending' as const };
  act(() => useChatStore.getState().setPendingOptimistic('pas', other));
  let started = true;
  act(() => { started = h.result.current.close(entry); });
  expect(started).toBe(false);
  expect(h.intervene).not.toHaveBeenCalled();
  act(() => useChatStore.getState().updatePendingOptimisticStatus('pas', other.id, 'failed', 'failure'));
  act(() => { started = h.result.current.close(entry); });
  expect(started).toBe(false);
  expect(h.intervene).not.toHaveBeenCalled();
  expect(h.notice).toHaveBeenCalledWith('보내지 못한 글이 대화에 남아 있어. 다시 보내거나 입력창으로 옮겨 줘.');
});
test('another sending message disables controls without notice; unrelated failure shows the existing notice', async () => {
  const h = setup();
  const other = { ...createOptimisticUserEvent('쓰던 글', 'user_message'), pendingStatus: 'sending' as const };
  act(() => useChatStore.getState().setPendingOptimistic('pas', other));
  await act(async () => h.result.current.sendOption(entry, '응'));
  expect(h.result.current.busy).toBe(true); expect(h.intervene).not.toHaveBeenCalled(); expect(h.notice).not.toHaveBeenCalled();
  act(() => useChatStore.getState().updatePendingOptimisticStatus('pas', other.id, 'failed', 'failure'));
  await act(async () => h.result.current.sendOption(entry, '응'));
  expect(h.intervene).not.toHaveBeenCalled(); expect(h.notice).toHaveBeenCalledWith('보내지 못한 글이 대화에 남아 있어. 다시 보내거나 입력창으로 옮겨 줘.');
});
test('cancel belongs to the server answered edition and failure returns to cancel', async () => {
  const h = setup(jest.fn().mockResolvedValueOnce({ delivered: true }).mockRejectedValueOnce(Error('fail')).mockResolvedValueOnce({ delivered: true }));
  await act(async () => h.result.current.sendOption(entry, '응'));
  expect(h.result.current.canCancel(entry)).toBe(false);
  const answered = { ...entry, state: 'answered' as const, answer: '응', updated_at: 'server-answer' };
  h.rerender({ entries: [answered], server: [answered] });
  act(() => useChatStore.getState().clearPendingOptimistic('pas'));
  await act(async () => h.result.current.cancel(answered));
  expect(h.result.current.cancelSent(answered)).toBe(false);
  expect(h.result.current.canCancel(answered)).toBe(true);
  act(() => useChatStore.getState().clearPendingOptimistic('pas'));
  await act(async () => h.result.current.cancel(answered));
  expect(h.intervene.mock.calls.at(-1)).toEqual(['pas', `${entry.title}: 답을 취소합니다`, undefined,
    [{ key: 'persistent_report_visible', content: { key: entry.key, title: entry.title } }]]);
  expect(h.result.current.cancelSent(answered)).toBe(true);
  const revised = { ...answered, updated_at: 'new' };
  h.rerender({ entries: [revised], server: [revised] });
  expect(h.result.current.cancelSent(revised)).toBe(false);
});

test('conversation retry preserves cancellation identity through sending, failure, arrival and republication', async () => {
  const answered = { ...entry, state: 'answered' as const, answer: '응' };
  const server = [answered];
  const retryFailure = deferred<{ delivered: boolean }>();
  const retrySuccess = deferred<{ delivered: boolean }>();
  const intervene = jest.fn().mockRejectedValueOnce(Error('cancel failed'))
    .mockImplementationOnce(() => retryFailure.promise).mockImplementationOnce(() => retrySuccess.promise);
  const api = { intervene } as unknown as ApiClient;
  const h = renderHook(({ entries }: { entries: PersistentReportEntry[] }) => ({
    report: usePersistentReportSend('pas', api, entries, server, 'completed', jest.fn()),
    conversation: useChatSendFlow({ api, sessionId: 'pas', session: { status: 'completed' },
      attachments: [], attachmentsReady: true, clearAttachments: jest.fn(), scrollToBottom: jest.fn() }),
  }), { initialProps: { entries: server } });
  await act(async () => h.result.current.report.cancel(answered));
  const failed = useChatStore.getState().pendingOptimisticBySession.pas;
  expect(failed.reportCancellation).toEqual({ key: answered.key, updated_at: answered.updated_at });
  expect(h.result.current.report.cancelSent(answered)).toBe(false);
  let retry!: Promise<void>;
  act(() => { retry = h.result.current.conversation.retryPendingOptimistic(failed.id); });
  expect(h.result.current.report.cancelSent(answered)).toBe(true);
  await act(async () => { retryFailure.reject(Error('retry failed')); await retry; });
  expect(h.result.current.report.cancelSent(answered)).toBe(false);
  act(() => { retry = h.result.current.conversation.retryPendingOptimistic(failed.id); });
  expect(h.result.current.report.cancelSent(answered)).toBe(true);
  await act(async () => { retrySuccess.resolve({ delivered: true }); await retry; });
  expect(h.result.current.report.cancelSent(answered)).toBe(true);
  const delivered = useChatStore.getState().pendingOptimisticBySession.pas;
  act(() => useChatStore.getState().mergeEvents('pas', [{ ...delivered, id: '42' }]));
  expect(useChatStore.getState().pendingOptimisticBySession.pas).toBeUndefined();
  expect(h.result.current.report.cancelSent(answered)).toBe(true);
  const revised = { ...answered, updated_at: '2026-10-14T00:00:00Z' };
  h.rerender({ entries: [revised] });
  expect(h.result.current.report.cancelSent(revised)).toBe(false);
  h.rerender({ entries: server });
  expect(h.result.current.report.cancelSent(answered)).toBe(false);
});

test('actual report controls hide cancellation until server answer, disable during other sends, and show the failed-slot notice', async () => {
  const response = deferred<{ delivered: boolean }>();
  const notice = jest.fn();
  const api = { intervene: jest.fn(() => response.promise) } as unknown as ApiClient;
  function Harness({ entries = base }: { entries?: PersistentReportEntry[] }) {
    const send = usePersistentReportSend('pas', api, entries, entries, 'completed', notice);
    return <ChatUiControllerProvider sessionId="pas" appendGeneratedText={() => ({ ok: true })}>
      <PersistentReportPager entries={send.entries} index={0} api={api} send={send}
        onSelect={jest.fn()} onDismiss={jest.fn()} onFocusComposer={jest.fn()} />
    </ChatUiControllerProvider>;
  }
  const screen = render(<Harness />);
  measurePersistentReports(screen);
  fireEvent.press(screen.getByLabelText('응'));
  expect(screen.queryByTestId('report-cancel')).toBeNull();
  await act(async () => { response.resolve({ delivered: true }); });
  expect(screen.queryByTestId('report-cancel')).toBeNull();
  const answered = [{ ...entry, state: 'answered' as const, answer: '응', updated_at: 'server-answer' }];
  screen.rerender(<Harness entries={answered} />);
  measurePersistentReports(screen);
  expect(screen.getByTestId('report-cancel').props.accessibilityState.disabled).toBe(false);
  const other = { ...createOptimisticUserEvent('다른 글', 'user_message'), pendingStatus: 'sending' as const };
  act(() => useChatStore.getState().setPendingOptimistic('pas', other));
  expect(screen.getByTestId('report-cancel').props.accessibilityState.busy).toBe(true);
  expect(screen.getByTestId('report-cancel').props.disabled).toBeFalsy();
  const sent = jest.mocked(api.intervene).mock.calls.length;
  fireEvent.press(screen.getByTestId('report-cancel'));
  expect(api.intervene).toHaveBeenCalledTimes(sent);
  act(() => useChatStore.getState().updatePendingOptimisticStatus('pas', other.id, 'failed', 'failure'));
  fireEvent.press(screen.getByTestId('report-cancel'));
  expect(notice).toHaveBeenCalledWith('보내지 못한 글이 대화에 남아 있어. 다시 보내거나 입력창으로 옮겨 줘.');
  act(() => useChatStore.getState().updatePendingOptimisticStatus('pas', other.id, 'sending'));
  const revised = [{ ...entry, updated_at: '2026-10-14T00:00:00Z' }];
  screen.rerender(<Harness entries={revised} />);
  measurePersistentReports(screen);
  expect(screen.getByLabelText('응').props.accessibilityState.busy).toBe(true);
  act(() => useChatStore.getState().updatePendingOptimisticStatus('pas', other.id, 'failed', 'failure'));
  fireEvent.press(screen.getByLabelText('응'));
  expect(notice).toHaveBeenCalledWith('보내지 못한 글이 대화에 남아 있어. 다시 보내거나 입력창으로 옮겨 줘.');
});

test.each(['blocked', 'review'] as const)('server %s card action works without sending PAS while an unrelated message is sending', async status => {
  const cardEntry = { ...entry, key: 'card_531', kind: 'see' as const, options: [], card_id: 'card-531', card_status: status, card_numbers: [531] };
  const api = { intervene: jest.fn() } as unknown as ApiClient;
  const onDismiss = jest.fn().mockResolvedValue(true);
  const completion = { recent: null, busy: false, complete: jest.fn().mockResolvedValue(true), undo: jest.fn() };
  const notice = jest.fn();
  const other = { ...createOptimisticUserEvent('다른 글', 'user_message'), pendingStatus: 'sending' as const };
  act(() => useChatStore.getState().setPendingOptimistic('pas', other));
  function Harness() {
    const send = usePersistentReportSend('pas', api, [cardEntry], [cardEntry], 'completed', notice);
    return <ChatUiControllerProvider sessionId="pas" appendGeneratedText={() => ({ ok: true })}>
      <PersistentReportPager entries={send.entries} index={0} api={api} send={send}
        completion={completion} onSelect={jest.fn()} onDismiss={onDismiss} onFocusComposer={jest.fn()} />
    </ChatUiControllerProvider>;
  }
  const screen = render(<Harness />);
  measurePersistentReports(screen);
  const label = status === 'review' ? '완료' : '확인했어';
  expect(screen.getByLabelText(label).props.accessibilityState?.disabled).not.toBe(true);
  await act(async () => { fireEvent.press(screen.getByLabelText(label)); });
  if (status === 'review') {
    expect(completion.complete).toHaveBeenCalledTimes(1);
    expect(completion.complete).toHaveBeenCalledWith(cardEntry);
    expect(onDismiss).not.toHaveBeenCalled();
  } else {
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledWith('card_531');
    expect(completion.complete).not.toHaveBeenCalled();
  }
  expect(api.intervene).not.toHaveBeenCalled();
});


test.each(['restore', 'delete'] as const)('an old matching cancel in history cannot accept the new failed slot on %s', async operation => {
  const answered = { ...entry, state: 'answered' as const, answer: '응', updated_at: 'server-answer' };
  const server = [answered];
  const api = { intervene: jest.fn().mockRejectedValue(Error('new cancel failed')) } as unknown as ApiClient;
  useChatStore.getState().mergeEvents('pas', [{ id: 'old-cancel', type: 'user_message', data: { text: `${entry.title}: 답을 취소합니다` } }]);
  const h = renderHook(() => ({
    report: usePersistentReportSend('pas', api, server, server, 'completed', jest.fn()),
    conversation: useChatSendFlow({ api, sessionId: 'pas', session: { status: 'completed' },
      attachments: [], attachmentsReady: true, clearAttachments: jest.fn(), scrollToBottom: jest.fn() }),
  }));
  await act(async () => h.result.current.report.cancel(answered));
  expect(h.result.current.report.cancelSent(answered)).toBe(false);
  const failed = useChatStore.getState().pendingOptimisticBySession.pas;
  expect(failed.pendingStatus).toBe('failed');
  act(() => {
    if (operation === 'restore') expect(h.result.current.conversation.restorePendingOptimistic(failed.id, '쓰던 글')?.inputText)
      .toBe(`${entry.title}: 답을 취소합니다\n\n쓰던 글`);
    else useChatStore.getState().clearPendingOptimistic('pas', failed.id);
  });
  expect(useChatStore.getState().pendingOptimisticBySession.pas).toBeUndefined();
  expect(h.result.current.report.cancelSent(answered)).toBe(false);
  expect(h.result.current.report.canCancel(answered)).toBe(true);
});

test('card question answer ACK clears the same pending slot without a chat echo', async () => {
  const response = deferred<{ delivered: boolean; reason: string }>();
  const h = setup(jest.fn(() => response.promise));
  let send!: Promise<void>;
  act(() => { send = h.result.current.sendOption(entry, '응'); });
  expect(useChatStore.getState().pendingOptimisticBySession.pas?.id).toBeDefined();
  await act(async () => { response.resolve({ delivered: true, reason: 'card_question_answered' }); await send; });
  expect(useChatStore.getState().pendingOptimisticBySession.pas).toBeUndefined();
  expect(h.result.current.entries[0].state).toBe('answered');
  expect(h.result.current.busy).toBe(false);
});

test('conversation retry clears the same report reply slot when the card answer ACK arrives', async () => {
  const retrySuccess = deferred<{ delivered: boolean; reason: string }>();
  const intervene = jest.fn().mockRejectedValueOnce(Error('reply failed'))
    .mockImplementationOnce(() => retrySuccess.promise);
  const api = { intervene } as unknown as ApiClient;
  const h = renderHook(({ entries }: { entries: PersistentReportEntry[] }) => ({
    report: usePersistentReportSend('pas', api, entries, base, 'completed', jest.fn()),
    conversation: useChatSendFlow({ api, sessionId: 'pas', session: { status: 'completed' },
      attachments: [], attachmentsReady: true, clearAttachments: jest.fn(), scrollToBottom: jest.fn() }),
  }), { initialProps: { entries: base } });
  await act(async () => h.result.current.report.sendOption(entry, '응'));
  const failed = useChatStore.getState().pendingOptimisticBySession.pas;
  expect(failed.pendingStatus).toBe('failed');
  let retry!: Promise<void>;
  act(() => { retry = h.result.current.conversation.retryPendingOptimistic(failed.id); });
  expect(useChatStore.getState().pendingOptimisticBySession.pas.pendingStatus).toBe('sending');
  await act(async () => { retrySuccess.resolve({ delivered: true, reason: 'card_question_answered' }); await retry; });
  expect(useChatStore.getState().pendingOptimisticBySession.pas).toBeUndefined();
});
