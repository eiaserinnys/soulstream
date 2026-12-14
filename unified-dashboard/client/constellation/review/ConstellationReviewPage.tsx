import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Play, Plus, RotateCcw, Trash2, ZoomIn, ZoomOut } from "lucide-react";
import { DashboardIconCap } from "@seosoyoung/soul-ui";
import { ConstellationEngine, type EngineStatus, type HudText } from "../engine";
import { addSampleSystem, createSampleSystems, markNextComplete, markNextRunning, removeLastSystem, totalSessions, type SampleText } from "./sample-data";
import "../constellation-tokens.css";
import "../constellation.css";

const STATE_KEYS = ["draft", "queue", "run", "block", "ask", "review"] as const;

export function ConstellationReviewPage() {
  const { t } = useTranslation();
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<ConstellationEngine | null>(null);
  const texts = useMemo<SampleText>(() => ({
    title: (n) => n === 108 ? t("ui.constellationReview.longTitle") : t("ui.constellationReview.sampleTitle", { n }),
    session: (n) => t("ui.constellationReview.sampleSession", { n }),
    message: (n) => t("ui.constellationReview.sampleMessage", { n }),
    agent: t("ui.constellationReview.sampleAgent"),
    node: t("ui.constellationReview.sampleNode"),
    model: t("ui.constellationReview.sampleModel"),
  }), [t]);
  const [systems, setSystems] = useState(() => createSampleSystems(texts));
  const systemsRef = useRef(systems);
  systemsRef.current = systems;
  const [phase, setPhase] = useState<EngineStatus["phase"]>("loading");
  const [selection, setSelection] = useState<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const hud = hudRef.current;
    const stage = stageRef.current;
    if (!canvas || !hud || !stage) return;
    const root = document.documentElement;
    const design = root.getAttribute("data-design");
    const look = root.getAttribute("data-look");
    root.setAttribute("data-design", "index");
    root.setAttribute("data-look", "obsidian");
    const texts: HudText = {
      states: Object.fromEntries(STATE_KEYS.map((state) => [state, t(`ui.constellationReview.state.${state}`)])) as HudText["states"],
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
    };
    const engine = new ConstellationEngine({
      canvas,
      hud,
      text: texts,
      failure: { message: t("ui.constellationReview.failure"), retry: t("ui.constellationReview.retry") },
      getObstacles: () => [...stage.querySelectorAll<HTMLElement>("[data-obstacle]")].map((node) => node.getBoundingClientRect()),
      onSelect: (target) => {
        stage.dataset.selection = target.cardId ?? "";
        setSelection(target.cardId ? systemsRef.current.find((item) => item.cardId === target.cardId)?.title ?? null : null);
      },
      onStatus: (status) => {
        setPhase(status.phase);
        stage.dataset.enginePhase = status.phase;
      },
      onCamera: (camera) => {
        stage.dataset.cameraZoom = camera.zoom.toFixed(3);
      },
    });
    engineRef.current = engine;
    engine.update({ systems: systemsRef.current });
    return () => {
      engine.dispose();
      engineRef.current = null;
      if (design === null) root.removeAttribute("data-design");
      else root.setAttribute("data-design", design);
      if (look === null) root.removeAttribute("data-look");
      else root.setAttribute("data-look", look);
    };
  }, [t]);

  useEffect(() => {
    engineRef.current?.update({ systems });
  }, [systems]);

  const act = useCallback((change: (current: typeof systems) => typeof systems) => {
    setSystems((current) => change(current));
  }, []);

  return (
    <div className="constellation-review" data-testid="constellation-review">
      <div className="constellation-stage" ref={stageRef} data-testid="constellation-stage">
        <canvas ref={canvasRef} className="constellation-canvas" data-testid="constellation-canvas" aria-label={t("ui.constellationReview.title")} />
        <div ref={hudRef} className="constellation-hud" data-testid="constellation-hud" />
        <div className="constellation-loading" hidden={phase !== "loading"}>{t("ui.constellationReview.loading")}</div>
        <div className="constellation-tools" data-obstacle data-testid="constellation-tools">
          <DashboardIconCap appearance="bare" label={t("ui.constellationReview.addCard")} data-testid="constellation-add" onClick={() => act((current) => addSampleSystem(current, texts))}>
            <Plus className="h-4 w-4" aria-hidden="true" />
          </DashboardIconCap>
          <DashboardIconCap appearance="bare" label={t("ui.constellationReview.start")} data-testid="constellation-start" onClick={() => act(markNextRunning)}>
            <Play className="h-4 w-4" aria-hidden="true" />
          </DashboardIconCap>
          <DashboardIconCap appearance="bare" label={t("ui.constellationReview.complete")} data-testid="constellation-complete" onClick={() => act(markNextComplete)}>
            <Check className="h-4 w-4" aria-hidden="true" />
          </DashboardIconCap>
          <DashboardIconCap appearance="bare" label={t("ui.constellationReview.remove")} data-testid="constellation-remove" onClick={() => act(removeLastSystem)}>
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </DashboardIconCap>
          <DashboardIconCap appearance="bare" label={t("ui.constellationReview.zoomIn")} data-testid="constellation-zoom-in" onClick={() => engineRef.current?.zoomBy(1.2)}>
            <ZoomIn className="h-4 w-4" aria-hidden="true" />
          </DashboardIconCap>
          <DashboardIconCap appearance="bare" label={t("ui.constellationReview.zoomOut")} data-testid="constellation-zoom-out" onClick={() => engineRef.current?.zoomBy(1 / 1.2)}>
            <ZoomOut className="h-4 w-4" aria-hidden="true" />
          </DashboardIconCap>
          <DashboardIconCap appearance="bare" label={t("ui.constellationReview.reset")} data-testid="constellation-reset" onClick={() => engineRef.current?.resetView()}>
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
          </DashboardIconCap>
        </div>
        <p className="constellation-caption" data-obstacle data-testid="constellation-caption">
          <span>{t("ui.constellationReview.caption", { systems: systems.length, sessions: totalSessions(systems) })}</span>
          {selection ? <span data-testid="constellation-selection">{t("ui.constellationReview.selected", { title: selection })}</span> : null}
        </p>
      </div>
    </div>
  );
}
