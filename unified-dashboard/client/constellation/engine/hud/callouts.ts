import { retire, square } from "./dom";
import { displacement, reshaped, type Instrument } from "./instrument";
import { arcRoute, routeLeaders, type Rect, type RouteTag } from "./router";
import { routeTagOf, type HudState, type OrbitTag, type SpringTag } from "./state";

const appearing = new WeakMap<Element, boolean>();
const started = (event: Event) => {
  const line = event.currentTarget as Element;
  if (appearing.has(line)) appearing.set(line, true);
};
const appeared = (event: Event) => appearing.delete(event.currentTarget as Element);

export function changeWire(hud: HudState, a: Instrument): void {
  const oldWire = a.line;
  const line = oldWire.cloneNode(true) as SVGGElement;
  a.line = line;
  a.drawing = undefined;
  const route = line.querySelector(".route") as SVGPolylineElement;
  route.id = `constellation-route-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  line.querySelectorAll("use").forEach((node) => node.setAttribute("href", `#${route.id}`));
  a.route = route;
  a.joints = line.querySelector(".joints") as SVGPathElement;
  line.classList.remove("linked");
  oldWire.before(line);
  retire(oldWire, hud.reduced);
  getComputedStyle(line).opacity;
}

export function callouts(hud: HudState, placed: (SpringTag | OrbitTag)[], obstacles: { x: number; y: number; rx: number; ry: number }[]): void {
  const entries = placed.map((item) => ({
    item,
    tag: routeTagOf(item, "node" in item ? hud.moons[item.j]! : hud.points[item.i]!),
  }));
  const tags: RouteTag[] = entries.map(({ tag }) => tag);
  const walls: Rect[] = obstacles.map((o) => [o.x - o.rx, o.y - o.ry, o.x + o.rx, o.y + o.ry]);
  const mobile = hud.width < 768;
  const fits = routeLeaders(tags, walls, hud.leftEdge, hud.rightEdge, hud.height, {
    compact: mobile && hud.selected >= 0,
    mobile,
    selected: hud.pasSelected ? hud.models.length : hud.selected,
    q: hud.q,
    zoom: hud.zoom,
    time: hud.time,
    tick: hud.metrics.tick,
  });
  for (const { tag, item } of entries) {
    const { path, prev, source, rect } = tag;
    if (path) {
      if (path.length === 3) {
        const [b, c] = path as [number[], number[]];
        const bend = b.map((v, i) => v + Math.sign(c[i]! - v) * Math.min(9, Math.abs(c[i]! - v) / 2));
        path.splice(1, 0, bend, bend);
      }
      if (appearing.get(item.line) === false) appearing.delete(item.line);
      const tracking = !!prev && (prev.q !== hud.q || prev.zoom !== hud.zoom || prev.cx !== hud.centerOffsetX);
      const changed = !!prev && !tag.reused && (reshaped(prev.points, path) > (tracking ? 40 : 12) || (!tracking && displacement(prev.points, path) > 12));
      const progress = changed ? item.drawing?.effect?.getComputedTiming().progress : null;
      const fading = progress != null && progress < 1;
      const reconnect = hud.flightProgress !== null && hud.selected >= 0 && (!prev || (!tag.reused && displacement(prev.points, path) > 12));
      if (!hud.reduced && reconnect) {
        if (+getComputedStyle(item.line).opacity > 0) changeWire(hud, item);
      } else if (changed && !hud.reduced && !fading && !appearing.has(item.line)) {
        item.tail?.el.remove();
        const outgoing = document.createElementNS(hud.overlay.namespaceURI, "polyline") as SVGPolylineElement;
        outgoing.setAttribute("class", "outgoing");
        hud.overlay.append(outgoing);
        item.tail = { el: outgoing, prev: prev! };
        outgoing.onanimationcancel = outgoing.onanimationend = () => outgoing.remove();
        item.drawing = item.line.animate([{ opacity: 0 }, { opacity: 1 }], { duration: hud.metrics.lockMs, easing: "ease-in-out" });
      }
      if (item.tail) {
        const { el, prev: from } = item.tail;
        const dx = rect[0]! - from.rect[0]!;
        const dy = rect[1]! - from.rect[1]!;
        const ghost = from.points.map(([x, y]) => [x! + dx, y! + dy]);
        const [x, y] = ghost.at(-1)!;
        if (!el.isConnected || !prev || Math.max(Math.abs(dx), Math.abs(dy)) > 12 || x! > rect[2]! || y! > rect[3]! || Math.min(Math.abs(x! - rect[0]!), Math.abs(y! - rect[1]!), Math.abs(x! - rect[2]!), Math.abs(y! - rect[3]!)) > 0.05 || !fits(tag, ghost)) {
          el.remove();
          item.tail = null;
        } else el.setAttribute("points", ghost.join(" "));
      }
      item.line.corridor = {
        points: path,
        rect,
        source,
        selected: hud.selected,
        q: hud.q,
        zoom: hud.zoom,
        cx: hud.centerOffsetX,
        changedAt: changed ? hud.time : prev?.changedAt,
        lockUntil: changed ? performance.now() + 2000 : prev?.lockUntil,
      };
      const points = item === hud.pasSpring ? path : arcRoute(tag, tags, walls, hud.lens, hud.leftEdge, hud.rightEdge, hud.height);
      const route = points.join(" ");
      if (item.route.getAttribute("points") !== route) item.route.setAttribute("points", route);
      const pin = hud.metrics.pin;
      const joints = square(path[0]![0]!, path[0]![1]!, pin) + path.slice(1, -1).map((p) => square(p[0]!, p[1]!, 2)).join("");
      if (item.joints.getAttribute("d") !== joints) item.joints.setAttribute("d", joints);
    }
    if (path && !item.line.classList.contains("linked")) {
      appearing.set(item.line, false);
      item.line.addEventListener("transitionrun", started);
      item.line.addEventListener("transitionend", appeared);
      item.line.addEventListener("transitioncancel", appeared);
    }
    hud.showLabel(item, !!path, !!path);
  }
}
