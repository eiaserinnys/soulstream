import { ORCHESTRATION_DECISION_PURPOSE } from "./card_orchestration";

export const AGENT_BACKENDS = ["claude", "codex", "antigravity", "opencode"] as const;
export const AGENT_CONTEXT_SCOPES = ["full", "focused", "minimal"] as const;
export const AGENT_DEDICATED_PURPOSES = [ORCHESTRATION_DECISION_PURPOSE] as const;

export interface AgentProfileContext {
  node_id: string;
  depth?: number;
  titles_only?: boolean;
  include_ids?: boolean;
  mode?: "full" | "index" | "titles";
  applies_when?: Record<string, unknown>;
}

export interface AgentProfileNodeBinding {
  node_id: string;
  workspace_dir: string;
  overrides?: AgentProfileNodeOverrides;
}

export interface AgentProfileAlias {
  id: string;
  default_preset: string;
}

export type AgentAlias = string | { id: string; default_preset?: string };

export interface AgentProfileExecution {
  backend: string | null;
  max_turns: number | null;
  context_scope: string | null;
  dedicated_purpose: string | null;
  claude_auto_memory_enabled: boolean | null;
  requires_trusted_execution: boolean | null;
}

export function executionFrom(profile: Partial<AgentProfileExecution>): AgentProfileExecution {
  return {
    backend: profile.backend ?? null,
    max_turns: profile.max_turns ?? null,
    context_scope: profile.context_scope ?? null,
    dedicated_purpose: profile.dedicated_purpose ?? null,
    claude_auto_memory_enabled: profile.claude_auto_memory_enabled ?? null,
    requires_trusted_execution: profile.requires_trusted_execution ?? null,
  };
}

/** null은 노드 설정을 따른다는 뜻이고, 빈 목록은 직접 정했는데 항목이 없다는 뜻이다. */
export interface AgentProfileToolLimits {
  allowed_tools: string[] | null;
  disallowed_tools: string[] | null;
  always_load_tools: string[] | null;
  claude_permission_mode: string | null;
}

export function toolLimitsFrom(profile: Partial<AgentProfileToolLimits>): AgentProfileToolLimits {
  return {
    allowed_tools: profile.allowed_tools ?? null,
    disallowed_tools: profile.disallowed_tools ?? null,
    always_load_tools: profile.always_load_tools ?? null,
    claude_permission_mode: profile.claude_permission_mode ?? null,
  };
}

export function toolLimitsBody(draft: AgentProfileToolLimits): AgentProfileToolLimits {
  const items = (list: string[] | null) => list && list.map((item) => item.trim()).filter(Boolean);
  return {
    allowed_tools: items(draft.allowed_tools),
    disallowed_tools: items(draft.disallowed_tools),
    always_load_tools: items(draft.always_load_tools),
    claude_permission_mode: draft.claude_permission_mode,
  };
}

/** 노드 바인딩이 최상위 값을 덮어쓰는 실행 칸과 도구 칸. 칸을 빼면 최상위 값을 따른다. */
export type AgentProfileNodeOverrides = Partial<AgentProfileExecution & AgentProfileToolLimits & { default_preset: string | null }>;

export type OverrideField = keyof AgentProfileNodeOverrides;

export const EXECUTION_OVERRIDE_FIELDS = [
  "default_preset", "backend", "max_turns", "context_scope", "dedicated_purpose",
  "claude_auto_memory_enabled", "requires_trusted_execution",
] as const satisfies readonly OverrideField[];

export const TOOL_OVERRIDE_FIELDS = [
  "claude_permission_mode", "allowed_tools", "disallowed_tools", "always_load_tools",
] as const satisfies readonly OverrideField[];

export const OVERRIDE_FIELDS: readonly OverrideField[] = [...EXECUTION_OVERRIDE_FIELDS, ...TOOL_OVERRIDE_FIELDS];

const isOverrideField = (key: string): key is OverrideField => (OVERRIDE_FIELDS as readonly string[]).includes(key);

