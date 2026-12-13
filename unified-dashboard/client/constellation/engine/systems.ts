import { TAU, add, hashText, mul, orientation, rotate } from "./math";
import type { SessionSnapshot, SystemSnapshot } from "./types";

export const MASSIVE_SESSIONS = 60;

export interface OrbitNode {
  id: string;
  index: number;
  parent: OrbitNode | null;
  children: OrbitNode[];
  session: SessionSnapshot;
  path: (angle: number) => number[];
  gap: number;
  ring: number[][];
  speed: number;
  phase: number;
  size: number;
  drawRing: boolean;
  depth: number;
}

export interface SystemModel {
  system: SystemSnapshot;
  roots: OrbitNode[];
  flat: OrbitNode[];
}

export const isMassive = (system: SystemSnapshot) => system.sessions.length >= MASSIVE_SESSIONS;

export function makeSystem(system: SystemSnapshot): SystemModel {
  const flat: OrbitNode[] = [];
  const dense = isMassive(system);
  const seed = hashText(system.cardId) / 4294967296;
  function branch(parent: OrbitNode | null, depth: number): OrbitNode[] {
    const children = system.sessions
      .map((session, index) => ({ session, index }))
      .filter(({ session }) => (session.parentId ?? null) === (parent?.session.id ?? null));
    const tracks = Math.min(children.length, dense ? 5 : 3);
    return children.map(({ session, index }, n) => {
      const k = n % tracks;
      const radius = parent ? parent.gap * (0.26 + 0.03 * k) : 0.012 + (0.072 * (k + 1)) / tracks;
      const gap = parent ? radius : 0.072 / tracks;
      const plane = dense
        ? orientation(0.47 * (index + k), -0.45 + 0.19 * k, 0.33 * Math.sin(index))
        : parent
          ? orientation(0.22 * index, -0.46 + 0.05 * k, 0.24)
          : orientation(seed * 6.38 + 0.26, 0.33 + 0.17 * Math.sin(seed * 3.7), 0.19 * Math.cos(seed * 2.1) + 0.08 * k);
      const u = rotate(plane, [1, 0, 0]);
      const v = rotate(plane, [0, 0, 1]);
      const path = (angle: number) => add(mul(u, radius * Math.cos(angle)), mul(v, radius * Math.sin(angle)));
      const node: OrbitNode = {
        id: session.id,
        index,
        parent,
        children: [],
        session,
        path,
        gap,
        ring: Array.from({ length: 97 }, (_, l) => path((TAU * l) / 96)),
        speed: parent ? parent.speed * 1.68 : 0.15 + 0.18 / (1 + k),
        phase: parent
          ? (n * TAU) / children.length + 0.7
          : seed * 2.675 + k * 2.4 + (Math.floor(n / tracks) * TAU) / Math.ceil((children.length - k) / tracks),
        size: parent ? parent.size * 0.61 : dense ? 0.006 : 0.009,
        drawRing: n < tracks,
        depth,
      };
      flat.push(node);
      node.children = branch(node, depth + 1);
      return node;
    });
  }
  const roots = branch(null, 1);
  return { system, roots, flat };
}

export function sessionPositions(model: SystemModel, base: readonly number[], time: number): number[][] {
  const result: number[][] = [];
  function orbit(node: OrbitNode, origin: number[]) {
    const pos = (result[node.index] = add(origin, node.path(time * node.speed + node.phase)));
    for (const child of node.children) orbit(child, pos);
  }
  for (const root of model.roots) orbit(root, base as number[]);
  return result;
}
