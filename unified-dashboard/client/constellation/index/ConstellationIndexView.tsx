import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  useIsMobile,
  type SessionReviewAcknowledgeResult,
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
import { usePersistentSessionFiles, usePersistentSessionUnread } from "../../v3/use-persistent-session-screen-parts";
import type { SpotlightTarget } from "../engine";
import { ConstellationSearch, type SearchPick } from "./ConstellationSearch";
import { ConstellationSessionPane } from "./ConstellationSessionPane";
import { ConstellationRightPane } from "./ConstellationRightPane";
import { ConstellationPasDock } from "./ConstellationPasDock";
import { ConstellationPasPicker } from "./ConstellationPasPicker";
import { ConstellationResizer } from "./ConstellationResizer";
import { ConstellationHoverTip, type ConstellationHoverTipHandle, type HoverInfo } from "./ConstellationHoverTip";
import { ConstellationToolStrip } from "./ConstellationToolStrip";
import { ConstellationLegend } from "./ConstellationLegend";
import { ConstellationMobile } from "./ConstellationMobile";
import { useConstellationNoticeOpen } from "./use-constellation-notice-open";
import { usePasChat } from "./use-pas-chat";
import { useConstellationUsage } from "./use-constellation-usage";
import { overlayBlocksCamera, useConstellationEngine, useConstellationHudText, useIndexDesignAttributes } from "./use-constellation-engine";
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
const DEFAULT_LEFT = 300;
const DEFAULT_RIGHT = 420;
const [MIN_LEFT, MAX_LEFT, MIN_RIGHT, MAX_RIGHT] = [250, 380, 340, 520];
const NARROW_LAYOUT = "(max-width: 1099px)";
const OFFLINE: SessionNodeConnectivity = { ready: false, connectedNodeIds: new Set() };

