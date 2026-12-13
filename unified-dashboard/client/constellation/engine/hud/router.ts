import type { Quat } from "../math";
import { clamp } from "../math";
import { displacement, reshaped, type ScreenPoint } from "./instrument";

export type Rect = [number, number, number, number];

export interface RouteAnchor {
  i?: number;
  j?: number;
  node?: unknown;
}

export interface Corridor {
  points: number[][];
  rect: Rect;
  source: ScreenPoint;
  selected: number;
  q: Quat;
  zoom: number;
  cx: number;
  changedAt?: number;
  lockUntil?: number;
}

export interface RouteTag {
  a: RouteAnchor;
  source: ScreenPoint;
  radius: number;
  rect: Rect;
  prev?: Corridor | null;
  path?: number[][];
  reused?: boolean;
}

export interface RouteContext {
  compact: boolean;
  mobile: boolean;
  selected: number;
  q: Quat;
  zoom: number;
  time: number;
  tick: number;
}

interface Candidate {
  points: number[][];
  runs: { l: number; r: number; t: number; b: number; h: boolean }[];
  drift: number;
  reused: boolean;
  keep: boolean;
  cost: number;
}

export type FitsFn = (tag: RouteTag, points: number[][]) => boolean;

export function routeLeaders(tags: RouteTag[], obstacles: Rect[], leftEdge: number, rightEdge: number, height: number, ctx: RouteContext): FitsFn {
  const walls = [...obstacles, ...tags.map((t) => t.rect)];
  const compact = ctx.compact;
  const mobile = ctx.mobile;
  const tick = ctx.tick;
  const selected = ctx.selected;
  const { q, zoom } = ctx;
  const hypot = Math.hypot;

  function segments(points: number[][], rect: Rect) {
    let length = 0;
    const runs: Candidate["runs"] = [];
    for (let i = 1; i < points.length; i++) {
      const [x, y] = points[i - 1]!;
      const [u, v] = points[i]!;
      if (x === u && y === v) continue;
      const l = Math.min(x!, u!);
      const r = Math.max(x!, u!);
      const t = Math.min(y!, v!);
      const b = Math.max(y!, v!);
      if (l < leftEdge + 1 || r > rightEdge - 1 || t < 1 || b > height - 1) return;
      for (const wall of walls) {
        const pad = wall === rect ? -0.01 : mobile ? 1.5 : 1.75;
        if (l < wall[2]! + pad && r > wall[0]! - pad && t < wall[3]! + pad && b > wall[1]! - pad) return;
      }
      length += r - l + b - t;
      runs.push({ l, r, t, b, h: y === v });
    }
    return { runs, length };
  }

  function candidates(tag: RouteTag, reuseOnly = false): Candidate[] {
    const { a, rect, source, radius, prev } = tag;
    const old = prev?.points;
    const paths: Candidate[] = [];
    const cameraMoved = !!prev && (prev.q !== q || prev.zoom !== zoom) && source.some((v, i) => Math.abs(v - prev.source[i]!) > 0.01);
    function offer(points: number[][], reused = false) {
      const checked = segments(points, rect);
      if (!checked) return;
      const { runs, length } = checked;
      if (compact) {
        const [x, y] = points[0]!;
        const [u, v] = points.at(-1)!;
        if (length > 1.48 * hypot(x!, y!, u!, v!)) return;
        if (runs.some((s) => (s.h ? s.t < 24 || s.b > height - 24 : s.l < 24 || s.r > rightEdge - 24))) return;
      }
      const drift = displacement(old, points);
      const spansRows = !!a.node && !mobile && Math.abs(source[1]! - (rect[1]! + rect[3]!) / 2) > 1.5 * (rect[3]! - rect[1]!) && points.at(-2)![1] === rect[3]!;
      const shape = reshaped(old, points);
      const keep = drift <= 12 || (cameraMoved && (shape <= 12 || (reused && shape <= 40)));
      const outsideLane = mobile && !!a.node && points.length === 5 && Math.min(points[1]![0]! - leftEdge, rightEdge - points[1]![0]!) < 6;
      const sameLane = reused && !!a.node && mobile && points.length === 5 && old![1]![0] === points[1]![0]!;
      const exposure = sameLane ? -750 : outsideLane && prev && prev.points[1]![0] === points[1]![0] ? -600 : old && a.node && points.length === 5 && Math.abs(points[1]![1]! - points[0]![1]!) > 120 ? 300 : 0;
      paths.push({ points, runs, drift, reused: reused && keep, keep, cost: length + 12 * runs.length + exposure + (spansRows ? 400 : 0) });
    }
    if (compact && a.i === selected) {
      const [x, y] = source as [number, number];
      const top = rect[1]!;
      if (x! > rect[0]! && x! < rect[2]! && top > y + radius) {
        const start = y + radius;
        const mid = (start + top) / 2;
        offer([[x, start], [x, mid], [x, mid], [x, top], [x, top]], !!prev);
        if (paths.length) return paths;
      }
    }
    if (old) {
      const axis = old[0]![0] === old[1]![0] ? 0 : 1;
      const other = 1 - axis;
      const x = source[axis]!;
      const y = source[other]!;
      const sx = x - prev!.source[axis]!;
      const sy = y - prev!.source[other]!;
      const v = old[0]![other]! + sy;
      const anchor = old.at(-2)!;
      if (!cameraMoved && old.length === 5 && Math.abs(old[0]![axis]! - anchor[axis]!) < tick * 2) {
        for (const slide of [-4, 4, -8, 8]) {
          const moved = old.map((point) => point.slice());
          for (const point of moved) point[axis]! += slide;
          moved[0]![other] = v;
          if (Math.abs(moved[0]![axis]! - x) <= radius && moved.at(-1)![axis]! > rect[axis]! && moved.at(-1)![axis]! < rect[axis + 2]! && (anchor[other] === rect[other] || anchor[other] === rect[other + 2])) offer(moved, true);
        }
      }
      for (const shift of [0, -3, 3, -7, 7, -10, 10]) {
        const u = clamp(old[0]![axis]! + sx + shift, x - radius, x + radius);
        const p = old.map((point) => point.slice());
        p[0]![axis] = p[1]![axis] = u;
        p[0]![other] = v;
        const end = p.length - 2;
        const along = end % 2 === 1 ? axis : other;
        const normal = 1 - along;
        const side = anchor[normal] === prev!.rect[normal] ? normal : normal + 2;
        const delta = rect[side]! - prev!.rect[side]!;
        const port = clamp(anchor[along]! + (cameraMoved ? rect[along]! - prev!.rect[along]! : 0), rect[along]! + tick, rect[along + 2]! - tick);
        p[end]![normal] = p[end + 1]![normal] = rect[side]!;
        p[end]![along] = p[end - 1]![along] = port;
        p[end + 1]![along] = port + old[end + 1]![along]! - anchor[along]!;
        if (!compact || normal !== 0 || (!a.node && Math.abs(old[end - 1]![normal]! - anchor[normal]!) <= 14 && Math.abs(delta) < 3)) {
          p[end - 1]![normal]! += delta;
          p[end - 2]![normal]! += delta;
        }
        if (p.length === 6) p[1]![other] = p[2]![other] = old[1]![other]! + sy;
        if (p.length === 5 && !(a.node && mobile && normal === 0) && Math.abs(old[1]![other]! - anchor[other]!) > tick * 3) {
          const dir = Math.sign(anchor[other]! - old[0]![other]!);
          p[1]![other] = p[2]![other] = v + dir * Math.min(9, Math.abs(v - anchor[other]!) / 2);
        }
        const bend = p[1]![other]!;
        for (const offset of [0, -4, 4, -8, 8]) {
          if (p.length === 5 && Math.abs(old[1]![other]! - anchor[other]!) <= tick * 3 && offset) continue;
          const copy = p.map((point) => point.slice());
          copy[1]![other] = copy[2]![other] = bend + offset;
          if (copy[0]![other] !== copy[1]![other]) offer(copy, true);
        }
      }
    }
    if (reuseOnly) return paths.sort((x, y) => x.drift - y.drift || x.cost - y.cost);
    if (compact && a.node) {
      const [x, y] = source as [number, number];
      const [l, top, r, bottom] = rect;
      const end = y! < top! ? top! : bottom!;
      const start = y! + Math.sign(end - y!) * Math.min(radius, Math.abs(end - y!) * 0.8);
      for (const off of [0, -0.8, 0.8]) {
        const u = x! + off * radius;
        const port = clamp(u, l! + 5, r! - 5);
        for (const k of [0.25, 0.5, 0.75]) {
          const v = start + (end - start) * k;
          offer([[u, start], [u, v], [port, v], [port, end], [port, end]]);
        }
      }
    }
    for (const axis of [0, 1]) {
      const other = 1 - axis;
      const x = source[axis]!;
      const y = source[other]!;
      const l = rect[axis]!;
      const r = rect[axis + 2]!;
      const top = rect[other]!;
      const bottom = rect[other + 2]!;
      const xy = (u: number, v: number): number[] => (axis ? [v, u] : [u, v]);
      const near = clamp(x, l + 8, r - 8);
      const edge = y < top ? top : bottom;
      const sign = Math.sign(edge - y);
      const tip = (u: number) => xy(u + (compact ? 0 : u > (l + r) / 2 ? -tick : tick), edge);
      if (y <= top || y >= bottom) {
        const start = y + sign * Math.min(radius, Math.abs(edge - y) * 0.8);
        for (const offset of [0, -0.7, 0.7]) {
          const u = x + offset * radius;
          if (u >= l + tick && u <= r - tick) offer([xy(u, start), xy(u, edge), tip(u)]);
          if (Math.abs(edge - start) > 4) {
            const v = start + sign * Math.min(12, Math.abs(edge - start) / 2);
            offer([xy(u, start), xy(u, v), xy(near, v), xy(near, edge), tip(near)]);
          }
        }
      }
      for (const side of [-1, 1]) {
        const end = side < 0 ? l : r;
        const v = clamp(y, top + tick * 2, bottom - tick * 2);
        const port = xy(end, v);
        const last = xy(end, v + (v > (top + bottom) / 2 ? -tick : tick));
        const lanes = [4, 9, 14].map((space) => end + side * space);
        if (axis === 0 && mobile && !compact) lanes.push(side < 0 ? leftEdge + 4.5 : rightEdge - 4.5, side < 0 ? leftEdge + 1.5 : rightEdge - 1.5, side < 0 ? leftEdge + 10 : rightEdge - 10);
        for (const lane of lanes) {
          const dir = Math.sign(lane - x);
          if (!dir) continue;
          const gap = Math.abs(lane - x);
          if (gap > radius || (old && axis === 0 && gap > 2)) {
            const u = x + dir * (gap > radius ? radius : gap * 0.8);
            for (const offset of [0, -0.72, 0.72]) {
              const z = y + radius * offset;
              offer([xy(u, z), xy(lane, z), xy(lane, v), port, last]);
            }
          }
          if (axis === 0) {
            const z = y + sign * radius;
            for (const gap of [5, 14, 26]) {
              const row = z + sign * gap;
              offer([xy(x, z), xy(x, row), xy(lane, row), xy(lane, v), port, last]);
            }
          }
        }
      }
    }
    if (!paths.length || (mobile && cameraMoved && !paths.some((p) => p.keep))) {
      const [x, y] = source as [number, number];
      const [l, top, r, bottom] = rect;
      for (const wall of walls) {
        const row = y! > bottom! ? bottom! : top!;
        for (const lane of [wall[0]! - tick, wall[2]! + tick]) {
          if (lane < l! + tick || lane > r! - tick) continue;
          const u = x! + Math.sign(lane - x!) * radius;
          offer([[u, y! + Math.sign(y! - top!)], [u, y!], [lane, y!], [lane, row], [lane + tick, row]]);
        }
        const pad = compact ? 1.6 : 2;
        for (const gap of [wall[1]! - pad, wall[3]! + pad]) {
          if (Math.abs(y! - gap) > radius + tick) continue;
          for (const side of [-1, 1]) {
            const end = side < 0 ? l! : r!;
            const lane = end + side * 4;
            const port = clamp(y!, top! + tick * 2, bottom! - tick * 2);
            offer([[x! + side * radius, gap], [lane, gap], [lane, port], [end, port], [end, port - tick]]);
          }
        }
      }
    }
    if (!paths.length && source[1]! < radius) {
      for (const wall of obstacles) {
        const y = wall[3]! + tick;
        const x = wall[0]! - tick;
        const port = clamp(source[0]!, rect[0]! + tick, rect[2]! - tick);
        if (source[0]! > x && y < rect[1]!) offer([[source[0]! - radius, source[1]!], [x, source[1]!], [x, y], [port, y], [port, rect[1]!], [port - tick, rect[1]!]]);
      }
    }
    return paths.sort((x, y) => x.drift - y.drift || x.cost - y.cost);
  }

  function conflicts(path: Pick<Candidate, "runs">, chosen: Pick<Candidate, "runs">[]): number {
    let count = 0;
    for (const peer of chosen) {
      for (const a of path.runs) {
        for (const b of peer.runs) {
          const dx = Math.max(a.l, b.l) - Math.min(a.r, b.r);
          const dy = Math.max(a.t, b.t) - Math.min(a.b, b.b);
          if (dx >= 2.5 || dy >= 2.5) continue;
          if (a.h === b.h) return Infinity;
          count++;
        }
      }
    }
    return count;
  }

  function fits(tag: RouteTag, points: number[][]): boolean {
    const line = segments(points, tag.rect);
    if (!line) return false;
    return tags.every((peer) => peer === tag || !peer.path || isFinite(conflicts(line, [segments(peer.path, peer.rect)!])));
  }

  const stable: Candidate[] = [];
  for (const tag of tags) {
    if (!tag.prev) break;
    const path = candidates(tag, true)[0];
    if (!path || path.drift > 12 || !isFinite(conflicts(path, stable))) break;
    stable.push(path);
  }
  if (stable.length === tags.length) {
    tags.forEach((tag, i) => {
      tag.path = stable[i]!.points;
      tag.reused = true;
    });
    return fits;
  }
  const now = performance.now();
  const tasks = tags.map((tag) => {
    const locked = ctx.time - (tag.prev?.changedAt ?? 0) < 2 && now < (tag.prev?.lockUntil ?? 0);
    return { tag, options: candidates(tag), locked, best: null as Candidate | null };
  });
  tasks.sort((a, b) => Number(b.locked) - Number(a.locked) || Number(!!b.tag.prev) - Number(!!a.tag.prev) || a.options.length - b.options.length);
  let score = Infinity;
  for (let firstIndex = 0; firstIndex < tasks.length && score > 0; firstIndex++) {
    const chosen: Candidate[] = [];
    let total = 0;
    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[(i + firstIndex) % tasks.length]!;
      let least = Infinity;
      task.best = null;
      for (const path of task.options) {
        const keep = path.keep;
        const n = conflicts(path, chosen);
        if (!isFinite(n)) continue;
        const change = task.tag.prev && !keep;
        const penalty = task.locked ? 500 : selected < 0 ? 0.5 : 100;
        const weight = selected < 0 && task.tag.prev?.q === q && task.tag.prev?.zoom === zoom ? 0 : 0.01;
        const cost = change ? penalty + n + path.cost * weight : keep && selected >= 0 ? 0 : n;
        if (cost < least) {
          least = cost;
          task.best = path;
        }
        if (!least) break;
      }
      if (task.best) chosen.push(task.best);
      total += task.best ? least : 10000;
      if (total >= score) break;
    }
    if (total < score) {
      score = total;
      for (const task of tasks) {
        task.tag.path = task.best?.points;
        task.tag.reused = !!task.best?.reused;
      }
    }
  }
  return fits;
}

