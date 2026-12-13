import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDashboardStore, type BrowserNoticeTarget, type SessionSummary } from "@seosoyoung/soul-ui";
import { cardRequest } from "@seosoyoung/soul-ui/cards/card-api";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { navigateDashboard } from "../dashboard-navigation";
import { orchestratorSessionProvider } from "../providers";
import { useCardNavigation } from "./card-navigation";
import { activateRunSession } from "./folder-workspace-run-model";
import type { MobilePlannerTab } from "./mobile-planner-state";
import { errorText } from "./v3-dashboard-utils";
import { getV3InvalidationSnapshot, selectV3InvalidationKey } from "./v3-live-invalidation-plane";
import { resolveSessionForOpen } from "./v3-session-workspace";

let pendingCardBoardSession: string | null = null;

export function requestCardBoardSessionOpen(sessionId: string): void {
  pendingCardBoardSession = sessionId;
}

export function takeCardBoardSessionOpen(): string | null {
  const pending = pendingCardBoardSession;
  pendingCardBoardSession = null;
  return pending;
}

function knownSession(sessionId: string): SessionSummary | undefined {
  return useDashboardStore.getState().catalog?.sessionList?.find((session) => session.agentSessionId === sessionId);
}

async function resolveNoticeSession(sessionId: string): Promise<SessionSummary | null> {
  return resolveSessionForOpen({
    sessionId,
    knownSession: knownSession(sessionId),
    fetchSessions: (options) => orchestratorSessionProvider.fetchSessions(options),
  });
}

export async function findSessionCardId(session: SessionSummary): Promise<string | undefined> {
  const store = useCardStore.getState();
  const snapshot = getV3InvalidationSnapshot();
  store.observeReplay(snapshot.sources.replay);
  const scopeRevision = selectV3InvalidationKey(snapshot, ["folder", "catalog", "replay"]);
  const cached = Object.values(store.byId).find((card) =>
    card.assigneeSessionId === session.agentSessionId && !card.archived && store.isCardInSyncedGlobalList(card.id, scopeRevision));
  return session.cardId || cached?.id || (await cardRequest<{ cards: CardRow[] }>(
    `/api/cards?${new URLSearchParams({ includeCompleted: "true" })}`,
  )).cards.find((card) => card.assigneeSessionId === session.agentSessionId)?.id;
}

function cardBoardReturnTab(tab: MobilePlannerTab): MobilePlannerTab {
  return tab === "chat" || tab === "task" ? "today" : tab;
}

