import { SPAN, clamp } from "../math";
import { isMassive } from "../systems";
import { arrangeSessions, drift, overlaps } from "./arrange";
import { callouts } from "./callouts";
import { track } from "./instrument";
import { sightLines } from "./sight";
import type { HudState, Obstacle, OrbitTag, SpringTag, TagBase } from "./state";

export function annotateHud(hud: HudState, obstacles: Obstacle[]): void {
  hud.sensorBounds = hud.sensorBounds || "";
  sightLines(hud, obstacles);
  const mobile = hud.width < 768;
  const inside = ([x, y, z]: number[]) => z! > 0 && x! > 0 && x! < hud.width && y! > 0 && y! < hud.height;
  hud.landmarks = hud.points
    .concat(hud.moons)
    .map(([x, y, z], i) => ({ x: x!, y: y!, z: z!, i, rx: 4, ry: 4 }))
    .filter((o) => inside([o.x, o.y, o.z]));

  for (const a of hud.orbits) {
    const pos = hud.moons[a.j]!;
    const satellite = a.node.depth > 1;
    const radiusFromScale = Math.min(hud.metrics.planetRadius * 3, a.node.size * focalSize(hud, pos) * 0.23);
    const compact = !a.mark && isMassive(hud.models[hud.selected]!.system) && a.j !== hud.planet && a.j !== hud.hotMoon;
    a.frame.classList.toggle("minor", compact);
    track(hud.clock, hud.reduced, hud.metrics, hud.selected, a, pos, inside(pos), a.j === hud.planet || a.j === hud.hotMoon, false, compact ? (satellite ? 2 : 4) : Math.max(satellite && !a.mark ? hud.metrics.key : hud.metrics.planetRadius, radiusFromScale + (satellite ? hud.metrics.pin : hud.metrics.tick)), hud.time);
  }

  const active: SpringTag[] = [];
  const reserved: { x: number; y: number; rx: number; ry: number; i?: number }[] = [];
  const warm = hud.priorView !== `${hud.width},${hud.height}`;
  hud.priorView = `${hud.width},${hud.height}`;
  if (warm || hud.selected >= 0) hud.protectRoutes = 0;
  const pas = hud.models.length;
  const selected = hud.pasSelected ? pas : hud.selected;
  const tags = hud.tags();
  const protectedLines: (OrbitTag | SpringTag)[] = hud.protectRoutes ? [...hud.orbits, ...tags] : hud.orbits;
  if (hud.protectRoutes) hud.protectRoutes--;
  for (const a of protectedLines) {
    const line = a.line.corridor?.points;
    if (!line) continue;
    for (let k = 1; k < line.length; k++) {
      const [x, y] = line[k - 1]!;
      const [u, v] = line[k]!;
      reserved.push({ x: (x! + u!) / 2, y: (y! + v!) / 2, rx: Math.abs(x! - u!) / 2, ry: Math.abs(y! - v!) / 2, i: "i" in a ? a.i : undefined });
    }
  }

  for (const a of tags) {
    if (!warm && a.measuredW && a.measuredH) continue;
    const bounds = a.b.getBoundingClientRect();
    a.measuredW = bounds.width;
    a.measuredH = bounds.height;
    if (bounds.width > 0) a.rx = bounds.width / 2;
    if (bounds.height > 0) a.ry = bounds.height / 2;
  }

  for (const a of tags) {
    const { b, i } = a;
    if (i === pas && hud.selected >= 0 && !hud.pasSelected) {
      hud.showLabel(a, false);
      a.frame.classList.add("absent");
      a.drawn = null;
      a.active = false;
      a.transfer = null;
      continue;
    }
    const point = hud.points[i];
    if (!point) {
      hud.showLabel(a, false);
      continue;
    }
    if (a.drawn && b.hidden) a.drawn = null;
    if (a.drawn && !warm) reserved.push(a.drawn);
    const [x, y] = point;
    const covered = obstacles.some((o) => o.opaque && Math.abs(x! - o.x) < o.rx && Math.abs(y! - o.y) < o.ry);
    const scale = focalSize(hud, point);
    const size = i === pas
      ? Math.max(hud.metrics.starRadius, scale * 0.048 * SPAN)
      : Math.min(hud.metrics.starRadius * 3, Math.max(mobile ? hud.metrics.planetRadius : hud.metrics.starRadius, scale * 0.016));
    const locked = selected === i || hud.hover === i;
    const primary = i === pas || (selected < 0 && ["block", "ask", "run"].includes(hud.states[i]!));
    track(hud.clock, hud.reduced, hud.metrics, selected, a, point, inside(point) && (!covered || locked || i === pas), locked, primary, size);
    const birthHide = hud.event?.index === i && hud.event.kind === "birth" && hud.event.u < 0.28;
    const coveredHide = covered && i !== selected && i !== pas;
    const smallArea = i === pas && (y! - size < hud.toolsBottom + hud.metrics.tick || x! - size < hud.leftEdge || x! + size > hud.rightEdge);
    const mobileHide = mobile && (x! < 32 || x! > hud.width - 32 || y! < 130);
    if (birthHide || !inside(point) || (hud.selected >= 0 && i !== selected && (smallArea || mobileHide)) || coveredHide) {
      hud.showLabel(a, false);
      a.active = false;
      a.transfer = null;
      continue;
    }
    active.push(a);
  }
  for (const a of active) {
    const { i } = a;
    const [x, y, z] = hud.points[i]!;
    const dx = x! - hud.centerOffsetX;
    const dy = y! - hud.height / 2;
    const r = Math.max(1, Math.hypot(dx, dy));
    const focus = i === selected;
    const central = focus || i === pas;
    let gap = Math.min(hud.height * 0.22, hud.width * 0.33);
    if (i === pas) gap = Math.max(24, (0.088 * hud.focal) / z! * (focus ? SPAN : 1));
    else if (focus) gap = mobile ? Math.max(126, hud.height * 0.151) : Math.min(161, hud.height * 0.204);
    const below = mobile && focus ? Math.min(gap, hud.height * 0.15 - 2 * a.ry - 14) : gap;
    a.ax = central ? x! : x! + (dx / r) * (a.rx + 32);
    a.ay = central ? y! + below + a.ry : y! + (dy / r) * (a.ry + (mobile ? 48 : 32));
    if (focus && i !== pas) {
      const [ddx, ddy] = drift(hud.reduced, hud.time, hud.models[i]!.system.no ?? 0, hud.enteredAt);
      a.ax += ddx;
      a.ay += ddy;
    }
    if (!a.active || warm) {
      a.x = a.ax;
      a.y = a.ay;
      a.vx = a.vy = 0;
      a.transfer = null;
    } else {
      a.x += x! - a.sx;
      a.y += y! - a.sy;
      if (a.transfer) {
        const k = hud.flightProgress ?? 1;
        const delta = k - a.transfer.progress;
        a.x += delta * (a.ax - x! - a.transfer.dx);
        a.y += delta * (a.ay - y! - a.transfer.dy);
        a.transfer.progress = k;
        if (k === 1) a.transfer = null;
      }
    }
    if (focus && mobile) a.y = Math.min(a.y, hud.height - 72 - a.ry - 10);
    a.sx = x!;
    a.sy = y!;
    a.active = true;
    a.priority = focus ? 10 : i === pas ? (hud.selected >= 0 && y! > hud.height / 2 ? 8 : 9) : ["ask", "block"].includes(hud.states[i]!) ? 3 : 1;
  }
  relaxHud(hud, active, obstacles, warm ? 32 : 5);
  const placed: (SpringTag | OrbitTag)[] = [];
  let arranged = false;
  for (const a of [...active].sort((left, right) => right.priority - left.priority)) {
    if (!arranged && a.priority < 10) {
      arrangeSessions(hud, obstacles, placed);
      arranged = true;
    }
    const { i, x, y, rx, ry, sx, sy } = a;
    if (a.priority < 9 && (Math.hypot(x - sx, y - sy) > (mobile ? 162 : 196) || hud.landmarks.some((o) => overlaps(a, o, 6)))) {
      hud.showLabel(a, false);
      continue;
    }
    const occupied = a.priority < 9 && reserved.some((o) => o.i !== i && overlaps(a, o, hud.protectRoutes && a.b.hidden ? 7 : 1));
    if (obstacles.some((o) => overlaps(a, o, 2)) || occupied || placed.some((o) => overlaps(a, o, 3))) {
      hud.showLabel(a, false);
      continue;
    }
    placed.push(a);
    a.drawn = { i, x, y, rx, ry };
    const translate = `${x - rx}px ${y - ry}px`;
    if (a.b.style.translate !== translate) a.b.style.translate = translate;
    if (a.b.hidden) a.b.hidden = false;
  }
  if (!arranged) arrangeSessions(hud, obstacles, placed);
  callouts(hud, placed, obstacles);
  placeDial(hud);
}