export function overridesBody(
  overrides: AgentProfileNodeOverrides | undefined,
  defaults: Partial<Record<OverrideField, unknown>>,
): AgentProfileNodeOverrides {
  return Object.fromEntries(Object.entries(overrides ?? {}).flatMap(([field, value]) => {
    const next = Array.isArray(value) ? value.map((item) => item.trim()).filter(Boolean) : value;
    const same = JSON.stringify(next) === JSON.stringify(defaults[field as OverrideField]);
    return next === undefined || next === null || same ? [] : [[field, next]];
  }));
}

export interface AgentProfile extends AgentProfileToolLimits, AgentProfileExecution {
  node_bindings: AgentProfileNodeBinding[];
  agent_id: string;
  name: string;
  context_bundles: string[];
  atom_contexts: AgentProfileContext[];
  effective_atom_contexts: AgentProfileContext[];
  default_preset: string | null;
  aliases: AgentAlias[];
  has_portrait: boolean;
  portrait: { mime: string; size: number; sha256: string } | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface ProfileDraft extends Omit<AgentProfile, "aliases"> {
  aliases: AgentProfileAlias[];
}

export const AGENT_TABS = ["overview", "execution", "instructions", "tools", "mcp", "nodes"] as const;

export type ProfileTab = (typeof AGENT_TABS)[number];

/** 노드 설정(yaml) 에이전트에서 열리는 탭. */
export const NODE_AGENT_TABS: readonly ProfileTab[] = ["overview", "instructions", "mcp"];

/** 노드 설정 에이전트는 NODE_AGENT_TABS만, 새 초안은 MCP만 막힌다. */
export function isAgentTabEnabled(tab: ProfileTab, state: { nodeAgent: boolean; isNew: boolean }): boolean {
  return state.nodeAgent ? NODE_AGENT_TABS.includes(tab) : !(state.isNew && tab === "mcp");
}

export const CLAUDE_PERMISSION_MODES = ["default", "acceptEdits", "bypassPermissions", "plan", "dontAsk", "auto"] as const;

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

export function profileDraft(profile: AgentProfile): ProfileDraft {
  return {
    ...structuredClone(profile),
    ...toolLimitsFrom(profile),
    ...executionFrom(profile),
    node_bindings: structuredClone(profile.node_bindings ?? []),
    aliases: profile.aliases.map((alias) => typeof alias === "string"
      ? { id: alias, default_preset: "" }
      : { id: alias.id, default_preset: alias.default_preset ?? "" }),
  };
}

export function newProfileDraft(): ProfileDraft {
  const now = new Date().toISOString();
  return {
    agent_id: "",
    name: "",
    context_bundles: [],
    atom_contexts: [],
    effective_atom_contexts: [],
    default_preset: null,
    aliases: [],
    ...toolLimitsFrom({}),
    ...executionFrom({}),
    node_bindings: [],
    has_portrait: false,
    portrait: null,
    version: 0,
    created_at: now,
    updated_at: now,
  };
}

export function profileBody(draft: ProfileDraft) {
  const defaults = { default_preset: draft.default_preset || null, ...toolLimitsBody(draft), ...executionFrom(draft) };
  return {
    name: draft.name.trim(),
    atom_contexts: draft.atom_contexts,
    context_bundles: draft.context_bundles,
    aliases: draft.aliases.filter((alias) => alias.id.trim()).map((alias) => alias.default_preset
      ? { id: alias.id.trim(), default_preset: alias.default_preset }
      : alias.id.trim()),
    ...defaults,
    node_bindings: draft.node_bindings.map(({ node_id, workspace_dir, overrides }) => ({
      node_id: node_id.trim(), workspace_dir: workspace_dir.trim(), overrides: overridesBody(overrides, defaults),
    })),
    expected_version: draft.version || null,
  };
}

type BodyKey = Exclude<keyof ReturnType<typeof profileBody>, "expected_version">;
const TAB_FIELDS: Record<Exclude<ProfileTab, "mcp">, BodyKey[]> = {
  overview: ["name", "aliases"],
  execution: [...EXECUTION_OVERRIDE_FIELDS],
  instructions: ["context_bundles", "atom_contexts"],
  tools: [...TOOL_OVERRIDE_FIELDS],
  nodes: ["node_bindings"],
};

export type TabChanges = Partial<Record<ProfileTab, number>>;

function comparable(body: ReturnType<typeof profileBody>, key: BodyKey): unknown {
  if (key === "node_bindings") return body.node_bindings.map(({ node_id, workspace_dir }) => [node_id, workspace_dir]);
  if (!isOverrideField(key)) return body[key];
  const overridden = body.node_bindings
    .flatMap(({ node_id, overrides }) => key in overrides ? [[node_id, overrides[key]] as const] : [])
    .sort(([left], [right]) => left.localeCompare(right));
  return [body[key], overridden];
}

export function changesByTab(draft: ProfileDraft, saved: ProfileDraft, portraitChanged: boolean): TabChanges {
  const next = profileBody(draft);
  const previous = profileBody(saved);
  const changes: TabChanges = {};
  for (const tab of AGENT_TABS) {
    if (tab === "mcp") continue;
    let count = TAB_FIELDS[tab].filter((key) => JSON.stringify(comparable(next, key)) !== JSON.stringify(comparable(previous, key))).length;
    if (tab === "overview") count += Number(portraitChanged) + Number(draft.agent_id !== saved.agent_id);
    if (count) changes[tab] = count;
  }
  return changes;
}

export function upsertProfile(profiles: AgentProfile[], profile: AgentProfile): AgentProfile[] {
  const without = profiles.filter((current) => current.agent_id !== profile.agent_id);
  return [...without, profile].sort((left, right) => left.agent_id.localeCompare(right.agent_id));
}

export interface UnionPreset<Preset> {
  id: string;
  label: string;
  backend: string;
  nodes: { nodeId: string; preset: Preset | null }[];
}

export function groupPresetsByBackend<Preset extends { id: string; label: string; backend: string }>(
  catalogs: readonly (readonly [string, Preset[]])[],
): { backend: string; presets: UnionPreset<Preset>[] }[] {
  const presets = new Map<string, UnionPreset<Preset>>();
  for (const [, list] of catalogs) {
    for (const preset of list) {
      if (presets.has(preset.id)) continue;
      presets.set(preset.id, {
        id: preset.id,
        label: preset.label,
        backend: preset.backend,
        nodes: catalogs.map(([nodeId, other]) => ({ nodeId, preset: other.find((candidate) => candidate.id === preset.id) ?? null })),
      });
    }
  }
  const groups = new Map<string, UnionPreset<Preset>[]>();
  for (const preset of presets.values()) groups.set(preset.backend, [...groups.get(preset.backend) ?? [], preset]);
  return Array.from(groups, ([backend, list]) => ({ backend, presets: list }));
}

export type PresetNodeState = "on" | "warning" | "off";

/** Per-node availability of one union preset, worded by the caller's language. */
export function describePresetNodes<Preset extends { available: boolean }>(words: {
  reasonOf(preset: Preset): string | null;
  absent: string;
  available: string;
  unavailable: string;
  allAvailable: string;
}) {
  type Node = UnionPreset<Preset>["nodes"][number];
  const text = (node: Node) => !node.preset
    ? words.absent
    : words.reasonOf(node.preset) ?? (node.preset.available ? words.available : words.unavailable);
  const state = (node: Node): PresetNodeState =>
    !node.preset ? "off" : node.preset.available && !words.reasonOf(node.preset) ? "on" : "warning";
  const perNode = (nodes: Node[]) => nodes.map((node) => `${node.nodeId}: ${text(node)}`).join(", ");
  return {
    text,
    state,
    reason(preset: UnionPreset<Preset>): string | null {
      const present = preset.nodes.filter((node) => node.preset);
      const blocked = present.filter((node) => state(node) !== "on");
      if (blocked.length === 0) return null;
      const shared = blocked.length === present.length && new Set(blocked.map(text)).size === 1;
      return shared ? text(blocked[0]!) : perNode(blocked);
    },
    summary(preset: UnionPreset<Preset>): string {
      return preset.nodes.every((node) => state(node) === "on") ? words.allAvailable : perNode(preset.nodes);
    },
  };
}
