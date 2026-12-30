import { useAiLiveness } from "./useAiLiveness";
import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Button, DashboardIconCap, FrameLoading, FrameNotice, LiquidGlassProvider, PersistentSessionPortraitIcon, PersistentSessionPortraitOffIcon, SwayCharacter, consumeBootstrapSection, initTheme, nextUsageSummaryNodeId, peekBootstrapSection, useAgentPortraitSync, useAuth, useBrowserNoticeOpener, useDashboardStore, useInitialCatalogLoad, useIsMobile, useNotification, useUserPreferencesSync, type SessionSummary } from '@seosoyoung/soul-ui';
import { ArrowLeft, CheckCheck, FolderOpen, ListTodo, X } from 'lucide-react';
import { usePersistentSessionDetailsController } from '../components/PersistentSessionDetails';
import { usePersistentSessionGeometry } from './use-persistent-session-geometry';
import { navigateDashboard } from '../dashboard-navigation';
import { ConfigModal } from '../components/ConfigModal';
import { SettingsAlert } from '../components/config/SettingsListDetail';
import { createPersistentSessionsApi, type PersistentSessionList } from '../lib/persistent-sessions';
import { startAgentCharacterSync, useAgentCharacterStore } from '../lib/agent-character-store';
import { readPersistentSessionDevicePreferences, setPersistentSessionLastSessionId, setPersistentSessionShowWeeklyUsage, setPersistentSessionWeeklyUsageNodeSelection } from '../lib/persistent-session-device-preferences';
import { orchestratorSessionProvider } from '../providers';
import { useNodes } from '../hooks/useNodes';
import { useSessionNodeConnectivity } from './use-session-node-connectivity';
import { useV3LiveDataPlane } from './use-v3-live-data-plane';
import { resolveSessionForOpen } from './v3-session-workspace';
import { activateRunSession } from './folder-workspace-run-model';
import { PersistentSessionChatView } from './PersistentSessionChatView';
import { PersistentSessionEmptyState } from './PersistentSessionEmptyState';
import { V3GlobalToolbar } from './V3GlobalToolbar';
import { PersistentSessionChoiceRow, PersistentSessionSwitch } from './PersistentSessionEntry';
import { PersistentSessionTaskList } from './PersistentSessionTaskList';
import { usePersistentSessionChat, usePersistentSessionFrame } from './use-persistent-session-chat';
import { usePersistentSessionCard } from './use-persistent-session-card';
import { usePersistentSessionFiles, usePersistentSessionSaved, usePersistentSessionUnread } from './use-persistent-session-screen-parts';
import { useCardDeskList } from './use-card-desk-list';
import { useNoticeTargetFocus, usePersistentNoticeOpen } from './notification-open';
import { PersistentCardNotice } from './PersistentCardNotice';
import { PersistentSessionWeeklyUsage } from './PersistentSessionWeeklyUsage';
import { useUsageSummary } from '../hooks/useUsageSummary';
import { CardWorkspace } from './CardWorkspace';
import { useMobilePlannerMode } from './MobilePlannerTabs';
import type { MobilePlannerTab } from './mobile-planner-state';
import type { CardSessionSelection } from './CardSessionHistory';
import { InternalLinkViewers } from './InternalLinkViewers';
import { SessionFilesPane } from './SessionFilesPanel';
import { useRegisterDashboardLinkOpeners } from './DashboardInternalLinks';
import { V3_CARD_GAP_PX, V3_PANEL_GAP_PX, V3_OUTER_INSET_PX } from './v3-layout-metrics';
import './v3-dashboard-styles';
import './persistent-session-screen.css';

const shellStyle = {
  '--v3-card-gap': `${V3_CARD_GAP_PX}px`,
  '--v3-panel-gap': `${V3_PANEL_GAP_PX}px`,
  '--v3-outer-inset': `${V3_OUTER_INSET_PX}px`,
} as CSSProperties;

function applyPersistentReports(result: PersistentSessionList, reportBaseline: ReturnType<typeof useDashboardStore.getState>['persistentReports']) {
  for (const resource of result.sessions) {
    if (resource.persistent_report !== undefined) useDashboardStore.getState().setPersistentReport(resource.session_id, resource.persistent_report, { current: reportBaseline[resource.session_id] });
  }
  return result;
}

