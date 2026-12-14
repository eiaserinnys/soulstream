import { useEffect, useMemo } from "react";
import { createChatSessionStore, useSessionProvider, type ChatSessionStoreScope, type SessionProviderConnectionStatus, type SessionSummary } from "@seosoyoung/soul-ui";
import { orchestratorSessionProvider } from "../../providers";

export interface ScopedSessionChat {
  scope: ChatSessionStoreScope;
  status: SessionProviderConnectionStatus;
  synchronizedSessionKey: string | null;
  reconnect(): void;
}

export function useScopedSessionChat({
  sessionId,
  summary,
  email,
  onConnectionError,
}: {
  sessionId: string | null;
  summary: SessionSummary | null;
  email: string | null;
  onConnectionError?: () => void;
}): ScopedSessionChat | null {
  const scope = useMemo(() => sessionId ? createChatSessionStore(sessionId) : null, [sessionId]);
  useEffect(() => {
    if (!scope || !summary || summary.agentSessionId !== sessionId) return;
    scope.store.getState().setActiveSessionSummary(summary);
  }, [scope, sessionId, summary]);
  const stream = useSessionProvider({
    sessionKey: sessionId,
    store: scope?.store,
    active: Boolean(scope),
    getSessionProvider: () => orchestratorSessionProvider,
    cursorScope: `${window.location.origin}|${email ?? "anonymous"}`,
    onConnectionError,
  });
  if (!scope) return null;
  return {
    scope,
    status: stream.status,
    synchronizedSessionKey: stream.synchronizedSessionKey ?? null,
    reconnect: stream.reconnect,
  };
}