export function useNoticeTargetFocus(sequence: number, resolve: () => HTMLElement | null): void {
  const resolveRef = useRef(resolve);
  useEffect(() => { resolveRef.current = resolve; });
  useEffect(() => {
    if (!sequence) return;
    let frame = 0;
    let attempts = 0;
    const focus = () => {
      const target = resolveRef.current();
      if (target) { target.focus({ preventScroll: true }); return; }
      if (++attempts < 60) frame = requestAnimationFrame(focus);
    };
    frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, [sequence]);
}

export interface CardBoardNoticeOpenOptions {
  mobileMode: boolean;
  mobileTab: MobilePlannerTab;
  setMobileTab(tab: MobilePlannerTab): void;
  setChatOpen(open: boolean): void;
  clearFolder(): void;
  notify(message: string): void;
}

export function useCardBoardNoticeOpen(options: CardBoardNoticeOpenOptions) {
  const { t } = useTranslation();
  const optionsRef = useRef(options);
  useEffect(() => { optionsRef.current = options; });
  const returnTabRef = useRef<MobilePlannerTab | null>(null);
  const noticeTargetRef = useRef<{ cardId: string | null; sessionId: string } | null>(null);
  const [focusSequence, setFocusSequence] = useState(0);

  const rememberReturnTab = useCallback((tab: MobilePlannerTab) => {
    if (returnTabRef.current === null) returnTabRef.current = cardBoardReturnTab(tab);
  }, []);

  const consumeReturnTab = useCallback((fallback: MobilePlannerTab) => {
    const remembered = returnTabRef.current;
    returnTabRef.current = null;
    return remembered ?? fallback;
  }, []);

  const takeNoticeClose = useCallback((cardId: string | null | undefined, sessionId: string | null | undefined) => {
    const target = noticeTargetRef.current;
    noticeTargetRef.current = null;
    return Boolean(target && sessionId && target.sessionId === sessionId && target.cardId === (cardId ?? null));
  }, []);

  const openNotice = useCallback(async (target: BrowserNoticeTarget) => {
    const current = optionsRef.current;
    let session: SessionSummary | null;
    try {
      session = await resolveNoticeSession(target.sessionId);
    } catch (error) {
      current.notify(t("sessions.openSessionError", { detail: errorText(error) }));
      return;
    }
    if (!session) {
      current.notify(t("sessions.selectedSessionMissing"));
      return;
    }
    let cardId: string | undefined;
    try {
      cardId = await findSessionCardId(session);
    } catch (error) {
      current.notify(t("sessions.linkedCardError", { detail: errorText(error) }));
      return;
    }

    rememberReturnTab(current.mobileTab);
    const store = useDashboardStore.getState();
    useCardNavigation.getState().close();
    current.clearFolder();
    current.setChatOpen(false);
    activateRunSession(session, {
      setActiveSessionSummary: store.setActiveSessionSummary,
      setActiveSession: store.setActiveSession,
      setActiveTab: store.setActiveTab,
    });
    store.setFocusEventId(null, session.agentSessionId);
    if (cardId) useCardNavigation.getState().open(cardId, "overlay", null, session.agentSessionId);
    current.setChatOpen(true);
    if (current.mobileMode) current.setMobileTab("chat");
    noticeTargetRef.current = { cardId: cardId ?? null, sessionId: session.agentSessionId };
    setFocusSequence((value) => value + 1);
  }, [rememberReturnTab, t]);

  return { openNotice, rememberReturnTab, consumeReturnTab, focusSequence, takeNoticeClose };
}

export interface PersistentNoticeOpenOptions {
  persistentSessionIds: ReadonlySet<string>;
  sessionId: string;
  mobileMode: boolean;
  setMobileTab(tab: MobilePlannerTab): void;
  showCard(cardId: string, sessionId: string): void;
}

export function usePersistentNoticeOpen(options: PersistentNoticeOpenOptions) {
  const optionsRef = useRef(options);
  useEffect(() => { optionsRef.current = options; });
  const noticeTargetRef = useRef<{ cardId: string; sessionId: string } | null>(null);
  const [focusSequence, setFocusSequence] = useState(0);

  const takeNoticeClose = useCallback((cardId: string | null | undefined, sessionId: string | null | undefined) => {
    const target = noticeTargetRef.current;
    noticeTargetRef.current = null;
    return Boolean(target && sessionId && target.sessionId === sessionId && target.cardId === (cardId ?? null));
  }, []);

  const openNotice = useCallback(async (target: BrowserNoticeTarget) => {
    const current = optionsRef.current;
    let session: SessionSummary | null = null;
    let cardId: string | undefined;
    try {
      session = await resolveNoticeSession(target.sessionId);
      if (session) cardId = await findSessionCardId(session);
    } catch {
      session = null;
    }

    if (session && cardId) {
      current.showCard(cardId, target.sessionId);
      noticeTargetRef.current = { cardId, sessionId: target.sessionId };
      setFocusSequence((value) => value + 1);
      if (current.mobileMode) current.setMobileTab("chat");
      return;
    }
    if (session && current.persistentSessionIds.has(target.sessionId)) {
      if (target.sessionId !== current.sessionId) navigateDashboard(`/persistent/${encodeURIComponent(target.sessionId)}`);
      return;
    }
    requestCardBoardSessionOpen(target.sessionId);
    navigateDashboard("/");
  }, []);

  return { openNotice, focusSequence, takeNoticeClose };
}
