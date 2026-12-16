import { clamp, ease } from "./math";
import type { ScreenPoint } from "./hud/instrument";

export interface Lens {
  x: number;
  y: number;
  z: number;
  unit: number;
}

export const SHADOW_START = 2;

export function rayActivation({ unit, fullUnit }: { unit: number; fullUnit: number }): number {
  return ease((unit / fullUnit - 1.07) / (2.25 - 1.07));
}

export function lensStrength(depth: number, distance: number): number {
  if (!(depth > 0) || !(distance > 0)) return 0;
  const t = clamp((depth / distance - 0.5) / 0.3, 0, 1);
  return t * t * (3 - 2 * t);
}

export function lensProject(lens: Lens, point: ScreenPoint): ScreenPoint {
  if (!(point[2]! > lens.z && lens.z > 0)) return point;
  const dx = point[0]! - lens.x;
  const dy = point[1]! - lens.y;
  const d = Math.hypot(dx, dy);
  const beta = d / lens.unit;
  if (beta >= 34) return point;
  let lo = beta;
  let hi = (beta + Math.sqrt(beta * beta + 4 * 32)) / 2;
  for (let k = 0; k < 16; k++) {
    const m = (lo + hi) / 2;
    const u = clamp((m - 20) / 14, 0, 1);
    if (m - (32 * (1 - u * u * (3 - 2 * u))) / m < beta) lo = m;
    else hi = m;
  }
  const theta = Math.atan2(dy, dx);
  const r = hi * lens.unit;
  const image = [lens.x + r * Math.cos(theta), lens.y + r * Math.sin(theta), point[2]!] as ScreenPoint;
  image.bend = { theta, amount: clamp((r - d) / r, 0, 0.7), delta: r - d };
  return image;
}
