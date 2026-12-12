import { useCallback, useEffect, useRef, useState } from 'react';

import { createApiClient } from '../../../api/client';
import type { UiEventInstall, UiEventRow } from '../../../api/recordsSettingsEndpoints';
import { useAuthStore } from '../../../store/authStore';

const DAY_MS = 24 * 60 * 60 * 1000;
const localDay = (date: Date, offset = 0) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);

export type UsageDevice = Pick<UiEventInstall, 'installId' | 'clientKind'>;
interface Page { key: string; events: UiEventRow[]; nextCursor: string | null }

/** One local day of the signed-in user's log. Changing the day or device reads that range again from its first page. */
export function useUsageLog(serverUrl: string, visible: boolean) {
  const jwt = useAuthStore(state => state.jwt);
  const [day, setDay] = useState(() => localDay(new Date()));
  const [device, setDevice] = useState<UsageDevice | null>(null);
  const [installs, setInstalls] = useState<UiEventInstall[]>([]);
  const [page, setPage] = useState<Page | null>(null);
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailure, setMoreFailure] = useState<{ cause: unknown } | null>(null);
  const revision = useRef(0);
  const installId = device?.installId;
  const key = JSON.stringify([jwt, day.getTime(), installId ?? '']);
  const current = page?.key === key ? page : null;

  const query = useCallback(() => ({ from: day.toISOString(), to: new Date(day.getTime() + DAY_MS - 1).toISOString(), installId }), [day, installId]);

  const load = useCallback(async () => {
    const request = ++revision.current;
    setLoading(true); setFailure(null); setLoadingMore(false); setMoreFailure(null);
    const api = createApiClient(serverUrl);
    void api.listUiEventInstalls(query()).then(
      result => { if (request === revision.current) setInstalls(result.installs ?? []); },
      () => { if (request === revision.current) setInstalls([]); },
    );
    try {
      const result = await api.listUiEvents(query());
      if (request === revision.current) setPage({ key, events: result.events ?? [], nextCursor: result.nextCursor ?? null });
    } catch (cause) {
      if (request === revision.current) setFailure({ cause });
    } finally {
      if (request === revision.current) setLoading(false);
    }
  }, [serverUrl, key, query]);

  useEffect(() => { if (visible && serverUrl) void load(); }, [visible, serverUrl, load]);
  useEffect(() => () => { ++revision.current; }, []);

  async function loadMore() {
    if (!current?.nextCursor || loadingMore) return;
    const request = revision.current;
    setLoadingMore(true); setMoreFailure(null);
    try {
      const result = await createApiClient(serverUrl).listUiEvents({ ...query(), cursor: current.nextCursor });
      if (request === revision.current) setPage({ key, events: [...current.events, ...(result.events ?? [])], nextCursor: result.nextCursor ?? null });
    } catch (cause) {
      if (request === revision.current) setMoreFailure({ cause });
    } finally {
      if (request === revision.current) setLoadingMore(false);
    }
  }

  return {
    day, device, setDevice, installs, page: current, failure, loading, loadingMore, moreFailure, loadMore,
    isToday: day.getTime() >= localDay(new Date()).getTime(),
    move: (offset: number) => setDay(value => localDay(value, offset)),
    reload: () => void load(),
  };
}
