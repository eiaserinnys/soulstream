import { clamp, ease } from "../math";
import { retire, svg } from "./dom";
import type { HudState } from "./state";

type Obstacle = { x: number; y: number; rx: number; ry: number };

export function sightLines(hud: HudState, obstacles: Obstacle[]): void {
  const view = [hud.leftEdge, hud.rightEdge, hud.width < 768 && hud.selected >= 0].join();
  if (hud.sensorView && view !== hud.sensorView && !hud.reduced) {
    const next = svg(hud.overlay, "path", "sensor") as SVGPathElement;
    hud.sensor.before(next);
    retire(hud.sensor, hud.reduced);
    hud.sensor = next;
    next.animate([{ opacity: 0 }, {}], { duration: 180, easing: "ease-in-out" });
  }
  hud.sensorView = view;
  const tick = hud.metrics.tick;
  const pin = hud.metrics.pin;
  const l = hud.leftEdge + tick * 2;
  const r = hud.rightEdge - tick * 2;
  const topEdge = Math.max(12, ...obstacles.filter((o) => o.y - o.ry < 12).map((o) => o.y + o.ry));
  const bottomEdge = Math.min(hud.height - 12, ...obstacles.filter((o) => o.y + o.ry > hud.height - 12).map((o) => o.y - o.ry));
  const top = topEdge + tick * 2;
  const bottom = (bottomEdge === hud.height - 12 ? hud.height - 72 : bottomEdge) - tick * 2;
  const basisZ = hud.basis[2]!;
  const az = Math.atan2(basisZ[0]!, basisZ[2]!);
  const el = Math.asin(clamp(basisZ[1]!, -1, 1));
  const step = tick * 2 * clamp(Math.pow(hud.zoom, 0.32), 0.73, 1.65);
  const azShift = (az * step * 24) / Math.PI;
  const elShift = (el * step * 32) / Math.PI;
  const bounds = [l, r, top, bottom, az, el, hud.zoom, ...obstacles.flatMap((o) => [o.x, o.y, o.rx, o.ry])].join();
  if (bounds === hud.sensorBounds) return;
  hud.sensorBounds = bounds;
  let d = "";
  for (const x of [l, r]) {
    const dir = x === l ? 1 : -1;
    const clear = (y: number, px = x) => !obstacles.some((o) => Math.abs(px + dir * tick - o.x) < o.rx + tick * 2 && Math.abs(y - o.y) < o.ry + tick);
    for (const y of [top, bottom]) {
      if (!clear(y)) continue;
      const s = y === top ? 1 : -1;
      d += `M${x - dir * pin} ${y}h${dir * tick * 3}M${x} ${y - s * pin}v${s * tick * 3}`;
    }
    for (let i = -9; i <= 9; i++) {
      const y = (top + bottom) / 2 + i * step + (elShift % (3 * step));
      if (y > top + tick * 3 && y < bottom - tick * 3 && clear(y)) d += `M${x} ${y}h${dir * (i % 3 ? pin : tick * 1.5)}`;
    }
    for (let i = -2; i <= 14; i++) {
      const k = i * step + dir * (azShift % (4 * step));
      if (k > tick * 3 && k < (r - l) * 0.4 && clear(top, x + dir * k)) d += `M${x + dir * k} ${top}v${i % 4 ? pin : tick}`;
    }
  }
  hud.sensor.setAttribute("d", d);
}

export function optics(hud: HudState, now: number): void {
  if (hud.reduced) {
    hud.hudPulse = 0;
    return;
  }
  const u = clamp((now - hud.lockStart) / hud.metrics.lockMs, 0, 1);
  hud.hudPulse = 0.68 * ease(u / 0.3) * (1 - ease((u - 0.3) / 0.7));
  if (now >= hud.nextJitter) {
    hud.nextJitter = now + hud.metrics.jitterPeriod;
    const live = [...hud.springs, ...hud.orbits].filter((a) => !a.b.hidden);
    if (live.length) {
      const el = live[hud.sequence++ % live.length]!.frame;
      el.classList.add("flicker");
      setTimeout(() => el.classList.remove("flicker"), hud.metrics.jitterTime);
    }
  }
}
