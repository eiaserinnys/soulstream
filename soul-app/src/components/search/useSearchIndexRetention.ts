import { useEffect, useState } from 'react';
import { createApiRequestContext } from '../../api/clientCore';
import { isAuthScopeCurrent, type AuthScopeSnapshot } from '../../lib/auth-scope';

function readToolIndexRetentionDays(payload: unknown): number | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  const nested = record.value && typeof record.value === 'object'
    ? (record.value as Record<string, unknown>)
    : null;
  const raw = record.toolIndexRetentionDays ?? nested?.toolIndexRetentionDays;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null;
}

/** 검색 기간 안내용. 화면 진입 시 한 번 읽고, 받지 못하면 안내를 그리지 않는다. */
export function useSearchIndexRetention(
  serverUrl: string | null,
  authScope: AuthScopeSnapshot,
): number | null {
  const [days, setDays] = useState<number | null>(null);

  useEffect(() => {
    setDays(null);
    if (!serverUrl) return;
    let cancelled = false;
    const api = createApiRequestContext(serverUrl, { authScope });
    void api
      .authFetch(`${api.base}/api/admin/settings/search-index-retention`)
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        if (cancelled || !isAuthScopeCurrent(authScope)) return;
        setDays(readToolIndexRetentionDays(payload));
      })
      .catch(() => {
        if (!cancelled) setDays(null);
      });
    return () => {
      cancelled = true;
    };
  }, [serverUrl, authScope]);

  return days;
}
