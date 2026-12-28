import { useEffect, useState } from 'react';
import { createApiClient } from '../../api/client';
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
    createApiClient(serverUrl, { authScope: scope })
      .getAuthStatus()
      .then((status) => {
        if (!cancelled && isAuthScopeCurrent(scope)) {
          setAllowed(planner ? hasPlannerAccess(status.user) : status.user?.isAdmin === true);
        }
      })
      .catch(() => {
        if (!cancelled && isAuthScopeCurrent(scope)) setAllowed(false);
      });

    return () => {
      cancelled = true;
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