function placeDial(hud: HudState): void {
  const dial = hud.dial;
  if (!dial) return;
  const az = Math.atan2(hud.basis[2]![0]!, hud.basis[2]![2]!);
  const el = Math.asin(Math.max(-1, Math.min(1, hud.basis[2]![1]!)));
  const azDeg = String((Math.round(az * 180 / Math.PI) + 360) % 360).padStart(3, "0");
  const scale = Math.min(hud.width * 0.396, (hud.rightEdge - hud.leftEdge) * 0.421, (hud.height - 112) * 0.448);
  const mult = hud.baseFocal / Math.max(0.001, hud.distance) * SPAN / Math.max(1, scale);
  let text = `AZ ${azDeg}°  EL ${Math.round(el * 180 / Math.PI)}°  ×${mult.toFixed(2)}`;
  if (!hud.reduced) text += `  ${hud.event ? `${hud.text.events[hud.event.kind]}  ` : `φ ${String(Math.floor(hud.time * 4) % 360).padStart(3, "0")}`}`;
  const value = dial.firstChild as Text;
  if (value.data !== text) value.data = text;
  const level = String(dialLevel(hud));
  if (dial.style.getPropertyValue("--level") !== level) dial.style.setProperty("--level", level);
}

export function dialLevel(hud: Pick<HudState, "reduced" | "warpSpeed" | "hudPulse" | "event" | "speed" | "time">): number {
  if (hud.reduced) return 0;
  return Math.min(1, Math.max(hud.warpSpeed, hud.hudPulse, hud.event?.power ?? 0, hud.speed * 0.24, 0.2 + 0.12 * Math.cos(hud.time * 0.7)));
}

