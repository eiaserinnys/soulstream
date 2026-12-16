import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionSummary } from "@seosoyoung/soul-ui";
import { ConstellationEngine, type HudText, type SpotlightTarget, type SystemSnapshot } from "../engine";
import { buildSystems, snapshotFor } from "./adapter";
import type { ObstacleRegistry } from "./constellation-obstacles";

const OVERLAY = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],dialog[open]';

/** 열린 대화상자, 팝오버, 메뉴, 선택 목록이 있거나 그 안에서 누른 키는 카메라를 움직이지 않는다. */
export function overlayBlocksCamera(target: EventTarget | null): boolean {
  if (target instanceof Element && target.closest(OVERLAY)) return true;
  return Array.from(document.querySelectorAll(OVERLAY)).some((element) => !element.closest('[hidden],[inert],[aria-hidden="true"]'));
}

export function useConstellationHudText(): HudText {
  const { t } = useTranslation();
  return useMemo<HudText>(() => ({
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
    events: {
      birth: t("ui.constellationReview.event.birth"),
      run: t("ui.constellationReview.event.run"),
      death: t("ui.constellationReview.event.death"),
    },
  }), [t]);
}

export interface ConstellationEngineHost {
  onSelect(target: SpotlightTarget): void;
  onHover(target: SpotlightTarget): void;
  isBlocked(target: EventTarget | null): boolean;
  escape(): boolean;
  emptyClick(): boolean;
}

export function useEngineSelection() {
  const engineRef = useRef<ConstellationEngine | null>(null);
  const last = useRef<{ engine: ConstellationEngine; cardId: string | null; sessionId: string | null; pas: boolean } | null>(null);
  const select = useCallback((cardId: string | null, sessionId: string | null, pas = false) => {
    const engine = engineRef.current;
    if (!engine || document.visibilityState === "hidden") return;
    const prev = last.current;
    if (prev?.engine === engine && prev.cardId === cardId && prev.sessionId === sessionId && prev.pas === pas) return;
    engine.select(cardId, sessionId, pas);
    last.current = { engine, cardId, sessionId, pas };
  }, []);
  return { engineRef, select };
}

export function useConstellationEngine({
  controller,
  isMobile, hudText, host, leftRef, rightRef, stripRef, obstacles, canvasRef, hudRef, dialRef, ready, cards, sessions, details, selection, layoutKey,
}: {
  controller: ReturnType<typeof useEngineSelection>;
  isMobile: boolean;
  hudText: HudText;
  host: ConstellationEngineHost;
  leftRef: RefObject<HTMLElement | null>;
  rightRef: RefObject<HTMLElement | null>;
  stripRef: RefObject<HTMLElement | null>;
  obstacles: ObstacleRegistry;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  hudRef: RefObject<HTMLDivElement | null>;
  dialRef: RefObject<HTMLDivElement | null>;
  ready: boolean;
  cards: readonly CardRow[];
  sessions: readonly SessionSummary[];
  details: Record<string, CardDetail>;
  selection: { cardId: string | null; sessionId: string | null; pas: boolean };
  layoutKey: string;
}) {
  const { t } = useTranslation();
  const { engineRef, select } = controller;
  const previousSystems = useRef<readonly SystemSnapshot[] | null>(null);
  const pendingSystems = useRef<readonly SystemSnapshot[] | null>(null);
  const pendingSelection = useRef<{ cardId: string | null; sessionId: string | null; pas: boolean } | null>(null);
  const latest = useRef(host);
  latest.current = host;
  const failureText = useMemo(() => ({
    message: t("ui.constellationReview.failure"),
    retry: t("ui.constellationReview.retry"),
  }), [t]);

  useEffect(() => {
    if (isMobile) return;
    const canvas = canvasRef.current;
    const hud = hudRef.current;
    if (!canvas || !hud) return;
    const engine = new ConstellationEngine({
      canvas,
      hud,
      dialHost: dialRef.current ?? undefined,
      text: hudText,
      failure: failureText,
      getObstacles: () => obstacles.rects(),
      getEdges: () => ({
        left: leftRef.current?.getBoundingClientRect().right ?? 0,
        right: rightRef.current?.getBoundingClientRect().left ?? document.documentElement.clientWidth,
        top: stripRef.current?.getBoundingClientRect().bottom ?? 0,
      }),
      onSelect: (target) => latest.current.onSelect(target),
      onHover: (target) => latest.current.onHover(target),
      onEmptyClick: () => latest.current.emptyClick(),
      isBlocked: (target) => latest.current.isBlocked(target),
      escape: () => latest.current.escape(),
    });
    engineRef.current = engine;
    const stopObserving = obstacles.onResize(() => engine.invalidate());
    return () => {
      stopObserving();
      engineRef.current = null;
      engine.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMobile]);

  useEffect(() => {
    engineRef.current?.setText(hudText, failureText);
  }, [failureText, hudText]);

  const systems = useMemo(() => (
    ready
      ? buildSystems(cards, sessions, details, { selectedSessionId: selection.sessionId, previous: previousSystems.current })
      : null
  ), [ready, cards, sessions, details, selection.sessionId]);
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !systems || systems === previousSystems.current) return;
    if (document.visibilityState === "hidden") {
      pendingSystems.current = systems;
      return;
    }
    engine.update(snapshotFor(systems, previousSystems.current));
    previousSystems.current = systems;
    pendingSystems.current = null;
  }, [systems]);

  useEffect(() => {
    if (document.visibilityState === "hidden") {
      pendingSelection.current = { cardId: selection.cardId, sessionId: selection.sessionId, pas: selection.pas };
      return;
    }
    pendingSelection.current = null;
    select(selection.cardId, selection.sessionId, selection.pas);
  }, [select, selection.cardId, selection.sessionId, selection.pas]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") return;
      const engine = engineRef.current;
      if (!engine) return;
      const pending = pendingSystems.current;
      if (pending && pending !== previousSystems.current) {
        engine.update(snapshotFor(pending, previousSystems.current));
        previousSystems.current = pending;
      }
      pendingSystems.current = null;
      const nextSelection = pendingSelection.current;
      if (nextSelection) {
        select(nextSelection.cardId, nextSelection.sessionId, nextSelection.pas);
        pendingSelection.current = null;
      }
      engine.invalidate();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [engineRef, select]);

  useEffect(() => {
    engineRef.current?.invalidate();
  }, [layoutKey]);

  return systems;
}

export function useIndexDesignAttributes() {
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
}
