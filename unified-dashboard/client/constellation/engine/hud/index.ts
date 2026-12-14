import { ease, type Quat } from "../math";
import type { SystemModel } from "../systems";
import { TweenClock } from "../tween";
import type { ConstellationState, HudText } from "../types";
import { el, retire, svg } from "./dom";
import { changeWire as changeWireOf } from "./callouts";
import { readout, restingTag, type HudState, type OrbitTag, type SpringTag } from "./state";
import { instrument, readMetrics, type Instrument, type ScreenPoint } from "./instrument";
import { arrangeSessions } from "./arrange";
import { annotateHud } from "./annotate";

export interface HudOptions {
  text: HudText;
  dialHost?: HTMLElement;
  onSelect?: (card: number, session: number) => void;
  onHover?: (card: number, session: number, x?: number, y?: number) => void;
}

export class Hud implements HudState {
  readonly overlay: SVGSVGElement;
  readonly labelsHost: HTMLUListElement;
  readonly clock = new TweenClock();
  readonly metrics;
  readonly text: HudText;
  reduced: boolean;
  width = 0;
  height = 0;
  leftEdge = 0;
  rightEdge = 0;
  selected = -1;
  planet = -1;
  hotMoon = -1;
  hover = -1;
  points: ScreenPoint[] = [];
  moons: ScreenPoint[] = [];
  basis = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  focal = 1;
  baseFocal = 1;
  distance = 1;
  landmarks: { x: number; y: number; z: number; i: number; rx: number; ry: number }[] = [];
  lens = { x: 0, y: 0, z: 0, unit: 1 };
  q: Quat = [0, 0, 0, 1];
  zoom = 1;
  centerOffsetX = 0;
  originY = 0;
  time = 0;
  enteredAt = 0;
  lockStart = -Infinity;
  nextJitter = 0;
  sequence = 0;
  hudPulse = 0;
  sensor: SVGPathElement;
  sensorView = "";
  sensorBounds = "";
  priorView = "";
  protectRoutes = 0;
  flightProgress: number | null = null;
  models: SystemModel[] = [];
  states: ConstellationState[] = [];
  event: HudState["event"] = null;
  labels: HTMLElement[] = [];
  springs: SpringTag[] = [];
  orbits: OrbitTag[] = [];
  readonly pasSpring: SpringTag;
  pasSelected = false;
  toolsBottom = 0;
  warpSpeed = 0;
  speed = 0;
  dial: HTMLElement | null = null;
  private cardIds = "";
  private readonly options: HudOptions;
  private orbitCleanups: (() => void)[] = [];

  constructor(host: HTMLElement, options: HudOptions) {
    this.options = options;
    this.text = options.text;
    this.reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.metrics = readMetrics();
    this.nextJitter = this.metrics.jitterPeriod;
    this.overlay = svg(host, "svg", "leaders") as SVGSVGElement;
    this.overlay.setAttribute("width", "100%");
    this.overlay.setAttribute("height", "100%");
    this.sensor = svg(this.overlay, "path", "sensor") as SVGPathElement;
    this.labelsHost = el("ul", host, "labels");
    const pas = el("button", el("li", this.labelsHost), "lbl pas is-on", "");
    pas.type = "button";
    pas.hidden = true;
    pas.dataset.pas = "";
    pas.textContent = "PAS";
    pas.setAttribute("aria-label", "PAS");
    pas.onclick = () => {
      this.options.onSelect?.(this.models.length, -1);
      this.lockStart = performance.now();
    };
    this.bindHover(pas, () => {
      this.hover = this.models.length;
      return [this.hover, -1];
    });
    this.pasSpring = { ...this.instrumentFor(pas, "pas", "var(--gem-amber)"), ...restingTag(), i: 0, no: 0, active: false };
    this.dial = el("div", options.dialHost ?? host, "ci-dial", "");
    this.dial.dataset.obstacle = "";
    this.dial.setAttribute("aria-hidden", "true");
  }

  selectPas(selected: boolean): void {
    this.pasSelected = selected;
    this.pasSpring.b.classList.toggle("is-sel", selected);
  }

  tags(): SpringTag[] {
    return [...this.springs, this.pasSpring];
  }

