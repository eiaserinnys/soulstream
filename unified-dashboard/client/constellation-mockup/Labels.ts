import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { systems } from "./data";

export const statuses = { ask: "질문", block: "막힘", review: "검수 대기", run: "실행", queue: "대기", draft: "완료" };
export function stateOf(card: CardRow) {
  if (card.status === "blocked") return card.blockedKind === "question" ? "ask" : "block";
  if (card.status === "running") return "run";
  if (card.status === "done") return "draft";
  return card.status === "queued" || card.status === "todo" ? "queue" : "review";
}

type State = keyof typeof statuses;
type Rect = [number, number, number, number];
type Slot = { dx: number; dy: number; width: number; height: number };
const priority = { ask: 0, block: 1, review: 2, run: 3, queue: 4, draft: 5 };
function intersects(a: Rect, b: Rect, space = 0) {
  return a[0] < b[2] + space && b[0] < a[2] + space && a[1] < b[3] + space && b[1] < a[3] + space;
}
function gap([x, y]: number[], [left, top, right, bottom]: Rect) {
  return Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom));
}
function* candidates(width: number, height: number) {
  for (const distance of [12, 22, 34, 48, 64, 84, 108]) {
    for (let i = 0; i < 16; i++) {
      const angle = i * Math.PI / 8;
      const dx = Math.cos(angle) * (distance + width / 2) - width / 2;
      const dy = Math.sin(angle) * (distance + height / 2) - height / 2;
      yield { dx, dy, width, height };
    }
  }
}

export function labels(hud: HTMLElement, select: (i: number, j: number) => void) {
  const meter = document.createElement("output");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  hud.replaceChildren(svg, meter);
  const tags = Array.from({ length: Math.max(systems.length, ...systems.map((s) => s.sessions.length + 1)) }, () => {
    const tag = document.createElement("button");
    tag.hidden = true;
    const number = document.createElement("i");
    const meta = document.createElement("b");
    const title = document.createElement("span");
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    tag.append(number, meta, title);
    svg.append(line);
    hud.append(tag);
    return { tag, number, meta, title, line };
  });
  const retained = new Map<number, Slot>();
  let previous = -2;
  return {
    meter,
    layout(points: number[][], moons: number[][], index: number, moon: number, states: State[], hover: number) {
      const width = hud.clientWidth, height = hud.clientHeight;
      if (previous !== index) retained.clear();
      previous = index;
      const zones: Rect[] = [[0, 0, 178, 52], [width - 186, height - 66, width, height]];
      const overview = index < 0;
      if (overview) zones.push([width / 2 - 34, height / 2 - 34, width / 2 + 34, height / 2 + 34]);
      const targets = overview ? points : [points[index], ...moons];
      const items = targets.flatMap((point, n) => {
        const [x, y, z] = point;
        if (z <= 0 || x < 0 || x > width || y < 0 || y > height) return [];
        const i = overview ? n : index, j = overview ? -1 : n - 1;
        const session = systems[i].sessions[j];
        if (session && session.status !== "running" && j !== moon) return [];
        const state = session ? (session.status === "running" ? "run" : "draft") : states[i];
        const order = width >= 640 ? Math.hypot(x - width / 2, y - height / 2) : priority[state];
        const rank = overview ? (n === hover ? -1 : order) : (j === moon ? -1 : n);
        return [{ point, n, i, j, session, state, rank }];
      });
      const stars = items.map(item => item.point);
      items.sort((a, b) => a.rank - b.rank);
      const used: Rect[] = [], lines: Rect[] = [];
      const next = new Map<number, Slot>();
      for (const { point, n, i, j, session, state } of items) {
        const [x, y] = point;
        const { tag, number, meta, title, line } = tags[n];
        const label = session ? session.displayName.split("　")[0] + " " + session.agentName : " " + statuses[state];
        const full = session ? label : systems[i].title;
        if (tag.dataset.card !== String(i) || tag.dataset.session !== String(j) || tag.dataset.state !== state) {
          tag.onclick = () => select(i, j);
          number.textContent = session ? "" : "#" + (301 + i);
          meta.textContent = label;
          title.textContent = session ? "" : full;
          tag.title = full;
          tag.dataset.card = String(i);
          tag.dataset.session = String(j);
          tag.dataset.state = state;
        }
        const trySlot = (slot: Slot, margin: number) => {
          const left = x + slot.dx, top = y + slot.dy;
          const box: Rect = [left, top, left + slot.width, top + slot.height];
          if (left < 8 || top < 8 || box[2] > width - 8 || box[3] > height - 8) return false;
          if (zones.some(r => intersects(box, r, 4)) || used.some(r => intersects(box, r, 4 + margin))) return false;
          const own = gap(point, box);
          if (own < (margin === 1 ? 5 : 8) || stars.some(s => s !== point && gap(s, box) <= own + margin)) return false;
          const endX = Math.max(left, Math.min(box[2], x)), endY = Math.max(top, Math.min(box[3], y));
          const path: Rect = [Math.min(x, endX), Math.min(y, endY), Math.max(x, endX), Math.max(y, endY)];
          if (lines.some(r => intersects(box, r)) || used.some(r => intersects(path, r))) return false;
          used.push(box);
          lines.push(path);
          next.set(n, slot);
          tag.style.transform = "translate(" + left + "px," + top + "px)";
          tag.style.width = slot.width + "px";
          tag.style.height = slot.height + "px";
          title.hidden = slot.height === 28;
          tag.hidden = false;
          line.setAttribute("visibility", "visible");
          for (const [k, v] of Object.entries({ x1: x, y1: y, x2: endX, y2: endY })) line.setAttribute(k, String(v));
          return true;
        };
        const old = retained.get(n);
        const compact = state === "review" ? 118 : 96;
        const w = session ? (label.length > 9 ? 120 : 96) : Math.max(compact, Math.min(132, full.length * 12 + 19));
        if (old && old.width >= compact && !(overview && hover === n && old.height === 28)) {
          if (trySlot(old, 1)) continue;
          for (const step of [4, 8, 16, 24]) {
            for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
              if (trySlot({ ...old, dx: old.dx + step * x, dy: old.dy + step * y }, 1)) break;
            }
            if (next.has(n)) break;
          }
          if (next.has(n)) continue;
        }
        const sizes = session ? [[w, 28]] : [[w, 46], [compact, 28]];
        for (const margin of (overview && hover !== n ? [4] : [4, 1])) {
          for (const [w, h] of sizes) {
            for (const slot of candidates(w, h)) if (trySlot(slot, margin)) break;
            if (next.has(n)) break;
          }
          if (next.has(n)) break;
        }
      }
      retained.clear();
      tags.forEach(({ tag, line }, n) => {
        const slot = next.get(n);
        if (slot) retained.set(n, slot);
        else {
          tag.hidden = true;
          line.setAttribute("visibility", "hidden");
        }
      });
    },
  };
}
