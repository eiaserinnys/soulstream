import { clamp } from "../math";
import type { TweenClock, TweenChannel } from "../tween";
import { hudSize, square, svg } from "./dom";

export interface ScreenPoint extends Array<number> {
  bend?: { theta: number; amount: number; delta: number };
}

export interface Instrument {
  b: HTMLElement;
  line: SVGGElement & { corridor?: import("./router").Corridor | null };
  frame: SVGGElement;
  wire: SVGPathElement;
  inner: SVGPathElement;
  edges: SVGPathElement[];
  key: SVGPathElement;
  route: SVGPolylineElement;
  joints: SVGPathElement;
  radius: number;
  mark?: SVGElement;
  channels?: Record<string, TweenChannel>;
  drawing?: Animation;
  tail?: { el: SVGElement; prev: import("./router").Corridor } | null;
}

export interface HudMetrics {
  tick: number;
  key: number;
  pin: number;
  spinMs: number;
  lockMs: number;
  jitterPeriod: number;
  jitterTime: number;
  starRadius: number;
  planetRadius: number;
  sessionHeight: number;
}

export const readMetrics = (): HudMetrics => ({
  tick: hudSize("tick"),
  key: hudSize("key"),
  pin: hudSize("node"),
  spinMs: hudSize("spin"),
  lockMs: hudSize("lock"),
  jitterPeriod: hudSize("interval"),
  jitterTime: hudSize("flash"),
  starRadius: hudSize("star"),
  planetRadius: hudSize("planet"),
  sessionHeight: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--cst-session-h")),
});

let routeID = 0;

export function instrument(overlay: SVGSVGElement, b: HTMLElement, kind: string, tone: string): Instrument {
  b.style.setProperty("--tag", tone);
  const frame = svg(overlay, "g", "reticle frame absent") as SVGGElement;
  frame.dataset.kind = kind;
  const sight = svg(frame, "g", "sight") as SVGGElement;
  const wire = svg(sight, "path", "wire") as SVGPathElement;
  const inner = svg(sight, "path", "inner") as SVGPathElement;
  const edges = ["echo red", "echo", "brackets"].map((cls) => svg(sight, "path", cls) as SVGPathElement);
  const key = svg(sight, "path", "keybit") as SVGPathElement;
  const line = svg(b.classList.contains("orb") ? null : overlay, "g", "call line") as SVGGElement;
  const route = svg(line, "polyline", "route") as SVGPolylineElement;
  route.id = `constellation-route-${++routeID}`;
  for (let j = 0; j < 2; j++) svg(line, "use", "ghost").setAttribute("href", `#${route.id}`);
  const joints = svg(line, "path", "joints") as SVGPathElement;
  return { b, line, frame, wire, inner, edges, key, route, joints, radius: 0 };
}

export function strain(point: ScreenPoint, gain: number): string {
  const g = point.bend;
  if (!g) return "";
  const k = g.amount * gain;
  const c = Math.cos(g.theta * 2);
  const s = Math.sin(g.theta * 2);
  return `matrix(${[1 - k * c, -k * s, -k * s, 1 + k * c, 0, 0].join(",")})`;
}

export function setRunningMark(a: Instrument, running: boolean): void {
  if (running === Boolean(a.mark)) return;
  a.frame.classList.toggle("running", running);
  if (!running) {
    a.mark?.remove();
    delete a.mark;
    return;
  }
  a.mark = svg(a.frame, "g", "running-mark");
  svg(a.mark, "path", "running-halo");
  svg(a.mark, "path", "running-arc");
  resizeMark(a.mark, a.radius);
}

function resizeMark(mark: SVGElement, radius: number): void {
  const r = radius * 0.66;
  const arc = `M0 ${-r}A${r} ${r} 0 0 1 ${r} 0`;
  for (const path of mark.children) path.setAttribute("d", arc);
}

export function track(
  clock: TweenClock,
  reduced: boolean,
  metrics: HudMetrics,
  selected: number,
  a: Instrument & { i?: number | null },
  point: ScreenPoint,
  visible: boolean,
  locked: boolean,
  primary: boolean,
  radius: number,
  time = 0,
): void {
  const { frame, wire, inner, edges, key, line } = a;
  const [x, y] = point as [number, number];
  const warp = strain(point, 0.84);
  if (a.b.style.transformOrigin !== "center") a.b.style.transformOrigin = "center";
  const strainText = strain(point, 0.13);
  if (a.b.style.transform !== strainText) a.b.style.transform = strainText;
  frame.classList.toggle("absent", !visible);
  if (point[2]! > 0) {
    const transform = `translate(${x} ${y}) ${warp}`;
    if (frame.getAttribute("transform") !== transform) frame.setAttribute("transform", transform);
  }
  if (!visible) return;
  frame.classList.toggle("locked", locked);
  frame.classList.toggle("primary", primary);
  frame.classList.toggle("remote", a.i != null && selected >= 0 && !locked);
  line.classList.toggle("bright", locked);
  const r = clock.track(a, "radius", Math.round(radius) + 0.5, 180, reduced);
  if (a.mark) {
    const angle = reduced ? 0 : Math.round(time * 360000 / metrics.spinMs) % 360;
    const rotation = `rotate(${angle})`;
    if (a.mark.getAttribute("transform") !== rotation) a.mark.setAttribute("transform", rotation);
    if (r !== a.radius) resizeMark(a.mark, r);
  }
  if (r === a.radius) return;
  a.radius = r;
  wire.setAttribute("d", square(0, 0, r * 2));
  inner.setAttribute("d", r > metrics.pin ? square(0, 0, (r - metrics.pin) * 2) : "");
  const k = Math.min(metrics.tick * 2, Math.ceil(r * 0.4));
  let d = "";
  for (const s of [-1, 1]) {
    for (const t of [-1, 1]) d += `M${s * (r - k)} ${t * r}H${s * r}v${-t * k}`;
    d += `M0 ${s * r}v${s * metrics.pin}M${s * r} 0h${s * metrics.pin}`;
    if (r > metrics.starRadius) {
      for (let i = metrics.tick; i < r - k; i += metrics.tick) {
        for (const t of [-1, 1]) d += `M${t * i} ${s * r}v${s * 2}M${s * r} ${t * i}h${s * 2}`;
      }
    }
  }
  for (const edge of edges) edge.setAttribute("d", d);
  key.setAttribute("d", square(r, -r, metrics.key) + square(-r, r, metrics.pin));
}

export function reshaped(a: number[][] | undefined, b: number[][] | undefined): number {
  if (!a || !b || a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 1; i < b.length; i++) d = Math.max(d, Math.abs(a[i]![0]! - a[0]![0]! - b[i]![0]! + b[0]![0]!), Math.abs(a[i]![1]! - a[0]![1]! - b[i]![1]! + b[0]![1]!));
  return d;
}

export function displacement(a: number[][] | undefined, b: number[][] | undefined): number {
  if (!a || !b || a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < b.length; i++) d = Math.max(d, Math.abs(a[i]![0]! - b[i]![0]!), Math.abs(a[i]![1]! - b[i]![1]!));
  return d;
}

export { clamp };
