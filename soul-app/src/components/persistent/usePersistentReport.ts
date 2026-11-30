import { useOptionalLayoutContinuity } from '../../navigation/LayoutContinuityContext';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { ApiClient } from '../../api/client';
import { CARD_ENTRY_KEY_PREFIX, CARD_QUESTION_KEY_PREFIX, EMPTY_REPORT, type PersistentReportEntry } from '../../../../packages/wire-schema/src/persistent_report';
import { pendingReportReply, reportSendContext, type ReportReplyDraft } from '../../lib/persistent-report';
import { useSessionStore } from '../../store/sessionStore';
import type { PendingOptimisticEvent } from '../../store/chatStore';

function dismissalId(sessionId: string | undefined, entry: PersistentReportEntry): string {
  return JSON.stringify([sessionId, entry.key, entry.updated_at]);
}
const edition = (entry: Pick<PersistentReportEntry, 'key' | 'updated_at'>) => JSON.stringify([entry.key, entry.updated_at]);
type AnsweredHold = { sessionId: string | undefined; key: string; index: number; cardId: string | null;
  seen: Set<string>; entry: PersistentReportEntry; confirmed: boolean };
/** 답을 보내기 시작할 때 잠정으로 붙들고, 성공하면 확정하고, 실패하면 놓는 손잡이(화면 계약 판 5, 3절 2번). */
export type CardQuestionAnswerHold = {
  begin(entry: PersistentReportEntry, option: string): void;
  confirm(entry: PersistentReportEntry, option: string): void;
  release(entry: PersistentReportEntry): void;
};
const isCardBoardEntry = (entry: PersistentReportEntry) =>
  entry.key.startsWith(CARD_QUESTION_KEY_PREFIX) || entry.key.startsWith(CARD_ENTRY_KEY_PREFIX);

