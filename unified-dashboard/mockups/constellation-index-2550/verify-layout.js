(seconds) => {
  if (seconds != null) window.__constellationClock(seconds);
  const p = window.__constellationProbe;
  const stars = p.index < 0 ? p.points.slice(0, -1) : [p.points[p.index], ...p.moons];
  const rect = (e) => e.getBoundingClientRect();
  const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const parts = [...document.querySelectorAll(".index,.usage,.tasks,.search-box,#tools,.pas-chat,.corner,.fold,#pages-review button#toggle")].filter(
    (e) => e.offsetWidth,
  );
  const pairs = parts.flatMap((e, i) =>
    parts
      .slice(i + 1)
      .filter((t) => overlap(rect(e), rect(t)))
      .map((t) => [e.className, t.className]),
  );
  const headerBottom = Math.max(...["#tools", ".search-box"].map((s) => rect(document.querySelector(s)).bottom));
  for (const e of document.querySelectorAll(".sensor,.lbl:not([hidden]),.pas-chat.is-open")) {
    if (getComputedStyle(e).visibility === "visible" && rect(e).top < headerBottom) pairs.push(["header", e.getAttribute("class")]);
  }
  const lines = document.querySelectorAll(".route");
  const rows = [...document.querySelectorAll(".hud .lbl")].flatMap((e, i) => {
    if (e.hidden) return [];
    const r = rect(e),
      pts = [...lines[i].points];
    return [{ i, r, pts }];
  });
  let collision = 0,
    wrong = 0,
    cross = 0,
    core = 0;
  const side = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  for (const { i, r, pts } of rows) {
    const gap = ([x, y]) => Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
    if (stars.some((s, j) => j !== i && gap(s) <= gap(stars[i]))) wrong++;
    if (p.index < 0 && gap(p.points.at(-1)) < 34) core++;
    for (const other of rows) {
      if (other.i <= i) continue;
      if (overlap(r, other.r)) collision++;
      for (let j = 0; j < 2; j++)
        for (let k = 0; k < 2; k++) {
          const a = pts[j],
            b = pts[j + 1],
            c = other.pts[k],
            d = other.pts[k + 1];
          if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) cross++;
        }
    }
  }
  const offsets = Object.fromEntries(rows.map(({i,r,pts})=>[i,[r.left-pts[0].x,r.top-pts[0].y]]));
  return { offsets, time: p.time, count: rows.length, pairs, collision, wrong, cross, core, index: p.index, moon: p.moon, stars: stars.length };
};