  private bindHover(b: HTMLElement, enter: () => [number, number]): void {
    const report = (event: MouseEvent) => this.options.onHover?.(...enter(), event.clientX, event.clientY);
    b.onmouseenter = report;
    b.onpointermove = report;
    b.onmouseleave = () => {
      this.hotMoon = -1;
      this.hover = -1;
      this.options.onHover?.(-1, -1);
    };
  }

  setModels(models: SystemModel[], states: ConstellationState[]): void {
    this.models = models;
    this.states = states;
    this.pasSpring.i = models.length;
    const cards = models.map((m) => m.system.cardId).join("|");
    if (cards !== this.cardIds) this.rebuild(models);
    this.cardIds = cards;
    models.forEach((model, i) => {
      const b = this.labels[i];
      if (!b) return;
      const state = model.system.state;
      const mark = b.firstElementChild;
      if (mark) mark.className = `mark is-${state}`;
      b.style.setProperty("--tag", `var(--st-${state})`);
      b.classList.toggle("is-on", true);
      const title = model.system.title.replace(/^소울스트림 /, "");
      this.setFace(b, i, i === this.selected);
      const line = b.querySelector(".lines");
      if (line) {
        const num = line.querySelector(".num");
        if (num) num.textContent = `#${model.system.no ?? ""} `;
        const textNode = [...line.childNodes].find((node) => node.nodeType === Node.TEXT_NODE);
        if (textNode) textNode.textContent = title;
        else line.append(title);
      }
    });
    if (this.selected >= 0) this.bindSessions(this.selected);
  }

  private rebuild(models: SystemModel[]): void {
    for (const b of this.labels) retire(b.parentElement, this.reduced);
    for (const spring of this.springs) retire(spring.frame, this.reduced);
    for (const spring of this.springs) spring.line.remove();
    this.labels = [];
    this.springs = [];
    this.selected = -1;
    this.removeOrbits();
    for (let i = 0; i < models.length; i++) {
      const model = models[i]!;
      const b = el("button", el("li", this.labelsHost), "lbl is-on");
      b.type = "button";
      b.hidden = true;
      b.dataset.i = String(i);
      const mark = el("span", b, `mark is-${model.system.state}`, "");
      const line = el("span", b, "lines", "");
      el("span", line, "num mono", `#${model.system.no ?? ""} `);
      const title = model.system.title.replace(/^소울스트림 /, "");
      line.append(title);
      b.setAttribute("aria-label", `#${model.system.no ?? ""} ${model.system.title}`);
      b.style.setProperty("--tag", `var(--st-${model.system.state})`);
      this.labels.push(b);
      this.bindTag(b);
      this.springs.push({
        ...this.instrumentFor(b, "star", `var(--st-${model.system.state})`),
        ...restingTag(),
        i,
        no: model.system.no ?? 0,
        active: false,
      });
      void mark;
    }
  }

  instrumentFor(b: HTMLElement, kind: string, tone: string): Instrument {
    return instrument(this.overlay, b, kind, tone);
  }

  bindTag(b: HTMLElement): void {
    b.onclick = () => {
      const i = Number(b.dataset.i);
      if (Number.isFinite(i)) this.activate(i);
      else if (b.dataset.j !== undefined && this.selected >= 0) {
        this.options.onSelect?.(this.selected, Number(b.dataset.j));
        this.lockStart = performance.now();
      }
    };
    this.bindHover(b, () => {
      if (b.dataset.j !== undefined) {
        this.hotMoon = Number(b.dataset.j);
        return [this.selected, this.hotMoon];
      }
      this.hover = Number(b.dataset.i);
      return [this.hover, -1];
    });
  }

  activate(i: number): void {
    this.options.onSelect?.(i, -1);
    this.lockStart = performance.now();
  }

  select(index: number): void {
    if (this.selected === index) return;
    if (this.selected >= 0 && this.labels[this.selected]) this.changeFace(this.selected, false);
    this.removeOrbits();
    this.selected = index;
    this.planet = -1;
    this.hotMoon = -1;
    this.labels.forEach((b, i) => {
      b.classList.toggle("is-sel", i === index);
      b.classList.toggle("picked", false);
    });
    if (index >= 0 && this.models[index]) {
      this.changeFace(index, true);
      this.bindSessions(index);
    }
    this.lockStart = performance.now();
  }

