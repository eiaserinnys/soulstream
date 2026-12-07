import { useCallback, useSyncExternalStore } from "react";
import type { SessionStreamEvent } from "@seosoyoung/soul-ui";
import { wasCardDeltaApplied } from "@seosoyoung/soul-ui/cards/card-store";

export type V3InvalidationSource =
  | "session_created"
  | "session_updated"
  | "session_deleted"
  | "catalog"
  | "folder"
  | "card"
  | "card_stale"
  | "custom_view"
  | "starred_page"
  | "replay";

export interface V3InvalidationSnapshot {
  readonly revision: number;
  readonly sources: Readonly<Record<V3InvalidationSource, number>>;
}

const SOURCE_NAMES: readonly V3InvalidationSource[] = [
  "session_created",
  "session_updated",
  "session_deleted",
  "catalog",
  "folder",
  "card",
  "card_stale",
  "custom_view",
  "starred_page",
  "replay",
];
const listeners = new Set<() => void>();
type CardUpdate = Extract<SessionStreamEvent, { type: "card_updated" }>;
const cardUpdateListeners = new Set<(event: CardUpdate) => void>();
const pageListeners = new Map<string, Set<() => void>>();
const pageRevisions = new Map<string, number>();
let snapshot = createSnapshot();

export function getV3InvalidationSnapshot(): V3InvalidationSnapshot {
  return snapshot;
}

export function invalidateV3(source: V3InvalidationSource): void {
  snapshot = Object.freeze({
    revision: snapshot.revision + 1,
    sources: Object.freeze({
      ...snapshot.sources,
      [source]: snapshot.sources[source] + 1,
    }),
  });
  for (const listener of listeners) listener();
}

export function acceptV3SessionStreamEvent(event: SessionStreamEvent): void {
  switch (event.type) {
    case "session_created":
    case "session_updated":
    case "session_deleted":
      invalidateV3(event.type);
      break;
    case "catalog_updated":
      invalidateV3("catalog");
      break;
    case "folder_updated":
      invalidateV3("folder");
      break;
    case "card_updated":
      invalidateV3("card");
      if (!wasCardDeltaApplied(event)) invalidateV3("card_stale");
      for (const listener of cardUpdateListeners) listener(event);
      break;
    case "custom_view_updated":
      invalidateV3("custom_view");
      break;
    case "page_updated":
      invalidateV3Page(event.page_id);
      invalidateV3("starred_page");
      break;
    case "replay_gap":
      invalidateV3("replay");
      break;
    case "session_list":
    case "stream_meta":
      break;
  }
}

export function subscribeV3CardUpdates(listener: (event: CardUpdate) => void): () => void {
  cardUpdateListeners.add(listener);
  return () => cardUpdateListeners.delete(listener);
}

export interface V3PlannerInvalidationKeys {
  readonly daily: number;
  readonly project: number;
  readonly starred: number;
  readonly runHistory: number;
  readonly pageDetail: number;
}

export function selectV3PlannerInvalidationKeys(
  current: V3InvalidationSnapshot,
): V3PlannerInvalidationKeys {
  const pageCollections = selectV3InvalidationKey(current, [
    "session_created",
    "session_deleted",
    "folder",
    "replay",
  ]);
  return {
    daily: pageCollections,
    project: pageCollections,
    starred: pageCollections + current.sources.starred_page,
    runHistory: selectV3InvalidationKey(current, [
      "folder",
      "session_created",
      "session_deleted",
      "replay",
    ]),
    pageDetail: selectV3InvalidationKey(current, ["replay"]),
  };
}

function isSamePlannerInvalidationKeys(
  previous: V3PlannerInvalidationKeys,
  next: V3PlannerInvalidationKeys,
): boolean {
  return (
    previous.daily === next.daily
    && previous.project === next.project
    && previous.starred === next.starred
    && previous.runHistory === next.runHistory
    && previous.pageDetail === next.pageDetail
  );
}

// useSyncExternalStore는 스냅샷 참조가 바뀌면 리렌더하므로, 다섯 값이 그대로면
// 직전 객체를 그대로 돌려줘 플래너 무관 사건에서 구독자 렌더를 막는다.
let lastPlannerInvalidationKeys: V3PlannerInvalidationKeys | null = null;

