import { createEvaluationContext } from "./evaluate.js";
import { initialState } from "./controller.js";
import { describeLiveBinding } from "./live.js";
import { chatUiTranslate, type Translate } from "./translation.js";
import type {
  Cell,
  DisplayValue,
  ChatUiState,
  Expr,
  FieldValue,
  Node,
  NormalizedChatUiDocumentV1,
  TextPart,
  Unit,
  Value,
  ValueRef,
} from "./types.js";

function expandExponential(value: string): string {
  const match = /^(-?)(\d+)(?:\.(\d*))?e([+-]?\d+)$/i.exec(value);
  if (!match) return value;
  const sign = match[1]!;
  const digits = `${match[2]}${match[3] ?? ""}`;
  const decimalPosition = match[2]!.length + Number(match[4]);
  if (decimalPosition <= 0) return `${sign}0.${"0".repeat(-decimalPosition)}${digits}`;
  if (decimalPosition >= digits.length) return `${sign}${digits}${"0".repeat(decimalPosition - digits.length)}`;
  return `${sign}${digits.slice(0, decimalPosition)}.${digits.slice(decimalPosition)}`;
}

function formatNumber(value: number, digits?: number): string {
  const places = digits ?? 2;
  let raw = expandExponential(value.toFixed(places));
  if (Number(raw) === 0) raw = places === 0 ? "0" : `0.${"0".repeat(places)}`;
  const negative = raw.startsWith("-");
  const unsigned = negative ? raw.slice(1) : raw;
  const dot = unsigned.indexOf(".");
  let integer = dot < 0 ? unsigned : unsigned.slice(0, dot);
  let fraction = dot < 0 ? "" : unsigned.slice(dot + 1);
  if (digits === undefined) fraction = fraction.replace(/0+$/, "");
  else fraction = fraction.padEnd(digits, "0").slice(0, digits);
  integer = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const sign = negative && Number(raw) !== 0 ? "-" : "";
  return `${sign}${integer}${fraction ? `.${fraction}` : ""}`;
}

function joinUnit(text: string, symbol?: string): string {
  if (!symbol) return text;
  return /^[A-Za-z]/.test(symbol) ? `${text} ${symbol}` : `${text}${symbol}`;
}

function displayUnitForRef(
  doc: NormalizedChatUiDocumentV1,
  ref: ValueRef,
  explicitUnit: string | undefined,
): Unit | undefined {
  if (explicitUnit) return doc.units[explicitUnit];
  if ("data" in ref) {
    const data = doc.data[ref.data]!;
    return data.unit ? doc.units[data.unit] : undefined;
  }
  if ("field" in ref) {
    const field = doc.fields[ref.field]!;
    return field.type === "number" ? doc.units[field.unit] : undefined;
  }
  return undefined;
}

function formatValue(
  doc: NormalizedChatUiDocumentV1,
  ref: ValueRef,
  value: Value,
  part: Exclude<TextPart, string>,
  t: Translate,
): { text: string; symbol?: string } {
  if (value.type === "error") return { text: t("shared.chatUi.calculationError", { message: t(value.code === "DIV_BY_ZERO" ? "shared.chatUi.divisionByZero" : "shared.chatUi.outOfRange") }) };
  if (value.type === "boolean") return { text: t(value.value ? "shared.chatUi.yes" : "shared.chatUi.no") };
  if (value.type === "string") {
    if ("field" in ref) {
      const field = doc.fields[ref.field]!;
      if (field.type === "choice") return { text: field.options.find((option) => option.id === value.value)?.label ?? value.value };
    }
    return { text: value.value };
  }
  if (value.type === "list") {
    if ("field" in ref) {
      const field = doc.fields[ref.field]!;
      if (field.type === "selection") {
        const labels = value.value.map((id) => field.options.find((option) => option.id === id)?.label ?? id);
        return { text: labels.length ? labels.join(", ") : t("shared.chatUi.noSelection") };
      }
    }
    return { text: value.value.join(", ") };
  }

  const format = part.format ?? "number";
  const displayUnit = displayUnitForRef(doc, ref, part.unit);
  const shown = format === "percent"
    ? formatNumber(value.base * 100, part.digits)
    : formatNumber(value.base / (displayUnit?.scale ?? 1), part.digits);
  return { text: shown, symbol: format === "percent" ? "%" : format === "plain" ? undefined : displayUnit?.symbol };
}

