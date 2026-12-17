import { clamp, ease } from "../math";
import type { HudState, OrbitTag, TagBase } from "./state";

export const overlaps = (a: { x: number; y: number; rx: number; ry: number }, b: { x: number; y: number; rx: number; ry: number }, gap: number) =>
  Math.abs(a.x - b.x) < a.rx + b.rx + gap && Math.abs(a.y - b.y) < a.ry + b.ry + gap;

export function drift(reduced: boolean, time: number, id: number, enteredAt: number): [number, number] {
  if (reduced) return [0, 0];
  const phase = 2.399963 * id;
  const weight = ease((time - enteredAt) / 1.4);
  return [weight * 3.15 * Math.sin((time * Math.PI * 2) / (7 + 0.87 * Math.cos(phase)) + phase), weight * 2.85 * Math.sin((time * Math.PI * 2) / (8.5 + 1.23 * Math.sin(phase)) + phase * 1.71)];
}

interface Slot {
  x: number;
  y: number;
  rx: number;
  ry: number;
  angle: number;
}

export function arrangeSessions(hud: HudState, obstacles: { x: number; y: number; rx: number; ry: number }[], placed: TagBase[]): void {
  if (!hud.orbits.length || (hud.flightProgress !== null && hud.flightProgress < 0.9) || !hud.moons.length) return;
  const small = hud.width < 768;
  const cx = hud.centerOffsetX;
  const cy = hud.originY;
  const half = Math.min(cx - hud.leftEdge, hud.rightEdge - cx);
  const rx = small ? Math.floor((half - 28) / 2) : Math.min(118, Math.max(52, Math.floor((half - 155) / 2)));
  const ry = (hud.metrics.sessionHeight || hud.orbits[0]!.b.offsetHeight) / 2;
  const dx = half - rx - 14;
  const slots: Slot[] = [];
  const bearing = (x: number, y: number) => Math.atan2(y - cy, x - cx);
  const taken = obstacles.concat(placed);
  const place = (x: number, y: number) => {
    const rect = { x: cx + x, y: cy + y, rx, ry };
    if (rect.y - ry < 4 || rect.y + ry > hud.height - 4 || taken.some((o) => overlaps(o, rect, 7))) return;
    slots.push({ ...rect, angle: bearing(rect.x, rect.y) });
  };
  if (small) {
    for (const s of [-1, 1]) {
      place(s * dx, -Math.min(cy - 142, 116));
      place(s * dx, 89);
    }
  } else {
    const side = Math.min(139, hud.height * 0.185);
    for (const s of [-1, 1]) {
      for (const sign of [-1, 1]) {
        place(s * dx, sign * side * 0.37);
        place(s * (dx - 8), sign * side);
        place(s * dx * 0.69, sign * (side + 105));
      }
    }
    place(0, -side - 44);
  }
  const n = Math.min(slots.length, hud.orbits.length, small ? 4 : 10);
  const rank = ({ node, j }: OrbitTag) => (j === hud.hotMoon ? 8 : j === hud.planet ? 7 : node.session.status === "running" ? 6 : node.session.status === "error" ? 5 : node.children.length ? 4 : node.depth > 1 ? 3 : 2);
  const eligible = hud.orbits
    .filter(({ j }) => {
      const [x, y, z] = hud.moons[j]!;
      return z! > 0 && x! > hud.leftEdge && x! < hud.rightEdge && y! > 0 && y! < hud.height && !taken.some((o) => overlaps(o, { x: x!, y: y!, rx: 0, ry: 0 }, 1));
    })
    .sort((a, b) => rank(b) - rank(a) || (b.node.session.updatedAt ?? "").localeCompare(a.node.session.updatedAt ?? ""));
  const visible = eligible.slice(0, n);
  for (const a of hud.orbits) {
    a.b.classList.toggle("picked", a.j === hud.planet || a.j === hud.hotMoon);
    if (!visible.includes(a)) {
      hud.showLabel(a, false);
      a.slot = undefined;
    }
  }
  if (!visible.length) return;
  const layoutKey = [hud.leftEdge, hud.rightEdge, hud.width, hud.height, slots.length].join();
  const pool = slots.sort((a, b) => a.angle - b.angle);
  const free: OrbitTag[] = [];
  for (const a of visible) {
    const k = pool.findIndex((p) => a.slot && a.layoutKey === layoutKey && p.x === a.slot.x && p.y === a.slot.y);
    if (k < 0) free.push(a);
    else pool.splice(k, 1);
  }
  if (free.length && !pool.length) return;
  if (free.length) {
    for (const a of free) a.angle = bearing(...(hud.moons[a.j] as [number, number]));
    free.sort((a, b) => a.angle! - b.angle!);
    let score = Infinity;
    let best: Slot[] | undefined;
    for (let offset = 0; offset < pool.length; offset++) {
      const choice = free.map((_, i) => pool[(offset + Math.floor((i * pool.length) / free.length)) % pool.length]!);
      const cost = choice.reduce((sum, p, i) => {
        const a = free[i]!;
        const [x, y] = hud.moons[a.j]!;
        return sum + 1 - Math.cos(a.angle! - p.angle) + 0.001 * Math.hypot(p.x - x!, p.y - y!);
      }, 0);
      if (cost < score) {
        score = cost;
        best = choice;
      }
    }
    free.forEach((a, i) => {
      const [x, y] = hud.moons[a.j]!;
      const gain = small ? 0.022 : 0;
      a.slot = best![i]!;
      a.layoutKey = layoutKey;
      a.biasX = clamp((x! - cx) * gain, -4, 4);
      a.biasY = clamp((y! - cy) * gain, -4, 4);
    });
  }
  const reveal: OrbitTag[] = [];
  for (const a of visible) {
    const { j, b, node, slot } = a;
    const [ddx, ddy] = drift(hud.reduced, hud.time, (hud.models[hud.selected]!.system.no ?? 0) + j + 1, hud.enteredAt);
    a.x = slot!.x + (a.biasX ?? 0) + ddx;
    a.y = slot!.y + (a.biasY ?? 0) + ddy;
    a.rx = rx;
    a.ry = ry;
    if (obstacles.some((o) => overlaps(o, a, 1)) || placed.some((o) => overlaps(o, a, 3)) || hud.landmarks.some((o) => o.i >= hud.models.length && overlaps(o, a, 3))) {
      hud.showLabel(a, false);
      continue;
    }
    if (a.small !== small) {
      a.small = small;
      const heading = b.querySelector("b");
      if (heading) heading.textContent = small ? `${node.session.agentName} · ${node.session.modelLabel}` : node.session.displayName || node.session.agentName;
    }
    const width = `${2 * rx}px`;
    const translate = `${a.x - rx}px ${a.y - ry}px`;
    if (b.style.width !== width) b.style.width = width;
    if (b.style.translate !== translate) b.style.translate = translate;
    placed.push(a);
    if (b.hidden) reveal.push(a);
  }
  let attached: OrbitTag | undefined;
  for (const a of reveal) {
    if (a.line.parentNode) continue;
    const index = hud.orbits.indexOf(a);
    const next = hud.orbits.find((other, i) => i > index && other.line.parentNode);
    hud.labelsHost.insertBefore(a.b.parentElement!, next?.b.parentElement ?? null);
    a.frame.after(a.line);
    attached = a;
  }
  if (attached) getComputedStyle(attached.b).opacity;
  for (const a of reveal) {
    a.b.hidden = false;
  }
}
