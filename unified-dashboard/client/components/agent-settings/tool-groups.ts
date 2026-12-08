export interface ToolEntry {
  value: string;
  label: string;
}

export interface ToolGroup {
  key: string;
  entries: ToolEntry[];
}

export const BUILTIN_GROUP = "";

function groupOf(value: string): { key: string; label: string } {
  const rule = /^([^()]+)\((.*)\)$/.exec(value);
  if (rule) return { key: `${rule[1]}(…)`, label: rule[2]! };
  const mcp = /^mcp__(.+?)(?:__(.*))?$/.exec(value);
  if (mcp) return { key: `mcp__${mcp[1]}__`, label: mcp[2] || value };
  return { key: BUILTIN_GROUP, label: value };
}

export function groupTools(values: readonly string[]): ToolGroup[] {
  const groups = new Map<string, ToolEntry[]>();
  for (const value of values) {
    const { key, label } = groupOf(value);
    const entries = groups.get(key) ?? [];
    entries.push({ value, label });
    groups.set(key, entries);
  }
  return Array.from(groups, ([key, entries]) => ({ key, entries }))
    .sort((left, right) => Number(right.key === BUILTIN_GROUP) - Number(left.key === BUILTIN_GROUP));
}

export const toolGroupKey = (value: string) => groupOf(value).key;
