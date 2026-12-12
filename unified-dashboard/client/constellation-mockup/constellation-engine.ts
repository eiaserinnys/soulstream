import { renderer } from "./renderer.js";
import { systems } from "./data";
export function start(canvas: HTMLCanvasElement, hud: HTMLElement, select: (i: number, j: number) => void) {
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
  const fail = () => {
    lost = true;
    cancelAnimationFrame(raf);
    hud.textContent = "WebGL 2를 사용할 수 없습니다. 목록에서 카드를 열 수 있습니다.";
  };
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    fail();
  });
  const draw = renderer(canvas, systems);
  if (!draw) fail();
  const meter = document.createElement("output");
  const tags = systems.map((s, i) => {
    const tag = document.createElement("button");
    tag.textContent = "#" + (301 + i);
    tag.title = s.title;
    tag.dataset.state = s.state;
    tag.onclick = () => select(i, -1);
    return tag;
  });
  if (draw) hud.replaceChildren(meter, ...tags);
  function render(now: number) {
    if (lost || !draw) return;
    cancelAnimationFrame(raf);
    if (!paused && last) time += Math.min(0.1, (now - last) / 1000);
    last = now;
    const result = draw(time, index, moon, zoom, az, el, flight > now ? 0.18 : 1);
    Object.assign(window, { __constellationProbe: { index, moon, time, count: result.rendered } });
    meter.textContent = "AZ " + Math.round(az * 57.3) + "°   EL " + Math.round(el * 57.3) + "°   " + zoom.toFixed(1) + "×";
    const used: number[][] = [];
    if (moon >= 0 && result.moons[moon]) {
      const [x, y] = result.moons[moon];
      meter.textContent += "   · " + systems[index].sessions[moon].agentName;
      hud.style.setProperty("--planet-x", x + "px");
      hud.style.setProperty("--planet-y", y + "px");
    }
    hud.classList.toggle("tracked", moon >= 0);
    tags.forEach((tag, i) => {
      let [x, y, z] = result.points[i];
      tag.hidden =
        (index >= 0 && index !== i) ||
        z < 0 ||
        x < 35 ||
        x > canvas.clientWidth - 35 ||
        y < 75 ||
        y > canvas.clientHeight - 55 ||
        used.some(([a, b]) => Math.abs(a - x) < 64 && Math.abs(b - y) < 32);
      if (!tag.hidden) {
        used.push([x, y]);
        tag.style.transform = "translate(" + Math.round(x - 26) + "px," + Math.round(y - 40) + "px)";
      }
    });
    if (!paused || flight > now) raf = requestAnimationFrame(render);
  }
  const refresh = () => render(performance.now());
  const observer = new ResizeObserver(refresh);
  observer.observe(canvas);
  canvas.onpointermove = (e) => {
    if (e.buttons) {
      az -= e.movementX * 0.006;
      el = Math.max(-1.5, Math.min(1.5, el - e.movementY * 0.006));
      refresh();
    }
  };
  const api = {
    focus(i: number, j = -1) {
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