export function arcRoute(tag: RouteTag, tags: RouteTag[], walls: Rect[], lens: { x: number; y: number }, leftEdge: number, rightEdge: number, height: number): number[][] {
  const { path, source } = tag;
  const amount = source.bend?.amount;
  if (!path) return [];
  if (tag.a.node) return path;
  const flat = path.flatMap((p, i) => (i === path.length - 1 ? [p] : [p, p.map((v, k) => v + (path[i + 1]![k]! - v) * 0.5)]));
  if (!amount || path.length < 3) return flat;
  const bent: number[][] = [];
  for (let i = 1; i < path.length; i++) {
    const [x, y] = path[i - 1]!;
    const [u, v] = path[i]!;
    const dx = u! - x!;
    const dy = v! - y!;
    const side = Math.sign(dx * (lens.y - y!) - dy * (lens.x - x!));
    for (let j = 0; j < 2; j++) {
      const f = j / 2;
      const k = side * amount * f * (1 - f) * 1.5;
      bent.push([x! + dx * f + dy * k, y! + dy * f - dx * k]);
    }
  }
  bent.push(path.at(-1)!);
  const blocks = walls.concat(tags.filter((p) => p !== tag).map((p) => p.rect));
  for (let i = 1; i < bent.length; i++) {
    const [x, y] = bent[i - 1]!;
    const [u, v] = bent[i]!;
    if (x! <= leftEdge || x! >= rightEdge || y! <= 0 || y! >= height || blocks.some(([l, t, r, b]) => Math.max(x!, u!) > l! - 1 && Math.min(x!, u!) < r! + 1 && Math.max(y!, v!) > t! - 1 && Math.min(y!, v!) < b! + 1)) return flat;
    for (const other of tags) if (other !== tag && other.path) for (let j = 1; j < other.path.length; j++) {
      const [p, q] = other.path[j - 1]!;
      const [a, b] = other.path[j]!;
      if (Math.min(x!, u!) <= Math.max(p!, a!) + 1 && Math.max(x!, u!) >= Math.min(p!, a!) - 1 && Math.min(y!, v!) <= Math.max(q!, b!) + 1 && Math.max(y!, v!) >= Math.min(q!, b!) - 1) return flat;
    }
  }
  return bent;
}

export { clamp };
