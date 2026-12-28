import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { createChatSessionStore, DashboardIconCap, FrameLoading, ProfileAvatar, useAgentPortraitUrlResolver } from "@seosoyoung/soul-ui";
import type { RegisterGeneratedTextActions } from "@seosoyoung/soul-ui/components/chat-ui/chat-ui-composer";
import { ChevronDown, ChevronUp, Square } from "lucide-react";
import { usePasChat } from "../constellation/index/use-pas-chat";
import type { PersistentSession } from "../lib/persistent-sessions";
import { PersistentSessionChatView } from "./PersistentSessionChatView";
import { PersistentSessionEmptyState } from "./PersistentSessionEmptyState";
import { PersistentSessionChoiceRow } from "./PersistentSessionEntry";
import { usePersistentSessionListing } from "./use-persistent-session-listing";
import { V3ErrorNotice } from "./V3ErrorNotice";

export type HomePasDockMode = "collapsed" | "default" | "expanded";

export interface HomePasDockHandle {
  insertReference(cardNumber: number): boolean;
  focusInput(): void;
}

export interface HomePasDockSample {
  title: string;
  connected: boolean;
  portrait: string | null;
  sessions: readonly PersistentSession[];
  selectedSessionId: string | null;
  onSelectSession?(sessionId: string): void;
  body(register: RegisterGeneratedTextActions): ReactNode;
}

export interface HomePasDockProps {
  email: string | null;
  isAdmin: boolean;
  isMobile: boolean;
  mode: HomePasDockMode;
  onModeChange(mode: HomePasDockMode): void;
  onRestore(): void;
  isNodeConnected(nodeId: string): boolean;
  onConnectionError?: () => void;
  onCreate(): void;
  onOpenCodingAgents(): void;
  showRestore?: boolean;
  sample?: HomePasDockSample;
  ref?: Ref<HomePasDockHandle>;
}

type HomePasDockViewProps = Omit<HomePasDockProps, "sample" | "email" | "isAdmin" | "isMobile" | "isNodeConnected" | "onConnectionError" | "onCreate" | "onOpenCodingAgents"> & {
  title: string;
  portrait: string | null;
  connected: boolean | null;
  sessions: readonly PersistentSession[];
  selectedSessionId: string | null;
  onSelectSession?(sessionId: string): void;
  body(register: RegisterGeneratedTextActions): ReactNode;
  rootRef?: Ref<HTMLElement>;
};