function renderPartsWithContext(
  doc: NormalizedChatUiDocumentV1,
  parts: TextPart[],
  evaluateExpression: (expr: Expr) => Value,
  t: Translate,
): string {
  return parts.map((part) => {
    if (typeof part === "string") return part;
    const value = evaluateExpression({ op: "ref", ref: part.value });
    const { text, symbol } = formatValue(doc, part.value, value, part, t);
    return joinUnit(text, symbol);
  }).join("");
}

export function renderParts(
  doc: NormalizedChatUiDocumentV1,
  state: ChatUiState,
  parts: TextPart[],
  t: Translate = chatUiTranslate,
): string {
  const context = createEvaluationContext(doc, state);
  return renderPartsWithContext(doc, parts, context.evaluateExpression, t);
}

function renderFieldValue(doc: NormalizedChatUiDocumentV1, state: ChatUiState, key: string, t: Translate): string {
  const field = doc.fields[key]!;
  const value = state.values[key] as FieldValue;
  if (field.type === "number") return joinUnit(formatNumber(value as number), doc.units[field.unit]?.symbol);
  if (field.type === "text") return value as string;
  if (field.type === "boolean") return t(value ? "shared.chatUi.yes" : "shared.chatUi.no");
  if (field.type === "choice") return field.options.find((option) => option.id === value)?.label ?? String(value);
  const labels = (value as string[]).map((id) => field.options.find((option) => option.id === id)?.label ?? id);
  return labels.length ? labels.join(", ") : t("shared.chatUi.noSelection");
}

function labelledLine(label: string, value: string): string {
  return value === "" ? `${label}:` : `${label}: ${value}`;
}

function isVisible(node: Node, evaluateExpression: (expr: Expr) => Value): boolean {
  if (!node.visibleWhen) return true;
  const result = evaluateExpression(node.visibleWhen);
  return result.type !== "boolean" || result.value;
}

export function isNodeVisible(
  doc: NormalizedChatUiDocumentV1,
  state: ChatUiState,
  node: Node,
): boolean {
  const context = createEvaluationContext(doc, state);
  return isVisible(node, context.evaluateExpression);
}

function renderNode(
  doc: NormalizedChatUiDocumentV1,
  state: ChatUiState,
  node: Node,
  evaluateExpression: (expr: Expr) => Value,
  t: Translate,
): string {
  if (node.kind === "heading") return `**${renderPartsWithContext(doc, node.parts, evaluateExpression, t)}**`;
  if (node.kind === "text") {
    const text = renderPartsWithContext(doc, node.parts, evaluateExpression, t);
    return node.emphasis === "strong" ? `**${text}**` : text;
  }
  if (node.kind === "caption") return renderPartsWithContext(doc, node.parts, evaluateExpression, t);
  if (node.kind === "group") return renderChildren(doc, state, node.children, evaluateExpression, t);
  if (node.kind === "slider") return labelledLine(node.label, renderFieldValue(doc, state, node.field, t));
  if (node.kind === "checkbox") return labelledLine(node.label, renderFieldValue(doc, state, node.field, t));
  if (node.kind === "form") {
    return node.items.map((item) => labelledLine(item.label, renderFieldValue(doc, state, item.field, t))).join("\n\n");
  }
  if (node.kind === "button") return `[${node.label}]`;
  if (node.kind === "entity") {
    return node.details.length
      ? labelledLine(node.label, renderPartsWithContext(doc, node.details, evaluateExpression, t))
      : node.label;
  }
  if (node.kind !== "citation") return renderDisplayNode(doc, state, node, t);
  const source = doc.sources[node.source]!;
  return source.type === "assumption"
    ? `${t("shared.chatUi.source")}: ${source.label}`
    : `${t("shared.chatUi.source")}: [${source.label}](${source.url})`;
}

