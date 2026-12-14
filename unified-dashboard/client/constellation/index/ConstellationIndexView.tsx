import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  nextUsageSummaryNodeId,
  useIsMobile,
  type SessionReviewAcknowledgeResult,
  type SessionSummary,
} from "@seosoyoung/soul-ui";
import { useUsageSummary } from "../../hooks/useUsageSummary";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { navigateDashboard } from "../../dashboard-navigation";
import { SessionMenuProvider } from "../../v3/SessionMenuProvider";
import { useCardDeskList } from "../../v3/use-card-desk-list";
import { useRegisterDashboardLinkOpeners } from "../../v3/DashboardInternalLinks";
import { InternalLinkViewers } from "../../v3/InternalLinkViewers";
import { renameSessionOptimistic } from "../../lib/rename-session";
import { deleteSessions as deleteSessionRecords } from "../../lib/delete-session";
import { moveSessionTree } from "../../lib/move-sessions";
import type { FolderMoveTarget } from "../../v3/folder-move-targets";
import {
  readPersistentSessionDevicePreferences,
  setPersistentSessionShowWeeklyUsage,
  setPersistentSessionWeeklyUsageNodeSelection,
} from "../../lib/persistent-session-device-preferences";
import { ConstellationEngine, type HudText, type SpotlightTarget, type SystemSnapshot } from "../engine";
import { ConstellationSearch, type ConstellationSearchHandle, type SearchPick } from "./ConstellationSearch";
import { ConstellationSessionPane } from "./ConstellationSessionPane";
import { ConstellationRightPane } from "./ConstellationRightPane";
import { ConstellationPasDock } from "./ConstellationPasDock";
import { ConstellationHoverTip, type HoverInfo } from "./ConstellationHoverTip";
import { ConstellationToolStrip } from "./ConstellationToolStrip";
import { buildSystems, snapshotFor } from "./adapter";
import { useConstellationNoticeOpen } from "./use-constellation-notice-open";
import { usePasChat } from "./use-pas-chat";
import type { ConstellationIndexData } from "./use-constellation-index-data";
import type { SessionNodeConnectivity } from "@seosoyoung/soul-ui/lib/session-node-connectivity";
import "../../v3/v3-dashboard-styles";
import "../constellation-tokens.css";
import "../constellation.css";
import "./constellation-index.css";

const ConfigModal = lazy(() => import("../../components/ConfigModal").then((mod) => ({ default: mod.ConfigModal })));
const SURFACE = "constellation-index-surface";
const DEFAULT_LEFT = 300;
const DEFAULT_RIGHT = 420;
const MIN_LEFT = 250;
const MAX_LEFT = 380;
const MIN_RIGHT = 340;
const MAX_RIGHT = 520;
const NARROW_LAYOUT = "(max-width: 1099px)";

