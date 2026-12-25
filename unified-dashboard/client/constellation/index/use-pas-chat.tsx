import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, useDashboardStore, type ChatSessionStoreScope } from "@seosoyoung/soul-ui";
import { SettingsAlert } from "../../components/config/SettingsListDetail";
import type { PersistentSession } from "../../lib/persistent-sessions";
import { orchestratorSessionProvider } from "../../providers";
import { resolveSessionForOpen } from "../../v3/v3-session-workspace";
import { activateRunSession } from "../../v3/folder-workspace-run-model";
import { usePersistentSessionChat, usePersistentSessionFrame } from "../../v3/use-persistent-session-chat";

export type PasChatState = ReturnType<typeof usePersistentSessionChat>;

export function usePasChat({ resource, email, onConnectionError, isNodeConnected, isMobile, storeScope }: {
  resource: PersistentSession | null;
  email: string | null;
  onConnectionError?: () => void;
  isNodeConnected(nodeId: string): boolean;
  isMobile: boolean;
  storeScope?: ChatSessionStoreScope;
}): PasChatState {
  const { t } = useTranslation();
  const sessionId = resource?.persistent ? resource.session_id : undefined;
  const resourceRef = useRef(resource);
  resourceRef.current = resource;
  const store = storeScope?.store ?? useDashboardStore;
  usePersistentSessionFrame(resource, storeScope);
  const [activatedId, setActivatedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!sessionId) return;
    let current = true;
    setError(null);
    setActivatedId(null);
    const state = store.getState();
    const known = state.activeSessionSummary?.agentSessionId === sessionId
      ? state.activeSessionSummary
      : useDashboardStore.getState().catalog?.sessionList?.find((session) => session.agentSessionId === sessionId);
    void resolveSessionForOpen({
      sessionId,
      knownSession: known,
      fetchSessions: (options) => orchestratorSessionProvider.fetchSessions(options),
    }).then((summary) => {
      if (!current) return;
      if (!summary) throw new Error(t("persistent.session.chatError"));
      activateRunSession(summary, store.getState());
      const settings = resourceRef.current?.settings;
      if (settings) store.getState().setPersistentSessionDisplaySettings(sessionId, settings);
      setActivatedId(sessionId);
    }).catch((caught: unknown) => {
      if (current) setError(caught instanceof Error ? caught.message : String(caught));
    });
    return () => { current = false; };
  }, [sessionId, retry, store, t]);

  useEffect(() => () => {
    const state = store.getState();
    if (sessionId && state.activeSessionKey === sessionId) {
      state.setActiveSessionSummary(null);
      state.setActiveSession(null);
    }
  }, [sessionId, store]);

  const retryOpen = useCallback(() => setRetry((value) => value + 1), []);
  const chat = usePersistentSessionChat({
    sessionId,
    activated: activatedId === sessionId,
    error: Boolean(error),
    errorContent: error ? <SettingsAlert>{error}<div className="flex gap-2"><Button data-testid="persistent-retry" onClick={retryOpen}>{t("persistent.retry")}</Button></div></SettingsAlert> : null,
    loadingLabel: t("persistent.session.chatLoading"),
    // The dock owns a separate transcript and must resume from its own committed events.
    cursorScope: `${storeScope ? "home-pas-dock|" : ""}${window.location.origin}|${email ?? "anonymous"}`,
    onConnectionError,
    isNodeConnected,
    isMobile,
    storeScope,
  });
  const { chatReady, stream, inputDisabled, chatProps } = chat;
  const { status, synchronizedSessionKey, reconnect } = stream;
  const stableStream = useMemo(() => ({ status, synchronizedSessionKey, reconnect }), [status, synchronizedSessionKey, reconnect]);
  const stableChatProps = useMemo(() => chatProps, [
    chatProps.chatInputDisabled,
    chatProps.fileUploadUrl,
    chatProps.historyEnabled,
    chatProps.loadDisplaySettings,
    chatProps.showRuntimeStrips,
    chatProps.transcriptFallbackLayout,
    chatProps.transcriptFallback,
  ]);
  return useMemo(() => ({ chatReady, stream: stableStream, inputDisabled, chatProps: stableChatProps }), [chatReady, stableStream, inputDisabled, stableChatProps]);
}
