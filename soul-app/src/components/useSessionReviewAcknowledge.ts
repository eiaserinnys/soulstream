import { useCallback, useRef, useState } from 'react';
import { createApiClient } from '../api/client';
import { translate } from '../i18n/appI18n';
import { useSessionStore } from '../store/sessionStore';
import { useSettingsStore } from '../store/settingsStore';
import { useAppNoticeStore } from '../store/appNoticeStore';
import {
  setPlannerProjectionForScope,
  usePlannerStore,
} from '../store/plannerStore';
import {
  acknowledgeFolderSessionProjection,
  capturePlannerProjection,
} from '../lib/planner-mutation-projection';
import {
  captureAuthScope,
  isAuthScopeCurrent,
  useAuthScopeGeneration,
} from '../lib/auth-scope';

export function useSessionReviewAcknowledge(sessionId: string) {
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const scopeGeneration = useAuthScopeGeneration();
  const showNotice = useAppNoticeStore((state) => state.showNotice);
  const inFlightRef = useRef(false);
  const [inFlight, setInFlight] = useState(false);

  const acknowledge = useCallback(async () => {
    if (inFlightRef.current) return;
    if (!serverUrl) {
      showNotice({
        title: translate('app-sessions:reviewAcknowledge.networkError'),
        message: translate('app-sessions:reviewAcknowledge.checkConnection'),
        tone: 'error',
      });
      return;
    }

    inFlightRef.current = true;
    setInFlight(true);
    const scope = captureAuthScope();
    try {
      const api = createApiClient(serverUrl, { authScope: scope });
      const result = await api.acknowledgeSessionReview(sessionId);
      if (!isAuthScopeCurrent(scope)) return;
      if (result.kind === 'server_error') {
        showNotice({
          title: translate('app-sessions:reviewAcknowledge.failed'),
          message: `${result.code}: ${result.message}`,
          tone: 'error',
        });
        return;
      }
      useSessionStore.getState().updateSession(sessionId, {
        reviewRequired: true,
        reviewState: 'acknowledged',
      });
      setPlannerProjectionForScope(scope.generation, acknowledgeFolderSessionProjection(
        capturePlannerProjection(usePlannerStore.getState()),
        sessionId,
      ));
      showNotice({
        title: translate('sessions:acknowledgeReview'),
        message: translate(result.kind === 'acknowledged'
          ? 'app-sessions:reviewAcknowledge.acknowledged'
          : 'app-sessions:reviewAcknowledge.alreadyAcknowledged'),
        tone: 'success',
      });
    } catch {
      showNotice({
        title: translate('app-sessions:reviewAcknowledge.networkError'),
        message: translate('app-sessions:reviewAcknowledge.checkConnection'),
        tone: 'error',
      });
    } finally {
      inFlightRef.current = false;
      setInFlight(false);
    }
  }, [scopeGeneration, serverUrl, sessionId, showNotice]);

  return { acknowledge, inFlight };
}