  private bindSessions(index: number): void {
    this.enteredAt = this.time;
    this.removeOrbits();
    const model = this.models[index]!;
    for (let n = 0; n < model.flat.length; n++) {
      const node = model.flat[n]!;
      const s = node.session;
      const b = el("button", el("li", this.labelsHost), "lbl orb is-on");
      b.type = "button";
      b.hidden = true;
      b.dataset.j = String(node.index);
      readout(b, s, "", this.text);
      const tone = s.status === "running" ? "var(--gem-amber)" : s.status === "error" ? "var(--gem-ruby)" : "var(--ar-ice)";
      const a = this.instrumentFor(b, node.depth > 1 ? "moon" : "planet", tone);
      a.frame.dataset.j = String(node.index);
      this.bindHover(b, () => {
        this.hotMoon = node.index;
        return [index, node.index];
      });
      b.onclick = () => {
        this.options.onSelect?.(index, node.index);
        this.lockStart = performance.now();
      };
      this.orbits.push({
        ...a,
        j: node.index,
        node,
        ...restingTag(),
      });
    }
  }

  removeOrbits(): void {
    for (const cleanup of this.orbitCleanups) cleanup();
    this.orbitCleanups = [];
    for (const a of this.orbits) {
      this.showLabel(a, false);
      a.frame.classList.add("absent");
      const remove = () => {
        retire(a.frame, this.reduced);
        retire(a.line, this.reduced);
        retire(a.b.parentElement, this.reduced);
      };
      this.orbitCleanups.push(remove);
      Promise.allSettled([...a.frame.getAnimations(), ...a.b.getAnimations()].map((animation) => animation.finished)).then(remove);
    }
    this.orbits = [];
  }

  changeFace(index: number, owned: boolean): void {
    const a = this.springs[index];
    const old = this.labels[index];
    if (!a || !old) return;
    let b = old;
    if (!old.hidden && !this.reduced) {
      b = old.cloneNode(true) as HTMLElement;
      b.hidden = true;
      old.before(b);
      this.labels[index] = b;
      b.onclick = old.onclick;
      this.bindTag(b);
      retire(old, this.reduced);
      if (a.line.classList.contains("linked")) this.changeWire(a);
      getComputedStyle(b).opacity;
    }
    this.setFace(b, index, owned);
    a.b = b;
  }

  private setFace(b: HTMLElement, index: number, selected: boolean): void {
    const { owner, no, title } = this.models[index]!.system;
    const heading = `#${no ?? ""} ${title}`;
    b.classList.toggle("is-sel", selected);
    b.classList.toggle("owned", selected && !!owner);
    b.querySelector(".readout")?.remove();
    if (selected && owner) readout(b, owner, heading, this.text);
    else b.setAttribute("aria-label", heading);
  }

  changeWire(a: Instrument): void {
    changeWireOf(this, a);
  }

  showLabel(a: SpringTag | OrbitTag, visible: boolean, linked = false): void {
    if (!visible || !linked) {
      a.corridor = null;
      a.tail?.el.remove();
      a.tail = null;
    }
    a.b.hidden = !visible;
    a.line.classList.toggle("linked", visible && linked);
  }

  annotate(obstacles: { x: number; y: number; rx: number; ry: number }[]): void {
    annotateHud(this, obstacles.map((o) => ({ ...o, opaque: true })));
  }

  arrange(obstacles: { x: number; y: number; rx: number; ry: number }[]): void {
    arrangeSessions(this, obstacles, []);
  }

  pulse(now: number): void {
    this.clock.step(now);
    const u = Math.min(1, Math.max(0, (now - this.lockStart) / (this.metrics.lockMs || 140)));
    const pulse = 0.68 * ease(u / 0.3) * (1 - ease((u - 0.3) / 0.7));
    this.hudPulse = this.reduced ? 0 : Math.max(this.hudPulse * 0.7, pulse);
    if (this.reduced) this.hudPulse = 0;
  }
}
