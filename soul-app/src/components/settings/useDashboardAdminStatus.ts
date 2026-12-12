import { useEffect, useState } from 'react';
import { createApiClient } from '../../api/client';
import { captureAuthScope, isAuthScopeCurrent } from '../../lib/auth-scope';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';

/** `null` while the server has not answered yet. */
export function useDashboardAdminStatus(enabled = true): boolean | null {
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const jwt = useAuthStore((state) => state.jwt);
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    const signedIn = enabled && serverUrl && jwt;
    setIsAdmin(signedIn ? null : false);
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
          setIsAdmin(status.user?.isAdmin === true);
        }
      })
      .catch(() => {
        if (!cancelled && isAuthScopeCurrent(scope)) setIsAdmin(false);
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, jwt, serverUrl]);

  return isAdmin;
}
