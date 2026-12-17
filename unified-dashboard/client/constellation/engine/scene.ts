import type { SystemModel } from "./systems";
import type { TweenChannel, Tweenable } from "./tween";
import type { ConstellationState, SessionStatus } from "./types";

export interface SceneNodeFx {
  litLevel: number;
  orbitLevel: number;
  channels?: Record<string, TweenChannel>;
}

export interface SceneSystem extends Tweenable {
  model: SystemModel;
  starGlow: number;
  starStrength: number;
  largeLevel: number;
  nodes: SceneNodeFx[];
  channels?: Record<string, TweenChannel>;
}

export interface SceneEvent {
  kind: "birth" | "run" | "death";
  index: number;
  u: number;
  oldState?: ConstellationState;
  statuses: SessionStatus[];
  phase: number;
  power: number;
  start: number;
}

export interface Lens {
  x: number;
  y: number;
  z: number;
  unit: number;
  fullUnit: number;
}

export interface SceneFrame {
  width: number;
  height: number;
  dpr: number;
  time: number;
  basis: number[][];
  eye: number[];
  focal: number;
  baseFocal: number;
  distance: number;
  originY: number;
  centerOffsetX: number;
  world: number[][];
  points: number[][];
  systems: SceneSystem[];
  selected: number;
  hover: number;
  planet: number;
  hotMoon: number;
  lens: Lens;
  travel: number[];
  warpSpeed: number;
  hudPulse: number;
  event: SceneEvent | null;
  reduced: boolean;
  haze: number;
}

export const PALETTE: Record<ConstellationState, number[]> = {
  draft: [0.29, 0.29, 0.30],
  queue: [0.096, 0.284, 1.21],
  run: [1, 0.99, 0.97],
  block: [0.9, 0.34, 0.26],
  ask: [1, 0.62, 0.19],
  review: [0.4, 0.78, 0.66],
};

export const tintFor = (status: SessionStatus): number[] =>
  status === "running" ? [1, 0.72, 0.4] : status === "error" ? [0.93, 0.31, 0.16] : [0.66, 0.78, 0.93];