function HomePasDockView({
  mode,
  onModeChange,
  onRestore,
  showRestore = false,
  ref,
  rootRef,
  title,
  portrait,
  connected,
  sessions,
  selectedSessionId,
  onSelectSession,
  body,
}: HomePasDockViewProps) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [flash, setFlash] = useState(false);
  const composerRef = useRef<Parameters<RegisterGeneratedTextActions>[0]>(null);
  const switchRef = useRef<HTMLButtonElement>(null);
  const headWrapRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLButtonElement>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousMode = useRef(mode);

  useEffect(() => () => { if (flashTimer.current !== null) clearTimeout(flashTimer.current); }, []);
  useEffect(() => { setMenuOpen(false); }, [selectedSessionId]);

  useEffect(() => {
    const changed = previousMode.current !== mode;
    previousMode.current = mode;
    if (!changed || mode !== "collapsed") return;
    const active = document.activeElement;
    if (!active || active === document.body || !document.body.contains(active)) restoreRef.current?.focus();
  }, [mode]);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setMenuOpen(false);
      switchRef.current?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && headWrapRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [menuOpen]);

  useImperativeHandle(ref, () => ({
    insertReference(cardNumber: number) {
      const inserted = composerRef.current?.insertReference(selectedSessionId ?? "", `#${cardNumber}`) ?? false;
      if (!inserted) return false;
      setFlash(true);
      if (flashTimer.current !== null) clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlash(false), 600);
      return true;
    },
    focusInput() {
      composerRef.current?.focusInput?.();
    },
  }), [selectedSessionId]);

  const registerGeneratedTextActions = useCallback<RegisterGeneratedTextActions>((handle) => {
    composerRef.current = handle;
  }, []);

  const hasChoices = sessions.length > 0;
  const headerVisible: boolean = mode !== "collapsed";
  const restoreVisible = mode === "collapsed" || showRestore;

  return <section
    ref={rootRef}
    className="v3-home-pas-dock"
    data-testid="home-pas-dock"
    data-mode={mode}
    data-ref-flash={flash ? "true" : undefined}
    aria-label={t("cards.homePas.title")}
  >
    {headerVisible ? <div className="v3-home-pas-head-wrap" ref={headWrapRef}>
      <div className="v3-home-pas-head" data-testid="home-pas-head">
        <span className="v3-home-pas-avatar">
          <ProfileAvatar role="assistant" shape="circle" hasPortrait={Boolean(portrait)} portraitUrl={portrait} fallbackEmoji="🤖" />
        </span>
        <button type="button" ref={switchRef} className="v3-home-pas-switch" data-testid="home-pas-switch"
          aria-haspopup="menu" aria-expanded={menuOpen} disabled={!hasChoices}
          onClick={() => setMenuOpen(open => !open)}>
          <span className="v3-home-pas-name">{title}</span>
          {hasChoices ? <ChevronDown aria-hidden="true" /> : null}
        </button>
        {connected === null ? null : <span className="v3-home-pas-connection" data-testid="home-pas-connection" data-connected={connected ? "true" : "false"}>
          <i aria-hidden="true" />
          {t(connected ? "ui.constellationIndex.nodeConnected" : "ui.constellationIndex.nodeDisconnected")}
        </span>}
        <span className="v3-home-pas-modes" role="group" aria-label={t("cards.homePas.modeGroup")}>
          <DashboardIconCap appearance="bare" size="small" data-mode-button="collapsed" aria-pressed={mode === "collapsed"}
            label={t("cards.homePas.collapse")} onClick={() => onModeChange("collapsed")}>
            <ChevronDown className="h-4 w-4" aria-hidden="true" />
          </DashboardIconCap>
          <DashboardIconCap appearance="bare" size="small" data-mode-button="default" aria-pressed={mode === "default"}
            label={t("cards.homePas.defaultMode")} onClick={() => onModeChange("default")}>
            <Square className="h-4 w-4" aria-hidden="true" />
          </DashboardIconCap>
          <DashboardIconCap appearance="bare" size="small" data-mode-button="expanded" aria-pressed={mode === "expanded"}
            label={t("cards.homePas.expand")} onClick={() => onModeChange("expanded")}>
            <ChevronUp className="h-4 w-4" aria-hidden="true" />
          </DashboardIconCap>
        </span>
      </div>
      {menuOpen && hasChoices ? <div className="v3-home-pas-menu" data-testid="home-pas-menu" role="menu" aria-label={t("cards.homePas.switch")}>
        {sessions.map(session => <div key={session.session_id} data-pas-choice={session.session_id}>
          <PersistentSessionChoiceRow session={session} selected={session.session_id === selectedSessionId}
            onSelect={() => { setMenuOpen(false); switchRef.current?.focus(); onSelectSession?.(session.session_id); }} />
        </div>)}
      </div> : null}
    </div> : null}
    <div className="v3-home-pas-body" data-mode={mode}>
      {restoreVisible ? <button type="button" ref={restoreRef} className="v3-home-pas-restore" data-testid="home-pas-restore"
        aria-label={t("cards.homePas.open")} title={t("cards.homePas.open")} onClick={onRestore}>
        <ChevronUp aria-hidden="true" />
        <span className="v3-home-pas-sr">{t("cards.homePas.open")}</span>
      </button> : null}
      {body(registerGeneratedTextActions)}
    </div>
  </section>;
}

