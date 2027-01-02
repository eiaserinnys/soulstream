import type { Quat } from "../math";
import type { SceneEvent } from "../scene";
import type { OrbitNode, SystemModel } from "../systems";
import type { TweenClock } from "../tween";
import type { ConstellationState, HudText, SessionSnapshot, SessionStatus } from "../types";
import { el } from "./dom";
import type { Instrument, ScreenPoint } from "./instrument";
import type { RouteTag } from "./router";

type SceneEventKind = SceneEvent["kind"];

export interface TagBase extends Instrument {
  x: number;
  y: number;
  ax: number;
  ay: number;
  sx: number;
  sy: number;
  vx: number;
  vy: number;
  fx: number;
  fy: number;
  measuredW?: number;
  measuredH?: number;
  rx: number;
  ry: number;
  priority: number;
  slot?: { x: number; y: number; angle: number };
  layoutKey?: string;
  biasX?: number;
  biasY?: number;
  angle?: number;
  transfer?: { dx: number; dy: number; progress: number } | null;
  drawn?: { i: number; x: number; y: number; rx: number; ry: number } | null;
  small?: boolean;
}

export interface SpringTag extends TagBase {
  i: number;
  no: number;
  active: boolean;
}

export interface OrbitTag extends TagBase {
  j: number;
  node: OrbitNode;
}

export const restingTag = () => ({ x: 0, y: 0, ax: 0, ay: 0, sx: 0, sy: 0, vx: 0, vy: 0, fx: 0, fy: 0, measuredW: 0, measuredH: 0, rx: 0, ry: 0, priority: 0 });

export interface Obstacle {
  x: number;
  y: number;
  rx: number;
  ry: number;
  opaque: boolean;
}

export interface HudState {
  overlay: SVGSVGElement;
  labelsHost: HTMLElement;
  clock: TweenClock;
  metrics: import("./instrument").HudMetrics;
  text: HudText;
  reduced: boolean;
  width: number;
  height: number;
  leftEdge: number;
  rightEdge: number;
  selected: number;
  planet: number;
  hotMoon: number;
  hover: number;
  points: ScreenPoint[];
  moons: ScreenPoint[];
  basis: number[][];
  focal: number;
  baseFocal: number;
  distance: number;
  pasSpring: SpringTag;
  pasSelected: boolean;
  toolsBottom: number;
  warpSpeed: number;
  speed: number;
  dial: HTMLElement | null;
  landmarks: { x: number; y: number; z: number; i: number; rx: number; ry: number }[];
  lens: { x: number; y: number; z: number; unit: number };
  q: Quat;
  zoom: number;
  centerOffsetX: number;
  originY: number;
  time: number;
  enteredAt: number;
  lockStart: number;
  nextJitter: number;
  sequence: number;
  hudPulse: number;
  sensor: SVGPathElement;
  sensorView: string;
  sensorBounds: string;
  priorView: string;
  protectRoutes: number;
  flightProgress: number | null;
  models: SystemModel[];
  states: ConstellationState[];
  event: { index: number; kind: SceneEventKind; u: number; power: number } | null;
  labels: HTMLElement[];
  springs: SpringTag[];
  orbits: OrbitTag[];
  tags(): SpringTag[];
  removeOrbits(): void;
  changeFace(i: number, owned: boolean): void;
  changeWire(a: Instrument): void;
  showLabel(a: TagBase, visible: boolean, linked?: boolean): void;
  bindTag(b: HTMLElement): void;
  instrumentFor(b: HTMLElement, kind: string, tone: string): Instrument;
  activate(i: number): void;
}

export const sessionName = (s: SessionSnapshot) => s.displayName || s.agentName;
export const sessionMeta = (s: SessionSnapshot) => [s.agentName, s.node, s.modelLabel].join(" · ");
export const statusOf = (s: SessionSnapshot, text: HudText) => text.sessionStatus[s.status];

export type SessionRole = "owner" | "planet" | "moon";

const roleText = (role: SessionRole, text: HudText) => (role === "owner" ? text.roles.owner : text.roles[role]);

export function readout(button: HTMLElement, s: SessionSnapshot, heading: string, text: HudText, role: SessionRole): void {
  const block = el("span", button, "readout", "");
  const head = el("span", block, "", "");
  el("em", head, s.status, statusOf(s, text));
  if (role === "moon") el("i", head, "", roleText(role, text));
  el("b", head, "", heading || sessionName(s));
  el("span", block, "who", sessionMeta(s));
  el("span", block, "last", s.message);
  button.setAttribute("aria-label", [heading, roleText(role, text), statusOf(s, text), sessionName(s), sessionMeta(s), s.message].join(" "));
}

const writeText = (node: Element | null | undefined, value: string) => {
  if (!node) return;
  const first = node.firstChild;
  if (first && node.childNodes.length === 1 && first.nodeType === Node.TEXT_NODE) {
    if (first.nodeValue !== value) first.nodeValue = value;
    return;
  }
  if (node.textContent !== value) node.textContent = value;
};

export function refreshReadout(button: HTMLElement, s: SessionSnapshot, heading: string, text: HudText, role: SessionRole): void {
  const block = button.querySelector(".readout");
  if (!block) {
    readout(button, s, heading, text, role);
    return;
  }
  const head = block.firstElementChild;
  const mark = head?.querySelector("em");
  if (mark) {
    if (mark.className !== s.status) mark.className = s.status;
    writeText(mark, statusOf(s, text));
  }
  const roleLabel = roleText(role, text);
  const roleMark = head?.querySelector("i");
  if (role !== "moon") roleMark?.remove();
  else if (roleMark) writeText(roleMark, roleLabel);
  else {
    const label = document.createElement("i");
    label.textContent = roleLabel;
    head?.querySelector("b")?.before(label);
  }
  const name = heading || sessionName(s);
  writeText(head?.querySelector("b"), name);
  const meta = sessionMeta(s);
  writeText(block.querySelector(".who"), meta);
  writeText(block.querySelector(".last"), s.message);
  const aria = [heading, roleLabel, statusOf(s, text), sessionName(s), meta, s.message].join(" ");
  if (button.getAttribute("aria-label") !== aria) button.setAttribute("aria-label", aria);
}

export function labelKinds(s: SessionSnapshot): { kind: string; tone: string } {
  const kind = s.parentId ? "moon" : "planet";
  const tone = s.status === "running" ? "var(--gem-amber)" : s.status === "error" ? "var(--gem-ruby)" : "var(--ar-ice)";
  return { kind, tone };
}

export function routeTagOf(a: SpringTag | OrbitTag, source: ScreenPoint): RouteTag {
  let rect: [number, number, number, number];
  if (a.rx > 0 && a.ry > 0) {
    rect = [a.x - a.rx, a.y - a.ry, a.x + a.rx, a.y + a.ry];
  } else {
    const b = a.b.getBoundingClientRect();
    rect = [b.left, b.top, b.right, b.bottom];
  }
  const anchor = "i" in a ? { i: a.i } : { j: a.j, node: a.node };
  return { a: anchor, source, radius: a.radius, rect, prev: a.line.corridor as never };
}

export function statusTone(status: SessionStatus): string {
  return status === "running" ? "var(--gem-amber)" : status === "error" ? "var(--gem-ruby)" : "var(--ar-ice)";
}
