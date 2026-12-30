import { useAiLiveness } from "../../v3/useAiLiveness";
import { CARD_CHAT_DEFAULT_WIDTH } from "../../v3/useCardChatColumn";
import { readV3CardChatWidth } from "../../v3/v3-session-panel-width";
import { useConstellationPanelResize } from "./use-constellation-panel-resize";
import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useIsMobile,
  type SessionSummary,
} from "@seosoyoung/soul-ui";
import { navigateDashboard } from "../../dashboard-navigation";
import { SessionMenuProvider } from "../../v3/SessionMenuProvider";
import { useCardDeskList } from "../../v3/use-card-desk-list";
import { useRegisterDashboardLinkOpeners } from "../../v3/DashboardInternalLinks";
import { InternalLinkViewers } from "../../v3/InternalLinkViewers";
import { renameSessionOptimistic } from "../../lib/rename-session";
import { deleteSessions as deleteSessionRecords } from "../../lib/delete-session";
import { moveSessionTree } from "../../lib/move-sessions";
import type { FolderMoveTarget } from "../../v3/folder-move-targets";
import { usePersistentSessionCard } from "../../v3/use-persistent-session-card";
import { ConstellationIndexResizers } from "./ConstellationIndexResizers";
import { usePersistentSessionFiles, usePersistentSessionUnread } from "../../v3/use-persistent-session-screen-parts";
import type { SpotlightTarget } from "../engine";
import { ConstellationSearch, type SearchPick } from "./ConstellationSearch";
import { ConstellationSessionPane } from "./ConstellationSessionPane";
import { ConstellationRightPane, escapeCardWorkspace } from "./ConstellationRightPane";
import { ConstellationPasDock } from "./ConstellationPasDock";
import { ConstellationPasPicker } from "./ConstellationPasPicker";
import { ConstellationHoverTip, type ConstellationHoverTipHandle, type HoverInfo } from "./ConstellationHoverTip";
import { ConstellationToolStrip } from "./ConstellationToolStrip";
import { ConstellationCorner } from "./ConstellationLegend";
import { ConstellationCanvasNote } from "./ConstellationCanvasNote";
import { isConstellationCard } from "./adapter";
import { ConstellationMobile } from "./ConstellationMobile";
import { useConstellationNoticeOpen } from "./use-constellation-notice-open";
import { usePasChat } from "./use-pas-chat";
import { useConstellationUsage } from "./use-constellation-usage";
import { overlayBlocksCamera, useEngineSelection, useConstellationEngine, useConstellationHudText, useIndexDesignAttributes } from "./use-constellation-engine";
import { ObstacleRegistryContext, createObstacleRegistry } from "./constellation-obstacles";
import type { ConstellationIndexData } from "./use-constellation-index-data";
import type { SessionNodeConnectivity } from "@seosoyoung/soul-ui/lib/session-node-connectivity";
import "../../v3/v3-dashboard-styles";
import "../constellation-tokens.css";
import "../constellation.css";
import "./constellation-index.css";
import "./constellation-index-dock.css";
import "./constellation-index-skin.css";

const ConfigModal = lazy(() => import("../../components/ConfigModal").then((mod) => ({ default: mod.ConfigModal })));
const SURFACE = "constellation-index-surface";
const NARROW_LAYOUT = "(max-width: 1099px)";
const OFFLINE: SessionNodeConnectivity = { ready: false, connectedNodeIds: new Set() };

export type ConstellationIndexViewProps = Omit<ConstellationIndexData, "nodeConnectivity" | "isAdmin" | "sessionsError" | "onRetrySessions"> & {
  nodeConnectivity?: SessionNodeConnectivity;
  isAdmin?: boolean;
  sessionsError?: string | null;
  onRetrySessions?: () => void;
};

