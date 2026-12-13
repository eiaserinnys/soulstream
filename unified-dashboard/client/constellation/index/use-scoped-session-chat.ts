import { useEffect, useMemo } from "react";
import { createChatSessionStore, useSessionProvider, type ChatSessionStoreScope, type SessionSummary } from "@seosoyoung/soul-ui";
import { orchestratorSessionProvider } from "../../providers";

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
}): ChatSessionStoreScope | null {
  const scope = useMemo(() => sessionId ? createChatSessionStore(sessionId) : null, [sessionId]);
  useEffect(() => {
    if (!scope || !summary || summary.agentSessionId !== sessionId) return;
    scope.store.getState().setActiveSessionSummary(summary);
  }, [scope, sessionId, summary]);
  useSessionProvider({
    sessionKey: sessionId,
    store: scope?.store,
    active: Boolean(scope),
    getSessionProvider: () => orchestratorSessionProvider,
    cursorScope: `${window.location.origin}|${email ?? "anonymous"}`,
    onConnectionError,
  });
  return scope;
}
