import type { Node } from "./types.js";

type LineNode = Extract<Node, { kind: "line" }>;
type BarsNode = Extract<Node, { kind: "bars" }>;
type FlowNode = Extract<Node, { kind: "flow" }>;
type FlowEdge = FlowNode["edges"][number];

export const DISPLAY_WIDTH = {
  statsFourAcross: 452,
  statsThreeAcross: 340,
  chartMiddleTime: 440,
  compareSideBySide: 440,
  flowUntransposed: 440,
} as const;

export const GRID_POSITIONS = [0, 50, 100] as const;
const LABEL_GAP = 10;

export function chartTicks(min: number, max: number, unit: string): readonly [number, number, number] {
  if (unit === "%" && min >= 0 && max <= 100) return GRID_POSITIONS;
  const span = max - min || Math.abs(max) || 1;
  const magnitude = 10 ** Math.floor(Math.log10(span));
  const step = [0.5, 1, 2, 2.5, 5, 10].map(factor => factor * magnitude)
    .find(candidate => (Math.floor(min / candidate) + 2) * candidate >= max)!;
  const start = Math.floor(min / step);
  return [start * step, (start + 1) * step, (start + 2) * step];
}

export function formatTickValue(value: number): string {
  return value.toLocaleString(undefined, { maximumFractionDigits: 12 });
}

const pad = (value: number) => String(value).padStart(2, "0");
export type TimeLabel = (time: number, sameDay: boolean) => string;
const timeLabel: TimeLabel = (time, sameDay) => {
  const date = new Date(time);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return sameDay ? clock : `${pad(date.getMonth() + 1)}. ${pad(date.getDate())}. ${clock}`;
};

export type LineLayout = {
  ticks: readonly [number, number, number];
  series: Array<{ points: Array<{ x: number; y: number }>; last: { x: number; y: number } }>;
  ends: Array<{ index: number; value: number; position: number }>;
  baseline?: { y: number; labelY: number; showLabel: boolean };
  description: string;
  times: { start: string; middle: string; end: string };
};

export function lineLayout(node: LineNode, unit: string, formatTime: TimeLabel = timeLabel): LineLayout {
  const points = node.series.flatMap(series => series.points);
  const values = points.map(point => point.y).concat(node.baseline ? [node.baseline.value] : []);
  const ticks = chartTicks(Math.min(...values), Math.max(...values), unit);
  const [minY, , maxY] = ticks;
  const times = points.map(point => Date.parse(point.x));
  const minX = Math.min(...times), maxX = Math.max(...times);
  const x = (time: string) => (Date.parse(time) - minX) / (maxX - minX || 1) * 100;
  const y = (value: number) => 100 - (value - minY) / (maxY - minY || 1) * 100;
  const series = node.series.map(item => {
    const coordinates = item.points.map(point => ({ x: x(point.x), y: y(point.y) }));
    return { points: coordinates, last: coordinates[coordinates.length - 1]! };
  });
  const ends = node.series.map((item, index) => ({ index, value: item.points[item.points.length - 1]!.y, position: series[index]!.last.y }))
    .sort((a, b) => a.position - b.position);
  ends.forEach((label, index) => { if (index) label.position = Math.max(label.position, ends[index - 1]!.position + LABEL_GAP); });
  if (ends.length && ends[ends.length - 1]!.position > 100) {
    ends[ends.length - 1]!.position = 100;
    for (let index = ends.length - 2; index >= 0; index--) ends[index]!.position = Math.min(ends[index]!.position, ends[index + 1]!.position - LABEL_GAP);
  }
  const baselineY = node.baseline && y(node.baseline.value);
  const baseline = node.baseline && baselineY !== undefined ? {
    y: baselineY,
    labelY: GRID_POSITIONS.reduce(
      (position, tick) => Math.abs(tick - position) < LABEL_GAP ? tick + (tick > position ? -LABEL_GAP : LABEL_GAP) : position,
      baselineY,
    ),
    showLabel: !ticks.some(value => value === node.baseline!.value),
  } : undefined;
  const description = [node.label, ...node.series.map(item => `${item.label}: ${item.points[0]!.y}${unit} → ${item.points[item.points.length - 1]!.y}${unit}`)]
    .filter(Boolean).join("; ");
  const sameDay = new Date(minX).toDateString() === new Date(maxX).toDateString();
  return {
    ticks, series, ends, description,
    ...(baseline ? { baseline } : {}),
    times: { start: formatTime(minX, sameDay), middle: formatTime((minX + maxX) / 2, sameDay), end: formatTime(maxX, sameDay) },
  };
}