export function ConstellationIndexView(props: ConstellationIndexViewProps) {
  const { t } = useTranslation();
  const {
    ready, membership, sessions, details, folders, pas, selectedPasId, onSelectPas,
    email, onConnectionError, sessionsError, onRetrySessions,
  } = props;
  const cards = useMemo(() => props.cards.filter(isConstellationCard), [props.cards]);
  const nodeConnectivity = props.nodeConnectivity ?? OFFLINE;
  const isAdmin = props.isAdmin === true;
  const aiLiveness = useAiLiveness(props.aiViewer?.email, props.aiViewer?.isAdmin === true, props.cards);
  const isNodeConnected = useCallback((nodeId: string) => nodeConnectivity.connectedNodeIds.has(nodeId), [nodeConnectivity.connectedNodeIds]);
  const cursorScope = `${window.location.origin}|${email ?? "anonymous"}`;
  const isMobile = useIsMobile();
  const rootRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLElement>(null);
  const rightRef = useRef<HTMLElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const pasDockRef = useRef<HTMLElement>(null);
  const rightCloseRef = useRef<HTMLButtonElement>(null);
  const pendingCardFocus = useRef<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const dialRef = useRef<HTMLDivElement>(null);
  const hotRow = useRef<HTMLElement | null>(null);
  const hotId = useRef<string | null>(null);
  const highlightRow = (id: string | null) => {
    if (hotId.current === id) return;
    hotId.current = id;
    hotRow.current?.removeAttribute("data-hot");
    const row = id && leftRef.current
      ? Array.from(leftRef.current.querySelectorAll<HTMLElement>(".v3-card-rail-row")).find(el => el.dataset.cardId === id)
      : null;
    hotRow.current = row ?? null;
    row?.setAttribute("data-hot", "true");
  };
  const tipRef = useRef<ConstellationHoverTipHandle>(null);
  const pasTriggerRef = useRef<HTMLButtonElement>(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [selectedSessionSummary, setSelectedSessionSummary] = useState<SessionSummary | null>(null);
  const [pasSelected, setPasSelected] = useState(false);
  const [config, setConfig] = useState<{ tab: "persistent" | "coding_agents"; sessionId: string | null } | null>(null);
  const [pasPickerOpen, setPasPickerOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const files = usePersistentSessionFiles();
  const [manual, setLeftCollapsed] = useState(false);
  const [keepLeft, setKeepLeft] = useState(false);
  const [chatWidth, setChatWidth] = useState<number | null>(null);
  const reportChat = useCallback((width: number | null) => {
    setChatWidth(width);
    if (width === null) setKeepLeft(false);
  }, []);
  const [searchOpen, setSearchOpen] = useState(false);
  const [dockExpanded, setDockExpanded] = useState(false);
  const [paused, setPaused] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const obstacles = useMemo(createObstacleRegistry, []);

  useLayoutEffect(() => {
    const cardId = pendingCardFocus.current;
    if (!cardId || selectedCardId) return;
    pendingCardFocus.current = null;
    const left = leftRef.current;
    const rows = left?.querySelectorAll<HTMLElement>(".v3-card-rail-row");
    const row = rows ? Array.from(rows).find((element) => element.dataset.cardId === cardId) ?? null : null;
    const target = row ?? left?.querySelector<HTMLElement>(".ci-left-toggle");
    target?.focus({ preventScroll: true });
  }, [selectedCardId, manual]);

  const activePas = pas.sessions.find((session) => session.session_id === selectedPasId) ?? null;
  const pasChat = usePasChat({ resource: isMobile ? null : activePas, email, onConnectionError, isNodeConnected, isMobile });
  const { usage, showUsage, toggleUsage, nextUsageNode } = useConstellationUsage(email, activePas?.node_id ?? null);
  const sessionUsage = useMemo(() => ({
    summary: usage.summary,
    node: usage.node,
    gauges: usage.gauges,
    loading: usage.loading,
    loadState: usage.loadState,
    evaluatedAtMs: usage.evaluatedAtMs,
    retry: usage.retry,
  }), [usage.summary, usage.node, usage.gauges, usage.loading, usage.loadState, usage.evaluatedAtMs, usage.retry]);

  const sessionsByCard = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const card of cards) {
      if (card.assigneeSessionId) map.set(card.assigneeSessionId, [...(map.get(card.assigneeSessionId) ?? []), card.id]);
    }
    return map;
  }, [cards]);
  const sessionCardId = useCallback((session: SessionSummary | null, fallbackCardId: string | null = null): string | null => {
    if (session?.cardId) return session.cardId;
    if (session) return sessionsByCard.get(session.agentSessionId)?.[0] ?? null;
    return fallbackCardId;
  }, [sessionsByCard]);
  const findSession = useCallback((sessionId: string): SessionSummary | null => {
    const known = sessions.find((session) => session.agentSessionId === sessionId);
    if (known) return known;
    for (const detail of Object.values(details)) {
      const linked = detail.sessions.find((session) => session.sessionId === sessionId);
      if (linked) return { ...linked, agentSessionId: linked.sessionId, status: linked.status, eventCount: 0 } as unknown as SessionSummary;
    }
    return null;
  }, [details, sessions]);

  const controller = useEngineSelection();
  const { engineRef, select } = controller;
  const selectSession = useCallback((sessionId: string, cardId: string | null, summary?: SessionSummary | null) => {
    const resolved = summary ?? findSession(sessionId);
    const target = cardId ?? sessionCardId(resolved);
    select(target, sessionId);
    setSelectedSessionId(sessionId);
    setSelectedSessionSummary(resolved);
    setSelectedCardId(target);
    setPasSelected(false);
    setInspectorOpen(true);
  }, [findSession, sessionCardId, select]);
  const selectCard = useCallback((cardId: string) => {
    select(cardId, null);
    setSelectedCardId(cardId);
    setSelectedSessionId(null);
    setSelectedSessionSummary(null);
    setPasSelected(false);
    setInspectorOpen(true);
  }, [select]);
  const selectPas = useCallback(() => {
    setPasSelected(true);
    setSelectedCardId(null);
    setSelectedSessionId(null);
    setSelectedSessionSummary(null);
    setInspectorOpen(true);
  }, []);
  const clearSelection = useCallback(() => {
    setPasSelected(false);
    setSelectedCardId(null);
    setSelectedSessionId(null);
    setSelectedSessionSummary(null);
  }, []);
  const clearSession = useCallback(() => {
    setSelectedSessionId(null);
    setSelectedSessionSummary(null);
  }, []);

  const selectCardSession = useCallback((sessionId: string) => {
    select(selectedCardId, sessionId);
    setSelectedSessionId(sessionId);
    setSelectedSessionSummary(findSession(sessionId));
  }, [findSession, select, selectedCardId]);
  const cardSession = usePersistentSessionCard({
    pasSessionId: activePas?.session_id,
    cardId: selectedCardId,
    sessionId: selectedCardId ? selectedSessionId : null,
    onSelect: selectCardSession,
    enabled: true,
    pasStream: pasChat.stream,
    isNodeConnected,
    cursorScope,
    onConnectionError,
  });

  const desk = useCardDeskList(email, selectedCardId, selectCard);
  const { unread: taskListUnread } = usePersistentSessionUnread({
    membership: desk.membership,
    unreadIds: desk.unreadIds,
    markAllSeen: desk.markAllSeen,
    focusAfter: rightCloseRef,
  });

  useRegisterDashboardLinkOpeners(useMemo(() => ({
    card: (target) => {
      if (target.kind !== "card") return false;
      selectCard(target.cardId);
      return true;
    },
  }), [selectCard]));

  const notice = useConstellationNoticeOpen({
    onOpen: (selection) => selectSession(selection.sessionId, selection.cardId, selection.summary),
    focusAfterDismiss: () => canvasRef.current?.focus({ preventScroll: true }),
  });

  const hasRightContent = Boolean(selectedCardId || selectedSessionId || pasSelected || files.open);
  const rightPaneOpen = inspectorOpen && hasRightContent;
  const rightOpen = rightPaneOpen || Boolean(notice.feedback);
  const workspaceId = useDeferredValue(selectedCardId);
  const pending = selectedCardId !== workspaceId;
  const pendingWidth = useMemo(() => pending && selectedSessionId
    ? readV3CardChatWidth() ?? CARD_CHAT_DEFAULT_WIDTH
    : null, [pending, selectedSessionId]);
  const panels = useConstellationPanelResize(rightOpen, manual, rightPaneOpen && selectedCardId ? pendingWidth ?? chatWidth : null, keepLeft);
  const leftCollapsed = panels.collapsed || (rightPaneOpen && window.matchMedia(NARROW_LAYOUT).matches);
  const toggleLeft = useCallback(() => {
    if (!leftCollapsed) {
      setLeftCollapsed(true);
      return;
    }
    if (rightPaneOpen && window.matchMedia(NARROW_LAYOUT).matches) {
      setInspectorOpen(false);
      clearSelection();
    }
    setKeepLeft(chatWidth !== null);
    setLeftCollapsed(false);
  }, [clearSelection, rightPaneOpen, leftCollapsed, chatWidth]);

  const onEngineSelect = useCallback((target: SpotlightTarget) => {
    if (target.pas) {
      selectPas();
      return;
    }
    if (!target.cardId) {
      clearSelection();
      canvasRef.current?.focus({ preventScroll: true });
      return;
    }
    if (target.sessionId) {
      selectSession(target.sessionId, target.cardId);
      return;
    }
    selectCard(target.cardId);
  }, [clearSelection, selectCard, selectPas, selectSession]);
  const resolveHover = (target: SpotlightTarget): HoverInfo => ({
    card: target.cardId ? cards.find((item) => item.id === target.cardId) ?? null : null,
    session: target.sessionId ? findSession(target.sessionId) : null,
    detail: target.cardId ? details[target.cardId] ?? null : null,
    sessionCount: target.cardId ? sessions.filter((item) => item.cardId === target.cardId).length : 0,
    pas: target.pas ? activePas : null,
  });

  const closePasPicker = useCallback(() => {
    setPasPickerOpen(false);
    pasTriggerRef.current?.focus();
  }, []);
  const closeConfig = () => {
    setConfig(null);
    if (pas.sessions.length === 0) pas.retry();
  };
  const pasListing = useMemo(() => ({
    sessions: pas.sessions,
    loading: pas.loading,
    error: pas.error,
    retry: pas.retry,
    refresh: pas.refresh,
    api: pas.api,
    defaults: pas.defaults,
    applySaved: pas.applySaved,
  }), [pas.sessions, pas.loading, pas.error, pas.retry, pas.refresh, pas.api, pas.defaults, pas.applySaved]);
  const openPasPicker = useCallback(() => setPasPickerOpen(true), []);
  const createPas = useCallback(() => setConfig({ tab: "persistent", sessionId: null }), []);
  const openCodingAgents = useCallback(() => setConfig({ tab: "coding_agents", sessionId: null }), []);

  const hudText = useConstellationHudText();
  useIndexDesignAttributes();
  const cancelClose = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => {
    cancelClose.current?.();
    cancelClose.current = null;
  }, [selectedCardId, selectedSessionId, pasSelected]);

  const closeCard = () => {
    if (cancelClose.current) return;
    select(null, null, false);
    const finish = () => {
      cancelClose.current = null;
      pendingCardFocus.current = selectedCardId;
      clearSelection();
      if (!selectedCardId) canvasRef.current?.focus({ preventScroll: true });
    };
    if (document.hidden) return finish();
    const frame = requestAnimationFrame(() => {
      const timer = window.setTimeout(finish, 0);
      cancelClose.current = () => window.clearTimeout(timer);
    });
    cancelClose.current = () => cancelAnimationFrame(frame);
  };

  const escape = () => {
    if (pasPickerOpen) { closePasPicker(); return true; }
    if (config) { closeConfig(); return true; }
    if (dockExpanded) { setDockExpanded(false); return true; }
    if (escapeCardWorkspace(rightRef.current)) return true;
    if (!selectedCardId && !selectedSessionId && !pasSelected) return false;
    closeCard();
    return true;
  };

  const systems = useConstellationEngine({
    controller,
    isMobile,
    hudText,
    host: {
      onSelect: onEngineSelect,
      onHover: (target) => { highlightRow(target.cardId); tipRef.current?.hover(target); },
      isBlocked: (target) => pasPickerOpen || Boolean(config) || overlayBlocksCamera(target),
      escape,
      emptyClick: () => {
        if (dockExpanded) {
          setDockExpanded(false);
          return true;
        }
        return false;
      },
    },
    leftRef,
    rightRef,
    stripRef,
    obstacles,
    canvasRef,
    hudRef,
    dialRef,
    ready,
    cards,
    sessions,
    details,
    selection: { cardId: selectedCardId, sessionId: selectedSessionId, pas: pasSelected },
    layoutKey: `${inspectorOpen}|${files.open}|${leftCollapsed}|${dockExpanded}|${pasPickerOpen}`,
  });

  useEffect(() => {
    if (isMobile || engineRef.current) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing && !overlayBlocksCamera(event.target)) escape();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engineRef, escape, isMobile]);

  const onAcknowledged = useCallback(() => undefined, []);

  const pickSearch = useCallback((pick: SearchPick) => {
    if (pick.sessionId) selectSession(pick.sessionId, pick.cardId);
    else if (pick.cardId) selectCard(pick.cardId);
  }, [selectCard, selectSession]);

  const onPickPas = useCallback((sessionId: string) => {
    onSelectPas(sessionId);
    closePasPicker();
  }, [closePasPicker, onSelectPas]);

  const resetView = useCallback(() => {
    clearSelection();
    setDockExpanded(false);
    engineRef.current?.resetView();
  }, [clearSelection, engineRef]);
  const togglePause = useCallback(() => {
    setPaused((current) => {
      engineRef.current?.setPaused(!current);
      return !current;
    });
  }, [engineRef]);

  if (isMobile) return <ConstellationMobile />;

  const filesVisible = rightPaneOpen && files.open && !selectedCardId && !selectedSessionId && !pasSelected;
  const toggleFiles = () => {
    if (filesVisible) {
      files.toggle();
      return;
    }
    clearSelection();
    setInspectorOpen(true);
    if (!files.open) files.toggle();
  };

  return (
    <SessionMenuProvider
      sessions={sessions}
      onRename={(sessionId, name) => renameSessionOptimistic(sessionId, name)}
      onDelete={(sessionIds) => deleteSessionRecords(sessionIds, t)}
      onMove={async (sessionId, target: FolderMoveTarget) => { await moveSessionTree(sessionId, target.folderId, t, target.confirmAccessLoss); }}
      onCreated={(session) => selectSession(session.agentSessionId, sessionCardId(session), session)}
    >
      <ObstacleRegistryContext.Provider value={obstacles}>
      <div
        ref={rootRef}
        className="constellation-index v3-surface"
        data-surface={SURFACE}
        data-testid="constellation-index"
        data-search-open={searchOpen || undefined}
        data-dock-expanded={dockExpanded || undefined}
        data-left={leftCollapsed ? "false" : "true"}
        data-right={rightOpen ? "true" : "false"}
        data-card-detail={selectedCardId ? "true" : "false"}
      >
        <div className="constellation-stage">
          <canvas ref={canvasRef} className="constellation-canvas" data-testid="constellation-canvas" tabIndex={0} aria-label={t("ui.constellationIndex.title")} />
          <div ref={hudRef} className="constellation-hud" />
          <ConstellationCanvasNote
            ready={ready}
            cardsFailed={Boolean(membership.error)}
            onRetryCards={() => {
              membership.retry();
              desk.membership.retry();
            }}
            sessionsFailed={Boolean(sessionsError)}
            onRetrySessions={onRetrySessions}
            empty={Boolean(systems && systems.length === 0)}
          />
        </div>

        <ConstellationSearch
          open={searchOpen}
          setOpen={setSearchOpen}
          cards={cards}
          sessions={sessions}
          sessionCardId={sessionCardId}
          onPick={pickSearch}
          text={hudText}
        />

        <ConstellationToolStrip
          ref={pasTriggerRef}
          stripRef={stripRef}
          pasPickerOpen={pasPickerOpen}
          onTogglePasPicker={() => setPasPickerOpen((current) => !current)}
          onHome={() => navigateDashboard("/")}
          onOpenPas={() => navigateDashboard("/persistent")}
          onOpenFiles={toggleFiles}
          filesOpen={filesVisible}
          aiLiveness={aiLiveness}
          onOpenSettings={() => setConfig({ tab: "persistent", sessionId: selectedPasId })}
          showUsage={showUsage}
          onToggleUsage={toggleUsage}
          inspectorOpen={rightPaneOpen}
          inspectorDisabled={!hasRightContent}
          onToggleInspector={() => {
            if (!hasRightContent) return;
            setInspectorOpen((current) => !current);
          }}
          paused={paused}
          onTogglePause={togglePause}
          onZoomIn={() => engineRef.current?.zoomBy(1.2)}
          onZoomOut={() => engineRef.current?.zoomBy(1 / 1.2)}
          onReset={resetView}
        />

        {pasPickerOpen && (
          <ConstellationPasPicker listing={pas} selectedPasId={selectedPasId} onPick={onPickPas} onClose={closePasPicker} />
        )}

        <ConstellationSessionPane
          ref={leftRef}
          cardList={{
            cards: desk.membership.cards,
            unreadIds: desk.unreadIds,
            selectedCardId: selectedCardId ?? "",
            error: desk.membership.error,
            onRetry: desk.membership.retry,
            onHoverCard: id => { highlightRow(id); engineRef.current?.hoverCard(id); },
            onOpenCard: desk.openCard,
            onMarkSeen: desk.markSeen,
            onMarkAllSeen: desk.markAllSeen,
          }}
          loading={desk.membership.loading}
          collapsed={leftCollapsed}
          onToggleCollapsed={toggleLeft}
          usage={sessionUsage}
          showUsage={showUsage}
          onRetryUsage={usage.retry}
          onNextUsageNode={nextUsageNode}
          unread={taskListUnread}
        />
        <ConstellationIndexResizers panels={panels} inspectorOpen={rightPaneOpen} rightOpen={rightOpen} leftCollapsed={leftCollapsed} />

        <ConstellationRightPane
          chatLayout={panels.layout}
          chatWidth={panels.chatWidth}
          chatMax={panels.chatMax}
          reportChat={reportChat}
          ref={rightRef}
          closeRef={rightCloseRef}
          open={rightPaneOpen}
          onToggleOpen={() => setInspectorOpen(false)}
          pending={pending}
          selectedCardId={selectedCardId}
          selectedSessionId={selectedSessionId}
          selectedSessionSummary={selectedSessionSummary}
          pasSelected={pasSelected}
          activePas={activePas}
          cards={cards}
          sessions={sessions}
          hudText={hudText}
          folders={folders}
          email={email}
          onConnectionError={onConnectionError}
          isNodeConnected={isNodeConnected}
          card={cardSession}
          onCloseSession={clearSession}
          onCloseCard={closeCard}
          onAcknowledged={onAcknowledged}
          tasks={desk}
          filesOpen={files.open}
          filesPaneProps={files.paneProps}
          showRuntimeStrips={pasChat.chatProps.showRuntimeStrips}
        />
        <ConstellationPasDock
          ref={pasDockRef}
          resource={activePas}
          listing={pasListing}
          chat={pasChat}
          expanded={dockExpanded}
          rightOpen={rightOpen}
          cardDetailOpen={Boolean(selectedCardId)}
          onExpandedChange={setDockExpanded}
          onPick={openPasPicker}
          isAdmin={isAdmin}
          onCreate={createPas}
          onOpenCodingAgents={openCodingAgents}
        />

        <ConstellationCorner ref={dialRef} cards={cards} text={hudText} />

        <ConstellationHoverTip ref={tipRef} text={hudText} resolve={resolveHover} />
        {config && <Suspense fallback={null}><ConfigModal open initialTab={config.tab} initialPersistentSessionId={config.sessionId} onPersistentSessionSaved={pas.applySaved} onOpenChange={(open) => { if (!open) closeConfig(); }} /></Suspense>}
        <InternalLinkViewers />
        {notice.feedback && <div className="ci-notice-slot" data-camera-guard data-testid="ci-notice-slot">{notice.feedback}</div>}
      </div>
      </ObstacleRegistryContext.Provider>
    </SessionMenuProvider>
  );
}
