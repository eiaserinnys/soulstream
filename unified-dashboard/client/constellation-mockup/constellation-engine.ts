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
  let points: number[][] = [];
  let ready = false;
  function render(now: number) {
    if (lost || !draw || !overlay) return;
    const { meter } = overlay;
    cancelAnimationFrame(raf);
    if (!paused && last) time += Math.min(0.1, (now - last) / 1000);
    last = now;
    const result = draw(time, index, moon, zoom, az, el, flight > now ? 0.18 : 1);
    points = result.points.slice(0, scene.length);
    if (!ready) {
      status("ready");
      ready = true;
    }
    Object.assign(window, { __constellationProbe: { index, moon, time, count: result.rendered, zoom, points, moons: result.moons } });
    meter.textContent = "AZ " + Math.round(az * 57.3) + "°   EL " + Math.round(el * 57.3) + "°   " + zoom.toFixed(1) + "×";
    if (moon >= 0 && result.moons[moon]) {
      const [x, y] = result.moons[moon];
      meter.textContent += "   " + systems[index].sessions[moon].agentName;
      hud.style.setProperty("--planet-x", x + "px");
      hud.style.setProperty("--planet-y", y + "px");
    }
    hud.classList.toggle("tracked", moon >= 0);
    overlay.layout(points, result.moons, index, moon, states, hover);
    if (!paused || flight > now) raf = requestAnimationFrame(render);
  }
  const refresh = () => render(performance.now());
  const observer = new ResizeObserver(refresh);
  observer.observe(canvas);
  function nearest(e: MouseEvent) {
    let hit = -1, distance = 18;
    points.forEach(([x, y, z], i) => {
      const d = Math.hypot(x - e.offsetX, y - e.offsetY);
      if (z > 0 && d < distance) {
        hit = i;
        distance = d;
      }
    });
    return hit;
  }
  function highlight(i: number) {
    if (hover === i) return;
    hover = i;
    refresh();
  }
  canvas.onpointerleave = () => highlight(-1);
  canvas.onpointermove = (e) => {
    if (!e.buttons && index < 0) highlight(nearest(e));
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
    if (hit >= 0) select(hit, -1);
  };
  canvas.onwheel = (e) => {
    e.preventDefault();
    api.control(e.deltaY < 0 ? "확대" : "축소");
  };
  const api = {
    update(cards: CardRow[]) {
      states = cards.map(stateOf);
      scene.forEach((s, i) => (s.state = states[i]));
      refresh();
    },
    focus(i: number, j = -1) {
      hover = -1;
      index = i;
      moon = j;
      flight = paused ? 0 : performance.now() + 500;
      refresh();
    },
    control(key: string) {
      if (key === "원점") {
        zoom = 1;
        az = 0;
        el = -0.72;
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
