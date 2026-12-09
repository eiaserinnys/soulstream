import { useCallback, useEffect, useRef, useState } from 'react';

export function useRecordList<T>(read: () => Promise<T[]>, deps: readonly unknown[]) {
  const [items, setItems] = useState<T[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const revision = useRef(0);
  const load = useCallback(async (keep: boolean) => {
    const request = ++revision.current;
    if (keep) setRefreshing(true); else { setItems(null); setFailed(false); }
    try {
      const next = await read();
      if (request === revision.current) { setItems(next); setFailed(false); }
    } catch {
      if (request === revision.current) setFailed(true);
    } finally {
      if (request === revision.current) setRefreshing(false);
    }
  }, deps);
  useEffect(() => { void load(false); return () => { ++revision.current; }; }, [load]);
  return { items, failed, refreshing, reload: () => load(false), refresh: () => load(true) };
}