export type ConstellationIndexViewProps = Omit<ConstellationIndexData, "nodeConnectivity" | "isAdmin" | "sessionsError" | "onRetrySessions"> & {
  nodeConnectivity?: SessionNodeConnectivity;
  isAdmin?: boolean;
  sessionsError?: string | null;
  onRetrySessions?: () => void;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function ConstellationIndexView(props: ConstellationIndexViewProps) {
  const { t } = useTranslation();
  const {
    ready, membership, cards, sessions, details, folders, pas, selectedPasId, onSelectPas,
    email, onConnectionError, sessionsError, onRetrySessions,
  } = props;
  const nodeConnectivity = props.nodeConnectivity ?? OFFLINE;
  const isAdmin = props.isAdmin === true;
  const isNodeConnected = useCallback((nodeId: string) => nodeConnectivity.connectedNodeIds.has(nodeId), [nodeConnectivity.connectedNodeIds]);
  const cursorScope = `${window.location.origin}|${email ?? "anonymous"}`;
  const isMobile = useIsMobile();
  const rootRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLElement>(null);
  const rightRef = useRef<HTMLElement>(null);
  const rightCloseRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hudRef = useRef<HTMLDivElement>(null);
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
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [dockExpanded, setDockExpanded] = useState(false);
  const [paused, setPaused] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [leftWidth, setLeftWidth] = useState(DEFAULT_LEFT);
  const [rightWidth, setRightWidth] = useState(DEFAULT_RIGHT);
  const [acknowledgedReviewIds, setAcknowledgedReviewIds] = useState<ReadonlySet<string>>(() => new Set());

  const activePas = pas.sessions.find((session) => session.session_id === selectedPasId) ?? null;
  const pasChat = usePasChat({ resource: isMobile ? null : activePas, email, onConnectionError, isNodeConnected, isMobile });
  const { usage, showUsage, toggleUsage, nextUsageNode } = useConstellationUsage(email, activePas?.node_id ?? null);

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

  const selectSession = useCallback((sessionId: string, cardId: string | null, summary?: SessionSummary | null) => {
    const resolved = summary ?? findSession(sessionId);
    setSelectedSessionId(sessionId);
    setSelectedSessionSummary(resolved);
    setSelectedCardId(cardId ?? sessionCardId(resolved));
    setPasSelected(false);
    setInspectorOpen(true);
  }, [findSession, sessionCardId]);
  const selectCard = useCallback((cardId: string) => {
    setSelectedCardId(cardId);
    setSelectedSessionId(null);
    setSelectedSessionSummary(null);
    setPasSelected(false);
    setInspectorOpen(true);
  }, []);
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
    setSelectedSessionId(sessionId);
    setSelectedSessionSummary(findSession(sessionId));
  }, [findSession]);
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

  useEffect(() => {
    const collapse = () => {
      if (inspectorOpen && window.matchMedia(NARROW_LAYOUT).matches) setLeftCollapsed(true);
    };
    collapse();
    window.addEventListener("resize", collapse);
    return () => window.removeEventListener("resize", collapse);
  }, [inspectorOpen]);

  const toggleLeft = useCallback(() => {
    if (!leftCollapsed) {
      setLeftCollapsed(true);
      return;
    }
    if (inspectorOpen && window.matchMedia(NARROW_LAYOUT).matches) {
      setInspectorOpen(false);
      clearSelection();
    }
    setLeftCollapsed(false);
  }, [clearSelection, inspectorOpen, leftCollapsed]);

  const desk = useCardDeskList(email, selectedCardId, selectCard);
  const { unread: taskListUnread, markAllRead } = usePersistentSessionUnread({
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

  const hudText = useConstellationHudText();
  useIndexDesignAttributes();
  const { engineRef, systems } = useConstellationEngine({
    isMobile,
    hudText,
    host: {
      onSelect: onEngineSelect,
      onHover: (target) => tipRef.current?.hover(target),
      isBlocked: (target) => pasPickerOpen || Boolean(config) || overlayBlocksCamera(target),
      escape: () => {
        if (pasPickerOpen) { closePasPicker(); return true; }
        if (config) { closeConfig(); return true; }
        if (dockExpanded) { setDockExpanded(false); return true; }
        if (selectedCardId || selectedSessionId || pasSelected) {
          clearSelection();
          canvasRef.current?.focus({ preventScroll: true });
          return true;
        }
        return false;
      },
      emptyClick: () => {
        if (dockExpanded) {
          setDockExpanded(false);
          return true;
        }
        return false;
      },
    },
    rootRef,
    leftRef,
    rightRef,
    canvasRef,
    hudRef,
    ready,
    cards,
    sessions,
    details,
    selection: { cardId: selectedCardId, sessionId: selectedSessionId, pas: pasSelected },
    layoutKey: `${inspectorOpen}|${files.open}|${leftCollapsed}|${leftWidth}|${rightWidth}`,
  });

  const onAcknowledged = useCallback((result: SessionReviewAcknowledgeResult) => {
    setAcknowledgedReviewIds((current) => new Set(current).add(result.agentSessionId));
  }, []);

  const pickSearch = useCallback((pick: SearchPick) => {
    if (pick.sessionId) selectSession(pick.sessionId, pick.cardId);
    else if (pick.cardId) selectCard(pick.cardId);
  }, [selectCard, selectSession]);

  const onPickPas = useCallback((sessionId: string) => {
    onSelectPas(sessionId);
    closePasPicker();
  }, [closePasPicker, onSelectPas]);

  const onSessionPanelOpen = useCallback((session: SessionSummary) => {
    selectSession(session.agentSessionId, sessionCardId(session), session);
  }, [selectSession, sessionCardId]);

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

  const resizeLeft = useCallback((delta: number) => {
    setLeftWidth((current) => clamp(current + delta, MIN_LEFT, MAX_LEFT));
  }, []);
  const resizeRight = useCallback((delta: number) => {
    setRightWidth((current) => clamp(current - delta, MIN_RIGHT, MAX_RIGHT));
  }, []);

  if (isMobile) return <ConstellationMobile />;

  const canvasNote = membership.error
    ? <div className="ci-canvas-note" role="alert"><p>{t("ui.constellationIndex.cardsFailed")}</p><Button variant="outline" onClick={membership.retry}>{t("ui.constellationIndex.retry")}</Button></div>
    : sessionsError
      ? <div className="ci-canvas-note" role="alert"><p>{t("ui.constellationIndex.sessionsFailed")}</p>{onRetrySessions && <Button variant="outline" onClick={onRetrySessions}>{t("ui.constellationIndex.retry")}</Button>}</div>
      : systems && systems.length === 0
        ? <div className="ci-canvas-note"><p>{t("ui.constellationIndex.emptyCards")}</p></div>
        : null;
  const rootStyle = {
    "--ci-left-px": `${leftWidth}px`,
    "--ci-right-px": `${rightWidth}px`,
  } as CSSProperties;
  const filesVisible = inspectorOpen && files.open && !selectedCardId && !selectedSessionId && !pasSelected;
  const closeCard = () => {
    clearSelection();
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body || active.closest(".ci-card-detail")) canvasRef.current?.focus({ preventScroll: true });
    });
  };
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
      onMove={async (sessionId, target: FolderMoveTarget) => { await moveSessionTree(sessionId, target.folderId, t); }}
      onCreated={(session) => selectSession(session.agentSessionId, sessionCardId(session), session)}
    >
      <div
        ref={rootRef}
        className="constellation-index v3-surface"
        style={rootStyle}
        data-surface={SURFACE}
        data-testid="constellation-index"
        data-left={leftCollapsed ? "false" : "true"}
        data-right={inspectorOpen ? "true" : "false"}
      >
        <div className="constellation-stage">
          <canvas ref={canvasRef} className="constellation-canvas" data-testid="constellation-canvas" tabIndex={0} aria-label={t("ui.constellationIndex.title")} />
          <div ref={hudRef} className="constellation-hud" />
          {!ready && <div className="ci-loading" data-testid="ci-loading">{t("ui.constellationIndex.loading")}</div>}
          {ready && canvasNote}
        </div>

        <ConstellationSearch
          cards={cards}
          sessions={sessions}
          sessionCardId={sessionCardId}
          onPick={pickSearch}
        />

        <ConstellationToolStrip
          ref={pasTriggerRef}
          pasLabel={activePas?.display_name ?? activePas?.session_id ?? t("ui.constellationIndex.pasSection")}
          pasPickerOpen={pasPickerOpen}
          onTogglePasPicker={() => setPasPickerOpen((current) => !current)}
          onHome={() => navigateDashboard("/")}
          onOpenPas={() => navigateDashboard("/persistent")}
          onOpenFiles={toggleFiles}
          filesOpen={filesVisible}
          onOpenSettings={() => setConfig({ tab: "persistent", sessionId: selectedPasId })}
          showUsage={showUsage}
          onToggleUsage={toggleUsage}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => setInspectorOpen((current) => !current)}
          paused={paused}
          onTogglePause={togglePause}
          onZoomIn={() => engineRef.current?.zoomBy(1.2)}
          onZoomOut={() => engineRef.current?.zoomBy(1 / 1.2)}
          onReset={resetView}
          unread={taskListUnread}
        />

        {pasPickerOpen && (
          <ConstellationPasPicker listing={pas} selectedPasId={selectedPasId} onPick={onPickPas} onClose={closePasPicker} />
        )}

        <ConstellationSessionPane
          ref={leftRef}
          sessions={sessions}
          folders={folders}
          nodeConnectivity={nodeConnectivity}
          activeSessionId={selectedSessionId}
          acknowledgedReviewIds={acknowledgedReviewIds}
          onAcknowledged={onAcknowledged}
          onOpenSession={onSessionPanelOpen}
          collapsed={leftCollapsed}
          onToggleCollapsed={toggleLeft}
          usage={usage}
          showUsage={showUsage}
          onRetryUsage={usage.retry}
          onNextUsageNode={nextUsageNode}
        />
        <ConstellationResizer
          side="left"
          value={leftWidth}
          min={MIN_LEFT}
          max={MAX_LEFT}
          onResize={resizeLeft}
          onKey={(delta) => setLeftWidth((current) => clamp(current + delta, MIN_LEFT, MAX_LEFT))}
          label={t("ui.constellationIndex.resizeLedger")}
        />

        <ConstellationRightPane
          ref={rightRef}
          closeRef={rightCloseRef}
          open={inspectorOpen}
          onToggleOpen={() => setInspectorOpen(false)}
          selectedCardId={selectedCardId}
          selectedSessionId={selectedSessionId}
          selectedSessionSummary={selectedSessionSummary}
          selectedCardDetail={selectedCardId ? details[selectedCardId] ?? null : null}
          pasSelected={pasSelected}
          activePas={activePas}
          cards={cards}
          folders={folders}
          email={email}
          onConnectionError={onConnectionError}
          isNodeConnected={isNodeConnected}
          card={cardSession}
          onCloseSession={clearSession}
          onCloseCard={closeCard}
          onAcknowledged={onAcknowledged}
          tasks={desk}
          taskListUnread={taskListUnread}
          onMarkAllRead={markAllRead}
          filesOpen={files.open}
          filesPaneProps={files.paneProps}
        />
        {inspectorOpen && (
          <ConstellationResizer
            side="right"
            value={rightWidth}
            min={MIN_RIGHT}
            max={MAX_RIGHT}
            onResize={resizeRight}
            onKey={(delta) => setRightWidth((current) => clamp(current - delta, MIN_RIGHT, MAX_RIGHT))}
            label={t("ui.constellationIndex.resizeInspector")}
          />
        )}

        <ConstellationPasDock
          resource={activePas}
          listing={pas}
          chat={pasChat}
          expanded={dockExpanded}
          onExpandedChange={setDockExpanded}
          onPick={() => setPasPickerOpen(true)}
          isAdmin={isAdmin}
          onCreate={() => setConfig({ tab: "persistent", sessionId: null })}
          onOpenCodingAgents={() => setConfig({ tab: "coding_agents", sessionId: null })}
        />

        <ConstellationLegend cards={cards} text={hudText} />

        <ConstellationHoverTip ref={tipRef} text={hudText} resolve={resolveHover} />
        {config && <Suspense fallback={null}><ConfigModal open initialTab={config.tab} initialPersistentSessionId={config.sessionId} onPersistentSessionSaved={pas.applySaved} onOpenChange={(open) => { if (!open) closeConfig(); }} /></Suspense>}
        <InternalLinkViewers />
        {notice.feedback}
      </div>
    </SessionMenuProvider>
  );
}
