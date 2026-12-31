import { useCallback, useEffect, useRef, useState } from "react";
import type { ProcessCardSummary } from "../../lib/process-view-api";

export type AffectedCardLookup =
  | { state: "loading" }
  | { state: "loaded"; number: number; title: string }
  | { state: "unavailable" };

function toLookup(summary: ProcessCardSummary | null): AffectedCardLookup {
  if (
    summary
    && typeof summary.number === "number"
    && Number.isFinite(summary.number)
    && typeof summary.title === "string"
    && summary.title.trim()
  ) {
    return { state: "loaded", number: summary.number, title: summary.title.trim() };
  }
  return { state: "unavailable" };
}

export function useAffectedCardSummaries(loadSummary: (cardId: string) => Promise<ProcessCardSummary>) {
  const cacheRef = useRef(new Map<string, ProcessCardSummary | null>());
  const pendingRef = useRef(new Set<string>());
  const activeIdsRef = useRef(new Set<string>());
  const mountedRef = useRef(true);
  const [lookups, setLookups] = useState<Record<string, AffectedCardLookup>>({});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback((cardIds: string[]) => {
    const unique = [...new Set(cardIds)];
    activeIdsRef.current = new Set(unique);
    const next: Record<string, AffectedCardLookup> = {};
    const missing: string[] = [];
    for (const cardId of unique) {
      if (cacheRef.current.has(cardId)) {
        next[cardId] = toLookup(cacheRef.current.get(cardId) ?? null);
      } else {
        next[cardId] = { state: "loading" };
        if (!pendingRef.current.has(cardId)) missing.push(cardId);
      }
    }
    if (mountedRef.current) setLookups(prev => ({ ...prev, ...next }));
    for (const cardId of missing) {
      pendingRef.current.add(cardId);
      void loadSummary(cardId).then(summary => {
        const valid = summary
          && summary.number !== null
          && Number.isFinite(summary.number)
          && typeof summary.title === "string"
          && summary.title.trim()
          ? { number: summary.number, title: summary.title.trim() }
          : null;
        cacheRef.current.set(cardId, valid);
        pendingRef.current.delete(cardId);
        if (!mountedRef.current || !activeIdsRef.current.has(cardId)) return;
        setLookups(prev => ({ ...prev, [cardId]: toLookup(valid) }));
      }).catch(() => {
        cacheRef.current.set(cardId, null);
        pendingRef.current.delete(cardId);
        if (!mountedRef.current || !activeIdsRef.current.has(cardId)) return;
        setLookups(prev => ({ ...prev, [cardId]: { state: "unavailable" } }));
      });
    }
  }, [loadSummary]);

  return { lookups, load };
}
