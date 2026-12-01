import { useEffect, useState } from 'react';
import type { ApiClient } from '../../api/client';
import { translate } from '../../i18n/appI18n';
import type { Session } from '../../api/types';
import { CARD_ENTRY_KEY_PREFIX, CARD_QUESTION_KEY_PREFIX, type PersistentReportEntry } from '../../../../packages/wire-schema/src/persistent_report';
import { pendingReportClosed, pendingReportReply, reportSendContext } from '../../lib/persistent-report';
import { createOptimisticUserEvent, pickOptimisticVariant, useChatStore, type PendingOptimisticEvent } from '../../store/chatStore';
import { getSendFailureReason, CARD_QUESTION_ANSWERED_REASON } from '../chat/useChatSendFlow';
import type { CardQuestionAnswerHold } from './usePersistentReport';

const edition = (entry: Pick<PersistentReportEntry, 'key' | 'updated_at'>) => JSON.stringify([entry.key, entry.updated_at]);
/** Report sends own no draft or attachment state. They share the ordinary per-session pending slot. */
export function usePersistentReportSend(sessionId: string, api: ApiClient | null, entries: PersistentReportEntry[],
  base: PersistentReportEntry[], status: Session['status'] | undefined, setNotice: (text: string) => void,
  /** 판 답은 보내기 시작과 함께 잠정으로 붙들고, 성공하면 확정하고, 실패하면 놓는다. */
  hold?: CardQuestionAnswerHold) {
  const pending = useChatStore(state => state.pendingOptimisticBySession[sessionId]);
  const [state, setState] = useState(() => ({ sessionId, acceptedId: '',
    replies: new Map<string, { base: PersistentReportEntry[]; option: string }>(), cancelled: new Set<string>() }));
  if (state.sessionId !== sessionId) setState({ sessionId, acceptedId: '', replies: new Map(), cancelled: new Set() });
  else if ([...state.cancelled].some(id => !entries.some(entry => edition(entry) === id))) {
    setState({ ...state, cancelled: new Set([...state.cancelled].filter(id => entries.some(entry => edition(entry) === id))) });
  }
  // The pending slot is the owner. Observe its retirement once; both direct
  // sends and the conversation's retry retain the same publication marker.
  useEffect(() => useChatStore.subscribe((next, previous) => {
    const sent = previous.pendingOptimisticBySession[sessionId];
    if (!sent?.reportCancellation || next.pendingOptimisticBySession[sessionId]?.id === sent.id) return;
    // mergeEvents retires this exact slot together with its accepted server
    // event. Restore/delete only clears the slot; old history is never scanned.
    if (!next.eventsBySession[sessionId]
      || next.eventsBySession[sessionId] === previous.eventsBySession[sessionId]) return;
    const id = edition(sent.reportCancellation);
    setState(saved => saved.sessionId !== sessionId || saved.cancelled.has(id) ? saved
      : { ...saved, cancelled: new Set([...saved.cancelled, id]) });
  }), [sessionId]);
  const current = state.sessionId === sessionId;
  const busy = pending?.pendingStatus === 'sending' && (!current || pending.id !== state.acceptedId);
  const sendingReply = pending?.pendingStatus === 'sending' && pending.reportBase === base ? pendingReportReply(pending.contextItems) : undefined;
  const shown = entries.map(entry => {
    const receipt = current ? state.replies.get(edition(entry)) : undefined;
    const option = sendingReply?.key === entry.key ? sendingReply.option : receipt?.base === base ? receipt.option : undefined;
    return option !== undefined && entry.kind === 'ask' && entry.state === 'open' ? { ...entry, state: 'answered' as const, answer: option } : entry;
  });
  function start(entry: PersistentReportEntry, kind: 'reply' | 'cancel' | 'close', option?: string) {
    if (!api || !sessionId) return null;
    const store = useChatStore.getState();
    const slot = store.pendingOptimisticBySession[sessionId];
    if (slot?.pendingStatus === 'sending' && slot.id !== state.acceptedId) return null;
    const text = `${entry.title}: ${kind === 'reply' ? option! : kind === 'close' ? '확인했어' : '답을 취소합니다'}`; // i18n-ignore: 담당 세션으로 보내는 확인 및 취소 메시지 본문이다.
    const closed = pendingReportClosed(slot?.contextItems);
    const ownFailed = slot?.pendingStatus === 'failed' && slot.originalText === text && (kind === 'reply'
      ? slot.reportReply?.key === entry.key && slot.reportReply.option === option
      : kind === 'close' && slot.contextItems?.length === 1
        && closed?.key === entry.key && closed?.title === entry.title);
    if (slot?.pendingStatus === 'failed' && !ownFailed) { setNotice(translate('persistent:report.retainedFailure')); return null; }
    const context = kind === 'close' ? { contextItems: [{ key: 'persistent_report_closed', content: { key: entry.key, title: entry.title } }] }
      : reportSendContext(base, entry.key, text, kind === 'reply' ? { key: entry.key, option: option!, text } : null);
    const message: PendingOptimisticEvent = ownFailed ? { ...slot, pendingStatus: 'sending' }
      : { ...createOptimisticUserEvent(text, pickOptimisticVariant(status)), pendingStatus: 'sending',
        originalText: text, attachmentItems: [], ...context,
        ...(kind === 'cancel' ? { reportCancellation: { key: entry.key, updated_at: entry.updated_at } } : {}) };
    if (ownFailed) store.updatePendingOptimisticStatus(sessionId, message.id, 'sending');
    else store.setPendingOptimistic(sessionId, message, true);
    // 보내기 시작과 동시에 장을 잠정으로 붙든다. 판 갱신이 응답보다 먼저 와도 자리를 지킨다.
    if (kind === 'reply' && option !== undefined) hold?.begin(entry, option);
    return message;
  }
  async function deliver(entry: PersistentReportEntry, message: PendingOptimisticEvent, kind: 'reply' | 'cancel' | 'close', text: string, option?: string) {
    if (!api || !sessionId) return;
    const id = edition(entry);
    try {
      const verdict = await api.intervene(sessionId, text, undefined, message.contextItems);
      if (verdict.delivered === null || verdict.outcome === 'unknown') {
        if (kind === 'reply' && option !== undefined) hold?.release(entry);
        useChatStore.getState().updatePendingOptimisticStatus(sessionId, message.id, 'failed', translate('persistent:report.unknownDelivery'));
        return;
      }
      // 판의 카드 질문 답은 PAS 채팅 echo가 없으므로 접수 reason으로 같은 요청 ID의 슬롯을 직접 정리한다.
      // 합성 user 이벤트를 만들지 않는다.
      if (verdict.reason === CARD_QUESTION_ANSWERED_REASON) {
        useChatStore.getState().clearPendingOptimistic(sessionId, message.id);
        // 판 답 ACK를 받은 카드 질문 장은 잠정 붙들기를 답 받음으로 확정한다(계약 3절 2번).
        if (kind === 'reply' && option !== undefined) hold?.confirm(entry, option);
      } else if (kind === 'reply' && option !== undefined) hold?.release(entry);
      setState(saved => {
        if (saved.sessionId !== sessionId) return saved;
        const replies = new Map(saved.replies);
        if (kind === 'reply') replies.set(id, { base, option: option! });
        return { ...saved, acceptedId: message.id, replies };
      });
    } catch (error) {
      if (kind === 'reply' && option !== undefined) hold?.release(entry);
      useChatStore.getState().updatePendingOptimisticStatus(sessionId, message.id, 'failed', getSendFailureReason(error));
    }
  }
  async function send(entry: PersistentReportEntry, kind: 'reply' | 'cancel', option?: string) {
    const message = start(entry, kind, option);
    if (message) await deliver(entry, message, kind, `${entry.title}: ${kind === 'reply' ? option! : '답을 취소합니다'}`, option); // i18n-ignore: 담당 세션으로 보내는 확인 및 취소 메시지 본문이다.
  }
  return { entries: shown, busy,
    canCancel: (entry: PersistentReportEntry) => base.some(saved => edition(saved) === edition(entry) && saved.state === 'answered'),
    cancelSent: (entry: PersistentReportEntry) => pending?.reportCancellation && edition(pending.reportCancellation) === edition(entry)
      ? pending.pendingStatus === 'sending' : current && state.cancelled.has(edition(entry)),
    sendOption: (entry: PersistentReportEntry, option: string) => send(entry, 'reply', option),
    cancel: (entry: PersistentReportEntry) => send(entry, 'cancel'),
    close: (entry: PersistentReportEntry) => {
      if (entry.key.startsWith(CARD_ENTRY_KEY_PREFIX) || entry.key.startsWith(CARD_QUESTION_KEY_PREFIX)) return true;
      const message = start(entry, 'close');
      if (!message) return false;
      void deliver(entry, message, 'close', `${entry.title}: 확인했어`); // i18n-ignore: 담당 세션으로 보내는 확인 및 취소 메시지 본문이다.
      return true;
    },
  };
}
