import { useEffect } from "react";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { useSearchSessionStore } from "../../lib/search-session-store";

export function useSearchExplorationLifecycle(activeSessionKey: string | null): void {
  const openingSessionId = useSearchSessionStore((state) => state.openingSessionId);
  useEffect(() => {
    if (activeSessionKey === null) return;
    const exploration = useSearchSessionStore.getState().exploration;
    if (exploration === null) return;
    const sessionId = exploration.context.rows[exploration.context.rowIndex]?.session_id ?? null;
    if (sessionId === null || sessionId === activeSessionKey) return;
    // 결과를 여는 중인 세션으로 옮겨 가는 동안에는 탐색을 끝내지 않는다.
    if (openingSessionId === activeSessionKey) return;
    useSearchSessionStore.getState().endExploration();
    useDashboardStore.getState().clearFocusHighlight();
  }, [activeSessionKey, openingSessionId]);
}
