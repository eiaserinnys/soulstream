import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useMemo, useState, type RefObject } from "react";
import { ChatView, NoticeInputLinesProvider, ReportTimelineRowProvider, useDashboardStore, type ChatSessionStoreScope, type ReportTimelineAlignmentInset } from "@seosoyoung/soul-ui";
import type { ReportTimelineRowLine } from '../../../packages/wire-schema/src/persistent_report';
import { createPersistentSessionsApi } from "../lib/persistent-sessions";
import { useSearchSessionStore } from "../lib/search-session-store";
import { SearchBand } from "./search/SearchBand";
import { useSearchTextHighlight } from "./search/use-search-text-highlight";
import { ReportTimelineRow } from './ReportTimelineRow';

type PersistentSessionChatViewProps = {
  sessionId: string;
  presentation?: "default" | "manuscript";
  composerAnchorRef?: RefObject<HTMLDivElement | null>;
  storeScope?: ChatSessionStoreScope;
  loadDisplaySettings?: boolean;
  noticeInputLines?: boolean;
} & Omit<NonNullable<Parameters<typeof ChatView>[0]>, "presentation" | "composerAnchorRef">;

export function PersistentSessionChatView({ sessionId, storeScope, loadDisplaySettings = true, noticeInputLines = false, ...props }: PersistentSessionChatViewProps) {
  const { i18n } = useTranslation();
  const api = useMemo(() => createPersistentSessionsApi(fetch, i18n.t), [i18n]);
  const exploration = useSearchSessionStore((state) => state.exploration);
  const openingSessionId = useSearchSessionStore((state) => state.openingSessionId);
  const exploredSessionId = exploration === null
    ? null
    : exploration.context.rows[exploration.context.rowIndex]?.session_id ?? null;
  const showBand = exploredSessionId !== null
    && (exploredSessionId === sessionId || openingSessionId === sessionId);
  const [ring, setRing] = useState<{ el: HTMLElement | null; revision: number }>({ el: null, revision: 0 });
  const handleRingTarget = useCallback((el: HTMLElement | null) => {
    setRing((current) => (current.el === el ? current : { el, revision: current.revision + 1 }));
  }, []);
  useSearchTextHighlight(ring.el, ring.revision);
  const renderReportTimelineRow = useCallback(
    (line: ReportTimelineRowLine, alignmentInset: ReportTimelineAlignmentInset) => (
      <ReportTimelineRow line={line} alignmentInset={alignmentInset} />
    ),
    [],
  );
  const setGlobalDisplaySettings = useDashboardStore((state) => state.setPersistentSessionDisplaySettings);
  const setDisplaySettings = storeScope?.store.getState().setPersistentSessionDisplaySettings
    ?? setGlobalDisplaySettings;
  useEffect(() => {
    if (!loadDisplaySettings) return;
    let active = true;
    const hasSettings = () => (storeScope?.store.getState() ?? useDashboardStore.getState()).persistentSessionDisplaySettings?.sessionId === sessionId;
    if (!hasSettings()) setDisplaySettings(sessionId, null);
    void api.get(sessionId).then(({ session }) => {
      if (!active) return;
      setDisplaySettings(sessionId, session.persistent ? session.settings : null);
    }).catch(() => {
      if (active && !hasSettings()) setDisplaySettings(sessionId, null);
    });
    return () => { active = false; };
  }, [api, loadDisplaySettings, sessionId, setDisplaySettings, storeScope]);
  return <ReportTimelineRowProvider render={renderReportTimelineRow}>
    <NoticeInputLinesProvider enabled={noticeInputLines}>
      <ChatView
        {...props}
        storeScope={storeScope}
        listHeader={showBand ? <SearchBand /> : undefined}
        onFocusRingTarget={showBand ? handleRingTarget : undefined}
      />
    </NoticeInputLinesProvider>
  </ReportTimelineRowProvider>;
}