export function tickPosition(ticks: readonly [number, number, number], value: number): number {
  return 100 - (value - ticks[0]) / (ticks[2] - ticks[0] || 1) * 100;
}

export function barsMax(node: BarsNode): number {
  return node.max ?? Math.max(0, ...node.items.flatMap(item => Array.isArray(item.value) ? item.value : [item.value]));
}

export function barRatio(value: number, max: number): number {
  return max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
}

export type Box = { x: number; y: number; width: number; height: number };
export type FlowCell = { col: number; row: number; box: Box };
type Side = "left" | "right" | "top" | "bottom";
type Port = { node: string; side: Side };
type Corridor = { axis: "x" | "y"; index: number };
type Route = { start: Port; end: Port; gaps: Corridor[]; reverse?: boolean };
export type FlowPath = { from: string; to: string; d: string };

const opposite: Record<Side, Side> = { left: "right", right: "left", top: "bottom", bottom: "top" };

export function routeEdge(edge: FlowEdge, cells: Map<string, Pick<FlowCell, "col" | "row">>, columns: number, rows: number): Route {
  const a = cells.get(edge.from)!;
  const b = cells.get(edge.to)!;
  const across = b.col - a.col;
  const down = b.row - a.row;
  const horizontal = across > 0 ? "right" : "left";
  const vertical = down > 0 ? "bottom" : "top";
  const route = (start: Side, end: Side, gaps: Corridor[] = []): Route => ({
    start: { node: edge.from, side: start }, end: { node: edge.to, side: end }, gaps,
  });
  if (down === 0) {
    if (Math.abs(across) === 1) return route(horizontal, opposite[horizontal]);
    const side = a.row < rows ? "bottom" : "top";
    return route(side, side, [{ axis: "y", index: side === "bottom" ? a.row : a.row - 1 }]);
  }
  if (across === 0) {
    if (Math.abs(down) === 1) return route(vertical, opposite[vertical]);
    const side = a.col < columns ? "right" : "left";
    return route(side, side, [{ axis: "x", index: side === "right" ? a.col : a.col - 1 }]);
  }
  return route(horizontal, opposite[vertical], [
    { axis: "x", index: across > 0 ? a.col : a.col - 1 },
    { axis: "y", index: down > 0 ? b.row - 1 : b.row },
  ]);
}

const edgeOf = (box: Box, side: Side) =>
  side === "left" ? box.x : side === "right" ? box.x + box.width : side === "top" ? box.y : box.y + box.height;