function renderChildren(
  doc: NormalizedChatUiDocumentV1,
  state: ChatUiState,
  nodes: Node[],
  evaluateExpression: (expr: Expr) => Value,
  t: Translate,
): string {
  const blocks: string[] = [];
  let index = 0;
  while (index < nodes.length) {
    const node = nodes[index]!;
    if (
      !isVisible(node, evaluateExpression)
      || (node.kind === "button" && node.action.type !== "compose")
    ) {
      index += 1;
      continue;
    }
    if (node.kind !== "button") {
      const rendered = renderNode(doc, state, node, evaluateExpression, t);
      if (rendered !== "") blocks.push(rendered);
      index += 1;
      continue;
    }
    const labels: string[] = [];
    let cursor = index;
    while (cursor < nodes.length) {
      const candidate = nodes[cursor]!;
      if (
        !isVisible(candidate, evaluateExpression)
        || (candidate.kind === "button" && candidate.action.type !== "compose")
      ) {
        cursor += 1;
        continue;
      }
      if (candidate.kind !== "button") break;
      labels.push(`[${candidate.label}]`);
      cursor += 1;
    }
    blocks.push(labels.join(" "));
    index = cursor;
  }
  return blocks.join("\n\n");
}

function collectCitationSources(nodes: Node[], sources = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (node.kind === "citation") sources.add(node.source);
    if (node.kind === "group") collectCitationSources(node.children, sources);
  }
  return sources;
}

export function unreferencedSourceKeys(doc: NormalizedChatUiDocumentV1): string[] {
  const citedSources = collectCitationSources(doc.body);
  return Object.keys(doc.sources)
    .sort()
    .filter((key) => !citedSources.has(key));
}

function renderUnreferencedSources(doc: NormalizedChatUiDocumentV1, t: Translate): string {
  const entries = unreferencedSourceKeys(doc)
    .map((key) => {
      const source = doc.sources[key]!;
      return source.type === "assumption"
        ? source.label
        : `[${source.label}](${source.url})`;
    });
  return entries.length ? `${t("shared.chatUi.source")}: ${entries.join("; ")}` : "";
}

export function renderText(
  doc: NormalizedChatUiDocumentV1,
  state?: ChatUiState,
  t: Translate = chatUiTranslate,
): string {
  const currentState = state ?? initialState(doc);
  const context = createEvaluationContext(doc, currentState);
  const blocks: string[] = [];
  if (doc.title !== undefined) blocks.push(`**${doc.title}**`);
  const body = renderChildren(doc, currentState, doc.body, context.evaluateExpression, t);
  if (body) blocks.push(body);
  if (doc.assumptions.length) blocks.push(`${t("shared.chatUi.assumptions")}: ${doc.assumptions.join("; ")}`);
  const unreferencedSources = renderUnreferencedSources(doc, t);
  if (unreferencedSources) blocks.push(unreferencedSources);
  return blocks.join("\n\n");
}

function findNode(nodes: Node[], id: string): Node | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.kind === "group") {
      const nested = findNode(node.children, id);
      if (nested) return nested;
    }
  }
  return undefined;
}

export function composeText(
  doc: NormalizedChatUiDocumentV1,
  state: ChatUiState,
  nodeId: string,
  t: Translate = chatUiTranslate,
): string {
  const node = findNode(doc.body, nodeId);
  if (!node) return "";
  if (node.kind !== "form" && node.kind !== "button") return "";
  if (node.action.type === "compose" && node.action.parts !== undefined) {
    return renderParts(doc, state, node.action.parts, t);
  }
  if (node.kind === "form") {
    return node.items
      .filter((item) => doc.fields[item.field]!.type !== "text" || state.values[item.field] !== "")
      .map((item) => labelledLine(item.label, renderFieldValue(doc, state, item.field, t)))
      .join("\n");
  }
  return renderText(doc, state, t);
}