export function usePersistentReport(sessionId: string | undefined, enabled: boolean, api: ApiClient | null,
  snapshot: PersistentReportEntry[] | undefined, pending: PendingOptimisticEvent | undefined,
  projectEntries?: (entries: PersistentReportEntry[]) => PersistentReportEntry[], suppressAutoFocus = false) {
  const live = useSessionStore(state => enabled && sessionId ? state.persistentReportsBySession[sessionId]?.entries : undefined);
  const server = enabled ? live ?? snapshot ?? EMPTY_REPORT : EMPTY_REPORT;
  const continuity = useOptionalLayoutContinuity();
  const memoryKey = JSON.stringify(['pas', sessionId]);
  const saved = continuity?.getViewState<{ reportKey?: string; reportIndex?: number; reportKeys?: string[] }>(memoryKey);
  const [view, setView] = useState<{ sessionId: string | undefined; key?: string; index: number;
    dismissals: Map<string, Promise<boolean>> }>({ sessionId, key: saved?.reportKey, index: saved?.reportIndex ?? 0, dismissals: new Map() });
  if (view.sessionId !== sessionId) setView({ sessionId, key: saved?.reportKey, index: saved?.reportIndex ?? 0, dismissals: new Map() });
  const dismissals = view.dismissals;
  const visibleEntries = view.sessionId === sessionId && dismissals.size
    ? server.filter(entry => !dismissals.has(dismissalId(sessionId, entry))) : server;
  const projectedEntries = projectEntries ? projectEntries(visibleEntries) : visibleEntries;
  // 이 화면에서 답을 보낸 카드 질문 장은 서버 판에서 빠진 뒤에도 같은 자리에 「답 받음」으로 남긴다.
  // 잠정 붙들기는 보내기 시작과 함께 걸려, 판 갱신이 응답보다 먼저 장을 빼도 자리를 지킨다.
  const [answeredHold, setAnsweredHold] = useState<AnsweredHold | null>(null);
  const currentHold = answeredHold && answeredHold.sessionId === sessionId ? answeredHold : null;
  if (answeredHold && answeredHold.sessionId !== sessionId) setAnsweredHold(null);
  const holdReleased = currentHold !== null && currentHold.confirmed && server.some(entry => isCardBoardEntry(entry)
    && (currentHold.cardId !== null ? entry.card_id === currentHold.cardId : entry.key === currentHold.key)
    && !currentHold.seen.has(edition(entry)));
  if (holdReleased) setAnsweredHold(null);
  const hold = holdReleased ? null : currentHold;
  /** 펼치지 않은 채 기한이 지난 확정 붙들기를 놓는다(계약 판 8, 3절 2번). 잠정 붙들기는 건드리지 않는다. */
  const expireAnsweredHold = useCallback((key: string) => {
    setAnsweredHold(current => current && current.confirmed && current.key === key ? null : current);
  }, []);
  const heldEntries = hold && !projectedEntries.some(entry => entry.key === hold.key)
    ? [...projectedEntries.slice(0, Math.min(hold.index, projectedEntries.length)), hold.entry,
      ...projectedEntries.slice(Math.min(hold.index, projectedEntries.length))]
    : projectedEntries;
  const found = view.sessionId === sessionId ? heldEntries.findIndex(entry => entry.key === view.key) : -1;
  const index = found >= 0 ? found : Math.max(0, Math.min(view.sessionId === sessionId ? view.index : 0, heldEntries.length - 1));
  const key = heldEntries[index]?.key;
  if ((live !== undefined || snapshot !== undefined) && view.sessionId === sessionId && (view.key !== key || view.index !== index)) setView({ ...view, key, index });
  const reply = pending?.pendingStatus === 'sending' && pending.reportBase === server
    ? pendingReportReply(pending.contextItems) : undefined;
  const entries = reply ? heldEntries.map(entry => entry.key === reply.key && entry.kind === 'ask' && entry.state === 'open'
    ? { ...entry, state: 'answered' as const, answer: reply.option } : entry) : heldEntries;

  const latest = useRef({ sessionId, server, entries, suppressAutoFocus });
  latest.current = { sessionId, server, entries, suppressAutoFocus };
  const boards = useRef(new Map<string, PersistentReportEntry[]>());
  if (sessionId) boards.current.set(sessionId, server);
  const windowRef = useRef<{ seen: Set<string>; deadline: number; observed: PersistentReportEntry[] } | null>(null);
  const background = useRef(AppState.currentState === 'background');
  const focusNewQuestion = useCallback((seen: Set<string>) => {
    const current = latest.current;
    if (current.suppressAutoFocus) return false;
    let target: PersistentReportEntry | undefined;
    for (const entry of current.entries) {
      if (entry.key.startsWith(CARD_QUESTION_KEY_PREFIX) && entry.state === 'open' && !seen.has(entry.key)
        && (!target || Date.parse(entry.updated_at) >= Date.parse(target.updated_at))) target = entry;
    }
    if (!target) return false;
    const next = current.entries.findIndex(entry => entry.key === target.key);
    continuity?.setViewState(memoryKey, { ...continuity.getViewState<object>(memoryKey), reportKey: target.key, reportIndex: next });
    setAnsweredHold(null);
    setView(view => ({ ...view, key: target.key, index: next }));
    return true;
  }, [continuity, memoryKey]);

  useEffect(() => {
    if (!enabled || !sessionId) return;
    const remember = () => {
      continuity?.setViewState(memoryKey, { ...continuity.getViewState<object>(memoryKey), reportKeys: (boards.current.get(sessionId) ?? []).map(entry => entry.key) });
    };
    const resume = () => {
      const seen = new Set(continuity?.getViewState<{ reportKeys?: string[] }>(memoryKey)?.reportKeys ?? []);
      windowRef.current = { seen, deadline: Date.now() + 30_000, observed: latest.current.server };
      if (latest.current.suppressAutoFocus) windowRef.current = null;
      else focusNewQuestion(seen);
    };
    if (!background.current) resume();
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'background' && !background.current) {
        remember();
        windowRef.current = null;
        background.current = true;
      } else if (next === 'active' && background.current) {
        background.current = false;
        resume();
      }
    });
    return () => {
      if (!background.current) remember();
      windowRef.current = null;
      subscription.remove();
    };
  }, [sessionId, enabled, continuity, memoryKey, focusNewQuestion]);

  useEffect(() => {
    const window = windowRef.current;
    if (!window) return;
    if (suppressAutoFocus || Date.now() > window.deadline) windowRef.current = null;
    else if (server !== window.observed) {
      focusNewQuestion(window.seen);
      windowRef.current = null;
    }
  }, [server, suppressAutoFocus, focusNewQuestion]);

  return {
    entries, index, server,
    /** 지금 붙든 장이 「답 받음」으로 확정되었으면 그 key. 잠정 붙들기이거나 없으면 null. */
    answeredHoldKey: hold?.confirmed ? hold.key : null,
    expireAnsweredHold,
    /** 답 보내기를 시작할 때 그 질문 장을 같은 key, 같은 자리에 잠정으로 붙든다. */
    beginAnsweredHold(entry: PersistentReportEntry, option: string) {
      if (!entry.key.startsWith(CARD_QUESTION_KEY_PREFIX)) return;
      const cardId = entry.card_id ?? null;
      const position = entries.findIndex(item => item.key === entry.key);
      const targetIndex = position >= 0 ? position : Math.max(0, Math.min(index, entries.length - 1));
      const seen = new Set(server.filter(item => isCardBoardEntry(item)
        && (cardId !== null ? item.card_id === cardId : item.key === entry.key)).map(edition));
      seen.add(edition(entry));
      setAnsweredHold({ sessionId, key: entry.key, index: targetIndex, cardId, seen,
        entry: { ...entry, state: 'answered' as const, answer: option }, confirmed: false });
    },
    /** 답이 성공하면 잠정으로 붙든 장을 「답 받음」으로 확정한다(덧붙이기 대상은 호출자가 세운다). */
    holdAnswered(entry: PersistentReportEntry, option: string) {
      setAnsweredHold(current => current && current.sessionId === sessionId && current.key === entry.key
        ? { ...current, confirmed: true, entry: { ...current.entry, state: 'answered' as const, answer: option } }
        : current);
    },
    /** 답을 보내지 못하면 잠정 붙들기를 놓고 판 재계산대로 둔다. */
    releaseAnsweredHold(entry: PersistentReportEntry) {
      setAnsweredHold(current => current && current.sessionId === sessionId && current.key === entry.key
        && !current.confirmed ? null : current);
    },
    select(index: number) {
      windowRef.current = null;
      const next = Math.max(0, Math.min(entries.length - 1, index));
      if (answeredHold && answeredHold.sessionId === sessionId && entries[next]?.key !== answeredHold.key) setAnsweredHold(null);
      continuity?.setViewState(memoryKey, { ...continuity.getViewState<object>(memoryKey), reportKey: entries[next]?.key, reportIndex: next });
      setView(current => ({ ...current, index: next, key: entries[next]?.key }));
    },
    getSendContext(text: string, reply: ReportReplyDraft | null, visible = true) {
      // The reply baseline stays the server list; the visible reference follows the projection.
      return reportSendContext(server, visible ? key : undefined, text, reply, entries);
    },
    dismiss(key: string): Promise<boolean> {
      const target = server.find(entry => entry.key === key);
      if (!api || !sessionId || !target) return Promise.resolve(false);
      const id = dismissalId(sessionId, target);
      const existing = dismissals.get(id);
      if (existing) return existing;
      const generation = useSessionStore.getState().scopeGeneration;
      const request = (async () => {
        try {
          await api.dismissPersistentReport(sessionId, key);
          const store = useSessionStore.getState();
          const latest = store.persistentReportsBySession[sessionId]?.entries ?? server;
          // Acknowledge only the requested publication; a revised entry with
          // the same key belongs to the latest server report and stays visible.
          if (store.scopeGeneration === generation && latest.some(entry => dismissalId(sessionId, entry) === id)) {
            store.applyPersistentReport(sessionId, latest.filter(entry => dismissalId(sessionId, entry) !== id));
          }
          dismissals.delete(id);
          setView(current => current.dismissals === dismissals ? { ...current } : current);
          return true;
        } catch {
          dismissals.delete(id);
          setView(current => current.dismissals === dismissals ? { ...current, key, index } : current);
          return false;
        }
      })();
      // Register synchronously, so two presses before a render share one request.
      dismissals.set(id, request);
      setView(current => current.dismissals === dismissals ? { ...current } : current);
      return request;
    },
  };
}
