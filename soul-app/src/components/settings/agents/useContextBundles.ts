import { useCallback, useEffect, useRef, useState } from 'react';
import { createApiClient } from '../../../api/client';
import type { ContextBundle } from '../../../api/agentContextEndpoints';

/** 컨텍스트 번들 목록. 지침 탭에 들어올 때 한 번 읽고, 실패하면 다시 시도로만 읽는다. */
export function useContextBundles(serverUrl: string, enabled: boolean) {
  const [bundles, setBundles] = useState<ContextBundle[] | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const ticket = ++latest.current;
    setFailed(false);
    try {
      const body = await createApiClient(serverUrl).listContextBundles();
      if (ticket !== latest.current) return;
      setBundles(Array.isArray(body.bundles) ? body.bundles : []);
    } catch {
      if (ticket === latest.current) setFailed(true);
    }
  }, [serverUrl]);

  useEffect(() => {
    if (!enabled) return undefined;
    void load();
    return () => { ++latest.current; };
  }, [enabled, load]);

  return { bundles, failed, loading: !bundles && !failed, reload: load };
}

export type ContextBundles = ReturnType<typeof useContextBundles>;
