import { useCallback, useEffect, useLayoutEffect } from "react";
import { useDashboardStore, useSessionProvider, type SessionSummary } from "@seosoyoung/soul-ui";
import type { PersistentSession } from "../../lib/persistent-sessions";
import { orchestratorSessionProvider } from "../../providers";
import { resolveSessionForOpen } from "../../v3/v3-session-workspace";
import { activateRunSession } from "../../v3/folder-workspace-run-model";

export interface PasChatState {
  chatReady: boolean;
  streamStatus: string;
  reconnect(): void;
}

export function usePasChat({
  resource,
  email,
  onConnectionError,
}: {
  resource: PersistentSession | null;
  email: string | null;
  onConnectionError?: () => void;
}): PasChatState {
  const sessionId = resource?.persistent ? resource.session_id : null;
  const prepareFrame = useCallback((target: PersistentSession) => {
    const state = useDashboardStore.getState();
    if (state.activeSessionKey === target.session_id && state.persistentSessionDisplaySettings?.sessionId === target.session_id) return;
    state.setActiveSessionSummary(null);
    state.setActiveSession(target.session_id);
    state.setPersistentSessionDisplaySettings(target.session_id, target.settings);
  }, []);
  useLayoutEffect(() => {
    if (resource?.persistent) prepareFrame(resource);
  }, [prepareFrame, resource]);

  useEffect(() => {
    if (!resource?.persistent) return;
    let current = true;
    const state = useDashboardStore.getState();
    const known = state.activeSessionSummary?.agentSessionId === resource.session_id
      ? state.activeSessionSummary
      : state.catalog?.sessionList?.find((session) => session.agentSessionId === resource.session_id);
    void resolveSessionForOpen({
      sessionId: resource.session_id,
      knownSession: known,
      fetchSessions: (options) => orchestratorSessionProvider.fetchSessions(options),
    }).then((summary: SessionSummary | null) => {
      if (!current || !summary) return;
      activateRunSession(summary, useDashboardStore.getState());
    }).catch(() => undefined);
    return () => { current = false; };
  }, [resource]);

  const activeSessionKey = useDashboardStore((state) => state.activeSessionKey);
  const activeSessionSummary = useDashboardStore((state) => state.activeSessionSummary);
  const stream = useSessionProvider({
    sessionKey: sessionId,
    active: Boolean(sessionId),
    getSessionProvider: () => orchestratorSessionProvider,
    cursorScope: `${window.location.origin}|${email ?? "anonymous"}`,
    onConnectionError,
  });

  useEffect(() => () => {
    const state = useDashboardStore.getState();
    if (sessionId && state.activeSessionKey === sessionId) {
      state.setActiveSessionSummary(null);
      state.setActiveSession(null);
    }
  }, [sessionId]);

  return {
    chatReady: Boolean(sessionId && activeSessionKey === sessionId && activeSessionSummary?.agentSessionId === sessionId),
    streamStatus: stream.status,
    reconnect: stream.reconnect,
  };
}