function HomePasDockLive({
  email,
  isAdmin,
  isMobile,
  mode,
  onModeChange,
  onRestore,
  isNodeConnected,
  onConnectionError,
  onCreate,
  onOpenCodingAgents,
  showRestore = false,
  ref,
}: HomePasDockProps) {
  const { t } = useTranslation();
  const { listing, selectedSessionId, selectSession } = usePersistentSessionListing(email);
  const resource = listing.sessions.find(session => session.session_id === selectedSessionId) ?? listing.sessions[0] ?? null;
  const storeScope = useMemo(() => createChatSessionStore(selectedSessionId), [selectedSessionId]);
  const rootRef = useRef<HTMLElement>(null);
  const retryFocus = useRef(false);
  const chat = usePasChat({
    resource,
    email,
    onConnectionError,
    isNodeConnected,
    isMobile,
    storeScope,
  });
  useEffect(() => {
    if (!retryFocus.current || listing.loading || listing.error || !chat.chatReady) return;
    retryFocus.current = false;
    const target = (chat.inputDisabled ? null : rootRef.current?.querySelector<HTMLElement>('[data-slot="chat-input-body"]'))
      ?? rootRef.current?.querySelector<HTMLElement>('[data-testid="home-pas-switch"]');
    target?.focus();
  }, [chat.chatReady, chat.inputDisabled, listing.error, listing.loading, listing.sessions, resource]);
  const resolvePortrait = useAgentPortraitUrlResolver();
  const portrait = resolvePortrait(resource?.agent_id ?? null) || null;
  const connected = resource ? Boolean(resource.node_id && isNodeConnected(resource.node_id)) : null;
  const title = (resource?.pas_kind === "main" ? t("admin.multi.main") + " · " : "")
    + (resource?.display_name ?? resource?.session_id ?? t("cards.homePas.title"));

  const body = (register: RegisterGeneratedTextActions) => {
    if (listing.loading) return <div className="v3-home-pas-state"><FrameLoading label={t("ui.constellationIndex.loadingPas")} /></div>;
    if (listing.error) return <div className="v3-home-pas-state">
      <V3ErrorNotice message={t("ui.constellationIndex.pasFailed")} detail={listing.error} onRetry={() => { retryFocus.current = true; listing.retry(); }} retryLabel={t("ui.constellationIndex.retry")} />
    </div>;
    if (listing.sessions.length === 0) return listing.defaults ? <div className="v3-home-pas-state">
      <PersistentSessionEmptyState api={listing.api} defaults={listing.defaults} isAdmin={isAdmin}
        onOpenCodingAgents={onOpenCodingAgents} onCreate={onCreate} />
    </div> : <p className="v3-home-pas-state">{t("ui.constellationIndex.emptyPas")}</p>;
    if (resource) return <>
      {listing.defaults?.main_pas_missing && <PersistentSessionEmptyState api={listing.api} defaults={listing.defaults}
        refresh={listing.refresh} isAdmin={isAdmin} onOpenCodingAgents={onOpenCodingAgents} onCreate={onCreate} />}
      <PersistentSessionChatView
        {...chat.chatProps}
        key={resource.session_id}
        sessionId={resource.session_id}
        presentation="manuscript"
        storeScope={storeScope}
        noticeInputLines
        hideCardStatusTimelineRows
        registerGeneratedTextActions={register}
      />
    </>;
    return <p className="v3-home-pas-state">{t("ui.constellationIndex.emptyPas")}</p>;
  };

  return <HomePasDockView
    ref={ref}
    rootRef={rootRef}
    mode={mode}
    onModeChange={onModeChange}
    onRestore={onRestore}
    showRestore={showRestore}
    title={title}
    portrait={portrait}
    connected={connected}
    sessions={listing.sessions}
    selectedSessionId={selectedSessionId}
    onSelectSession={selectSession}
    body={body}
  />;
}

export function HomePasDock(props: HomePasDockProps) {
  if (props.sample) {
    const { sample } = props;
    return <HomePasDockView
      ref={props.ref}
      mode={props.mode}
      onModeChange={props.onModeChange}
      onRestore={props.onRestore}
      showRestore={props.showRestore}
      title={sample.title}
      portrait={sample.portrait}
      connected={sample.connected}
      sessions={sample.sessions}
      selectedSessionId={sample.selectedSessionId}
      onSelectSession={sample.onSelectSession}
      body={sample.body}
    />;
  }
  return <HomePasDockLive {...props} />;
}
