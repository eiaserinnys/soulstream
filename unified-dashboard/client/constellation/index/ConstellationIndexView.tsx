import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  nextUsageSummaryNodeId,
  useIsMobile,
  type CatalogFolder,
  type SessionSummary,
} from "@seosoyoung/soul-ui";
import { useUsageSummary } from "../../hooks/useUsageSummary";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { Search } from "lucide-react";
import { navigateDashboard } from "../../dashboard-navigation";
import { V3SearchModal } from "../../v3/V3SearchModal";
import { PersistentSessionChoiceRow } from "../../v3/PersistentSessionEntry";
import type { useCardMembership } from "../../v3/use-card-membership";
import {
  readPersistentSessionDevicePreferences,
  setPersistentSessionShowWeeklyUsage,
  setPersistentSessionWeeklyUsageNodeSelection,
} from "../../lib/persistent-session-device-preferences";
import { ConstellationEngine, type HudText, type SpotlightTarget, type SystemSnapshot } from "../engine";
import { ConstellationLedger } from "./ConstellationLedger";
import { ConstellationInspector } from "./ConstellationInspector";
import { ConstellationPasDock } from "./ConstellationPasDock";
import { ConstellationToolStrip } from "./ConstellationToolStrip";
import { buildSystems, snapshotFor } from "./adapter";
import { useConstellationNoticeOpen } from "./use-constellation-notice-open";
import { usePasChat } from "./use-pas-chat";
import type { ConstellationPasListing } from "./use-constellation-index-data";
import "../constellation-tokens.css";
import "../constellation.css";
import "./constellation-index.css";

const ConfigModal = lazy(() => import("../../components/ConfigModal").then((mod) => ({ default: mod.ConfigModal })));
const SURFACE = "constellation-index-surface";
const DEFAULT_LEFT = 300;
const DEFAULT_RIGHT = 420;
const MIN_LEFT = 240;
const MAX_LEFT = 420;
const MIN_RIGHT = 300;
const MAX_RIGHT = 560;

