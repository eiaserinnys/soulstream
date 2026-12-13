import type { systems } from "./data";
export function renderer(
  canvas: HTMLCanvasElement,
  cards: typeof systems,
):
  | undefined
  | ((
      time: number,
      index: number,
      moon: number,
      zoom: number,
      az: number,
      el: number,
      progress: number,
      left: number,
      right: number,
    ) => { points: number[][]; moons: number[][]; rendered: number });
