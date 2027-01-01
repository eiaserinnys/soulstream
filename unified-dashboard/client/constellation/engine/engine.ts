import { Camera, overviewUnit } from "./camera";
import { FailureNote, type FailureText } from "./failure";
import { syncFx, updateFx, type StarFx } from "./fx";
import { HORIZON } from "./glsl";
import { Hud } from "./hud";
import type { ScreenPoint } from "./hud/instrument";
import { bindInput } from "./input";
import { lensProject } from "./lens";
import { ZERO, add, clamp, dot, mul } from "./math";
import { ConstellationRenderer } from "./renderer";
import type { SceneEvent, SceneFrame, SceneNodeFx, SceneSystem } from "./scene";
import { SlotTable, slotWorld } from "./slots";
import { makeSystem, sessionPositions, type SystemModel } from "./systems";
import { planTransitions } from "./transitions";
import type { CameraState, ConstellationSnapshot, EngineStatus, HudText, Rect, SpotlightTarget, SystemSnapshot } from "./types";

export interface ConstellationEngineOptions {
  canvas: HTMLCanvasElement;
  hud: HTMLElement;
  dialHost?: HTMLElement;
  text: HudText;
  failure: { message: string; retry: string };
  getObstacles?: () => Rect[];
  getEdges?: () => { left: number; right: number; top?: number };
  onSelect?: (target: SpotlightTarget) => void;
  onHover?: (target: SpotlightTarget) => void;
  onEmptyClick?: () => boolean;
  onCamera?: (camera: CameraState) => void;
  onStatus?: (status: EngineStatus) => void;
  isBlocked?: (target: EventTarget | null) => boolean;
  escape?: () => boolean;
}

interface Exiting {
  model: SystemModel;
  world: number[];
}

const DURATION = 2400;

function sameStructure(before: SystemSnapshot, after: SystemSnapshot): boolean {
  if (before.sessions.length !== after.sessions.length) return false;
  for (let index = 0; index < after.sessions.length; index += 1) {
    const left = before.sessions[index]!;
    const right = after.sessions[index]!;
    if (left.id !== right.id) return false;
    if ((left.parentId ?? null) !== (right.parentId ?? null)) return false;
  }
  return true;
}

export class ConstellationEngine {
  private readonly options: ConstellationEngineOptions;
  private readonly canvas: HTMLCanvasElement;
  private readonly hud: Hud;
  private readonly camera = new Camera();
  private readonly slots = new SlotTable();
  private readonly starFx = new Map<string, StarFx>();
  private readonly nodeFx = new Map<string, SceneNodeFx>();
  private readonly abort = new AbortController();
  private readonly failure: FailureNote;
  private preparing: ConstellationRenderer | null = null;
  private renderer: ConstellationRenderer | null = null;
  private models: SystemModel[] = [];
  private exiting: Exiting[] = [];
  private snapshot: SystemSnapshot[] | null = null;
  private selected = -1;
  private pasSelected = false;
  private selectedCardId: string | null = null;
  private hoverAt: { x: number; y: number } | null = null;
  private hoverKey = "-1|-1";
  private event: SceneEvent | null = null;
  private eventCardId: string | null = null;
  private reduced = false;
  private resting = false;
  private paused = false;
  private failed = false;
  private time = 0;
  private last = 0;
  private raf = 0;
  private fence: WebGLSync | null = null;
  private settling = 0;
  private dirty = true;
  private points: ScreenPoint[] = [];
  private moons: ScreenPoint[] = [];
  private world: number[][] = [];
  private frame: SceneFrame | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;

  constructor(options: ConstellationEngineOptions) {
    this.options = options;
    this.canvas = options.canvas;
    this.reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.paused = this.reduced;
    this.failure = new FailureNote(options.canvas, options.failure, () => this.retry());
    this.hud = new Hud(options.hud, {
      text: options.text,
      dialHost: options.dialHost,
      onSelect: (card, session) => this.selectIndex(card, session, true),
      onHover: (card, session, x, y) => this.emitHover(card, session, x, y),
    });
    this.bindInput();
    this.resizeObserver = new ResizeObserver(() => {
      this.invalidate();
    });
    this.resizeObserver.observe(this.canvas);
    options.onStatus?.({ phase: "loading" });
    this.mount();
  }

