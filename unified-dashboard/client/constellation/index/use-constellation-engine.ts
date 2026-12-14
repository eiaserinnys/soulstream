import { useEffect, useMemo, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionSummary } from "@seosoyoung/soul-ui";
import { ConstellationEngine, type HudText, type SpotlightTarget, type SystemSnapshot } from "../engine";
import { buildSystems, snapshotFor } from "./adapter";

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

export function useConstellationEngine({
  isMobile, hudText, host, rootRef, leftRef, rightRef, canvasRef, hudRef, dialRef, ready, cards, sessions, details, selection, layoutKey,
}: {
  isMobile: boolean;
  hudText: HudText;
  host: ConstellationEngineHost;
  rootRef: RefObject<HTMLDivElement | null>;
  leftRef: RefObject<HTMLElement | null>;
  rightRef: RefObject<HTMLElement | null>;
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
  const engineRef = useRef<ConstellationEngine | null>(null);
  const previousSystems = useRef<readonly SystemSnapshot[] | null>(null);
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
    const rectOf = (selector: string) => rootRef.current?.querySelector(selector)?.getBoundingClientRect();
    const engine = new ConstellationEngine({
      canvas,
      hud,
      dialHost: dialRef.current ?? undefined,
      text: hudText,
      failure: failureText,
      getObstacles: () => Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-obstacle]") ?? [])
        .map((element) => element.getBoundingClientRect())
        .map((rect) => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom })),
      getEdges: () => ({
        left: leftRef.current?.getBoundingClientRect().right ?? 0,
        right: rightRef.current?.getBoundingClientRect().left ?? document.documentElement.clientWidth,
        top: rectOf(".ci-toolstrip")?.bottom ?? 0,
      }),
      onSelect: (target) => latest.current.onSelect(target),
      onHover: (target) => latest.current.onHover(target),
      onEmptyClick: () => latest.current.emptyClick(),
      isBlocked: (target) => latest.current.isBlocked(target),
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
    engineRef.current?.select(selection.cardId, selection.sessionId, selection.pas);
  }, [selection.cardId, selection.sessionId, selection.pas]);

  useEffect(() => {
    engineRef.current?.invalidate();
  }, [layoutKey]);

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
  }, [isMobile, rootRef]);

  return { engineRef, systems };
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
