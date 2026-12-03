import { useTranslation } from "react-i18next";
import { CARD_COMPLETION_UNDO_MS, type PersistentReportEntry } from '../../../packages/wire-schema/src/persistent_report';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useCardStore } from '@seosoyoung/soul-ui/cards/card-store';
import type { CardRow } from '@seosoyoung/soul-ui/cards/card-types';

export type CardCompletionTarget = 'done' | 'on_hold';
export type CardTransition = (cardId: string, status: CardCompletionTarget | 'review') => Promise<void>;
export type CompletionEntry = Pick<PersistentReportEntry, 'card_numbers'> & { card_id: string; key?: string; updated_at?: string } & Partial<PersistentReportEntry>;
type CardStatus = CardRow['status'];
type RestoreFields = Partial<Pick<CardRow, 'blockedKind' | 'blockedDetail' | 'wakeAt' | 'waitingFor'>>;
type RecentCompletion = { cardId: string; target: CardCompletionTarget; number?: number; expiresAt: number; from: CardStatus; restore: RestoreFields };
type CompletedRecord = { key: string; cardId: string; target: CardCompletionTarget; updatedAt: string; snapshot: PersistentReportEntry | null; nextKey: string | null };
type RestoredRecord = { key: string; cardId: string; snapshot: PersistentReportEntry; updatedAt: string; nextKey: string | null };

class CardStatusChangedError extends Error {}

function restoreFields(card: CardRow): RestoreFields {
  if (card.status === 'blocked') return { blockedKind: card.blockedKind, blockedDetail: card.blockedDetail };
  if (card.status === 'awaiting_verification') return { wakeAt: card.wakeAt, waitingFor: card.waitingFor };
  return {};
}

async function transitionCard(cardId: string, status: CardStatus, expectedStatus: CardStatus, fields: RestoreFields) {
  const store = useCardStore.getState();
  const detail = await store.loadCard(cardId);
  if (detail.card.status !== expectedStatus) throw new CardStatusChangedError();
  await store.mutate(cardId, '/status', { status, ...fields, expectedVersion: detail.card.version });
  return restoreFields(detail.card);
}

