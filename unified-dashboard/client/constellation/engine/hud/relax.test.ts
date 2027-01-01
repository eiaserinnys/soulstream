import { expect, it } from "vitest";
import { clamp } from "../math";
import type { HudState, Obstacle, SpringTag, TagBase } from "./state";
import { relaxHud } from "./annotate";

function reference(hud: HudState, active: SpringTag[], obstacles: Obstacle[], steps: number): void {
  const repel = (a: TagBase, b: { x: number; y: number; rx: number; ry: number }, gain: number, weight: number) => {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const x = a.rx + b.rx + gain - Math.abs(dx);
    const y = a.ry + b.ry + gain - Math.abs(dy);
    if (x <= 0 || y <= 0) return;
    if (x < y) a.fx += (dx < 0 ? -x : x) * weight;
    else a.fy += (dy < 0 ? -y : y) * weight;
  };
  for (let k = 0; k < steps; k++) {
    for (const a of active) {
      const pull = a.i === hud.selected || a.i === hud.models.length ? 0.22 : 0.042;
      const tag = a as TagBase & { fx: number; fy: number };
      tag.fx = (a.ax - a.x) * pull;
      tag.fy = (a.ay - a.y) * pull;
      if (a.priority < 9) for (const b of active) if (a !== b) repel(a, b, 13, b.priority >= 9 ? 0.58 : 0.25);
      for (const o of obstacles) repel(a, o, 10, 0.63);
      if (a.priority < 9) for (const o of hud.landmarks) repel(a, o, o.i === a.i ? 18 : 13, 0.44);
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

it("격자 후보의 힘과 위치가 전체 쌍 비교와 같다", () => {
  let seed = 41;
  const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 2 ** 32;
  const box = () => ({ x: random() * 1800, y: random() * 900, rx: 20 + random() * 70, ry: 10 + random() * 20 });
  const tags = Array.from({ length: 350 }, (_, i) => ({
    ...box(), i, priority: i % 11, ax: random() * 1800, ay: random() * 900, vx: 0, vy: 0,
  })) as SpringTag[];
  const landmarks = tags.map((tag, i) => ({
    ...box(), i: i % 2 ? i + tags.length : i, z: 1,
    x: i % 2 ? random() * 2400 - 300 : tag.x + 12,
    y: i % 2 ? random() * 900 : tag.y - 8,
  }));
  const hud = { width: 1800, height: 900, selected: 3, models: [], landmarks } as unknown as HudState;
  const obstacles = [box(), box()] as Obstacle[];
  for (const steps of [5, 32]) {
    const expected = structuredClone(tags), actual = structuredClone(tags);
    reference(hud, expected, obstacles, steps);
    relaxHud(hud, actual, obstacles, steps);
    expect(actual).toStrictEqual(expected);
  }
});
