import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Button, DashboardIconCap } from "@seosoyoung/soul-ui";
import { ArrowLeftRight, RefreshCw } from "lucide-react";
import type { PersistentSession } from "../../lib/persistent-sessions";
import { PersistentSessionChatView } from "../../v3/PersistentSessionChatView";
import { PersistentSessionEmptyState } from "../../v3/PersistentSessionEmptyState";
import { isTextSelectionClick } from "../../v3/text-selection-click";
import type { PasChatState } from "./use-pas-chat";
import type { ConstellationPasListing } from "./use-constellation-index-data";
import { mergeRefs, useObstacleRef } from "./constellation-obstacles";

const TOP_GAP = 24;

export const ConstellationPasDock = memo(function ConstellationPasDock({
  resource,
  listing,
  chat,
  expanded,
  rightOpen,
  cardDetailOpen,
  onExpandedChange,
  onPick,
  isAdmin,
  onCreate,
  onOpenCodingAgents,
  ref,
}: {
  ref?: Ref<HTMLElement>;
  resource: PersistentSession | null;
  listing: ConstellationPasListing;
  chat: PasChatState;
  expanded: boolean;
  rightOpen: boolean;
  cardDetailOpen: boolean;
  onExpandedChange(expanded: boolean): void;
  onPick(): void;
  isAdmin: boolean;
  onCreate(): void;
  onOpenCodingAgents(): void;
}) {
  const { t } = useTranslation();
  const dockRef = useRef<HTMLElement>(null);
  const pointerPress = useRef(false);
  const composerAnchorRef = useRef<HTMLDivElement>(null);
  const [expandedTop, setExpandedTop] = useState<number | null>(null);
  const [inputBox, setInputBox] = useState<{ top: number; height: number } | null>(null);
  const attachDock = useMemo(() => mergeRefs(dockRef, ref), [ref]);
  const emptyObstacleRef = useObstacleRef<HTMLDivElement>();
  const attachEmpty = useMemo(() => mergeRefs(ref, emptyObstacleRef), [emptyObstacleRef, ref]);
  const headerObstacleRef = useObstacleRef<HTMLElement>();
  const fullObstacleRef = useObstacleRef<HTMLDivElement>();
  const bodyObstacleRef = useObstacleRef<HTMLDivElement>();
  const inputObstacleRef = useObstacleRef<HTMLDivElement>();

  useEffect(() => {
    const release = () => {
      pointerPress.current = false;
    };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    return () => {
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
    };
  }, []);

  useLayoutEffect(() => {
    if (!expanded) {
      setExpandedTop(null);
      return;
    }
    const dock = dockRef.current;
    if (!dock) return;
    const measure = () => {
      const box = dock.getBoundingClientRect();
      let bottom = 0;
      for (const selector of [".ci-toolstrip", ".ci-search"]) {
        for (const element of document.querySelectorAll<HTMLElement>(selector)) {
          const rect = element.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          if (rect.right <= box.left || rect.left >= box.right) continue;
          bottom = Math.max(bottom, rect.bottom);
        }
      }
      if (bottom <= 0) return;
      const next = Math.round(bottom + TOP_GAP);
      setExpandedTop((current) => (current === next ? current : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    for (const element of document.querySelectorAll<HTMLElement>(".ci-toolstrip, .ci-search")) observer.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [expanded, rightOpen, cardDetailOpen]);

  useLayoutEffect(() => {
    if (expanded || !cardDetailOpen) {
      setInputBox(null);
      return;
    }
    const dock = dockRef.current;
    const anchor = composerAnchorRef.current;
    if (!dock || !anchor) return;
    const measure = () => {
      const dockBox = dock.getBoundingClientRect();
      const anchorBox = anchor.getBoundingClientRect();
      const top = Math.round(anchorBox.top - dockBox.top);
      const height = Math.round(anchorBox.height);
      if (top < 0 || height <= 0) return;
      setInputBox((current) => (current?.top === top && current.height === height ? current : { top, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    observer.observe(anchor);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [expanded, cardDetailOpen, resource?.session_id]);

  if (!listing.loading && !listing.error && listing.defaults && listing.sessions.length === 0) {
    return (
      <div ref={attachEmpty as Ref<HTMLDivElement>} className="ci-pas-dock is-empty" data-camera-guard data-obstacle data-testid="ci-pas-dock" data-expanded="false">
        <PersistentSessionEmptyState
          api={listing.api}
          defaults={listing.defaults}
          isAdmin={isAdmin}
          onOpenCodingAgents={onOpenCodingAgents}
          onCreate={onCreate}
        />
      </div>
    );
  }

  return (
    <section
      ref={attachDock}
      className={`ci-pas-dock ci-dock${expanded ? " is-open" : ""}`}
      data-testid="ci-pas-dock"
      data-expanded={expanded ? "true" : "false"}
      aria-label={t("ui.constellationIndex.pasSection")}
      style={expanded && expandedTop !== null ? { top: `${expandedTop}px` } : undefined}
      onPointerDownCapture={() => { pointerPress.current = true; }}
      onFocusCapture={listing.error ? undefined : () => {
        if (pointerPress.current) return;
        onExpandedChange(true);
      }}
    >
      {expanded && <div ref={fullObstacleRef} className="ci-dock-obstacle is-full" data-obstacle aria-hidden="true" />}
      <header ref={headerObstacleRef} className="ci-dock-head" data-camera-guard data-obstacle onClick={(event) => { if (!isTextSelectionClick(event)) onExpandedChange(true); }}>
        <button type="button" className="ci-dock-name" onClick={onPick} title={t("ui.constellationIndex.pasPicker")}>
          {resource?.pas_kind === "main" && t("admin.multi.main") + " · "}{resource?.display_name ?? resource?.session_id ?? t("ui.constellationIndex.pasSection")}
        </button>
        <span className="ci-dock-meta">{resource?.agent_name ?? ""}</span>
        <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.pasPicker")} onClick={onPick}>
          <ArrowLeftRight className="size-4" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true" />
        </DashboardIconCap>
      </header>
      <div className="ci-dock-body" data-camera-guard onClick={(event) => { if (!isTextSelectionClick(event)) onExpandedChange(true); }}>
        {listing.loading ? (
          <p className="ci-note">{t("ui.constellationIndex.loadingPas")}</p>
        ) : listing.error ? (
          <div className="ci-note" role="alert">
            <p>{t("ui.constellationIndex.pasFailed")}</p>
            <Button variant="outline" onClick={listing.retry}><RefreshCw className="size-4" aria-hidden="true" />{t("ui.constellationIndex.retry")}</Button>
          </div>
        ) : !resource ? (
          <p className="ci-note">{t("ui.constellationIndex.emptyPas")}</p>
        ) : (
          <>
            {listing.defaults?.main_pas_missing && <PersistentSessionEmptyState api={listing.api} defaults={listing.defaults}
              refresh={listing.refresh} isAdmin={isAdmin} onOpenCodingAgents={onOpenCodingAgents} onCreate={onCreate} />}
            <PersistentSessionChatView
              key={resource.session_id}
              sessionId={resource.session_id}
              presentation="manuscript"
              hideCardStatusTimelineRows
              noticeInputLines
              composerAnchorRef={composerAnchorRef}
              {...chat.chatProps}
            />
          </>
        )}
      </div>
      {!expanded && !cardDetailOpen && <div ref={bodyObstacleRef} className="ci-dock-obstacle is-body" data-obstacle aria-hidden="true" />}
      {!expanded && cardDetailOpen && inputBox && (
        <div ref={inputObstacleRef} className="ci-dock-obstacle is-input" data-obstacle aria-hidden="true"
          style={{ top: inputBox.top, height: inputBox.height }} />
      )}
    </section>
  );
});
