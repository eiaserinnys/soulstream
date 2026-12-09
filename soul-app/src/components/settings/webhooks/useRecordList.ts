import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 상세 아래 기록 목록 하나. 읽기마다 순번을 붙여 가장 나중에 시작한 읽기의 응답만 남기고,
 * 거르기나 대상이 바뀌면(`deps`) 처음부터 다시 읽는다.
 */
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
