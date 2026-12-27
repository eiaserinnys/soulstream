import { useCallback, useEffect, useRef, useState } from "react";
import { useNoticeLookup } from "./notification-open-feedback";
import { useDashboardStore, type BrowserNoticeTarget, type SessionSummary } from "@seosoyoung/soul-ui";
import { cardRequest } from "@seosoyoung/soul-ui/cards/card-api";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { navigateDashboard } from "../dashboard-navigation";
import { orchestratorSessionProvider } from "../providers";
import { useCardNavigation } from "./card-navigation";
import { activateRunSession } from "./folder-workspace-run-model";
import type { MobilePlannerTab } from "./mobile-planner-state";

import { getV3InvalidationSnapshot, selectV3InvalidationKey } from "./v3-live-invalidation-plane";
import { resolveSessionForOpen } from "./v3-session-workspace";

export function openCardAlert(target: Extract<BrowserNoticeTarget, { cardId: string }>) {
  useCardNavigation.getState().open(target.cardId, "overlay", target.questionId ?? null);
  if (window.location.pathname !== "/") navigateDashboard("/");
  return true;
}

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
  restoreFolder?(): void;
  openSession(session: SessionSummary): Promise<boolean>;
  focusMain(trigger?: HTMLElement | null): void;
}

export function useCardBoardNoticeOpen(options: CardBoardNoticeOpenOptions) {
  const trigger = useRef<HTMLElement | null>(null);
  const optionsRef = useRef(options);
  useEffect(() => { optionsRef.current = options; });
  const { feedback, track } = useNoticeLookup((lookupTrigger) => optionsRef.current.focusMain(lookupTrigger));
  const returnTabRef = useRef<{ tab: MobilePlannerTab; restoreFolder?: () => void } | null>(null);
  const noticeTargetRef = useRef<{ cardId: string | null; sessionId: string } | null>(null);
  const [focusSequence, setFocusSequence] = useState(0);

  const rememberReturnTab = useCallback(({ mobileMode, mobileTab, restoreFolder }: CardBoardNoticeOpenOptions) => {
    if (!mobileMode || returnTabRef.current) return;
    returnTabRef.current = {
      tab: mobileTab === "chat" ? "today" : mobileTab,
      restoreFolder: mobileTab === "task" ? restoreFolder : undefined,
    };
  }, []);

  const consumeReturnTab = useCallback((fallback: MobilePlannerTab) => {
    const remembered = returnTabRef.current;
    returnTabRef.current = null;
    remembered?.restoreFolder?.();
    return remembered?.tab ?? fallback;
  }, []);

  const takeNoticeClose = useCallback((cardId: string | null | undefined, sessionId: string | null | undefined) => {
    const target = noticeTargetRef.current;
    if (!target || target.sessionId !== sessionId || target.cardId !== (cardId ?? null)) return false;
    noticeTargetRef.current = null;
    return true;
  }, []);

  const markSession = useCallback((session: SessionSummary, row: HTMLElement | null, origin = optionsRef.current) => {
    rememberReturnTab(origin);
    trigger.current = row;
    noticeTargetRef.current = { cardId: null, sessionId: session.agentSessionId };
    if (optionsRef.current.mobileMode) optionsRef.current.setMobileTab("chat");
    setFocusSequence((value) => value + 1);
  }, [rememberReturnTab]);

  const closeSession = useCallback(() => {
    const store = useDashboardStore.getState();
    if (!takeNoticeClose(null, store.activeSessionKey)) return false;
    const current = optionsRef.current;
    current.setChatOpen(false);
    current.clearFolder();
    store.setActiveSessionSummary(null);
    store.setActiveSession(null);
    current.setMobileTab(consumeReturnTab("today"));
    current.focusMain(trigger.current);
    return true;
  }, [consumeReturnTab, takeNoticeClose]);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing &&
          noticeTargetRef.current?.cardId === null && closeSession()) event.preventDefault();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [closeSession]);

  const openTarget = useCallback(async (target: BrowserNoticeTarget) => {
    const current = optionsRef.current;
    if ("cardId" in target) {
      rememberReturnTab(current);
      current.clearFolder();
      current.setChatOpen(false);
      if (current.mobileMode) current.setMobileTab("today");
      return openCardAlert(target);
    }
    const session = await resolveNoticeSession(target.sessionId);
    if (!session) return false;
    const cardId = await findSessionCardId(session);
    if (!cardId) {
      useCardNavigation.getState().close();
      if (!await optionsRef.current.openSession(session)) return false;
      useDashboardStore.getState().setFocusEventId(null, session.agentSessionId);
      markSession(session, null, current);
      return true;
    }
    rememberReturnTab(current);
    const store = useDashboardStore.getState();
    current.clearFolder();
    activateRunSession(session, store);
    store.setFocusEventId(null, session.agentSessionId);
    useCardNavigation.getState().open(cardId, "overlay", null, session.agentSessionId);
    current.setChatOpen(true);
    if (current.mobileMode) current.setMobileTab("chat");
    noticeTargetRef.current = { cardId, sessionId: session.agentSessionId };
    setFocusSequence((value) => value + 1);
    return true;
  }, [markSession, rememberReturnTab]);

  const openNotice = useCallback((target: BrowserNoticeTarget) => track(() => openTarget(target)), [openTarget, track]);

  return { sessionOpen: noticeTargetRef.current?.cardId === null, openNotice, markSession, closeSession, consumeReturnTab, focusSequence, takeNoticeClose, feedback, trackLookup: track };
}

export interface PersistentNoticeOpenOptions {
  persistentSessionIds: ReadonlySet<string>;
  sessionId: string;
  mobileMode: boolean;
  setMobileTab(tab: MobilePlannerTab): void;
  showCard(cardId: string, sessionId: string): void;
  focusMain(): void;
}

export function usePersistentNoticeOpen(options: PersistentNoticeOpenOptions) {
  const optionsRef = useRef(options);
  useEffect(() => { optionsRef.current = options; });
  const { feedback, track } = useNoticeLookup(() => optionsRef.current.focusMain());
  const noticeTargetRef = useRef<{ cardId: string; sessionId: string } | null>(null);
  const [focusSequence, setFocusSequence] = useState(0);

  const takeNoticeClose = useCallback((cardId: string | null | undefined, sessionId: string | null | undefined) => {
    const target = noticeTargetRef.current;
    if (!target || target.sessionId !== sessionId || target.cardId !== (cardId ?? null)) return false;
    noticeTargetRef.current = null;
    return true;
  }, []);

  const openTarget = useCallback(async (target: BrowserNoticeTarget) => {
    if ("cardId" in target) return openCardAlert(target);
    const session = await resolveNoticeSession(target.sessionId);
    if (!session) return false;
    const cardId = await findSessionCardId(session);
    const current = optionsRef.current;
    if (cardId) {
      current.showCard(cardId, target.sessionId);
      noticeTargetRef.current = { cardId, sessionId: target.sessionId };
      setFocusSequence((value) => value + 1);
      if (current.mobileMode) current.setMobileTab("chat");
      return true;
    }
    if (current.persistentSessionIds.has(target.sessionId)) {
      if (target.sessionId !== current.sessionId) navigateDashboard(`/persistent/${encodeURIComponent(target.sessionId)}`);
      return true;
    }
    requestCardBoardSessionOpen(target.sessionId);
    navigateDashboard("/");
    return true;
  }, []);

  const openNotice = useCallback((target: BrowserNoticeTarget) => track(() => openTarget(target)), [openTarget, track]);

  return { openNotice, focusSequence, takeNoticeClose, feedback };
}