function getPlannerInvalidationKeysSnapshot(): V3PlannerInvalidationKeys {
  const next = selectV3PlannerInvalidationKeys(snapshot);
  if (
    lastPlannerInvalidationKeys !== null
    && isSamePlannerInvalidationKeys(lastPlannerInvalidationKeys, next)
  ) {
    return lastPlannerInvalidationKeys;
  }
  lastPlannerInvalidationKeys = next;
  return next;
}

export function useV3PlannerInvalidationKeys(): V3PlannerInvalidationKeys {
  return useSyncExternalStore(
    subscribe,
    getPlannerInvalidationKeysSnapshot,
    getPlannerInvalidationKeysSnapshot,
  );
}

export function selectV3InvalidationKey(
  current: V3InvalidationSnapshot,
  sources: readonly V3InvalidationSource[],
): number {
  return sources.reduce((total, source) => total + current.sources[source], 0);
}

export function useV3InvalidationKey(sources: readonly V3InvalidationSource[]): number {
  const sourcesKey = sources.join("\0");
  const getSnapshot = useCallback(
    () => selectV3InvalidationKey(
      snapshot,
      sourcesKey === "" ? [] : (sourcesKey.split("\0") as V3InvalidationSource[]),
    ),
    [sourcesKey],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function trackedV3PageIds(
  pageIds: readonly (string | null | undefined)[],
): string[] {
  return [...new Set(pageIds.filter((pageId): pageId is string => (
    typeof pageId === "string" && pageId.length > 0 && pageId.trim() === pageId
  )))].sort();
}

export function getV3PageInvalidationKey(pageIds: readonly string[]): number {
  return trackedV3PageIds(pageIds).reduce((total, pageId) => (
    total + (pageRevisions.get(pageId) ?? 0)
  ), 0);
}

export function subscribeV3PageInvalidation(
  pageIds: readonly string[],
  listener: () => void,
): () => void {
  const ids = trackedV3PageIds(pageIds);
  for (const pageId of ids) {
    pageRevisions.set(pageId, pageRevisions.get(pageId) ?? 0);
    const pageListenersForId = pageListeners.get(pageId) ?? new Set<() => void>();
    pageListenersForId.add(listener);
    pageListeners.set(pageId, pageListenersForId);
  }
  return () => {
    for (const pageId of ids) {
      const pageListenersForId = pageListeners.get(pageId);
      pageListenersForId?.delete(listener);
      if (pageListenersForId?.size === 0) {
        pageListeners.delete(pageId);
        pageRevisions.delete(pageId);
      }
    }
  };
}

export function invalidateV3Page(pageId: string): void {
  const pageListenersForId = pageListeners.get(pageId);
  if (!pageListenersForId) return;
  pageRevisions.set(pageId, (pageRevisions.get(pageId) ?? 0) + 1);
  for (const listener of pageListenersForId) listener();
}

export function useV3PageInvalidationKey(pageIds: readonly (string | null | undefined)[]): number {
  const pageIdKey = trackedV3PageIds(pageIds).join("\0");
  const stablePageIds = pageIdKey ? pageIdKey.split("\0") : [];
  const subscribePages = useCallback(
    (listener: () => void) => subscribeV3PageInvalidation(stablePageIds, listener),
    [pageIdKey],
  );
  const getSnapshot = useCallback(
    () => getV3PageInvalidationKey(stablePageIds),
    [pageIdKey],
  );
  return useSyncExternalStore(subscribePages, getSnapshot, getSnapshot);
}

export function resetV3InvalidationForTest(): void {
  snapshot = createSnapshot();
  lastPlannerInvalidationKeys = null;
  pageListeners.clear();
  pageRevisions.clear();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function createSnapshot(): V3InvalidationSnapshot {
  return Object.freeze({
    revision: 0,
    sources: Object.freeze(Object.fromEntries(
      SOURCE_NAMES.map((source) => [source, 0]),
    ) as Record<V3InvalidationSource, number>),
  });
}
