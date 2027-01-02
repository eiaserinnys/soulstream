import { ease, type Quat } from "../math";
import type { OrbitNode, SystemModel } from "../systems";
import { TweenClock } from "../tween";
import type { ConstellationState, HudText } from "../types";
import { el, retire, svg } from "./dom";
import { changeWire as changeWireOf } from "./callouts";
import { readout, refreshReadout, restingTag, statusTone, type HudState, type OrbitTag, type SpringTag } from "./state";
import { instrument, readMetrics, setRunningMark, type Instrument, type ScreenPoint } from "./instrument";
import { arrangeSessions } from "./arrange";
import { annotateHud } from "./annotate";

export interface HudOptions {
  text: HudText;
  dialHost?: HTMLElement;
  onSelect?: (card: number, session: string | null) => void;
  onHover?: (card: number, session: string | null, x?: number, y?: number) => void;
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
  private resizeFocus: HTMLElement | null = null;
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
  private orbitCardId: string | null = null;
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
      this.options.onSelect?.(this.models.length, null);
      this.lockStart = performance.now();
    };
    this.bindHover(pas, () => {
      this.hover = this.models.length;
      return [this.hover, null];
    });
    this.pasSpring = { ...this.instrumentFor(pas, "pas", "var(--gem-amber)"), ...restingTag(), i: 0, no: 0, active: false };
    this.dial = el("div", options.dialHost ?? host, "ci-dial", "");
    this.dial.append(document.createTextNode(""));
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

  private bindHover(b: HTMLElement, enter: () => [number, string | null]): void {
    const report = (event: MouseEvent) => this.options.onHover?.(...enter(), event.clientX, event.clientY);
    b.onmouseenter = report;
    b.onpointermove = report;
    b.addEventListener("pointerleave", () => {
      this.hotMoon = -1;
      this.hover = -1;
      this.options.onHover?.(-1, null);
    });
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
      const markClass = `mark is-${state}`;
      if (mark && mark.className !== markClass) mark.className = markClass;
      const tone = `var(--st-${state})`;
      if (b.style.getPropertyValue("--tag") !== tone) b.style.setProperty("--tag", tone);
      b.classList.toggle("is-on", true);
      const title = model.system.title.replace(/^소울스트림 /, "");
      this.setFace(b, i, i === this.selected);
      const line = b.querySelector(".lines");
      if (line) {
        const num = line.querySelector(".num");
        const number = `#${model.system.no ?? ""} `;
        if (num && num.textContent !== number) num.textContent = number;
        const textNode = [...line.childNodes].find((node) => node.nodeType === Node.TEXT_NODE);
        if (textNode) {
          if (textNode.textContent !== title) textNode.textContent = title;
        } else line.append(title);
      }
    });
    if (this.selected >= 0 && this.models[this.selected]) this.bindSessions(this.selected);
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
    };
    this.bindHover(b, () => {
      this.hover = Number(b.dataset.i);
      return [this.hover, null];
    });
  }

  activate(i: number): void {
    this.options.onSelect?.(i, null);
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
    const model = this.models[index];
    if (!model) return;
    if (this.orbitCardId !== model.system.cardId) {
      this.removeOrbits();
      this.orbitCardId = model.system.cardId;
    }
    this.enteredAt = this.time;
    this.syncSessions(model, index);
  }

  private syncSessions(model: SystemModel, cardIndex: number): void {
    const wanted = new Set(model.flat.map((node) => node.id));
    for (const a of [...this.orbits]) {
      if (wanted.has(a.node.id)) continue;
      this.orbits = this.orbits.filter((item) => item !== a);
      this.hideOrbit(a);
      retire(a.frame, this.reduced);
      retire(a.line, this.reduced);
      retire(a.b.parentElement, this.reduced);
    }
    const existing = new Map(this.orbits.map((a) => [a.node.id, a]));
    this.orbits = model.flat.map((node) => {
      const a = existing.get(node.id);
      if (!a) return this.createOrbit(cardIndex, node);
      a.node = node;
      if (a.j !== node.index) {
        a.j = node.index;
        a.b.dataset.j = String(node.index);
        a.frame.dataset.j = String(node.index);
      }
      this.setOrbitFace(a, node);
      return a;
    });
  }

  private createOrbit(cardIndex: number, node: OrbitNode): OrbitTag {
    const s = node.session;
    const b = el("button", document.createElement("li"), "lbl orb is-on");
    b.type = "button";
    b.hidden = true;
    b.dataset.j = String(node.index);
    b.dataset.sid = s.id;
    readout(b, s, "", this.text, node.depth > 1 ? "moon" : "planet");
    const a = this.instrumentFor(b, node.depth > 1 ? "moon" : "planet", statusTone(s.status));
    setRunningMark(a, s.status === "running");
    a.frame.dataset.j = String(node.index);
    this.bindHover(b, () => {
      this.hotMoon = node.index;
      return [cardIndex, s.id];
    });
    b.onclick = () => {
      this.options.onSelect?.(cardIndex, s.id);
      this.lockStart = performance.now();
    };
    return { ...a, j: node.index, node, ...restingTag() };
  }

  private setOrbitFace(a: OrbitTag, node: OrbitNode): void {
    setRunningMark(a, node.session.status === "running");
    const tone = statusTone(node.session.status);
    if (a.b.style.getPropertyValue("--tag") !== tone) a.b.style.setProperty("--tag", tone);
    refreshReadout(a.b, node.session, "", this.text, node.depth > 1 ? "moon" : "planet");
  }

  private hideOrbit(a: OrbitTag): void {
    const linked = a.line.parentNode && a.line.classList.contains("linked");
    this.showLabel(a, false);
    if (linked) a.line.classList.add("linked");
    a.frame.classList.add("absent");
  }

  removeOrbits(): void {
    this.resizeFocus = null;
    for (const cleanup of this.orbitCleanups) cleanup();
    this.orbitCleanups = [];
    for (const a of this.orbits) {
      this.hideOrbit(a);
    }
    for (const a of this.orbits) {
      const remove = () => {
        retire(a.frame, this.reduced);
        retire(a.line, this.reduced);
        retire(a.b.parentElement, this.reduced);
      };
      this.orbitCleanups.push(remove);
      Promise.allSettled([...a.frame.getAnimations(), ...a.b.getAnimations()].map((animation) => animation.finished)).then(remove);
    }
    this.orbits = [];
    this.orbitCardId = null;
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
    a.measuredW = a.measuredH = 0;
    this.setFace(b, index, owned);
    a.b = b;
  }

  private setFace(b: HTMLElement, index: number, selected: boolean): void {
    const { owner, no, title } = this.models[index]!.system;
    const heading = `#${no ?? ""} ${title}`;
    const spring = this.springs[index];
    if (spring && (selected || b.getAttribute("aria-label") !== heading || b.classList.contains("is-sel") !== selected)) {
      spring.measuredW = spring.measuredH = 0;
    }
    b.classList.toggle("is-sel", selected);
    b.classList.toggle("owned", selected && !!owner);
    if (selected && owner) {
      if (b.querySelector(".readout")) refreshReadout(b, owner, heading, this.text, "owner");
      else readout(b, owner, heading, this.text, "owner");
    } else {
      b.querySelector(".readout")?.remove();
      if (b.getAttribute("aria-label") !== heading) b.setAttribute("aria-label", heading);
    }
  }

  changeWire(a: Instrument): void {
    changeWireOf(this, a);
  }

  showLabel(a: SpringTag | OrbitTag, visible: boolean, linked = false): void {
    if (!visible || !linked) {
      a.line.corridor = null;
      a.tail?.el.remove();
      a.tail = null;
    }
    if (a.b.hidden !== !visible) a.b.hidden = !visible;
    a.line.classList.toggle("linked", visible && linked);
  }

  annotate(obstacles: { x: number; y: number; rx: number; ry: number }[]): void {
    if (this.priorView !== `${this.width},${this.height}`) {
      this.resizeFocus = this.orbits.find(a => a.b === document.activeElement)?.b ?? null;
    }
    annotateHud(this, obstacles.map((o) => ({ ...o, opaque: true })));
    const focus = this.resizeFocus;
    if (focus && (document.activeElement !== document.body || this.orbits.some(a => !a.b.hidden))) {
      this.resizeFocus = null;
      if (document.activeElement === document.body && focus.isConnected && !focus.hidden) focus.focus({ preventScroll: true });
    }
  }

  arrange(obstacles: { x: number; y: number; rx: number; ry: number }[]): void {
    arrangeSessions(this, obstacles, []);
  }

  pulse(now: number): void {
    this.clock.step(now);
    if (this.reduced) {
      this.hudPulse = 0;
      return;
    }
    const u = Math.min(1, Math.max(0, (now - this.lockStart) / (this.metrics.lockMs || 140)));
    this.hudPulse = 0.68 * ease(u / 0.3) * (1 - ease((u - 0.3) / 0.7));
  }
}