export function routePaths(edges: FlowEdge[], cells: Map<string, FlowCell>, columns: number, rows: number, origin: { x: number; y: number }, gap: number): FlowPath[] {
  const routes = edges.flatMap(edge => {
    const forward = routeEdge(edge, cells, columns, rows);
    return edge.both ? [forward, {
      start: { ...forward.start }, end: { ...forward.end }, gaps: forward.gaps.map(corridor => ({ ...corridor })), reverse: true,
    }] : [forward];
  });
  const ports = new Map<string, Port[]>();
  const lanes = new Map<string, Corridor[]>();
  for (const { start, end, gaps } of routes) {
    for (const port of [start, end]) {
      const key = `${port.node}/${port.side}`;
      ports.set(key, [...ports.get(key) ?? [], port]);
    }
    for (const corridor of gaps) {
      const key = `${corridor.axis}/${corridor.index}`;
      lanes.set(key, [...lanes.get(key) ?? [], corridor]);
    }
  }
  const separation = <T>(group: T[], item: T, available: number) =>
    (group.indexOf(item) - (group.length - 1) / 2) * Math.min(8, available / group.length);

  const clearance = 5;
  const portPoint = (port: Port) => {
    const box = cells.get(port.node)!.box;
    const across = port.side === "left" || port.side === "right";
    const offset = separation(ports.get(`${port.node}/${port.side}`)!, port, (across ? box.height : box.width) - 8);
    return across
      ? { x: edgeOf(box, port.side) - origin.x + (port.side === "left" ? -clearance : clearance), y: box.y - origin.y + box.height / 2 + offset }
      : { x: box.x - origin.x + box.width / 2 + offset, y: edgeOf(box, port.side) - origin.y + (port.side === "top" ? -clearance : clearance) };
  };

  const first = cells.values().next().value!;
  const gapCoordinate = (corridor: Corridor) => {
    const across = corridor.axis === "x";
    const trackSize = across ? first.box.width : first.box.height;
    const firstTrack = across ? first.box.x - origin.x - (first.col - 1) * (trackSize + gap)
      : first.box.y - origin.y - (first.row - 1) * (trackSize + gap);
    const offset = separation(lanes.get(`${corridor.axis}/${corridor.index}`)!, corridor, gap - 2 * clearance);
    return firstTrack + corridor.index * (trackSize + gap) - gap / 2 + offset;
  };

  return routes.map(({ start, end, gaps, reverse }) => {
    const a = portPoint(start);
    const b = portPoint(end);
    const points = [a];
    const [firstGap, secondGap] = gaps;
    if (firstGap) {
      const turn = gapCoordinate(firstGap);
      if (secondGap) {
        const cross = gapCoordinate(secondGap);
        points.push({ x: turn, y: a.y }, { x: turn, y: cross }, { x: b.x, y: cross });
      } else if (firstGap.axis === "x") {
        points.push({ x: turn, y: a.y }, { x: turn, y: b.y });
      } else {
        points.push({ x: a.x, y: turn }, { x: b.x, y: turn });
      }
    }
    points.push(b);
    if (reverse) points.reverse();
    const d = "M " + points.map(point => `${point.x} ${point.y}`).join(" L ");
    return { from: reverse ? end.node : start.node, to: reverse ? start.node : end.node, d };
  });
}

export type FlowGrid = {
  items: Array<FlowNode["nodes"][number] & { col: number; row: number }>;
  columns: number;
  rows: number;
  singleRow: boolean;
  singleColumn: boolean;
};

export function flowGrid(node: FlowNode, transposed: boolean): FlowGrid {
  const items = node.nodes.map(item => ({
    ...item, col: transposed ? item.row : item.col, row: transposed ? item.col : item.row,
  }));
  const columns = Math.max(...items.map(item => item.col));
  const rows = Math.max(...items.map(item => item.row));
  const needsOutsideLane = (axis: "row" | "col") => node.edges.some(edge => {
    const a = items.find(item => item.id === edge.from)!;
    const b = items.find(item => item.id === edge.to)!;
    return Math.abs(a[axis] - b[axis]) > 1;
  });
  return { items, columns, rows, singleRow: rows === 1 && needsOutsideLane("col"), singleColumn: columns === 1 && needsOutsideLane("row") };
}

export function flowTransposable(node: FlowNode): boolean {
  return Math.max(...node.nodes.map(item => item.col)) >= 3;
}

export function flowDescription(node: FlowNode): string {
  const title = (id: string) => node.nodes.find(item => item.id === id)!.title;
  const labels = node.nodes.map(item => [item.title, item.note].filter(Boolean).join(": "));
  const edges = node.edges.map(edge => `${title(edge.from)} ${edge.both ? "↔" : "→"} ${title(edge.to)}`);
  return [...labels, ...edges].join("; ");
}

export type HtmlHost = { colorScheme: "light" | "dark"; foreground: string; secondary: string; accent: string; font: string; background?: string };

export const CHAT_UI_HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

export function chatUiHtmlDocument(html: string, host?: HtmlHost): string {
  const variables = host
    ? `color-scheme:${host.colorScheme};--host-fg:${host.foreground};--host-fg-2:${host.secondary};--host-accent:${host.accent};--host-font:${host.font};`
    : "";
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${CHAT_UI_HTML_CSP}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{${variables}}body{color:var(--host-fg);font-family:var(--host-font);background:${host?.background ?? "transparent"}}</style></head><body>${html}</body></html>`;
}