export function PersistentSessionScreen({ sessionId }: { sessionId?: string }) {
  return <LiquidGlassProvider renderDefaultCanvas={false}><PersistentSessionContent sessionId={sessionId}/></LiquidGlassProvider>;
}

function PersistentSessionContent({ sessionId }: { sessionId?: string }) {
  const { t, i18n } = useTranslation();
  const { user, refreshAuthStatus, isAuthenticated, authEnabled } = useAuth();
  const aiLiveness = useAiLiveness(isAuthenticated ? user?.email ?? (authEnabled === false ? null : undefined) : undefined, Boolean(user?.isAdmin || authEnabled === false));
  const onConnectionError = useCallback(() => { void refreshAuthStatus().catch(() => undefined); }, [refreshAuthStatus]);
  useEffect(() => { initTheme(); }, []);
  useUserPreferencesSync(user?.email ?? null);
  useAgentPortraitSync();
  useEffect(() => startAgentCharacterSync(), []);
  const characters = useAgentCharacterStore(state => state.dictionary);
  useInitialCatalogLoad(true);
  useNodes(onConnectionError);
  const { nodes } = useSessionNodeConnectivity();
  const api = useMemo(() => createPersistentSessionsApi(fetch, i18n.t), [i18n]);
  const chosen = useRef(sessionId);
  useEffect(() => { chosen.current = sessionId; }, [sessionId]);
  const [listing, setListing] = useState<PersistentSessionList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [activatedId, setActivatedId] = useState<string | null>(null);
  const [config, setConfig] = useState<{ tab: 'persistent' | 'coding_agents'; sessionId: string | null } | null>(null);
  const [tasksOpen, setTasksOpen] = useState(false);
  const files = usePersistentSessionFiles();
  const isMobile = useIsMobile();
  const mobileMode = useMobilePlannerMode();
  const [mobileTab, setMobileTab] = useState<MobilePlannerTab>('today');
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const unreadToggleId = useId();
  const taskCloseRef = useRef<HTMLButtonElement>(null);
  const [, setUsagePreferenceRevision] = useState(0);
  const [characterSeat, setCharacterSeat] = useState<HTMLDivElement | null>(null);
  const [usageHeight, setUsageHeight] = useState(0);
  const [overlaySessionSelection, setOverlaySessionSelection] = useState<{ cardId: string; sessionId: string } | null>(null);
  const folders = useDashboardStore(state => state.catalog?.folders);
  const activeSessionKey = useDashboardStore(state => state.activeSessionKey);
  const overlaySessionId = overlaySessionSelection?.cardId === selectedCardId
    ? overlaySessionSelection.sessionId
    : null;
  const sessionIds = useMemo(() => [...new Set([...(sessionId ? [sessionId] : []), ...(selectedCardId && overlaySessionId ? [overlaySessionId] : [])])], [overlaySessionId, selectedCardId, sessionId]);
  useV3LiveDataPlane({ sessionIds, onConnectionError });
  const composerAnchorRef = useRef<HTMLDivElement>(null);
  const appRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const usageRef = useRef<HTMLDivElement>(null);
  const displaySettings = useDashboardStore(state => state.persistentSessionDisplaySettings);
  const [visible, setVisible] = useState(() => !document.hidden);
  useEffect(() => { const changed = () => setVisible(!document.hidden); document.addEventListener('visibilitychange', changed); return () => document.removeEventListener('visibilitychange', changed); }, []);
  const [usageAvailable, setUsageAvailable] = useState(() => window.matchMedia('(min-width: 1101px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1101px)');
    const changed = (event: MediaQueryListEvent) => setUsageAvailable(event.matches);
    setUsageAvailable(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  const resource = listing?.sessions.find(session => session.session_id === sessionId) ?? null;
  const character = resource?.agent_id ? characters.get(resource.agent_id) : undefined;
  const frameReady = Boolean(sessionId && resource?.persistent === true && activeSessionKey === sessionId && displaySettings?.sessionId === sessionId);
  const prepareFrame = usePersistentSessionFrame(resource);
  const cursorScope = `${window.location.origin}|${user?.email ?? 'anonymous'}`;
  const isNodeConnected = useCallback((nodeId: string) => nodes.get(nodeId)?.status === 'connected', [nodes]);
  const errorContent = error ? <SettingsAlert>{error}<div className="flex gap-2"><Button data-testid="persistent-retry" onClick={() => setRetry(value => value + 1)}>{t("persistent.retry")}</Button><Button onClick={() => navigateDashboard('/')}>{t("persistent.session.home")}</Button><Button onClick={() => navigateDashboard('/persistent')}>{t("persistent.session.choose")}</Button></div></SettingsAlert> : null;
  const { chatReady, stream, chatProps } = usePersistentSessionChat({ sessionId, activated: activatedId === sessionId, error: Boolean(error), errorContent, loadingLabel: t("persistent.session.chatLoading"), cursorScope, onConnectionError, isNodeConnected, isMobile });
  const selectOverlaySessionId = useCallback((nextSessionId: string) => {
    if (selectedCardId) setOverlaySessionSelection({ cardId: selectedCardId, sessionId: nextSessionId });
  }, [selectedCardId]);
  const overlay = usePersistentSessionCard({ pasSessionId: sessionId, cardId: selectedCardId, sessionId: overlaySessionId, onSelect: selectOverlaySessionId, enabled: chatReady && !error, pasStream: stream, isNodeConnected, cursorScope, onConnectionError });
  const preferences = user?.email ? readPersistentSessionDevicePreferences(user.email) : null;
  const showWeeklyUsage = preferences?.showWeeklyUsage ?? false;
  const savedNodeSelection = preferences?.weeklyUsageNodeSelection;
  const selectedNodeId = savedNodeSelection && savedNodeSelection.configuredNodeId === resource?.node_id
    ? savedNodeSelection.selectedNodeId
    : null;
  useEffect(() => {
    if (!user?.email || !resource?.node_id || savedNodeSelection?.configuredNodeId === resource.node_id) return;
    setPersistentSessionWeeklyUsageNodeSelection(user.email, { configuredNodeId: resource.node_id, selectedNodeId: null });
    setUsagePreferenceRevision(value => value + 1);
  }, [resource?.node_id, savedNodeSelection?.configuredNodeId, user?.email]);
  const hasWeeklyUsage = Boolean(chatReady && resource?.node_id && showWeeklyUsage && usageAvailable);
  const usageSummary = useUsageSummary({ enabled: hasWeeklyUsage && visible, nodeId: resource?.node_id ?? null, selectedNodeId, scopeKey: cursorScope });
  const toggleWeeklyUsage = useCallback(() => {
    if (!user?.email) return;
    setPersistentSessionShowWeeklyUsage(user.email, !showWeeklyUsage);
    setUsagePreferenceRevision(value => value + 1);
  }, [showWeeklyUsage, user?.email]);
  const nextWeeklyUsageNode = useCallback(() => {
    if (!user?.email || !resource?.node_id) return;
    const nextNodeId = nextUsageSummaryNodeId(usageSummary.summary, usageSummary.node?.nodeId ?? null);
    if (!nextNodeId) return;
    setPersistentSessionWeeklyUsageNodeSelection(user.email, {
      configuredNodeId: resource.node_id,
      selectedNodeId: nextNodeId,
    });
    setUsagePreferenceRevision(value => value + 1);
  }, [resource?.node_id, usageSummary.node?.nodeId, usageSummary.summary, user?.email]);
  useLayoutEffect(() => {
    const seat = usageRef.current;
    if (!hasWeeklyUsage || !seat) {
      setUsageHeight(0);
      return;
    }
    const measure = () => {
      const height = seat.getBoundingClientRect().height;
      setUsageHeight(current => current === height ? current : height);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(seat);
    return () => observer.disconnect();
  }, [hasWeeklyUsage, usageSummary.evaluatedAtMs, usageSummary.gauges.length, usageSummary.loading, usageSummary.loadState, usageSummary.node?.fetchedAt]);
  const geometry = usePersistentSessionGeometry({ app: appRef, header: headerRef, main: mainRef, composer: composerAnchorRef, enabled: frameReady, showCharacter: Boolean(displaySettings?.showCharacter && character), layoutKey: files.open });
  const applySaved = usePersistentSessionSaved(setListing);
  const details = usePersistentSessionDetailsController({ resource, api, onSaved: applySaved });
  const showCard = useCallback((cardId: string) => {
    overlay.setResolved(null);
    setOverlaySessionSelection(null);
    setMobileTab('today');
    setSelectedCardId(cardId);
  }, []);
  const persistentSessionIds = useMemo(
    () => new Set((listing?.sessions ?? []).filter(session => session.persistent).map(session => session.session_id)),
    [listing],
  );
  const showNoticeCard = useCallback((cardId: string, targetSessionId: string) => {
    overlay.setResolved(null);
    setSelectedCardId(cardId);
    setOverlaySessionSelection({ cardId, sessionId: targetSessionId });
  }, []);
  const focusMain = useCallback(() => {
    requestAnimationFrame(() => requestAnimationFrame(() => mainRef.current?.focus({ preventScroll: true })));
  }, []);
  const persistentNotice = usePersistentNoticeOpen({
    persistentSessionIds,
    sessionId: sessionId ?? '',
    mobileMode,
    setMobileTab,
    showCard: showNoticeCard,
    focusMain,
  });
  useBrowserNoticeOpener(persistentNotice.openNotice);
  useNotification(true, user?.email);
  const resolveNoticeFocus = useCallback((): HTMLElement | null => {
    if (!mobileMode || mobileTab !== 'chat') return null;
    const workspace = document.querySelector<HTMLElement>('[data-testid="persistent-session-screen"] [data-testid="v3-card-workspace"]');
    if (!workspace) return null;
    return workspace.querySelector<HTMLElement>('[data-testid="v3-card-session-chat"] textarea:not(:disabled)')
      ?? workspace.querySelector<HTMLElement>('[data-testid="v3-card-session-chat"] button');
  }, [mobileMode, mobileTab]);
  useNoticeTargetFocus(persistentNotice.focusSequence, resolveNoticeFocus);
  const { membership, unreadIds, markSeen, markAllSeen, openCard: openTaskCard, openNotice: openNoticeCard } = useCardDeskList(user?.email, selectedCardId, showCard);
  const { unread: taskListUnread, markAllRead } = usePersistentSessionUnread({ membership, unreadIds, markAllSeen, focusAfter: taskCloseRef });
  const dashboardLinkOpeners = useMemo(() => ({
    card: (target: import('@seosoyoung/soul-ui').InternalLinkTarget) => {
      if (target.kind !== 'card') return false;
      openTaskCard(target.cardId);
      return true;
    },
  }), [openTaskCard]);
  useRegisterDashboardLinkOpeners(dashboardLinkOpeners);
  const closeCardWorkspace = useCallback(() => {
    const fromNotice = persistentNotice.takeNoticeClose(selectedCardId, overlaySessionId);
    setSelectedCardId(null);
    setOverlaySessionSelection(null);
    overlay.setResolved(null);
    setMobileTab('today');
    if (fromNotice) focusMain();
  }, [focusMain, overlay.setResolved, overlaySessionId, persistentNotice.takeNoticeClose, selectedCardId]);
  const selectOverlaySession = useCallback((summary: SessionSummary, selection?: CardSessionSelection) => {
    if (!selectedCardId) return;
    overlay.selectSession(summary);
    if (selection?.source !== 'automatic' && mobileMode) setMobileTab('chat');
  }, [mobileMode, overlay.selectSession, selectedCardId]);
  // 판을 REST로 다시 읽어 요청 전 값을 기준으로 비교 쓰기한다. 응답이 오는 사이
  // SSE가 새 판을 썼으면 덮지 않는다. 처음 열 때와 탭이 다시 보일 때 같이 쓴다.
  const refreshPersistentReports = useCallback(async () => {
    const reportBaseline = useDashboardStore.getState().persistentReports;
    return applyPersistentReports(await api.list(), reportBaseline);
  }, [api]);
  const readOpeningList = useCallback(async () => {
    const seeded = peekBootstrapSection('persistentSessions') as PersistentSessionList | null;
    if (!seeded || (sessionId && !seeded.sessions.some(session => session.session_id === sessionId))) return refreshPersistentReports();
    const sessions = [...seeded.sessions].sort((a,b) => Number(b.pas_kind === "main") - Number(a.pas_kind === "main"));
    return applyPersistentReports({...seeded, sessions}, {});
  }, [refreshPersistentReports, sessionId]);
  // 설정창을 닫으면 PAS 창에 그대로 있는다. 영구 세션이 하나도 없던 빈 상태에서만 목록을 다시 읽어,
  // 방금 만들었거나 코딩 에이전트를 연결했으면 첫 세션으로 가거나 기본 세션 만들기를 이어 간다.
  const closeConfig = useCallback((open: boolean) => {
    if (open) return;
    setConfig(null);
    if (sessionId || (listing && listing.sessions.length > 0)) return;
    void refreshPersistentReports().then(result => {
      setListing(result);
      const first = result.sessions[0];
      if (first && !result.create_defaults?.main_pas_missing) navigateDashboard(`/persistent/${encodeURIComponent(first.session_id)}`, true);
    }).catch(caught => setError(caught instanceof Error ? caught.message : String(caught)));
  }, [listing, refreshPersistentReports, sessionId]);
  useEffect(() => {
    let current = true;
    setLoading(true); setError(null); setActivatedId(null);
    setTasksOpen(false); setSelectedCardId(null);
    void readOpeningList().then(async result => {
      if (!current) return;
      if (sessionId) consumeBootstrapSection('persistentSessions');
      setListing(result);
      if (!sessionId) {
        if (!result.create_defaults?.main_pas_missing && result.sessions.length === 1) navigateDashboard(`/persistent/${encodeURIComponent(result.sessions[0]!.session_id)}`, true);
        return;
      }
      const selectedSession = result.sessions.find(session => session.session_id === sessionId && session.persistent);
      if (!selectedSession) throw new Error(i18n.t("persistent.session.missing"));
      prepareFrame(selectedSession);
      const state = useDashboardStore.getState();
      const knownSession = state.activeSessionSummary?.agentSessionId === sessionId
        ? state.activeSessionSummary
        : state.catalog?.sessionList?.find(session => session.agentSessionId === sessionId);
      const summary = await resolveSessionForOpen({ sessionId, knownSession, fetchSessions: orchestratorSessionProvider.fetchSessions });
      if (!current) return;
      if (!summary) throw new Error(i18n.t("persistent.session.chatError"));
      activateRunSession(summary, useDashboardStore.getState());
      useDashboardStore.getState().setPersistentSessionDisplaySettings(sessionId, selectedSession.settings);
      if (user?.email) setPersistentSessionLastSessionId(user.email, sessionId);
      setActivatedId(sessionId);
      setLoading(false);
    }).catch(caught => { if (current) setError(caught instanceof Error ? caught.message : String(caught)); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [i18n, prepareFrame, readOpeningList, retry, sessionId, user?.email]);
  // 탭이 잠들었다 깨어나면 SSE 연결이 오류 없이 죽은 채 남을 수 있다. 다시 보일 때
  // 지금 세션의 판을 한 번 다시 읽어, 끊긴 사이 내려간 장을 맞춘다.
  useEffect(() => {
    if (!sessionId) return;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      void refreshPersistentReports().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [refreshPersistentReports, sessionId]);
  useEffect(() => () => {
    const state = useDashboardStore.getState();
    if (sessionId && state.activeSessionKey === sessionId) {
      state.setActiveSessionSummary(null);
      state.setActiveSession(null);
    }
  }, [sessionId]);
  const lastId = user?.email ? readPersistentSessionDevicePreferences(user.email).lastSessionId : null;
  return <div ref={appRef} className={`v3-shell persistent-session-screen${hasWeeklyUsage ? ' has-weekly-usage' : ''}${files.open ? ' has-session-files' : ''}`}
    style={{ ...shellStyle, '--pas-usage-height': `${usageHeight}px`, '--pas-baseline-bottom': geometry ? `calc(100% - ${geometry.lineY}px)` : undefined } as CSSProperties} data-testid="persistent-session-screen">
    <V3GlobalToolbar aiLiveness={aiLiveness} headerRef={headerRef} variant="minimal" appearance="bare" sessionName={resource?.display_name ?? undefined} agentName={resource?.agent_name ?? undefined} agentOnly={isMobile} onOpenHome={() => navigateDashboard('/')} onOpenConfig={() => setConfig({ tab: 'persistent', sessionId: sessionId ?? null })}
      sessionSwitch={sessionId ? <PersistentSessionSwitch sessions={listing?.sessions ?? []} currentSessionId={sessionId}/> : undefined}
      sessionAction={sessionId ? <DashboardIconCap appearance="bare" label={t("persistent.session.files")} aria-pressed={files.open} onClick={files.toggle}><FolderOpen className="size-5" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true"/></DashboardIconCap> : undefined}
      showWeeklyUsage={sessionId && usageAvailable && user?.email ? showWeeklyUsage : undefined}
      onToggleUsage={sessionId && usageAvailable && user?.email ? toggleWeeklyUsage : undefined}/>
    <main ref={mainRef} tabIndex={-1} className="persistent-session-main">
      {!!listing?.sessions.length && listing.create_defaults?.main_pas_missing && <PersistentSessionEmptyState api={api} defaults={listing.create_defaults}
        refresh={async (id, automatic) => {
          if (automatic && !chosen.current) navigateDashboard(`/persistent/${encodeURIComponent(id)}`, true);
          else setListing(await refreshPersistentReports());
        }} isAdmin={user?.isAdmin === true}
        onOpenCodingAgents={() => setConfig({ tab: 'coding_agents', sessionId: null })}
        onCreate={() => setConfig({ tab: 'persistent', sessionId: null })} />}
      {details.error && <div className="persistent-session-save-error"><SettingsAlert>{details.error}</SettingsAlert></div>}
      {!frameReady && (loading ? <FrameLoading label={t("persistent.loading")} /> : error ? <FrameNotice>{errorContent}</FrameNotice> : !sessionId ? (listing && listing.sessions.length === 0 ? <PersistentSessionEmptyState api={api} defaults={listing.create_defaults} isAdmin={user?.isAdmin === true || user?.canManageAccounts === true} onOpenCodingAgents={() => setConfig({ tab: 'coding_agents', sessionId: null })} onCreate={() => setConfig({ tab: 'persistent', sessionId: null })}/> : <div className="persistent-session-choices">
        {listing?.sessions.map(session => <div key={session.session_id} data-pas-choice={session.session_id}><PersistentSessionChoiceRow session={session} selected={lastId === session.session_id} onSelect={() => { chosen.current = session.session_id; navigateDashboard(`/persistent/${encodeURIComponent(session.session_id)}`); }}/></div>)}</div>) : null)}
      {frameReady && <PersistentSessionChatView key={sessionId} sessionId={sessionId!} hideCardStatusTimelineRows noticeInputLines presentation="manuscript" composerAnchorRef={composerAnchorRef} {...chatProps}/>}
    </main>
    {frameReady && <>
      {!tasksOpen && !files.open && <div className="persistent-session-task-toggle"><DashboardIconCap appearance="bare" label={t("persistent.tasks.list")} disabled={!chatReady || Boolean(error)} aria-expanded={tasksOpen} aria-describedby={taskListUnread ? unreadToggleId : undefined} onClick={() => setTasksOpen(value => !value)}><ListTodo className="size-5" strokeWidth={1.4} absoluteStrokeWidth/>{taskListUnread ? <span id={unreadToggleId} className="v3-card-unread-dot" role="img" aria-label={t("persistent.rail.unread")}/> : null}</DashboardIconCap></div>}
      {files.open && sessionId && <aside className="persistent-session-tasks v3-session-files-seat"><SessionFilesPane {...files.paneProps(sessionId)}/></aside>}
      {tasksOpen && !files.open && <aside className={`persistent-session-tasks${selectedCardId ? ' is-card-open' : ''}`} aria-label={t("persistent.tasks.title")}>
        <div className="persistent-session-task-head">
          {selectedCardId ? <DashboardIconCap appearance="bare" label={t("persistent.tasks.back")} onClick={() => setSelectedCardId(null)}><ArrowLeft className="size-5" strokeWidth={1.4} absoluteStrokeWidth/></DashboardIconCap> : <h2>{t("persistent.tasks.title")}</h2>}
          <div className="v3-persistent-task-head-actions">
            {!selectedCardId && taskListUnread && <DashboardIconCap appearance="bare" label={t("persistent.rail.markAllRead")} onClick={markAllRead}><CheckCheck className="size-5" strokeWidth={1.4} absoluteStrokeWidth/></DashboardIconCap>}
            <DashboardIconCap ref={taskCloseRef} appearance="bare" label={t("persistent.tasks.close")} onClick={() => setTasksOpen(false)}><X className="size-5" strokeWidth={1.4} absoluteStrokeWidth/></DashboardIconCap>
          </div>
        </div>
        <div className="persistent-session-task-scroll" hidden={Boolean(selectedCardId)}><PersistentSessionTaskList membership={membership} unreadIds={unreadIds} onOpenCard={openTaskCard}/></div>
      </aside>}
    </>}
    {hasWeeklyUsage && <div ref={usageRef} className="persistent-session-usage-seat" data-testid="persistent-session-weekly-usage-seat">
      <PersistentSessionWeeklyUsage {...usageSummary} onRetry={usageSummary.retry} onNextNode={nextWeeklyUsageNode}/>
    </div>}
    {chatReady && !error && <>
      {selectedCardId && <CardWorkspace cardId={selectedCardId} cardList={{ cards: membership.cards, unreadIds, selectedCardId, error: membership.error, onRetry: membership.retry, onOpenCard: openTaskCard, onMarkSeen: markSeen, onMarkAllSeen: markAllSeen }} folders={folders ?? []} onClose={closeCardWorkspace} onCloseChat={() => setMobileTab('today')} onOpenSession={selectOverlaySession}
        mobileMode={mobileMode} mobileTab={mobileTab} {...overlay.workspaceProps}/>}
    </>}
    {persistentNotice.feedback}
    {geometry?.body && geometry.lineLeftReach > 0 && <div aria-hidden="true" className="persistent-session-line" style={{ top: geometry.lineY, left: geometry.mainLeft - geometry.lineLeftReach, width: geometry.lineLeftReach }}/>}
    {character && displaySettings && geometry?.body && <div ref={setCharacterSeat} data-testid="persistent-character" className="persistent-session-character" style={{ left: geometry.body.left, top: geometry.body.top, width: geometry.body.width, height: geometry.body.height }}><SwayCharacter shown width={geometry.body.width} height={geometry.body.height} motionEnabled={displaySettings.animateCharacter && character.motion} active={visible && !config && !selectedCardId} assetBaseUrl={character.base_url}/></div>}
    {frameReady && !membership.loading && <PersistentCardNotice target={characterSeat} body={geometry?.body ?? null} layout={geometry?.reportBubble ?? null} cards={membership.cards} unreadIds={unreadIds} disabled={!chatReady || Boolean(error)} onOpenCard={openNoticeCard}/>}
    {character && displaySettings && geometry?.toggle && <div className="persistent-session-character-toggle" style={{ left: geometry.toggle.left + geometry.toggle.width / 2, top: geometry.toggle.top + geometry.toggle.height / 2 }}><DashboardIconCap appearance="bare" label={displaySettings.showCharacter ? t("persistent.session.hideCharacter") : t("persistent.session.showCharacter")} disabled={!chatReady || Boolean(error) || details.pending || !resource?.node_id} onClick={() => details.onFieldChange('showCharacter', !displaySettings.showCharacter, { saveImmediately: true })}>{displaySettings.showCharacter ? <PersistentSessionPortraitOffIcon/> : <PersistentSessionPortraitIcon/>}</DashboardIconCap></div>}
    {config && <ConfigModal open initialTab={config.tab} initialPersistentSessionId={config.sessionId} onPersistentSessionSaved={applySaved} onOpenChange={closeConfig}/>}
    <InternalLinkViewers />
  </div>;
}
