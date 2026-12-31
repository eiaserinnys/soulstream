import type { Predicate } from "./types.js";
type Truth = boolean | "unknown";
type Facts = Record<string, unknown>;
export function evaluate(node: Predicate, facts: Facts): Truth {
  if ("not" in node) {
    const v = evaluate(node.not, facts);
    return v === "unknown" ? v : !v;
  }
  if ("fact" in node) {
    const v = facts[node.fact];
    if (node.op === "exists") return (v !== undefined && v !== null) === node.value;
    if (v === undefined) return "unknown";
    switch (node.op) {
      case "eq":
        return v === node.value;
      case "neq":
        return v !== node.value;
      case "in":
        return node.value.some((x) => x === v);
      case "not_in":
        return !node.value.some((x) => x === v);
      case "gte":
        return typeof v === "number" && v >= node.value;
      case "lte":
        return typeof v === "number" && v <= node.value;
    }
  }
  const decisive = "or" in node;
  const values = (decisive ? node.or : node.and).map((child) => evaluate(child, facts));
  return values.includes(decisive) ? decisive : values.includes("unknown") ? "unknown" : !decisive;
}
export function matches(node: Predicate, facts: Facts) {
  return evaluate(node, facts) === true;
}
export function evaluateWithOnUnknown(
  node: Predicate,
  facts: Facts,
  onUnknown?: "deny" | "allow",
): boolean {
  const result = evaluate(node, facts);
  if (result === "unknown") return onUnknown === "deny";
  return result === true;
}
export function renderTemplate(template: string, data: Facts) {
  const open = "<untrusted_event_data>",
    close = "</untrusted_event_data>";
  let remaining = 16384,
    result = "";
  function append(value: string) {
    for (const c of value) {
      const size = Buffer.byteLength(c);
      if (size > remaining) return false;
      result += c;
      remaining -= size;
    }
    return true;
  }
  let pos = 0;
  for (const m of template.matchAll(/{{([\w.]+)}}/g)) {
    if (!append(template.slice(pos, m.index)) || remaining < open.length + close.length) return result;
    remaining -= open.length + close.length;
    result += open;
    const fits = append(String(data[m[1]!] ?? "").replaceAll("<", "&lt;"));
    result += close;
    if (!fits) return result;
    pos = m.index + m[0].length;
  }
  append(template.slice(pos));
  return result;
}
