import type { SceneNodeFx, SceneSystem } from "./scene";
import type { ScreenPoint } from "./hud/instrument";
import { isMassive, type SystemModel } from "./systems";
import type { TweenClock, Tweenable } from "./tween";

export type StarFx = Omit<SceneSystem, "model" | "nodes">;

export interface ExitingModel {
  model: SystemModel;
}

export function syncFx(
  models: SystemModel[],
  starFx: Map<string, StarFx>,
  nodeFx: Map<string, SceneNodeFx>,
  exiting: ExitingModel[],
): void {
  const liveCards = new Set(models.map((model) => model.system.cardId));
  for (const model of models) {
    const id = model.system.cardId;
    if (!starFx.has(id)) starFx.set(id, { starGlow: 0, starStrength: 1, largeLevel: 0 });
    const nodes = new Set<string>();
    for (const node of model.flat) {
      const key = `${id}|${node.id}`;
      nodes.add(key);
      if (!nodeFx.has(key)) nodeFx.set(key, { litLevel: 0, orbitLevel: 1 });
    }
    for (const key of nodeFx.keys()) if (key.startsWith(`${id}|`) && !nodes.has(key)) nodeFx.delete(key);
  }
  for (const id of [...starFx.keys()]) {
    if (!liveCards.has(id) && !exiting.some((item) => item.model.system.cardId === id)) {
      starFx.delete(id);
      for (const key of [...nodeFx.keys()]) if (key.startsWith(`${id}|`)) nodeFx.delete(key);
    }
  }
}

export interface FxView {
  selected: number;
  hover: number;
  planet: number;
  hotMoon: number;
  points: ScreenPoint[];
  clock: TweenClock;
}

export function updateFx(
  models: SystemModel[],
  starFx: Map<string, StarFx>,
  nodeFxMap: Map<string, SceneNodeFx>,
  view: FxView,
  reduced: boolean,
): void {
  models.forEach((model, i) => {
    const fx = starFx.get(model.system.cardId);
    if (!fx) return;
    const active = i === view.selected;
    const near = active || (view.points[i]?.[2] ?? 1) < 0.7;
    fx.starGlow = view.clock.track(fx as Tweenable, "glow", Number(view.hover === i || (active && (view.planet >= 0 || view.hotMoon >= 0))), 270, reduced);
    fx.starStrength = view.clock.track(fx as Tweenable, "light", active || view.selected < 0 ? 1 : 0.072, 360, reduced);
    fx.largeLevel = view.clock.track(fx as Tweenable, "scale", Number(near), 320, reduced);
    for (const node of model.flat) {
      const nodeFx = nodeFxMap.get(`${model.system.cardId}|${node.id}`);
      if (!nodeFx) continue;
      const lit = active && (view.planet === node.index || view.hotMoon === node.index);
      nodeFx.litLevel = view.clock.track(nodeFx as Tweenable, "lit", Number(lit), 240, reduced);
      if (node.parent && node.drawRing) {
        const show = near && (!isMassive(model.system) || lit || (active && (view.planet === node.parent.index || view.hotMoon === node.parent.index)));
        nodeFx.orbitLevel = view.clock.track(nodeFx as Tweenable, "ring", Number(show), 260, reduced);
      }
    }
  });
}