export function renderDisplayValueParts(doc: NormalizedChatUiDocumentV1, state: ChatUiState, value: DisplayValue, unit?: string, t: Translate = chatUiTranslate): { text: string; symbol?: string } {
  if (typeof value === 'string') return { text: value };
  if (typeof value === 'number') return { text: value.toLocaleString('en-US'), symbol: unit ? doc.units[unit]?.symbol : undefined };
  const part = unit ? { ...value, unit } : value;
  const evaluated = createEvaluationContext(doc, state).evaluateExpression({ op: "ref", ref: part.value });
  return formatValue(doc, part.value, evaluated, part, t);
}

export function renderDisplayValue(doc: NormalizedChatUiDocumentV1, state: ChatUiState, value: DisplayValue, unit?: string, t: Translate = chatUiTranslate): string {
  const { text, symbol } = renderDisplayValueParts(doc, state, value, unit, t);
  return typeof value === 'number' ? text + (symbol ?? '') : joinUnit(text, symbol);
}

function cellText(doc: NormalizedChatUiDocumentV1, state: ChatUiState, cell: Cell | undefined, unit: string | undefined, t: Translate): string {
  if (cell == null) return '';
  if (typeof cell === 'object' && 'label' in cell) return 'url' in cell ? `[${cell.label}](${cell.url})` : cell.label;
  return renderDisplayValue(doc, state, cell, unit, t);
}

function renderDisplayNode(doc: NormalizedChatUiDocumentV1, state: ChatUiState, node: Node, t: Translate): string {
  switch (node.kind) {
    case 'stats': if (node.live) return [node.label, describeLiveBinding(node.live, t)].filter(Boolean).join('\n');
      return [node.label, ...node.tiles.map(tile => [tile.label, renderDisplayValue(doc, state, tile.value, tile.unit, t), tile.note].filter(Boolean).join(' '))].filter(Boolean).join('\n');
    case 'badge': return node.label;
    case 'table': {
      const escape = (value: string) => value.replace(/\|/g, '\\|').replace(/\n/g, ' ');
      const row = (values: string[]) => `| ${values.map(escape).join(' | ')} |`;
      return [node.label, row(node.columns.map(c => c.label)), row(node.columns.map(() => '---')), ...node.rows.map(r => row(node.columns.map(c => cellText(doc, state, r[c.key], c.unit, t))))].filter(Boolean).join('\n');
    }
    case 'list': if (node.live) return [node.label, describeLiveBinding(node.live, t)].filter(Boolean).join('\n');
      return [node.label, ...node.items.map((item, i) => `${node.numbered ? `${i + 1}.` : '-'} ${[item.url ? `[${item.title}](${item.url})` : item.title, item.note, item.badge?.label, item.value === undefined ? undefined : renderDisplayValue(doc, state, item.value, undefined, t)].filter(Boolean).join(' ')}`)].filter(Boolean).join('\n');
    case 'bars': return [node.label, ...node.items.map(item => `${item.label} ${Array.isArray(item.value) ? item.value.join(', ') : item.value}${node.unit ? doc.units[node.unit]?.symbol ?? '' : ''}`)].filter(Boolean).join('\n');
    case 'line': return [node.label, ...node.series.map(series => { const first = series.points[0]!, last = series.points[series.points.length - 1]!; return `${series.label} ${first.x}: ${first.y} → ${last.x}: ${last.y}${node.unit ? doc.units[node.unit]?.symbol ?? '' : ''}`; })].filter(Boolean).join('\n');
    case 'steps': return node.items.map(item => `[${item.state}] ${[item.title, item.note, item.time].filter(Boolean).join(' ')}`).join('\n');
    case 'compare': return node.columns.map(column => `${column.title}\n${column.items.map(item => `- ${renderDisplayValue(doc, state, item.text, undefined, t)}`).join('\n')}`).join('\n\n');
    case 'flow': return node.edges.map(edge => `${node.nodes.find(n => n.id === edge.from)!.title} ${edge.both ? '↔' : '→'} ${node.nodes.find(n => n.id === edge.to)!.title}`).concat(node.nodes.filter(n => !node.edges.some(e => e.from === n.id || e.to === n.id)).map(n => n.title)).join('\n');
    case 'image': return [node.alt, node.caption].filter(Boolean).join(' — ');
    case 'html': return node.alt;
    default: return '';
  }
}
