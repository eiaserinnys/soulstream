import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useMemo, type RefObject } from "react";
import { ChatView, ReportTimelineRowProvider, useDashboardStore, type ChatSessionStoreScope, type ReportTimelineAlignmentInset } from "@seosoyoung/soul-ui";
import type { ReportTimelineRowLine } from '../../../packages/wire-schema/src/persistent_report';
import { createPersistentSessionsApi } from "../lib/persistent-sessions";
import { ReportTimelineRow } from './ReportTimelineRow';

type PersistentSessionChatViewProps = {
  sessionId: string;
  presentation?: "default" | "manuscript";
  composerAnchorRef?: RefObject<HTMLDivElement | null>;
  storeScope?: ChatSessionStoreScope;
  loadDisplaySettings?: boolean;
} & Omit<NonNullable<Parameters<typeof ChatView>[0]>, "presentation" | "composerAnchorRef">;

export function PersistentSessionChatView({ sessionId, storeScope, loadDisplaySettings = true, ...props }: PersistentSessionChatViewProps) {
  const { i18n } = useTranslation();
  const api = useMemo(() => createPersistentSessionsApi(fetch, i18n.t), [i18n]);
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
    const reportBaseline = useDashboardStore.getState().persistentReports[sessionId];
    void api.get(sessionId).then(({ session }) => {
      if (!active) return;
      setDisplaySettings(sessionId, session.persistent ? session.settings : null);
      if (session.persistent_report !== undefined) useDashboardStore.getState().setPersistentReport(sessionId, session.persistent_report, { current: reportBaseline });
    }).catch(() => {
      if (active && !hasSettings()) setDisplaySettings(sessionId, null);
    });
    return () => { active = false; };
  }, [api, loadDisplaySettings, sessionId, setDisplaySettings, storeScope]);
  return <ReportTimelineRowProvider render={renderReportTimelineRow}>
    <ChatView {...props} storeScope={storeScope} />
  </ReportTimelineRowProvider>;
}
