import { useEffect } from 'react';
import type { ApiClient } from '../../api/client';
import type { PersistentReportMachineClosed } from '../../../../packages/wire-schema/src/persistent_report';
import { useSessionStore } from '../../store/sessionStore';

const NONE: PersistentReportMachineClosed[] = [];

export function usePersistentMachineClosed(sessionId: string | undefined, api: ApiClient | null): PersistentReportMachineClosed[] {
  const cards = useSessionStore(state => sessionId ? state.persistentMachineClosedBySession[sessionId] ?? NONE : NONE);
  useEffect(() => {
    if (!api || !sessionId) return;
    const start = useSessionStore.getState();
    const baseline = { cards: start.persistentMachineClosedBySession[sessionId], generation: start.scopeGeneration };
    void api.getSessionsByIds([sessionId])
      .then(rows => {
        const closed = rows.find(row => row.agentSessionId === sessionId)?.persistentReportMachineClosed;
        if (closed !== undefined) useSessionStore.getState().applyPersistentMachineClosed(sessionId, closed, baseline);
      })
      .catch(error => console.warn('[PersistentReport] machine-closed load failed:', error));
  }, [api, sessionId]);
  return cards;
}
