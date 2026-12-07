import { useCallback, useEffect, useRef, useState, type MutableRefObject, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { compareStatusChange } from '../../../packages/soul-ui/src/cards/card-order';
import type { ApiClient } from '../api/client';
import type { FolderSnapshot } from '../api/cardTypes';
import { appliedCardDeltaCount, mergeCardRows, useCardStore } from '../store/cardStore';
import { useCachedValue } from '../lib/optimistic/useCachedValue';
import { usePlannerStore } from '../store/plannerStore';
import { captureAuthScope, useAuthScopeGeneration } from '../lib/auth-scope';
import { cancelCardRefresh, createCardRefreshWindow, scheduleCardRefresh } from '../lib/card-refresh-window';

export function usePlannerFolder(
  api: ApiClient | null,
  folderId: string | null,
  enabled = true,
  includeCompleted = true,
) {
  const scopeGeneration = useAuthScopeGeneration();
  const ownerKey = `${scopeGeneration}\u0000${folderId ?? ''}\u0000${includeCompleted}`;
  const [local, setLocal] = useState(() => emptyState(ownerKey));
  const current = local.ownerKey === ownerKey ? local : emptyState(ownerKey);
  const refreshKey = usePlannerStore((state) => (
    state.invalidation.folder + state.invalidation.replay
  ));
  const cardRevision = usePlannerStore((state) => state.invalidation.card - appliedCardDeltaCount());
  const generationRef = useRef(0);
  const inFlightRef = useRef<number | null>(null);
  const queuedRef = useRef(false);
  const cardWindow = useRef(createCardRefreshWindow());
  const previousCardRevision = useRef(cardRevision);
  const refreshRef = useRef<() => void>(() => {});

  const refresh = useCallback(async () => {
    previousCardRevision.current = usePlannerStore.getState().invalidation.card - appliedCardDeltaCount();
    cancelCardRefresh(cardWindow.current);
    queuedRef.current = false;
    const generation = ++generationRef.current;
    if (!api || !folderId || !enabled) {
      inFlightRef.current = null;
      setLocal(emptyState(ownerKey));
      return;
    }
    inFlightRef.current = generation;
    setLocal((previous) => ({
      ownerKey,
      data: previous.ownerKey === ownerKey ? previous.data : undefined,
      snapshotSeq: previous.ownerKey === ownerKey ? previous.snapshotSeq : 0,
      loading: true,
      error: null,
    }));
    try {
      const snapshotSeq = useCardStore.getState().seq;
      const result = await api.getFolderSnapshot(folderId,{includeCompleted});
      if (isCurrent(generationRef, generation, scopeGeneration)) {
        setLocal((previous) => previous.ownerKey === ownerKey
          ? { ...previous, data: result, snapshotSeq }
          : previous);
      }
    } catch (cause) {
      if (isCurrent(generationRef, generation, scopeGeneration)) {
        setLocal((previous) => previous.ownerKey === ownerKey
          ? { ...previous, error: errorText(cause) }
          : previous);
      }
    } finally {
      if (isCurrent(generationRef, generation, scopeGeneration)) {
        setLocal((previous) => previous.ownerKey === ownerKey
          ? { ...previous, loading: false }
          : previous);
      }
      if (inFlightRef.current === generation) {
        inFlightRef.current = null;
        if (queuedRef.current) refreshRef.current();
      }
    }
  }, [api, enabled, ownerKey, folderId, scopeGeneration,includeCompleted]);
  refreshRef.current = () => { void refresh(); };

  useEffect(() => {
    generationRef.current += 1;
    setLocal(emptyState(ownerKey));
  }, [ownerKey]);
  useEffect(() => {
    void refresh();
    return () => { generationRef.current += 1; inFlightRef.current = null; queuedRef.current = false; cancelCardRefresh(cardWindow.current); };
  }, [refresh, refreshKey]);
  useEffect(() => {
    if (previousCardRevision.current === cardRevision) return;
    previousCardRevision.current = cardRevision;
    if (enabled && api && folderId) scheduleCardRefresh(cardWindow.current, () => {
      if (inFlightRef.current !== null) queuedRef.current = true;
      else refreshRef.current();
    });
  }, [cardRevision, enabled, api, folderId, refresh]);

  const cards = useCardStore(useShallow((state) => current.data
    ? mergeCardRows(current.data.cards, state.rows, { seq: current.snapshotSeq, rowSeq: state.rowSeq })
      .filter((card) => card.folderId === folderId && (includeCompleted || card.status !== 'done'))
    : []));
  const data = useMemo(() => current.data ? { ...current.data,
    cards: [...cards].sort(compareStatusChange),
  } : undefined, [current.data, cards]);
  const cached = useCachedValue(`folder:${folderId}:${includeCompleted}`, scopeGeneration, folderId && enabled ? data : undefined);
  return {
    data: data ?? (folderId && enabled ? cached : undefined),
    loading: current.loading,
    error: current.error,
    refresh,
  };
}

function emptyState(ownerKey: string): {
  ownerKey: string;
  data: FolderSnapshot | undefined;
  snapshotSeq: number;
  loading: boolean;
  error: string | null;
} {
  return { ownerKey, data: undefined, snapshotSeq: 0, loading: false, error: null };
}

function isCurrent(
  ref: MutableRefObject<number>,
  generation: number,
  scopeGeneration: string,
): boolean {
  return ref.current === generation
    && captureAuthScope().generation === scopeGeneration;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