  private mount(): void {
    this.failed = false;
    try {
      const renderer = new ConstellationRenderer(this.canvas);
      this.preparing = renderer;
      renderer.prepare(() => {
        if (this.preparing !== renderer || this.failed) return;
        this.preparing = null;
        this.renderer = renderer;
        this.fence = null;
        this.failure.hide();
        performance.mark("constellation-ready");
        this.options.onStatus?.({ phase: "ready" });
        this.last = 0;
        this.invalidate();
      }, (error) => this.fail(error instanceof Error ? error.message : String(error)));
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error));
    }
  }

  private fail(message: string): void {
    this.failed = true;
    this.stopLoop();
    this.options.onStatus?.({ phase: "failed", message });
    this.failure.show();
  }

  retry(): void {
    if (this.disposed) return;
    this.releaseRenderer();
    this.mount();
  }

  private releaseRenderer(): void {
    this.preparing?.dispose();
    this.preparing = null;
    const renderer = this.renderer;
    if (!renderer) return;
    renderer.dispose(this.fence);
    this.fence = null;
    this.renderer = null;
  }

  update(snapshot: ConstellationSnapshot): void {
    const previous = this.snapshot;
    const plan = planTransitions(previous, snapshot.systems, { silent: !!snapshot.reconnect });
    let sceneChanged = plan.transitions.length > 0;
    const oldWorld = new Map<string, number[]>();
    for (const model of this.models) {
      const slot = this.slots.get(model.system.cardId);
      if (slot) oldWorld.set(model.system.cardId, slotWorld(slot, this.time));
    }
    const oldModels = new Map(this.models.map((model) => [model.system.cardId, model]));
    const oldStatuses = new Map((previous ?? []).map((system) => [system.cardId, system.sessions.map((session) => session.status)]));

    for (const transition of plan.transitions) {
      if (transition.kind !== "death" || this.event) continue;
      const model = oldModels.get(transition.cardId);
      if (!model) continue;
      this.exiting.push({ model, world: oldWorld.get(transition.cardId) ?? ZERO });
      this.event = {
        kind: "death",
        index: 0,
        u: 0,
        statuses: [],
        phase: 0,
        power: 0,
        start: performance.now() + (this.reduced ? 0 : 450),
      };
      this.eventCardId = transition.cardId;
    }

    this.slots.update(snapshot.systems, this.time);
    const previousByCard = new Map((previous ?? []).map((system) => [system.cardId, system]));
    const previousModels = new Map(this.models.map((model) => [model.system.cardId, model]));
    this.models = snapshot.systems.map((system, index) => {
      const model = previousModels.get(system.cardId);
      const before = previousByCard.get(system.cardId);
      if (model && before && sameStructure(before, system)) {
        if (previous?.[index]?.cardId !== system.cardId ||
            before.title !== system.title || !!before.owner !== !!system.owner ||
            system.sessions.some((session, i) => session.status !== before.sessions[i]!.status)) {
          sceneChanged = true;
        }
        for (const node of model.flat) node.session = system.sessions[node.index]!;
        model.system = system;
        return model;
      }
      sceneChanged = true;
      return makeSystem(system);
    });
    this.snapshot = snapshot.systems;
    syncFx(this.models, this.starFx, this.nodeFx, this.exiting);
    this.hud.setModels(this.models, this.models.map((model) => model.system.state));

    if (this.selectedCardId) {
      const index = this.models.findIndex((model) => model.system.cardId === this.selectedCardId);
      if (index < 0) this.selectIndex(-1, null, false);
      else this.selected = index;
    }
    if (this.selected >= 0 && this.hud.selected !== this.selected) this.hud.select(this.selected);

    for (const transition of plan.transitions) {
      if (transition.kind === "death" || this.event) continue;
      const index = transition.kind === "birth" ? transition.index : this.models.findIndex((model) => model.system.cardId === transition.cardId);
      if (index < 0) continue;
      this.event = {
        kind: transition.kind === "birth" ? "birth" : "run",
        index,
        u: 0,
        oldState: transition.from,
        statuses: transition.kind === "state" ? (oldStatuses.get(transition.cardId) ?? []) : [],
        phase: (this.time * 0.3) % (Math.PI * 2),
        power: 0,
        start: performance.now() + (this.reduced ? 0 : 450),
      };
      this.eventCardId = transition.cardId;
      break;
    }
    if (sceneChanged) this.invalidate();
  }

  select(cardId: string | null, sessionId: string | null = null, pas = false): void {
    const index = cardId ? this.models.findIndex((model) => model.system.cardId === cardId) : -1;
    this.selectIndex(pas ? this.models.length : index, sessionId, false);
  }

  private selectIndex(index: number, sessionId: string | null, notify: boolean): void {
    const pas = index === this.models.length;
    const next = pas ? -1 : index >= 0 && index < this.models.length ? index : -1;
    const changed = next !== this.selected || pas !== this.pasSelected;
    this.selected = next;
    this.pasSelected = pas;
    this.selectedCardId = next >= 0 ? this.models[next]!.system.cardId : null;
    this.hud.planet = -1;
    this.hud.hotMoon = -1;
    if (changed) {
      this.camera.pas = pas;
      this.camera.zoomLimit = pas ? 2 : 5;
      this.camera.cardId = this.selectedCardId;
      if (this.camera.distance > 0) this.camera.fly(false, !pas && next >= 0);
      for (const a of this.hud.tags()) {
        if (a.active && (a.i === this.selected || a.priority === 10)) a.transfer = { dx: a.x - a.sx, dy: a.y - a.sy, progress: 0 };
      }
      this.hud.select(this.selected);
      this.hud.selectPas(pas);
    }
    const node = this.selected >= 0 && sessionId
      ? this.models[this.selected]!.flat.find((item) => item.id === sessionId)
      : undefined;
    if (node) {
      this.hud.planet = node.index;
      this.hud.lockStart = performance.now();
    }
    this.invalidate();
    if (notify) {
      const model = this.models[this.selected];
      this.options.onSelect?.({
        cardId: model?.system.cardId ?? null,
        sessionId: node ? sessionId : null,
        pas,
      });
    }
  }

  private sessionIdAt(card: number, moon: number): string | null {
    if (moon < 0) return null;
    return this.models[card]?.flat.find((node) => node.index === moon)?.id ?? null;
  }

  hoverCard(id: string | null): void {
    const index = id === null ? -1 : this.models.findIndex(model => model.system.cardId === id);
    this.highlight(index);
    this.hud.hotMoon = -1;
    this.invalidate();
  }

  private hotLabel?: HTMLElement;

  private highlight(index: number): void {
    this.hud.hover = index;
    const label = this.hud.labels[index];
    if (this.hotLabel === label) return;
    this.hotLabel?.classList.remove("is-hot");
    label?.classList.add("is-hot");
    this.hotLabel = label;
  }

  private emitHover(card: number, sessionId: string | null, x?: number, y?: number): void {
    const model = this.models[card];
    const node = model && sessionId ? model.flat.find((item) => item.id === sessionId) : undefined;
    this.highlight(card);
    this.hud.hotMoon = node ? node.index : -1;
    if (x !== undefined && y !== undefined) this.hoverAt = { x, y };
    const key = `${card}|${sessionId}`;
    if (key !== this.hoverKey) this.invalidate();
    this.hoverKey = key;
    this.options.onHover?.({
      cardId: model?.system.cardId ?? null,
      sessionId: node ? sessionId : null,
      pas: card === this.models.length,
      x: this.hoverAt?.x,
      y: this.hoverAt?.y,
    });
  }

  zoomBy(factor: number): void {
    this.camera.magnify(factor, this.reduced);
    this.invalidate();
  }

  resetView(): void {
    this.selectIndex(-1, null, true);
    this.camera.pas = false;
    this.camera.fly(true);
    this.invalidate();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.invalidate();
  }

  setText(text: HudText, failure?: FailureText): void {
    this.hud.text.states = text.states;
    this.hud.text.roles = text.roles;
    this.hud.text.sessionStatus = text.sessionStatus;
    this.hud.text.events = text.events;
    if (failure) this.failure.setText(failure);
    this.hud.setModels(this.models, this.models.map((model) => model.system.state));
    this.invalidate();
  }

  setResting(resting: boolean): void {
    if (resting === this.resting) return;
    this.resting = resting;
    this.last = 0;
    this.invalidate();
  }

  private stopLoop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.last = 0;
  }

  private schedule(): void {
    if (!this.raf && this.renderer && !this.failed && !this.disposed && !document.hidden) {
      this.raf = requestAnimationFrame(this.tick);
    }
  }

  invalidate(): void {
    this.dirty = true;
    this.schedule();
  }

  dispose(): void {
    this.disposed = true;
    this.stopLoop();
    this.abort.abort();
    this.resizeObserver?.disconnect();
    this.releaseRenderer();
    this.hud.overlay.remove();
    this.hud.labelsHost.remove();
    this.hud.dial?.remove();
    this.failure.dispose();
  }

  private bindInput(): void {
    bindInput({
      canvas: this.canvas,
      signal: this.abort.signal,
      camera: this.camera,
      isReduced: () => this.reduced,
      setReduced: (reduced) => {
        this.reduced = reduced;
        this.paused = reduced;
      },
      hit: (event) => this.hit(event),
      hover: (i, j, x, y) => {
        this.hoverAt = x === undefined || y === undefined ? null : { x, y };
        this.setHover(i, this.sessionIdAt(i, j), x, y);
      },
      select: (i, j) => this.selectIndex(i, this.sessionIdAt(i, j), true),
      clear: () => {
        if (this.options.onEmptyClick?.()) {
          this.invalidate();
          return;
        }
        this.selectIndex(-1, null, true);
      },
      onEmptyClick: this.options.onEmptyClick,
      hasSelection: () => this.selected >= 0,
      zoomBy: (factor) => this.zoomBy(factor),
      invalidate: () => this.invalidate(),
      pauseLoop: () => this.stopLoop(),
      restart: () => this.invalidate(),
      isBlocked: this.options.isBlocked,
      escape: this.options.escape,
    });
    this.canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      this.fail("context lost");
    }, { signal: this.abort.signal });
    this.canvas.addEventListener("webglcontextrestored", () => this.retry(), { signal: this.abort.signal });
  }

  private setHover(i: number, sessionId: string | null, x?: number, y?: number): void {
    if (i < 0 && this.hud.hover === i && this.hud.hotMoon === -1) return;
    this.emitHover(i, sessionId, x, y);
  }

  private hit(event: PointerEvent): { i: number; j: number } | null {
    const x = event.clientX;
    const y = event.clientY;
    let best = event.pointerType === "touch" ? 21 : 15;
    let found: { i: number; j: number } | null = null;
    const check = (point: number[], i: number, j = -1) => {
      const d = Math.hypot(point[0]! - x, point[1]! - y);
      if (point[2]! > 0 && d < best) {
        best = d;
        found = { i, j };
      }
    };
    this.points.forEach((point, i) => check(point, i));
    this.moons.forEach((point, j) => check(point, this.selected, j));
    return found;
  }

  private advance(now: number): void {
    if (!this.event) return;
    this.event.u = this.reduced ? 1 : clamp((now - this.event.start) / DURATION, 0, 1);
    this.event.power = Math.sin(this.event.u * Math.PI) ** 2;
    if (this.event.u < 1) return;
    if (this.event.kind === "death") {
      const index = this.exiting.findIndex((item) => item.model.system.cardId === this.eventCardId);
      if (index >= 0) {
        const [removed] = this.exiting.splice(index, 1);
        if (removed) {
          const id = removed.model.system.cardId;
          this.starFx.delete(id);
          for (const key of [...this.nodeFx.keys()]) if (key.startsWith(`${id}|`)) this.nodeFx.delete(key);
        }
      }
    }
    this.event = null;
    this.eventCardId = null;
    this.invalidate();
  }

  private tick = (now: number): void => {
    this.raf = 0;
    if (this.failed || this.disposed) return;
    if (document.hidden) return;
    const renderer = this.renderer;
    if (!renderer) return;
    if (this.fence) {
      if (renderer.gl.clientWaitSync(this.fence, 0, 0) === renderer.gl.TIMEOUT_EXPIRED) {
        this.schedule();
        return;
      }
      renderer.gl.deleteSync(this.fence);
      this.fence = null;
    }
    const dt = this.last ? (now - this.last) * 0.001 : 0;
    this.last = now;
    const frozen = this.paused || this.resting;
    if (!frozen) this.time += dt;
    this.advance(now);
    const moving = this.camera.applyInertia(dt);
    const tweening = this.resting && this.hud.clock.active;
    this.hud.pulse(now);
    const busy = !frozen || this.event || this.dirty || this.camera.busy() || moving || tweening || this.hud.hudPulse > 0 || now - this.hud.lockStart < this.hud.metrics.lockMs;
    if (busy) {
      this.dirty = false;
      renderer.resize(this.canvas.clientWidth, this.canvas.clientHeight);
      this.updateFrame(now);
      this.hud.width = this.canvas.clientWidth;
      this.hud.height = this.canvas.clientHeight;
      this.hud.centerOffsetX = this.frame!.centerOffsetX;
      this.hud.originY = this.frame!.originY;
      this.hud.focal = this.frame!.focal;
      this.hud.baseFocal = this.frame!.baseFocal;
      this.hud.distance = this.frame!.distance;
      this.hud.time = this.time;
      this.hud.q = this.camera.q;
      this.hud.basis = this.frame!.basis;
      this.hud.zoom = this.camera.zoom;
      this.hud.warpSpeed = this.frame!.warpSpeed;
      this.hud.speed = Math.hypot(...this.camera.velocity);
      this.hud.points = this.points;
      this.hud.moons = this.moons;
      this.hud.lens = this.frame!.lens;
      this.hud.reduced = this.reduced;
      this.hud.event = this.event ? { index: this.event.kind === "death" ? this.models.length : this.event.index, kind: this.event.kind, u: this.event.u, power: this.event.power } : null;
      this.hud.protectRoutes = this.camera.protectRoutes;
      renderer.draw(this.frame!);
      this.hud.annotate(this.obstacles());
      this.camera.protectRoutes = this.hud.protectRoutes;
      this.settling = frozen ? 30 : 0;
      this.fence = renderer.gl.fenceSync(renderer.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      renderer.gl.flush();
      const basisZ = this.hud.basis[2]!;
      this.options.onCamera?.({ azimuth: Math.atan2(basisZ[0]!, basisZ[2]!), elevation: Math.asin(clamp(basisZ[1]!, -1, 1)), zoom: this.camera.zoom });
    } else if (this.settling > 0) {
      this.settling--;
      this.hud.annotate(this.obstacles());
    }
    if (!this.resting || busy || this.settling > 0) this.schedule();
    else this.last = 0;
  };

  private updateFrame(now: number): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    this.world = this.models.map((model) => {
      const slot = this.slots.get(model.system.cardId);
      return slot ? slotWorld(slot, this.time) : ZERO;
    });
    this.world.push(ZERO);
    const allWorld = [...this.world, ...this.exiting.map((item) => item.world)];
    const edges = this.options.getEdges?.();
    const leftEdge = edges?.left ?? 0;
    const rightEdge = edges?.right ?? width;
    this.hud.leftEdge = leftEdge;
    this.hud.rightEdge = rightEdge;
    this.hud.toolsBottom = edges?.top ?? 0;
    const pasIndex = this.models.length;
    const selected = this.pasSelected ? pasIndex : this.selected;
    this.camera.pas = this.pasSelected;
    this.camera.zoomLimit = this.pasSelected ? 2 : 5;
    const viewport = { width, height, world: this.world, reduced: this.reduced, now, leftEdge, rightEdge };
    if (!this.camera.distance && selected >= 0) {
      this.camera.update(now, { ...viewport, selected: -1, pas: false });
      this.camera.fly(false, !this.pasSelected);
    }
    const view = this.camera.update(now, { ...viewport, selected, pas: this.pasSelected });
    const project = (point: number[]): ScreenPoint => {
      const delta = add(point, mul(view.center, -1));
      const depth = view.distance - dot(delta, view.basis[2]!);
      return [view.centerOffsetX + (view.focal * dot(delta, view.basis[0]!)) / depth, view.originY - (view.focal * dot(delta, view.basis[1]!)) / depth, depth];
    };
    const lensPoint = project(ZERO);
    const lens = {
      x: lensPoint[0]!, y: lensPoint[1]!, z: lensPoint[2]!,
      unit: lensPoint[2]! > 0 ? (view.focal * HORIZON) / lensPoint[2]! : 0,
      fullUnit: overviewUnit({ width, height, leftEdge, rightEdge }),
    };
    this.points = this.world.map(project).map((point, i) => (
      i === pasIndex || (!this.pasSelected && i === this.selected) ? point : lensProject(lens, point)
    ));
    this.hud.flightProgress = view.flight?.progress ?? null;
    const renderPoints = allWorld.map(project);
    const model = this.models[this.selected];
    this.moons = model ? sessionPositions(model, this.world[this.selected]!, this.time).map((point) => project(point)) : [];
    updateFx(this.models, this.starFx, this.nodeFx, {
      selected: this.selected,
      hover: this.hud.hover,
      planet: this.hud.planet,
      hotMoon: this.hud.hotMoon,
      points: this.points,
      clock: this.hud.clock,
    }, this.reduced);
    const systems: SceneSystem[] = this.models.map((item) => {
      const fx = this.starFx.get(item.system.cardId) ?? { starGlow: 0, starStrength: 1, largeLevel: 0 };
      return { ...fx, model: item, nodes: item.flat.map((node) => this.nodeFx.get(`${item.system.cardId}|${node.id}`) ?? { litLevel: 0, orbitLevel: 1 }) };
    });
    for (const item of this.exiting) {
      const fx = this.starFx.get(item.model.system.cardId) ?? { starGlow: 0, starStrength: 1, largeLevel: 0 };
      systems.push({ ...fx, model: item.model, nodes: item.model.flat.map((node) => this.nodeFx.get(`${item.model.system.cardId}|${node.id}`) ?? { litLevel: 0, orbitLevel: 1 }) });
    }
    const event = this.event;
    let eventIndex = event?.index ?? -1;
    if (event?.kind === "death") {
      const index = this.exiting.findIndex((item) => item.model.system.cardId === this.eventCardId);
      eventIndex = index >= 0 ? this.models.length + index : -1;
    }
    this.frame = {
      width,
      height,
      dpr: this.renderer?.dpr ?? 1,
      time: this.time,
      basis: view.basis,
      eye: view.eye,
      focal: view.focal,
      baseFocal: view.baseFocal,
      distance: view.distance,
      originY: view.originY,
      centerOffsetX: view.centerOffsetX,
      world: allWorld,
      points: renderPoints,
      systems,
      selected: this.selected,
      hover: this.hud.hover,
      planet: this.hud.planet,
      hotMoon: this.hud.hotMoon,
      lens,
      travel: view.travel,
      warpSpeed: view.warpSpeed,
      hudPulse: this.hud.hudPulse,
      event: event && eventIndex >= 0 ? { ...event, index: eventIndex } : null,
      reduced: this.reduced,
      haze: 1,
    };
  }

  private obstacles(): { x: number; y: number; rx: number; ry: number }[] {
    const rects = [...(this.options.getObstacles?.() ?? [])];
    const dial = this.hud.dial;
    if (dial?.isConnected) {
      const rect = dial.getBoundingClientRect();
      rects.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
    }
    return rects.map((rect) => ({
      x: (rect.left + rect.right) / 2,
      y: (rect.top + rect.bottom) / 2,
      rx: (rect.right - rect.left) / 2,
      ry: (rect.bottom - rect.top) / 2,
    }));
  }
}

export type { CameraState, EngineStatus, HudText, SpotlightTarget };
