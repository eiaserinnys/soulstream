import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { systems } from "./data";

export const statuses = { ask: "질문", block: "막힘", review: "검수 대기", run: "실행", queue: "대기", draft: "완료" };
export function stateOf(card: CardRow) {
  if (card.status === "blocked") return card.blockedKind === "question" ? "ask" : "block";
  if (card.status === "running") return "run";
  if (card.status === "done") return "draft";
  return card.status === "queued" || card.status === "todo" ? "queue" : "review";
}
export function labels(hud: HTMLElement, select: (i: number, j: number) => void) {
  const meter = document.createElement("output");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  hud.replaceChildren(svg, meter);
  const tags = Array.from({ length: Math.max(systems.length, ...systems.map((s) => s.sessions.length + 1)) }, () => {
    const tag = document.createElement("button"),
      meta = document.createElement("b"),
      title = document.createElement("span");
    const line = document.createElementNS(svg.namespaceURI, "line");
    tag.append(meta, title);
    svg.append(line);
    hud.append(tag);
    return { tag, meta, title, line };
  });
  return {
    meter,
    layout(points: number[][], moons: number[][], index: number, moon: number, states: (keyof typeof statuses)[]) {
      const width = hud.clientWidth,
        height = hud.clientHeight;
      const w = Math.min(132, Math.floor((width - 36) / 2)),
        h = 48;
      const targets = index < 0 ? points.slice(0, systems.length) : [points[index], ...moons];
      const used: number[][] = [];
      tags.forEach(({ tag, line }, i) => {
        tag.hidden = true;
        line.setAttribute("visibility", "hidden");
        if (i >= targets.length) tag.removeAttribute("data-card");
      });
      const order = targets.map((_, i) => i);
      if (index >= 0 && moon >= 0) order.unshift(...order.splice(moon + 1, 1));
      for (const n of order) {
        const [x, y, z] = targets[n];
        if (z <= 0 || x < 0 || x > width || y < 0 || y > height) continue;
        const i = index < 0 ? n : index,
          j = index < 0 ? -1 : n - 1;
        const s = systems[i].sessions[j],
          state = states[i];
        const { tag, meta, title, line } = tags[n];
        let best = Infinity,
          px = 0,
          py = 0;
        for (let b = 50; b + h < height - 62; b += h + 6) {
          for (let a = 8; a + w < width - 7; a += 8) {
            const score = (a + w / 2 - x) ** 2 + (b + h / 2 - y) ** 2;
            if (score >= best || used.some(([u, v]) => Math.abs(a - u) < w + 6 && Math.abs(b - v) < h + 4)) continue;
            if (targets.some(([u, v, d]) => d > 0 && u > a - 12 && u < a + w + 12 && v > b - 12 && v < b + h + 12)) continue;
            best = score;
            px = a;
            py = b;
          }
        }
        if (!isFinite(best)) continue;
        used.push([px, py]);
        const label = s ? s.agentName + "  " + (s.status === "running" ? "실행" : "완료") : "#" + (301 + i) + "  " + statuses[state];
        const text = s ? s.displayName : systems[i].title;
        if (meta.textContent !== label || title.textContent !== text) {
          tag.onclick = () => select(i, j);
          meta.textContent = label;
          title.textContent = text;
          tag.title = text;
        }
        tag.dataset.card = String(i);
        tag.dataset.session = String(j);
        tag.dataset.state = s ? (s.status === "running" ? "run" : "draft") : state;
        tag.hidden = false;
        tag.style.transform = "translate(" + px + "px," + py + "px)";
        tag.style.width = w + "px";
        line.setAttribute("visibility", "visible");
        for (const [key, value] of Object.entries({ x1: x, y1: y, x2: px + w / 2, y2: py + h / 2 })) line.setAttribute(key, String(value));
      }
    },
  };
}
