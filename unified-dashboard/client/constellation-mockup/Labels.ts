import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { systems } from "./data";

export const statuses = { ask: "질문", block: "막힘", review: "검수 대기", run: "실행", queue: "대기", draft: "완료" };
export function sessionState(session: (typeof systems)[number]["sessions"][number]) {
  return session.status === "running" ? "run" : session.reviewState ? "review" : "draft";
}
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
      const angle = ((i + 1) * Math.PI) / 8;
      const dx = Math.cos(angle) * (distance + width / 2) - width / 2;
      const dy = Math.sin(angle) * (distance + height / 2) - height / 2;
      yield { dx, dy, width, height };
    }
  }
}

export function labels(hud: HTMLElement, select: (i: number, j: number) => void) {
  function graphic<T extends keyof SVGElementTagNameMap>(parent: SVGElement, name: T, cls: string) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    node.setAttribute("class", cls);
    parent.append(node);
    return node;
  }
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const sensor = graphic(svg, "path", "sensor");
  const tip = document.createElement("div");
  tip.className = "hover-tip";
  const core = document.createElement("button");
  core.className = "core";
  core.textContent = "PAS";
  core.onclick = () => select(systems.length, -1);
  hud.replaceChildren(svg, tip, core);
  const tags = Array.from({ length: Math.max(systems.length, ...systems.map((s) => s.sessions.length + 1)) }, () => {
    const tag = document.createElement("button");
    tag.hidden = true;
    const number = document.createElement("i");
    const meta = document.createElement("b");
    const title = document.createElement("span");
    const frame = graphic(svg, "g", "reticle");
    graphic(frame, "rect", "wire").setAttribute("width", "26");
    frame.firstElementChild!.setAttribute("height", "26");
    for (const cls of ["echo red", "echo", "brackets"])
      graphic(frame, "path", cls).setAttribute("d", "M0 6V0H6M20 0H26V6M26 20V26H20M6 26H0V20M13 -3V2M13 24V29M-3 13H2M24 13H29");
    const sonar = graphic(frame, "circle", "sonar");
    sonar.setAttribute("cx", "13");
    sonar.setAttribute("cy", "13");
    sonar.setAttribute("r", "13");
    const line = graphic(svg, "g", "call");
    const route = graphic(line, "polyline", "route");
    const joints = graphic(line, "path", "joints");
    const mark = document.createElement("em");
    mark.className = "mark";
    tag.className = "lbl";
    tag.append(mark, number, meta, title);
    hud.append(tag);
    return { tag, number, meta, title, line, route, joints, frame };
  });
  const closedSlots = new Map<number, Slot>();
  const openSlots = new Map<number, Slot>();
  let previous = -2;
  return {
    layout(
      points: number[][],
      moons: number[][],
      index: number,
      moon: number,
      states: State[],
      hover: number,
      leftEdge: number,
      rightEdge: number,
      az: number,
      el: number,
      zoom: number,
    ) {
      const width = hud.clientWidth,
        height = hud.clientHeight;
      if (previous !== index) {
        closedSlots.clear();
        openSlots.clear();
      }
      previous = index;
      const zones: Rect[] = [];
      const topEdge = document.querySelector("#tools")!.getBoundingClientRect().bottom + 14;
      const chat = document.querySelector(".pas-chat")!;
      const retained = chat.classList.contains("is-open") ? openSlots : closedSlots;
      const bottomEdge = chat.querySelector("form")!.getBoundingClientRect().top - 12;
      for (const el of document.querySelectorAll(".corner,.pas-chat:not(.is-open) .pc-log,.pas-chat.is-open,.fold")) {
        const r = el.getBoundingClientRect();
        const inset = el.classList.contains("is-open") ? 8 : 0;
        if (r.width) zones.push([r.left - inset, r.top - inset, r.right + inset, r.bottom + inset]);
      }
      let ticks = "";
      const step = 12 * Math.pow(zoom, 0.32);
      for (const dir of [1, -1]) {
        const x = dir > 0 ? leftEdge + 10 : rightEdge - 10;
        for (const y of [topEdge, bottomEdge]) ticks += "M" + x + " " + y + "h" + dir * 18 + "M" + x + " " + y + "v" + (y === topEdge ? 18 : -18);
        for (let i = -9; i <= 9; i++) {
          const y = (topEdge + bottomEdge) / 2 + i * step + ((el * step * 10) % (step * 3));
          if (y > topEdge + 22 && y < bottomEdge - 22) ticks += "M" + x + " " + y + "h" + dir * (i % 3 ? 3 : 9);
        }
        for (let i = 2; i <= 14; i++) {
          const k = i * step + dir * ((az * step * 8) % (step * 4));
          if (k > 18 && k < (rightEdge - leftEdge) * 0.4) ticks += "M" + (x + dir * k) + " " + topEdge + "v" + (i % 4 ? 3 : 6);
        }
      }
      sensor.setAttribute("d", ticks);
      const overview = index < 0,
        pas = index === systems.length;
      const [cx, cy] = points[systems.length];
      core.hidden = !overview && !pas;
      core.style.transform = "translate(" + (cx - 20) + "px," + (cy + (pas ? 92 : 28)) + "px)";
      if (overview) zones.push([cx - 40, cy - 40, cx + 40, cy + 56]);
      const targets = overview ? points.slice(0, -1) : pas ? [points[index]] : [points[index], ...moons];
      tip.hidden = hover < 0;
      if (hover >= 0) {
        const [x, y] = (overview || pas ? points : moons)[hover] ?? [];
        tip.textContent = overview || pas ? (systems[hover]?.title ?? "영구 세션") : systems[index].sessions[hover]?.displayName;
        tip.style.left = Math.max(leftEdge, Math.min(x + 15, rightEdge - 230)) + "px";
        tip.style.top = Math.max(topEdge, y - 60) + "px";
      }
      tags.forEach(({ frame }) => (frame.style.display = "none"));
      const items = targets.flatMap((point, n) => {
        const [x, y, z] = point;
        if (z <= 0 || x < 0 || x > width || y < 0 || y > height) return [];
        const i = overview ? n : index,
          j = overview ? -1 : n - 1;
        const { frame } = tags[n];
        const locked = pas || (!overview && (j === moon || j === -1)) || (hover >= 0 && hover === (overview ? n : j));
        const r = pas ? 82 : locked ? 17 : j >= 0 ? 8 : 12;
        frame.style.display = "";
        frame.style.setProperty("--scale", String(r / 13));
        frame.setAttribute("transform", "translate(" + (x - r) + " " + (y - r) + ") scale(" + r / 13 + ")");
        frame.classList.toggle("locked", locked);
        frame.classList.toggle("primary", overview && states[i] === "ask");
        if (pas) return [];
        const session = systems[i].sessions[j];
        if (session && session.depth && j !== moon && j !== hover) return [];
        const state = session ? sessionState(session) : states[i];
        const order = width >= 640 ? Math.hypot(x - width / 2, y - height / 2) : priority[state];
        const rank = overview ? (n === hover ? -1 : order) : j === moon ? -1 : n;
        return [{ point, n, i, j, session, state, rank }];
      });
      const stars = targets;
      items.sort((a, b) => a.rank - b.rank);
      const used: Rect[] = [],
        lines: Rect[] = [];
      const next = new Map<number, Slot>();
      for (const { point, n, i, j, session, state } of items) {
        const [x, y] = point;
        const { tag, number, meta, title, line, route, joints } = tags[n];
        const label = session ? session.agentName + "　" + session.modelLabel : " " + statuses[state];
        const full = session ? session.displayName : systems[i].title;
        if (tag.dataset.card !== String(i) || tag.dataset.session !== String(j) || tag.dataset.state !== state) {
          tag.onclick = () => select(i, j);
          number.textContent = session ? "" : "#" + (301 + i);
          meta.textContent = label;
          title.textContent = full;
          tag.title = full;
          tag.dataset.card = String(i);
          tag.dataset.session = String(j);
          tag.dataset.state = state;
        }
        const trySlot = (slot: Slot, margin: number) => {
          const left = x + slot.dx,
            top = y + slot.dy;
          const box: Rect = [left, top, left + slot.width, top + slot.height];
          if (left < leftEdge + 8 || top < topEdge || box[2] > rightEdge - 8 || box[3] > bottomEdge) return false;
          if (zones.some((r) => intersects(box, r, 4)) || used.some((r) => intersects(box, r, 4 + margin))) return false;
          const own = gap(point, box);
          if (own < (margin === 1 ? 5 : 14) || stars.some((s) => s !== point && gap(s, box) <= own + margin)) return false;
          const outsideX = x < left || x > box[2],
            outsideY = y < top || y > box[3];
          const endX = outsideX ? Math.max(left, Math.min(box[2], x)) : Math.max(left + 4, Math.min(box[2] - 4, x + 10));
          const endY = outsideY ? Math.max(top, Math.min(box[3], y)) : Math.max(top + 4, Math.min(box[3] - 4, y + 10));
          const path: Rect = [Math.min(x, endX), Math.min(y, endY), Math.max(x, endX), Math.max(y, endY)];
          if (
            lines.some((r) => intersects(box, r) || intersects(path, r, 2)) ||
            zones.some((r) => intersects(path, r)) ||
            used.some((r) => intersects(path, r))
          )
            return false;
          used.push(box);
          lines.push(path);
          next.set(n, slot);
          tag.style.transform = "translate(" + left + "px," + top + "px)";
          tag.style.width = slot.width + "px";
          tag.style.height = slot.height + "px";
          title.hidden = slot.height === 28;
          tag.hidden = false;
          line.setAttribute("visibility", "visible");
          const bendX = outsideX ? x : endX,
            bendY = outsideX ? endY : y;
          route.setAttribute("points", [x, y, bendX, bendY, endX, endY].join(" "));
          joints.setAttribute("d", "M" + (bendX - 1.5) + " " + (bendY - 1.5) + "h3v3h-3Z");
          return true;
        };
        const old = retained.get(n);
        const compact = session ? 118 : state === "review" ? 124 : 102;
        const w = session ? 172 : Math.max(compact, Math.min(132, full.length * 12 + 19));
        if (old && old.width >= compact && !(overview && hover === n && old.height === 28)) {
          if (trySlot(old, 1)) continue;
          for (const step of [4, 8, 16, 24]) {
            for (const [x, y] of [
              [1, 0],
              [-1, 0],
              [0, 1],
              [0, -1],
              [1, 1],
              [-1, 1],
              [1, -1],
              [-1, -1],
            ]) {
              if (trySlot({ ...old, dx: old.dx + step * x, dy: old.dy + step * y }, 1)) break;
            }
            if (next.has(n)) break;
          }
          if (next.has(n)) continue;
        }
        const sizes = [
          [w, 46],
          [compact, 28],
        ];
        for (const margin of overview && hover !== n ? [4] : [4, 1]) {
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
