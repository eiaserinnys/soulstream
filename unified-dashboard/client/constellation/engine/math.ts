export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export const TAU = Math.PI * 2;
export const SPAN = 1.4;
export const ZERO: Vec3 = [0, 0, 0];

export const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(n, b));
export const blend = (a: number, b: number, k: number) => a + (b - a) * k;
export const ease = (u: number) => {
  const k = clamp(u, 0, 1);
  return k * k * (3 - 2 * k);
};

export const add = (a: readonly number[], b: readonly number[]) => a.map((v, i) => v + b[i]!);
export const mul = (a: readonly number[], k: number) => a.map((v) => v * k);
export const dot = (a: readonly number[], b: readonly number[]) =>
  a.reduce((sum, v, i) => sum + v * b[i]!, 0);
export const unit = (a: readonly number[]) => mul(a, 1 / (Math.hypot(...a) || 1));
export const mix = (a: readonly number[], b: readonly number[], k: number) =>
  add(mul(a, 1 - k), mul(b, k));

export function slerp(a: readonly number[], b: readonly number[], k: number): number[] {
  const angle = Math.acos(clamp(dot(a, b), -1, 1));
  if (angle < 1e-6) return mix(a, b, k);
  const sin = Math.sin(angle);
  return add(mul(a, Math.sin((1 - k) * angle) / sin), mul(b, Math.sin(k * angle) / sin));
}

export const axis = (i: number, a: number): Quat => [
  i === 0 ? Math.sin(a / 2) : 0,
  i === 1 ? Math.sin(a / 2) : 0,
  i === 2 ? Math.sin(a / 2) : 0,
  Math.cos(a / 2),
];

export function product([x, y, z, s]: Quat, [a, b, c, d]: Quat): Quat {
  return [
    s * a + x * d + y * c - z * b,
    s * b + y * d + z * a - x * c,
    s * c + z * d + x * b - y * a,
    s * d - x * a - y * b - z * c,
  ];
}

export function rotate(q: Quat, v: readonly number[]): Vec3 {
  return product(product(q, [...v, 0] as Quat), [-q[0], -q[1], -q[2], q[3]]).slice(0, 3) as Vec3;
}

export const orientation = (yaw: number, pitch: number, roll: number): Quat =>
  product(product(axis(1, yaw), axis(0, pitch)), axis(2, roll));

export const INITIAL_Q = orientation(0, -0.72, -0.2);

export function hashText(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}
