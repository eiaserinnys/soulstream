import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { actionFailureMessage } from "../../lib/action-failure";
import type { useUiEventTracker } from "../../lib/ui-events";

class InterruptHttpError extends Error {
  constructor(readonly status: number, readonly body: string) {
    super(`interrupt failed: HTTP ${status}`);
    this.name = "InterruptHttpError";
  }
}

export function useSessionInterrupt(
  sessionId: string | null,
  running: boolean,
  trackUiEvent: ReturnType<typeof useUiEventTracker>,
) {
  const { t } = useTranslation();
  const [stoppingSessionId, setStoppingSessionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stopping = sessionId !== null && stoppingSessionId === sessionId;

  useEffect(() => {
    if (!running) setStoppingSessionId(null);
  }, [running]);

  const clearError = useCallback(() => setError(null), []);

  const interrupt = useCallback(async () => {
    if (!sessionId || stopping) return;
    setError(null);
    setStoppingSessionId(sessionId);
    const flowId = globalThis.crypto.randomUUID();
    const startedAt = Date.now();
    const target = { kind: "session", id: sessionId } as const;
    const finish = (status: "ok" | "error") => trackUiEvent("action_end", {
      flowId,
      target,
      attrs: { action: "session_interrupt", status, durationMs: Date.now() - startedAt },
    });
    trackUiEvent("action_start", { flowId, target, attrs: { action: "session_interrupt" } });
    try {
      const response = await fetch(
        `/api/sessions/${encodeURIComponent(sessionId)}/interrupt`,
        { method: "POST", credentials: "include" },
      );
      if (!response.ok && response.status !== 409) {
        throw new InterruptHttpError(response.status, await response.text().catch(() => ""));
      }
      finish("ok");
    } catch (failure) {
      finish("error");
      setStoppingSessionId(null);
      setError(actionFailureMessage(
        "interrupt",
        failure instanceof InterruptHttpError ? { status: failure.status, body: failure.body } : {},
        t,
      ));
    }
  }, [sessionId, stopping, t, trackUiEvent]);

  return { stopping, error, clearError, interrupt };
}
