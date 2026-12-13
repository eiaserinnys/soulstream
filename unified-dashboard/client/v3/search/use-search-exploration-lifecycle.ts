import { useEffect } from "react";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { useSearchSessionStore } from "../../lib/search-session-store";

export function useSearchExplorationLifecycle(activeSessionKey: string | null): void {
  useEffect(() => {
    if (activeSessionKey === null) return;
    const exploration = useSearchSessionStore.getState().exploration;
    if (exploration === null) return;
    const sessionId = exploration.context.rows[exploration.context.rowIndex]?.session_id ?? null;
    if (sessionId === null || sessionId === activeSessionKey) return;
    useSearchSessionStore.getState().endExploration();
    useDashboardStore.getState().clearFocusHighlight();
  }, [activeSessionKey]);
}
