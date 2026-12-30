import { isSystemFolderId } from "@seosoyoung/soul-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildCardSearchQuery,
  parseCardSearchQuery,
  type CardSearchHit,
  type CardSearchParams,
} from "@soulstream/search-contract";

interface CardSearchResult {
  results: CardSearchHit[];
  truncated: boolean;
}

const EMPTY_RESULT: CardSearchResult = { results: [], truncated: false };

type SearchState =
  | { key: string; status: "loading" | "error" }
  | { key: string; status: "ready"; data: CardSearchResult };

interface ActiveSearch {
  key: string;
  start(): void;
  jump?: (hit: CardSearchHit) => void;
}

export function useCardSearch(
  enabled: boolean,
  params: CardSearchParams,
  request: typeof fetch = fetch,
) {
  const systemFolder = enabled && isSystemFolderId(params.folderId);
  const key = enabled && !systemFolder && params.q.trim() ? buildCardSearchQuery(params).toString() : "";
  const [state, setState] = useState<SearchState>();
  const [attempt, setAttempt] = useState(0);
  const active = useRef<ActiveSearch | null>(null);
  const current = state?.key === key ? state : undefined;
  const parsed = useMemo(() => parseCardSearchQuery(params.q), [params.q]);

  useEffect(() => {
    if (!key) {
      setState(undefined);
      return;
    }
    const controller = new AbortController();
    let started = false;
    const search: ActiveSearch = {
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
        const response = await request(`/api/cards/search?${key}`, {
          credentials: "include",
          signal: controller.signal,
        });
        if (!response.ok && response.status !== 403) throw new Error(`Card search failed (${response.status})`);
        const data: CardSearchResult = response.status === 403 ? EMPTY_RESULT : await response.json();
        if (controller.signal.aborted) return;
        setState({ key, status: "ready", data });
        const jump = search.jump;
        search.jump = undefined;
        if (data.results[0]?.exactNumberPin && data.results[0].number === parsed?.exactNumber) jump?.(data.results[0]);
      } catch {
        if (!controller.signal.aborted) setState({ key, status: "error" });
      } finally {
        if (active.current === search) active.current = null;
      }
    }
    active.current = search;
    setState({ key, status: "loading" });
    const timer = setTimeout(search.start, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
      if (active.current === search) active.current = null;
    };
  }, [key, attempt, request, parsed?.exactNumber]);

  function jump(open: (hit: CardSearchHit) => void) {
    if (!key || !parsed?.isExplicitHashNumber || !parsed.isPureNumberIntent || current?.status === "ready") return false;
    if (current?.status === "error") {
      setAttempt(value => value + 1);
      return true;
    }
    const search = active.current;
    if (search?.key !== key) return false;
    search.jump = open;
    search.start();
    return true;
  }

  return {
    loading: Boolean(key && (!current || current.status === "loading")),
    error: current?.status === "error",
    data: systemFolder ? EMPTY_RESULT : current?.status === "ready" ? current.data : undefined,
    retry: () => setAttempt((value) => value + 1),
    jump,
    cancelJump: () => { if (active.current) active.current.jump = undefined; },
  };
}
