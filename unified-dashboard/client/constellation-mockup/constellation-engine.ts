import { labels, stateOf } from "./Labels";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { renderer } from "./renderer.js";
import { systems } from "./data";
export function start(canvas: HTMLCanvasElement, hud: HTMLElement, select: (i: number, j: number) => void, status: (phase: "ready" | "failed") => void) {
  let paused = matchMedia("(prefers-reduced-motion: reduce)").matches,
    time = 0,
    index = -1,
    moon = -1,
    zoom = 1,
    az = 0,
    el = -0.72,
    raf = 0,
    last = 0,
    flight = 0,
    lost = false;
  const scene = systems.map((s) => ({ ...s }));
  let states = scene.map((s) => s.state as ReturnType<typeof stateOf>);
  function fail(e?: Event) {
    e?.preventDefault();
    lost = true;
    cancelAnimationFrame(raf);
    hud.replaceChildren();
    status("failed");
  }
  canvas.addEventListener("webglcontextlost", fail);
  let draw: ReturnType<typeof renderer>;
  try {
    draw = renderer(canvas, scene);
  } catch {
    draw = undefined;
  }
  if (!draw) fail();
  const overlay = draw ? labels(hud, select) : null;
  let hover = -1;
  let points: number[][] = [],
    moons: number[][] = [];
  let returnEl = el;
  const field = document.querySelector<HTMLElement>(".field")!;
  const meter = document.querySelector("output")!;
  let ready = false;
  function layout({ left, right } = field.getBoundingClientRect()) {
    if (!lost && points.length) overlay?.layout(points, moons, index, moon, states, hover, left, right, az, el, zoom);
  }
  function render(now: number) {
    if (lost || !draw || !overlay) return;

    cancelAnimationFrame(raf);
    if (!paused && last) time += Math.min(0.1, (now - last) / 1000);
    last = now;
    const bounds = field.getBoundingClientRect();
    const progress = Math.min(1, 1 + (now - flight) / 520);
    const result = draw(time, index, moon, zoom, az, el, progress, bounds.left, bounds.right);
    moons = result.moons;
    points = result.points;
    if (!ready) {
      status("ready");
      ready = true;
    }
    Object.assign(window, { __constellationProbe: { index, moon, time, count: result.rendered, zoom, points, moons: result.moons } });
    meter.textContent = "AZ " + Math.round(az * 57.3) + "°   EL " + Math.round(el * 57.3) + "°   " + zoom.toFixed(1) + "×";
    layout(bounds);
    if (!paused || flight > now) raf = requestAnimationFrame(render);
  }
  const refresh = () => render(performance.now());
  const observer = new ResizeObserver(refresh);
  observer.observe(field);
  observer.observe(canvas);
  function nearest(e: MouseEvent) {
    let hit = -1,
      distance = 18;
    const focused = index >= 0 && index < scene.length;
    (focused ? moons : points).forEach(([x, y, z], i) => {
      const d = Math.hypot(x - e.offsetX, y - e.offsetY);
      if (z > 0 && (d < distance || (!focused && i === scene.length && hit < 0 && d < 40 * zoom))) {
        hit = i;
        distance = d;
      }
    });
    return hit;
  }
  function highlight(i: number) {
    if (hover === i) return;
    hover = i;
    canvas.style.cursor = i < 0 ? "grab" : "pointer";
    refresh();
  }
  canvas.onpointerleave = () => highlight(-1);
  canvas.onpointermove = (e) => {
    if (!e.buttons) highlight(nearest(e));
    if (e.buttons) {
      moved += Math.hypot(e.movementX, e.movementY);
      az -= e.movementX * 0.006;
      el = Math.max(-1.5, Math.min(1.5, el - e.movementY * 0.006));
      refresh();
    }
  };
  let moved = 0;
  canvas.onpointerdown = () => {
    moved = 0;
  };
  canvas.onclick = (e) => {
    if (lost || moved > 5) return;
    const hit = nearest(e);
    if (hit >= 0) {
      if (index >= 0 && index < scene.length) select(index, hit);
      else select(hit, -1);
    }
  };
  canvas.onwheel = (e) => {
    e.preventDefault();
    api.control(e.deltaY < 0 ? "확대" : "축소");
  };
  const api = {
    layout,
    update(cards: CardRow[]) {
      states = cards.map(stateOf);
      scene.forEach((s, i) => (s.state = states[i]));
      refresh();
    },
    focus(i: number, j = -1) {
      hover = -1;
      if (i === scene.length && index !== i) {
        returnEl = el;
        el = (-16 * Math.PI) / 180;
      }
      if (index === scene.length && i !== index) el = returnEl;
      zoom = 1;
      index = i;
      moon = j;
      flight = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : performance.now() + 520;
      refresh();
    },
    control(key: string) {
      if (key === "원점") {
        zoom = 1;
        az = 0;
        el = returnEl = -0.72;
        api.focus(-1);
      } else if (key === "정지") paused = !paused;
      else zoom = Math.max(0.5, Math.min(4, zoom * (key === "확대" ? 1.2 : 1 / 1.2)));
      refresh();
      return paused;
    },
    stop() {
      lost = true;
      canvas.removeEventListener("webglcontextlost", fail);
      observer.disconnect();
      cancelAnimationFrame(raf);
    },
  };
  Object.assign(window, {
    __constellationClock: (seconds: number) => {
      paused = true;
      flight = 0;
      time = seconds;
      refresh();
    },
  });
  return api;
}
