import { useCallback, useRef, useState } from "react";
import { useAuth, useBrowserNoticeOpener, useDashboardStore, useNotification, type BrowserNoticeTarget, type SessionSummary } from "@seosoyoung/soul-ui";
import { orchestratorSessionProvider } from "../../providers";
import { resolveSessionForOpen } from "../../v3/v3-session-workspace";
import { openCardAlert, findSessionCardId, useNoticeTargetFocus } from "../../v3/notification-open";
import { useNoticeLookup } from "../../v3/notification-open-feedback";

export interface ConstellationNoticeSelection {
  sessionId: string;
  cardId: string | null;
  summary: SessionSummary;
}

export function useConstellationNoticeOpen({
  onOpen,
  focusAfterDismiss,
}: {
  onOpen(selection: ConstellationNoticeSelection): void;
  focusAfterDismiss(): void;
}) {
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const focusRef = useRef(focusAfterDismiss);
  focusRef.current = focusAfterDismiss;
  const { feedback, track } = useNoticeLookup(() => focusRef.current());
  const [focusSequence, setFocusSequence] = useState(0);

  const openTarget = useCallback(async (target: BrowserNoticeTarget) => {
    if ("cardId" in target) return openCardAlert(target);
    const known = useDashboardStore.getState().catalog?.sessionList?.find((session) => session.agentSessionId === target.sessionId);
    const session = await resolveSessionForOpen({
      sessionId: target.sessionId,
      knownSession: known,
      fetchSessions: (options) => orchestratorSessionProvider.fetchSessions(options),
    });
    if (!session) return false;
    const cardId = await findSessionCardId(session);
    onOpenRef.current({ sessionId: session.agentSessionId, cardId: cardId ?? null, summary: session });
    setFocusSequence((value) => value + 1);
    return true;
  }, []);

  const openNotice = useCallback((target: BrowserNoticeTarget) => track(() => openTarget(target)), [openTarget, track]);
  useBrowserNoticeOpener(openNotice);
  const { user } = useAuth();
  useNotification(true, user?.email);
  useNoticeTargetFocus(focusSequence, () => (
    document.querySelector<HTMLElement>('[data-testid="ci-session-chat"] textarea:not(:disabled)')
    ?? document.querySelector<HTMLElement>('[data-testid="ci-session-chat"] button')
  ));

  return { feedback };
}