export function usePersistentCardCompletion(notify: (text: string) => void, cardTransition?: CardTransition) {
  const { t } = useTranslation();
  const [recent, setRecent] = useState<RecentCompletion | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, bump] = useState(0);
  const busyRef = useRef(false);
  const recentRef = useRef(recent);
  recentRef.current = recent;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const afterUndoWindow = useRef<(() => void) | undefined>(undefined);
  const completedByKey = useRef(new Map<string, CompletedRecord>());
  const restoredByKey = useRef(new Map<string, RestoredRecord>());

  const clearTimer = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => clearTimer, [clearTimer]);
  const startUndoWindow = useCallback((duration: number) => {
    timer.current = setTimeout(() => {
      recentRef.current = null;
      timer.current = null;
      setRecent(null);
      afterUndoWindow.current?.();
    }, duration);
  }, []);

  const runTransition = useCallback(async (cardId: string, status: CardStatus, expectedStatus: CardStatus, fields: RestoreFields = {}): Promise<RestoreFields> => {
    if (!cardTransition) return transitionCard(cardId, status, expectedStatus, fields);
    await cardTransition(cardId, status as CardCompletionTarget | 'review');
    return {};
  }, [cardTransition]);

  /** `onFailure`는 실패 문구를 말풍선 알림 대신 받는다. 말풍선 위로 모달이 떠 있는 보고 창이 자기 안에 보이려고 쓴다. */
  const complete = useCallback(async (entry: CompletionEntry, currentEntries?: PersistentReportEntry[], target: CardCompletionTarget = 'done', onFailure?: (text: string) => void, from: CardStatus = 'review', onUndoWindowEnd?: () => void) => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    // The new request owns the undo row from this point on. An earlier timer
    // must not clear the previous row while this transition is still in flight.
    const previousRecent = recentRef.current;
    clearTimer();
    try {
      const restore = await runTransition(entry.card_id, target, from);
      const key = entry.key ?? `card_${entry.card_id}`;
      const sourceEntry = currentEntries?.find(item => item.key === key)
        ?? (typeof entry.title === 'string' && typeof entry.kind === 'string' ? entry as unknown as PersistentReportEntry : null);
      const sourceIndex = currentEntries ? currentEntries.findIndex(item => item.key === key) : -1;
      const nextKey = sourceIndex >= 0 && currentEntries ? (currentEntries[sourceIndex + 1]?.key ?? null) : null;
      completedByKey.current.set(key, { key, cardId: entry.card_id, target, updatedAt: sourceEntry?.updated_at ?? entry.updated_at ?? '', snapshot: sourceEntry, nextKey });
      restoredByKey.current.delete(key);
      const expiresAt = Date.now() + CARD_COMPLETION_UNDO_MS;
      const next = { cardId: entry.card_id, target, number: entry.card_numbers[0], expiresAt, from, restore };
      recentRef.current = next;
      setRecent(next);
      afterUndoWindow.current = onUndoWindowEnd;
      startUndoWindow(CARD_COMPLETION_UNDO_MS);
      bump(value => value + 1);
      return true;
    } catch (error) {
      if (previousRecent) {
        const remaining = previousRecent.expiresAt - Date.now();
        if (remaining > 0) {
          recentRef.current = previousRecent;
          setRecent(previousRecent);
          startUndoWindow(remaining);
        } else {
          recentRef.current = null;
          setRecent(null);
        }
      }
      (onFailure ?? notify)(error instanceof CardStatusChangedError ? t("persistent.completion.changed") : target === 'on_hold' ? t("persistent.completion.holdFailed") : t("persistent.completion.completeFailed"));
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [clearTimer, notify, runTransition, startUndoWindow, t]);

  /** 되돌렸으면 true. 실패하거나 되돌릴 것이 없으면 false다. */
  const undo = useCallback(async (onFailure?: (text: string) => void): Promise<boolean> => {
    const current = recentRef.current;
    if (!current || busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    clearTimer();
    afterUndoWindow.current = undefined;
    try {
      await runTransition(current.cardId, current.from, current.target, current.restore);
      const key = `card_${current.cardId}`;
      const record = completedByKey.current.get(key);
      completedByKey.current.delete(key);
      if (record?.snapshot) restoredByKey.current.set(key, { key, cardId: current.cardId, snapshot: { ...record.snapshot, card_status: current.from }, updatedAt: record.snapshot.updated_at ?? '', nextKey: record.nextKey });
      recentRef.current = null;
      setRecent(null);
      bump(value => value + 1);
      return true;
    } catch (error) {
      const remaining = current.expiresAt - Date.now();
      if (remaining > 0) {
        startUndoWindow(remaining);
      } else {
        recentRef.current = null;
        setRecent(null);
      }
      (onFailure ?? notify)(error instanceof CardStatusChangedError ? t("persistent.completion.changed") : t("persistent.completion.undoFailed"));
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [clearTimer, notify, runTransition, startUndoWindow, t]);

  /**
   * Projects optimistic completions and restores onto the published deck.
   * A newer server revision for the same key wins; otherwise the local edit
   * holds until the stream catches up. Unchanged input keeps its reference.
   */
  const filterEntries = useCallback((rawEntries: PersistentReportEntry[]) => {
    for (const [key, record] of completedByKey.current) {
      const match = rawEntries.find(item => item.key === key);
      if (match && match.updated_at !== record.updatedAt) completedByKey.current.delete(key);
    }
    for (const [key, record] of restoredByKey.current) {
      const match = rawEntries.find(item => item.key === key);
      // The same projection can pass through the session view and the deck;
      // a restored snapshot fed back in must not be mistaken for a server revision.
      if (match && match !== record.snapshot && match.updated_at !== record.updatedAt) restoredByKey.current.delete(key);
    }
    if (!completedByKey.current.size && !restoredByKey.current.size) return rawEntries;
    const visible = rawEntries.filter(item => !completedByKey.current.has(item.key));
    if (!restoredByKey.current.size) return visible.length === rawEntries.length ? rawEntries : visible;
    let inserted = false;
    const projected = [...visible];
    for (const [key, record] of restoredByKey.current) {
      if (projected.some(item => item.key === key)) continue;
      const anchor = record.nextKey ? projected.findIndex(item => item.key === record.nextKey) : -1;
      projected.splice(anchor >= 0 ? anchor : projected.length, 0, record.snapshot);
      inserted = true;
    }
    return inserted ? projected : (visible.length === rawEntries.length ? rawEntries : visible);
  }, []);

  const label = recent && t(recent.target === 'on_hold' ? "persistent.completion.held" : "persistent.completion.done");
  const recentWithLabel = recent && label ? {
    cardId: recent.cardId, target: recent.target, expiresAt: recent.expiresAt,
    label: recent.number === undefined ? label : t("persistent.completion.numbered", { number: recent.number, label }),
  } : null;
  return { recent: recentWithLabel, busy, complete, undo, filterEntries, revision };
}
