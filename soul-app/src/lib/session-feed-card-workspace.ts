import { createApiClient } from '../api/client';
import { translate } from '../i18n/appI18n';
import { useSessionStore } from '../store/sessionStore';
import { useUIStore } from '../store/uiStore';
import { captureAuthScope, isAuthScopeCurrent } from './auth-scope';
import { cardErrorText } from './card-server-error';
import {
  cancelPlannerSessionWorkspaceOpen,
  openPlannerSessionWorkspace,
} from './planner-folder-workspace';

let requestSequence = 0;

/** Resolve a feed session's card before using the existing folder or standalone opener. */
export async function openFeedSessionCardWorkspace(
  sessionId: string,
  focusEventId?: number | null,
  storyOpenRequestId?: number | null,
): Promise<boolean> {
  const sequence = ++requestSequence;
  cancelPlannerSessionWorkspaceOpen();
  const scope = captureAuthScope();
  if (!scope.serverUrl) {
    useUIStore.getState().openSessionResolutionError(
      sessionId,
      focusEventId ?? null,
      translate('app-cards:error.noServer'),
      false,
      storyOpenRequestId,
    );
    return false;
  }

  useUIStore.getState().openResolvingSessionOverlay(sessionId, focusEventId, storyOpenRequestId);
  const client = createApiClient(scope.serverUrl, { authScope: scope });
  try {
    const sessions = await client.getSessionsByIds([sessionId]);
    if (sequence !== requestSequence || !isAuthScopeCurrent(scope)) return false;
    useSessionStore.getState().mergeSessions(sessions);
    const session = sessions.find((item) => item.agentSessionId === sessionId);
    let cardId = session?.cardId ?? null;
    if (!cardId) {
      const { cards } = await client.listCards(undefined, { includeCompleted: true });
      if (sequence !== requestSequence || !isAuthScopeCurrent(scope)) return false;
      cardId = cards.find((card) => card.assigneeSessionId === sessionId)?.id ?? null;
    }

    if (cardId) {
      useUIStore.getState().openCardOverlay(cardId, sessionId);
      return true;
    }

    useUIStore.getState().clearCardOverlay();
    return openPlannerSessionWorkspace(sessionId, focusEventId, storyOpenRequestId, 'feed');
  } catch (error) {
    if (sequence !== requestSequence || !isAuthScopeCurrent(scope)) return false;
    const detail = cardErrorText(error);
    useUIStore.getState().openSessionResolutionError(
      sessionId,
      focusEventId ?? null,
      translate('app-cards:error.sessionCardLookup', { detail }),
      false,
      storyOpenRequestId,
    );
    return false;
  }
}
