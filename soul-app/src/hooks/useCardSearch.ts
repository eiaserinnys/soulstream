import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../api/client';
import { useSearchStore } from '../store/searchStore';
import {
  buildCardSearchQuery,
  parseCardSearchQuery,
  type CardSearchHit,
} from '../../../packages/search-contract/src/search_model';

type CardSearchResult = Awaited<ReturnType<ApiClient['searchCards']>>;
const EMPTY_HITS: CardSearchHit[] = [];

export function useCardSearch(api: ApiClient | null) {
  const query = useSearchStore((state) => state.query);
  const scope = useSearchStore((state) => state.scope);
  const filters = useSearchStore((state) => state.filters);
  const systemFolder = filters.folderId === 'claude' || filters.folderId === 'llm';
  const enabled = Boolean(api && !systemFolder && query.trim() && (scope === 'all' || scope === 'cards'));
  const params = {
    q: query,
    limit: scope === 'all' ? 5 : 50,
    folderId: filters.folderId,
    statuses: filters.cardStatuses,
    includeClosed: filters.includeClosed,
    includeArchived: filters.includeArchived,
  };
  const key = enabled ? buildCardSearchQuery(params).toString() : '';
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; data?: CardSearchResult; error?: boolean }>();
  const active = useRef<{
    key: string;
    start(): void;
    jump?: (hit: CardSearchHit) => void;
  } | null>(null);
  const current = state?.key === key ? state : undefined;

  useEffect(() => {
    setState(undefined);
    if (!api || !key) return;
    const controller = new AbortController();
    const intent = parseCardSearchQuery(query);
    let started = false;
    const request: NonNullable<typeof active.current> = {
      key,
      start() {
        if (started || controller.signal.aborted) return;
        started = true;
        clearTimeout(timer);
        void run();
      },
    };
    async function run() {
      try {
        const data = await api!.searchCards(params, controller.signal);
        if (controller.signal.aborted) return;
        setState({ key, data });
        const pin = data.results[0];
        if (pin?.exactNumberPin === true && pin.number === intent?.exactNumber) request.jump?.(pin);
      } catch {
        if (!controller.signal.aborted) setState({ key, error: true });
      } finally {
        if (active.current === request) active.current = null;
      }
    }
    const timer = setTimeout(request.start, 250);
    active.current = request;
    const unsubscribe = useSearchStore.subscribe((next, prior) => {
      if (next.query !== prior.query || next.scope !== prior.scope || next.filters !== prior.filters) {
        controller.abort();
        clearTimeout(timer);
      } else if (next.scrollSelectionRequestId !== prior.scrollSelectionRequestId) {
        request.jump = undefined;
      }
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
      controller.abort();
      if (active.current === request) active.current = null;
    };
  // The query key covers every parameter sent by the endpoint.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, key, attempt, query, scope, filters]);

  const cancelJump = useCallback(() => {
    if (active.current) active.current.jump = undefined;
  }, []);

  return {
    hits: current?.data?.results ?? EMPTY_HITS,
    truncated: current?.data?.truncated === true,
    loading: Boolean(key && !current),
    error: current?.error === true,
    retry: () => setAttempt((value) => value + 1),
    cancelJump,
    jump(open: (hit: CardSearchHit) => void) {
      if (!key || !parseCardSearchQuery(query)?.isExplicitHashNumber) return false;
      if (current?.error) {
        setAttempt((value) => value + 1);
        return true;
      }
      const request = active.current;
      if (request?.key !== key) return false;
      request.jump = open;
      request.start();
      return true;
    },
  };
}