export type ConstellationIndexViewProps = Omit<ConstellationIndexData, "nodeConnectivity" | "isAdmin" | "sessionsError" | "onRetrySessions"> & {
  nodeConnectivity?: SessionNodeConnectivity;
  isAdmin?: boolean;
  sessionsError?: string | null;
  onRetrySessions?: () => void;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function stateOf(card: CardRow): keyof HudText["states"] {
  if (card.status === "running") return "run";
  if (card.status === "blocked") return card.blockedKind === "question" ? "ask" : "block";
  if (card.status === "review") return "review";
  if (card.status === "queued" || card.status === "awaiting_verification") return "queue";
  return "draft";
}

export function ConstellationIndexView(props: ConstellationIndexViewProps) {
  const { t } = useTranslation();
  const {
    ready, membership, cards, sessions, details, folders, pas, selectedPasId, onSelectPas,
    email, onConnectionError, sessionsError, onRetrySessions,
  } = props;
  const nodeConnectivity = props.nodeConnectivity ?? { ready: true, connectedNodeIds: new Set<string>() };
  const isAdmin = props.isAdmin === true;
  const isMobile = useIsMobile();
  const rootRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLElement>(null);
  const rightRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<ConstellationSearchHandle>(null);
  const engineRef = useRef<ConstellationEngine | null>(null);
  const previousSystems = useRef<readonly SystemSnapshot[] | null>(null);
  const pasTriggerRef = useRef<HTMLButtonElement>(null);
  const pasPopoverRef = useRef<HTMLDivElement>(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [selectedSessionSummary, setSelectedSessionSummary] = useState<SessionSummary | null>(null);
  const [pasSelected, setPasSelected] = useState(false);
  const [config, setConfig] = useState<{ tab: "persistent" | "coding_agents"; sessionId: string | null } | null>(null);
  const [pasPickerOpen, setPasPickerOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [dockExpanded, setDockExpanded] = useState(false);
  const [paused, setPaused] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [showUsage, setShowUsage] = useState(() => Boolean(email && readPersistentSessionDevicePreferences(email).showWeeklyUsage));
  const [usageNodeId, setUsageNodeId] = useState<string | null>(null);
  const [leftWidth, setLeftWidth] = useState(DEFAULT_LEFT);
  const [rightWidth, setRightWidth] = useState(DEFAULT_RIGHT);
  const [acknowledgedReviewIds, setAcknowledgedReviewIds] = useState<ReadonlySet<string>>(() => new Set());
  const [hover, setHover] = useState<HoverInfo | null>(null);

  const activePas = pas.sessions.find((session) => session.session_id === selectedPasId) ?? null;
  const pasChat = usePasChat({ resource: isMobile ? null : activePas, email, onConnectionError });
  const usage = useUsageSummary({
    enabled: Boolean(activePas?.node_id) && showUsage,
    nodeId: activePas?.node_id ?? null,
    selectedNodeId: usageNodeId,
    scopeKey: `${window.location.origin}|${email ?? "anonymous"}`,
  });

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
    setFilesOpen(false);
    setInspectorOpen(true);
  }, [findSession, sessionCardId]);
  const selectCard = useCallback((cardId: string) => {
    setSelectedCardId(cardId);
    setSelectedSessionId(null);
    setSelectedSessionSummary(null);
    setPasSelected(false);
    setFilesOpen(false);
    setInspectorOpen(true);
  }, []);
  const selectPas = useCallback(() => {
    setPasSelected(true);
    setSelectedCardId(null);
    setSelectedSessionId(null);
    setSelectedSessionSummary(null);
    setFilesOpen(false);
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

  useEffect(() => {
    const collapse = () => {
      if ((inspectorOpen || filesOpen) && window.matchMedia(NARROW_LAYOUT).matches) setLeftCollapsed(true);
    };
    collapse();
    window.addEventListener("resize", collapse);
    return () => window.removeEventListener("resize", collapse);
  }, [inspectorOpen, filesOpen]);

  const toggleLeft = useCallback(() => {
    if (!leftCollapsed) {
      setLeftCollapsed(true);
      return;
    }
    if ((inspectorOpen || filesOpen) && window.matchMedia(NARROW_LAYOUT).matches) {
      setInspectorOpen(false);
      setFilesOpen(false);
      clearSelection();
    }
    setLeftCollapsed(false);
  }, [clearSelection, filesOpen, inspectorOpen, leftCollapsed]);

  const desk = useCardDeskList(email, selectedCardId, selectCard);
  const taskListUnread = desk.unreadIds.size > 0;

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
  const onEngineHover = useCallback((target: SpotlightTarget) => {
    if (!target.cardId && !target.pas) {
      setHover(null);
      return;
    }
    const card = target.cardId ? cards.find((item) => item.id === target.cardId) ?? null : null;
    const session = target.sessionId ? findSession(target.sessionId) : null;
    setHover({
      target,
      card,
      session,
      detail: target.cardId ? details[target.cardId] ?? null : null,
      sessionCount: target.cardId ? sessions.filter((item) => item.cardId === target.cardId).length : 0,
    });
  }, [cards, details, findSession, sessions]);

  const closePasPicker = useCallback(() => {
    setPasPickerOpen(false);
    pasTriggerRef.current?.focus();
  }, []);
  const latest = useRef({
    onSelect: onEngineSelect,
    onHover: onEngineHover,
    isBlocked: false,
    escape: (): boolean => false,
    emptyClick: (): boolean => false,
  });
  latest.current = {
    onSelect: onEngineSelect,
    onHover: onEngineHover,
    isBlocked: pasPickerOpen || Boolean(config),
    escape: () => {
      if (pasPickerOpen) { closePasPicker(); return true; }
      if (config) { setConfig(null); return true; }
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
  };

  const hudText = useMemo<HudText>(() => ({
    states: {
      draft: t("ui.constellationReview.state.draft"),
      queue: t("ui.constellationReview.state.queue"),
      run: t("ui.constellationReview.state.run"),
      block: t("ui.constellationReview.state.block"),
      ask: t("ui.constellationReview.state.ask"),
      review: t("ui.constellationReview.state.review"),
    },
    roles: {
      owner: t("ui.constellationReview.role.owner"),
      planet: t("ui.constellationReview.role.planet"),
      moon: t("ui.constellationReview.role.moon"),
    },
    sessionStatus: {
      completed: t("ui.constellationReview.status.completed"),
      running: t("ui.constellationReview.status.running"),
      error: t("ui.constellationReview.status.error"),
    },
  }), [t]);
  const failureText = useMemo(() => ({
    message: t("ui.constellationReview.failure"),
    retry: t("ui.constellationReview.retry"),
  }), [t]);

  useEffect(() => {
    const html = document.documentElement;
    const before = { design: html.getAttribute("data-design"), look: html.getAttribute("data-look"), dark: html.classList.contains("dark") };
    html.setAttribute("data-design", "index");
    html.setAttribute("data-look", "obsidian");
    html.classList.add("dark");
    return () => {
      if (before.design === null) html.removeAttribute("data-design");
      else html.setAttribute("data-design", before.design);
      if (before.look === null) html.removeAttribute("data-look");
      else html.setAttribute("data-look", before.look);
      html.classList.toggle("dark", before.dark);
    };
  }, []);

  useEffect(() => {
    if (isMobile) return;
    const canvas = canvasRef.current;
    const hud = hudRef.current;
    if (!canvas || !hud) return;
    const engine = new ConstellationEngine({
      canvas,
      hud,
      text: hudText,
      failure: failureText,
      getObstacles: () => Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-obstacle]") ?? [])
        .map((element) => element.getBoundingClientRect())
        .map((rect) => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom })),
      getEdges: () => ({
        left: leftRef.current?.getBoundingClientRect().right ?? 0,
        right: rightRef.current?.getBoundingClientRect().left ?? document.documentElement.clientWidth,
      }),
      onSelect: (target) => latest.current.onSelect(target),
      onHover: (target) => latest.current.onHover(target),
      onEmptyClick: () => latest.current.emptyClick(),
      isBlocked: () => latest.current.isBlocked,
      escape: () => latest.current.escape(),
    });
    engineRef.current = engine;
    return () => {
      engineRef.current = null;
      engine.dispose();
    };
    // The engine is rebuilt only when the desktop/mobile boundary changes; text updates in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMobile]);

  useEffect(() => {
    engineRef.current?.setText(hudText, failureText);
  }, [failureText, hudText]);

  const systems = useMemo(() => (ready ? buildSystems(cards, sessions, details) : null), [ready, cards, sessions, details]);
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !systems) return;
    engine.update(snapshotFor(systems, previousSystems.current));
    previousSystems.current = systems;
  }, [systems]);

  useEffect(() => {
    engineRef.current?.select(selectedCardId, selectedSessionId, pasSelected);
  }, [selectedCardId, selectedSessionId, pasSelected]);

  useEffect(() => {
    engineRef.current?.invalidate();
  }, [inspectorOpen, filesOpen, leftCollapsed, leftWidth, rightWidth]);

  useEffect(() => {
    if (isMobile) return;
    const root = rootRef.current;
    if (!root) return;
    const sizes = new ResizeObserver(() => engineRef.current?.invalidate());
    const observed = new Set<Element>();
    const sync = () => {
      const current = new Set(root.querySelectorAll("[data-obstacle]"));
      for (const element of current) {
        if (observed.has(element)) continue;
        sizes.observe(element);
        observed.add(element);
      }
      for (const element of observed) {
        if (current.has(element)) continue;
        sizes.unobserve(element);
        observed.delete(element);
      }
    };
    sync();
    const mutations = new MutationObserver(sync);
    mutations.observe(root, { childList: true, subtree: true });
    return () => {
      mutations.disconnect();
      sizes.disconnect();
    };
  }, [isMobile]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest("input,textarea,select,[contenteditable='true']")) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!pasPickerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      closePasPicker();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pasPickerOpen, closePasPicker]);

  useEffect(() => {
    if (!pasPickerOpen || pas.loading || pas.sessions.length === 0) return;
    pasPopoverRef.current?.querySelector<HTMLElement>("button")?.focus();
  }, [pasPickerOpen, pas.loading, pas.sessions.length]);

  useEffect(() => {
    if (!email || !activePas?.node_id) return;
    const selection = readPersistentSessionDevicePreferences(email).weeklyUsageNodeSelection;
    setUsageNodeId(selection?.configuredNodeId === activePas.node_id ? selection.selectedNodeId : null);
  }, [activePas?.node_id, email]);
  const nextUsageNode = useCallback(() => {
    if (!email || !activePas?.node_id) return;
    const next = nextUsageSummaryNodeId(usage.summary, usage.node?.nodeId ?? null);
    if (!next) return;
    setPersistentSessionWeeklyUsageNodeSelection(email, { configuredNodeId: activePas.node_id, selectedNodeId: next });
    setUsageNodeId(next);
  }, [activePas?.node_id, email, usage.node?.nodeId, usage.summary]);
  const toggleUsage = useCallback(() => {
    setShowUsage((current) => {
      const next = !current;
      if (email) setPersistentSessionShowWeeklyUsage(email, next);
      return next;
    });
  }, [email]);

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
  }, [clearSelection]);
  const togglePause = useCallback(() => {
    setPaused((current) => {
      engineRef.current?.setPaused(!current);
      return !current;
    });
  }, []);

  const resizeLeft = useCallback((delta: number) => {
    setLeftWidth((current) => clamp(current + delta, MIN_LEFT, MAX_LEFT));
  }, []);
  const resizeRight = useCallback((delta: number) => {
    setRightWidth((current) => clamp(current - delta, MIN_RIGHT, MAX_RIGHT));
  }, []);

  if (isMobile) {
    return (
      <div className="constellation-index ci-mobile" data-testid="constellation-index-mobile">
        <main className="ci-mobile-card">
          <h1>{t("ui.constellationIndex.mobileTitle")}</h1>
          <p>{t("ui.constellationIndex.mobileBody")}</p>
          <Button onClick={() => navigateDashboard("/")}>{t("ui.constellationIndex.openBoard")}</Button>
        </main>
      </div>
    );
  }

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
  const legendCounts = cards.reduce<Record<string, number>>((acc, card) => {
    const state = stateOf(card);
    acc[state] = (acc[state] ?? 0) + 1;
    return acc;
  }, {});
  const pasNodeConnected = Boolean(activePas?.node_id && nodeConnectivity.ready && nodeConnectivity.connectedNodeIds.has(activePas.node_id));
  const pasInputDisabled = !pasNodeConnected || !pasChat.chatReady;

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
          ref={searchRef}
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
          onOpenFiles={() => {
            setFilesOpen((current) => !current);
            setSelectedCardId(null);
            setSelectedSessionId(null);
            setSelectedSessionSummary(null);
            setPasSelected(false);
            setInspectorOpen(true);
          }}
          filesOpen={filesOpen}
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
          <div ref={pasPopoverRef} className="ci-pas-popover" data-obstacle data-testid="ci-pas-popover" role="dialog" aria-label={t("ui.constellationIndex.pasPicker")}>
            <h2 className="ci-panel-title">{t("ui.constellationIndex.pasSection")}</h2>
            {pas.loading ? <p className="ci-note">{t("ui.constellationIndex.loadingPas")}</p>
              : pas.error ? <div className="ci-note" role="alert"><p>{t("ui.constellationIndex.pasFailed")}</p><Button variant="outline" onClick={pas.retry}>{t("ui.constellationIndex.retry")}</Button></div>
                : pas.sessions.length === 0 ? <p className="ci-note">{t("ui.constellationIndex.emptyPas")}</p>
                  : pas.sessions.map((session) => (
                    <button
                      key={session.session_id}
                      type="button"
                      className={`ci-pas-choice${session.session_id === selectedPasId ? " is-selected" : ""}`}
                      aria-current={session.session_id === selectedPasId}
                      data-testid={`ci-pas-${session.session_id}`}
                      onClick={() => onPickPas(session.session_id)}
                    >
                      <span>{session.display_name ?? session.session_id}</span>
                      <small>{session.agent_name ?? ""} · {session.node_id}</small>
                    </button>
                  ))}
          </div>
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
        <Resizer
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
          nodeConnectivity={nodeConnectivity}
          onOpenSession={(session) => selectSession(session.agentSessionId, sessionCardId(session), session)}
          onCloseSession={clearSession}
          onCloseCard={clearSelection}
          onAcknowledged={onAcknowledged}
          tasks={desk}
          filesOpen={filesOpen}
          onCloseFiles={() => setFilesOpen(false)}
          chatInputDisabled={pasInputDisabled}
        />
        {inspectorOpen && (
          <Resizer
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
          chatInputDisabled={pasInputDisabled}
        />

        <ul className="ci-legend" data-obstacle data-testid="ci-legend">
          {(Object.keys(hudText.states) as Array<keyof HudText["states"]>).map((state) => (
            <li key={state}><span className={`ci-legend-dot is-${state}`} aria-hidden="true" />{hudText.states[state]}<b>{legendCounts[state] ?? 0}</b></li>
          ))}
        </ul>

        {hover && <ConstellationHoverTip info={hover} text={hudText} />}
        {config && <Suspense fallback={null}><ConfigModal open initialTab={config.tab} initialPersistentSessionId={config.sessionId} onPersistentSessionSaved={(saved) => onSelectPas(saved.session_id)} onOpenChange={(open) => { if (!open) setConfig(null); }} /></Suspense>}
        <InternalLinkViewers />
        {notice.feedback}
      </div>
    </SessionMenuProvider>
  );
}

function Resizer({
  side, value, min, max, onResize, onKey, label,
}: {
  side: "left" | "right";
  value: number;
  min: number;
  max: number;
  onResize(delta: number): void;
  onKey(delta: number): void;
  label: string;
}) {
  const start = useRef<{ x: number } | null>(null);
  const pointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    start.current = { x: event.clientX };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  return (
    <div
      className={`ci-resizer ci-resizer-${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      tabIndex={0}
      data-testid={`ci-resizer-${side}`}
      onPointerDown={pointerDown}
      onPointerMove={(event) => {
        if (!start.current) return;
        const delta = event.clientX - start.current.x;
        start.current.x = event.clientX;
        if (delta) onResize(delta);
      }}
      onPointerUp={() => { start.current = null; }}
      onPointerCancel={() => { start.current = null; }}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") { event.preventDefault(); onKey(-16); }
        if (event.key === "ArrowRight") { event.preventDefault(); onKey(16); }
      }}
    />
  );
}