export function relaxHud(hud: HudState, active: SpringTag[], obstacles: Obstacle[], steps: number): void {
  const repel = (a: TagBase, b: { x: number; y: number; rx: number; ry: number }, gain: number, weight: number) => {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const x = a.rx + b.rx + gain - Math.abs(dx);
    const y = a.ry + b.ry + gain - Math.abs(dy);
    if (x <= 0 || y <= 0) return;
    if (x < y) a.fx += (dx < 0 ? -x : x) * weight;
    else a.fy += (dy < 0 ? -y : y) * weight;
  };
  let rx = 0, ry = 0;
  for (const tag of active) {
    rx = Math.max(rx, tag.rx);
    ry = Math.max(ry, tag.ry);
  }
  let width = 2 * rx + 13, height = 2 * ry + 13;
  for (const point of hud.landmarks) {
    width = Math.max(width, rx + point.rx + 18);
    height = Math.max(height, ry + point.ry + 18);
  }
  const stride = Math.ceil(hud.width / width) + 3;
  const cell = (point: { x: number; y: number }) => Math.floor(point.y / height) * stride + Math.floor(point.x / width);
  function populate<T extends { x: number; y: number }>(grid: Map<number, T[]>, points: T[]) {
    for (const bucket of grid.values()) bucket.length = 0;
    for (const point of points) {
      const center = cell(point);
      for (let row = -1; row <= 1; row++) {
        for (let col = -1; col <= 1; col++) {
          const key = center + row * stride + col;
          let bucket = grid.get(key);
          if (!bucket) grid.set(key, bucket = []);
          bucket.push(point);
        }
      }
    }
  }
  const grid = new Map<number, SpringTag[]>();
  const landmarks = new Map<number, HudState["landmarks"]>();
  populate(landmarks, hud.landmarks);
  for (let k = 0; k < steps; k++) {
    populate(grid, active);
    for (const a of active) {
      const pull = a.i === hud.selected || a.i === hud.models.length ? 0.22 : 0.042;
      const tag = a as TagBase & { fx: number; fy: number };
      tag.fx = (a.ax - a.x) * pull;
      tag.fy = (a.ay - a.y) * pull;
      if (a.priority < 9) for (const b of grid.get(cell(a))!) if (a !== b) repel(a, b, 13, b.priority >= 9 ? 0.58 : 0.25);
      for (const o of obstacles) repel(a, o, 10, 0.63);
      if (a.priority < 9) for (const o of landmarks.get(cell(a)) ?? []) repel(a, o, o.i === a.i ? 18 : 13, 0.44);
    }
    for (const a of active) {
      const tag = a as TagBase & { fx: number; fy: number };
      const vx = 0.24 * a.vx + 0.54 * tag.fx;
      const vy = 0.24 * a.vy + 0.54 * tag.fy;
      const speed = Math.hypot(vx, vy);
      const limit = steps > 5 ? 14 : 0.8;
      const scale = speed > limit ? limit / speed : 1;
      a.vx = vx * scale;
      a.vy = vy * scale;
      a.x = clamp(a.x + a.vx, a.rx + 7, hud.width - a.rx - 7);
      a.y = clamp(a.y + a.vy, a.ry + 7, hud.height - a.ry - 7);
    }
  }
}

export function focalSize(hud: HudState, point: number[]): number {
  return hud.focal / Math.max(0.001, point[2]!);
}