export interface ConstellationIndexViewProps {
  ready: boolean;
  membership: ReturnType<typeof useCardMembership>;
  cards: readonly CardRow[];
  sessions: readonly SessionSummary[];
  details: Record<string, CardDetail>;
  folders: readonly CatalogFolder[];
  pas: ConstellationPasListing;
  selectedPasId: string | null;
  onSelectPas(sessionId: string): void;
  email: string | null;
  onConnectionError(): void;
  sessionsError?: string | null;
  onRetrySessions?(): void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function ConstellationIndexView(props: ConstellationIndexViewProps) {
  const { t } = useTranslation();
  const {
    ready,
    membership,
    cards,
    sessions,
    details,
    folders,
    pas,
    selectedPasId,
    onSelectPas,
    email,
    onConnectionError,
    sessionsError,
    onRetrySessions,
  } = props;
  const isMobile = useIsMobile();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<ConstellationEngine | null>(null);
  const previousSystems = useRef<readonly SystemSnapshot[] | null>(null);
  const pasTriggerRef = useRef<HTMLButtonElement>(null);
  const pasPopoverRef = useRef<HTMLDivElement>(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [selectedSessionSummary, setSelectedSessionSummary] = useState<SessionSummary | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [pasPickerOpen, setPasPickerOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [paused, setPaused] = useState(false);
  const [showUsage, setShowUsage] = useState(() => Boolean(email && readPersistentSessionDevicePreferences(email).showWeeklyUsage));
  const [usageNodeId, setUsageNodeId] = useState<string | null>(null);
  const [leftWidth, setLeftWidth] = useState(DEFAULT_LEFT);
  const [rightWidth, setRightWidth] = useState(DEFAULT_RIGHT);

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
  const findSession = useCallback((sessionId: string): SessionSummary | null => (
    sessions.find((session) => session.agentSessionId === sessionId) ?? null
  ), [sessions]);

  const selectSession = useCallback((sessionId: string, cardId: string | null, summary?: SessionSummary | null) => {
    const resolved = summary ?? findSession(sessionId);
    setSelectedSessionId(sessionId);
    setSelectedSessionSummary(resolved);
    setSelectedCardId(cardId ?? sessionCardId(resolved));
    setInspectorOpen(true);
  }, [findSession, sessionCardId]);
  const selectCard = useCallback((cardId: string) => {
    setSelectedCardId(cardId);
    setSelectedSessionId(null);
    setSelectedSessionSummary(null);
    setInspectorOpen(true);
  }, []);
  const clearSelection = useCallback(() => {
    setSelectedCardId(null);
    setSelectedSessionId(null);
    setSelectedSessionSummary(null);
  }, []);
  const clearSession = useCallback(() => {
    setSelectedSessionId(null);
    setSelectedSessionSummary(null);
  }, []);

  const notice = useConstellationNoticeOpen({
    onOpen: (selection) => selectSession(selection.sessionId, selection.cardId, selection.summary),
    focusAfterDismiss: () => canvasRef.current?.focus({ preventScroll: true }),
  });

  const onEngineSelect = useCallback((target: SpotlightTarget) => {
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
  }, [clearSelection, selectCard, selectSession]);
  const latest = useRef({
    onSelect: onEngineSelect,
    isBlocked: false,
    escape: (): boolean => false,
  });
  latest.current = {
    onSelect: onEngineSelect,
    isBlocked: searchOpen || configOpen || pasPickerOpen,
    escape: () => {
      if (!selectedSessionId) return false;
      clearSession();
      return true;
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
    const before = {
      design: html.getAttribute("data-design"),
      look: html.getAttribute("data-look"),
      dark: html.classList.contains("dark"),
    };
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
      onSelect: (target) => latest.current.onSelect(target),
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

  const systems = useMemo(() => (
    ready ? buildSystems(cards, sessions, details) : null
  ), [ready, cards, sessions, details]);
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !systems) return;
    engine.update(snapshotFor(systems, previousSystems.current));
    previousSystems.current = systems;
  }, [systems]);

  useEffect(() => {
    engineRef.current?.select(selectedCardId, selectedSessionId);
  }, [selectedCardId, selectedSessionId]);

  useEffect(() => {
    engineRef.current?.invalidate();
  }, [inspectorOpen, leftWidth, rightWidth]);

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
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      setSearchOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const closePasPicker = useCallback(() => {
    setPasPickerOpen(false);
    pasTriggerRef.current?.focus();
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

  const openSearchSession = useCallback((sessionId: string, _focusEventId: number | null, session?: SessionSummary) => {
    const summary = session ?? findSession(sessionId);
    selectSession(sessionId, sessionCardId(summary), summary);
    return true;
  }, [findSession, selectSession, sessionCardId]);
  const openSessionById = useCallback((sessionId: string) => {
    const summary = findSession(sessionId);
    selectSession(sessionId, sessionCardId(summary, selectedCardId), summary);
  }, [findSession, selectSession, sessionCardId, selectedCardId]);

  const resizeLeft = useCallback((deltaPercent: number) => {
    setLeftWidth((current) => clamp(current + (deltaPercent * document.documentElement.clientWidth) / 100, MIN_LEFT, MAX_LEFT));
  }, []);
  const resizeRight = useCallback((deltaPercent: number) => {
    setRightWidth((current) => clamp(current - (deltaPercent * document.documentElement.clientWidth) / 100, MIN_RIGHT, MAX_RIGHT));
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
  const rootStyle = { "--ci-left-px": `${leftWidth}px`, "--ci-right-px": `${rightWidth}px` } as CSSProperties;

  return (
    <div ref={rootRef} className="constellation-index v3-surface" style={rootStyle} data-surface={SURFACE} data-testid="constellation-index">
      <div className="constellation-stage">
        <canvas ref={canvasRef} className="constellation-canvas" tabIndex={0} aria-label={t("ui.constellationIndex.title")} />
        <div ref={hudRef} className="constellation-hud" />
        {!ready && <div className="ci-loading" data-testid="ci-loading">{t("ui.constellationIndex.loading")}</div>}
        {ready && canvasNote}
      </div>

      <button type="button" className="ci-search-open" data-obstacle data-testid="ci-search-open" aria-label={t("ui.constellationIndex.search")} onClick={() => setSearchOpen(true)}>
        <Search className="size-4" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true" />
        <span>{t("ui.constellationIndex.search")}</span>
        <kbd>⌘K</kbd>
      </button>

      <ConstellationToolStrip
        ref={pasTriggerRef}
        pasLabel={activePas?.display_name ?? activePas?.session_id ?? t("ui.constellationIndex.pasSection")}
        pasPickerOpen={pasPickerOpen}
        onTogglePasPicker={() => setPasPickerOpen((current) => !current)}
        onHome={() => navigateDashboard("/")}
        onOpenPas={() => navigateDashboard("/persistent")}
        onOpenSettings={() => setConfigOpen(true)}
        showUsage={showUsage}
        onToggleUsage={toggleUsage}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorOpen((current) => !current)}
        paused={paused}
        onTogglePause={() => setPaused((current) => {
          engineRef.current?.setPaused(!current);
          return !current;
        })}
        onZoomIn={() => engineRef.current?.zoomBy(1.2)}
        onZoomOut={() => engineRef.current?.zoomBy(1 / 1.2)}
        onReset={() => engineRef.current?.resetView()}
      />

      {pasPickerOpen && (
        <div ref={pasPopoverRef} className="ci-pas-popover" data-obstacle data-testid="ci-pas-popover" role="dialog" aria-label={t("ui.constellationIndex.pasPicker")}>
          <h2 className="ci-panel-title">{t("ui.constellationIndex.pasSection")}</h2>
          {pas.loading ? <p className="ci-note">{t("ui.constellationIndex.loadingPas")}</p>
            : pas.error ? <div className="ci-note" role="alert"><p>{t("ui.constellationIndex.pasFailed")}</p><Button variant="outline" onClick={pas.retry}>{t("ui.constellationIndex.retry")}</Button></div>
              : pas.sessions.length === 0 ? <p className="ci-note">{t("ui.constellationIndex.emptyPas")}</p>
                : pas.sessions.map((session) => (
                  <PersistentSessionChoiceRow
                    key={session.session_id}
                    session={session}
                    selected={session.session_id === selectedPasId}
                    onSelect={() => { onSelectPas(session.session_id); closePasPicker(); }}
                  />
                ))}
        </div>
      )}

      <ConstellationLedger
        sessions={sessions}
        selectedSessionId={selectedSessionId}
        onSelectSession={(sessionId) => {
          const summary = findSession(sessionId);
          selectSession(sessionId, sessionCardId(summary), summary);
        }}
        usage={usage}
        showUsage={showUsage}
        onRetryUsage={usage.retry}
        onNextUsageNode={nextUsageNode}
        width={leftWidth}
        onResize={resizeLeft}
        onResizeKey={(delta) => setLeftWidth((current) => clamp(current + delta, MIN_LEFT, MAX_LEFT))}
        onResetWidth={() => setLeftWidth(DEFAULT_LEFT)}
      />

      {inspectorOpen && (
        <ConstellationInspector
          selectedCardId={selectedCardId}
          selectedSessionId={selectedSessionId}
          selectedSessionSummary={selectedSessionSummary}
          folders={folders}
          membership={membership}
          email={email}
          onConnectionError={onConnectionError}
          onClose={() => (selectedSessionId ? clearSession() : clearSelection())}
          onOpenSession={(session) => selectSession(session.agentSessionId, sessionCardId(session), session)}
          onOpenSessionById={openSessionById}
          onOpenCard={selectCard}
          width={rightWidth}
          onResize={resizeRight}
          onResizeKey={(delta) => setRightWidth((current) => clamp(current + delta, MIN_RIGHT, MAX_RIGHT))}
          onResetWidth={() => setRightWidth(DEFAULT_RIGHT)}
        />
      )}

      <ConstellationPasDock
        resource={activePas}
        listing={pas}
        chat={pasChat}
        onPick={() => setPasPickerOpen(true)}
      />

      <ul className="ci-legend" data-obstacle data-testid="ci-legend">
        {(Object.keys(hudText.states) as Array<keyof HudText["states"]>).map((state) => (
          <li key={state}><span className={`ci-legend-dot is-${state}`} aria-hidden="true" />{hudText.states[state]}</li>
        ))}
      </ul>

      <V3SearchModal
        open={searchOpen}
        onOpenChange={setSearchOpen}
        sessions={[...sessions]}
        onOpenSession={openSearchSession}
      />
      {configOpen && <Suspense fallback={null}><ConfigModal open onOpenChange={setConfigOpen} /></Suspense>}
      {notice.feedback}
    </div>
  );
}
