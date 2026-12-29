import { useEffect, useState } from 'react';
import { createApiClient } from '../../api/client';
import { ApiHttpError } from '../../api/clientCore';
import { captureAuthScope, isAuthScopeCurrent } from '../../lib/auth-scope';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';

/** `null` while the server has not answered yet. */
export function useDashboardAdminStatus(enabled = true): boolean | null {
  return useDashboardAccess(enabled, false);
}

function useDashboardAccess(enabled: boolean, planner: boolean): boolean | null {
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const jwt = useAuthStore((state) => state.jwt);
  const [allowed, setAllowed] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    const signedIn = enabled && serverUrl && jwt;
    setAllowed(signedIn ? null : false);
    if (!signedIn) {
      return () => {
        cancelled = true;
      };
    }

    const scope = captureAuthScope();
    const client = createApiClient(serverUrl, { authScope: scope });
    let retry: ReturnType<typeof setTimeout> | undefined;
    async function checkAccess() {
      if (cancelled || !isAuthScopeCurrent(scope)) return;
      try {
        const status = await client.getAuthStatus();
        if (!cancelled && isAuthScopeCurrent(scope)) {
          setAllowed(planner ? hasPlannerAccess(status.user) : status.user?.isAdmin === true);
        }
      } catch (error) {
        if (cancelled || !isAuthScopeCurrent(scope)) return;
        if (!planner || (error instanceof ApiHttpError && [401, 403].includes(error.status))) {
          setAllowed(false);
          return;
        }
        retry = setTimeout(checkAccess, 5_000);
      }
    }
    void checkAccess();

    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [enabled, jwt, serverUrl, planner]);

  return allowed;
}

export function usePlannerAccess() {
  return useDashboardAccess(true, true);
}

export function hasPlannerAccess(user: { canUsePlanner?: boolean; isAdmin?: boolean } | null) {
  return (user?.canUsePlanner ?? user?.isAdmin) === true;
}
