import {
  TOOL_OVERRIDE_FIELDS, profileBody,
  type AgentProfileNodeBinding, type AgentProfileNodeOverrides, type OverrideField, type ProfileDraft, type UnionPreset,
} from "./agent_profile";

export const OVERRIDE_LABEL_KEYS: Record<OverrideField, string> = {
  default_preset: "agents.profile.execution.model",
  backend: "agents.profile.execution.backend",
  max_turns: "agents.profile.execution.maxTurns",
  context_scope: "agents.profile.execution.contextScope",
  dedicated_purpose: "agents.profile.execution.dedicatedPurpose",
  claude_auto_memory_enabled: "agents.profile.execution.autoMemory",
  requires_trusted_execution: "agents.profile.execution.trustedExecution",
  claude_permission_mode: "agents.profile.toolLimit.permissionMode",
  allowed_tools: "agents.profile.toolLimit.allowed",
  disallowed_tools: "agents.profile.toolLimit.disallowed",
  always_load_tools: "agents.profile.toolLimit.alwaysLoad",
};

export const overrideTab = (field: OverrideField) =>
  (TOOL_OVERRIDE_FIELDS as readonly OverrideField[]).includes(field) ? "tools" as const : "execution" as const;

export function withOverride(
  bindings: AgentProfileNodeBinding[],
  nodeId: string,
  field: OverrideField,
  value: unknown,
): AgentProfileNodeBinding[] {
  return bindings.map((binding) => {
    if (binding.node_id !== nodeId) return binding;
    const overrides: Record<string, unknown> = { ...binding.overrides };
    if (value === undefined) delete overrides[field]; else overrides[field] = value;
    return { ...binding, overrides: overrides as AgentProfileNodeOverrides };
  });
}

export const placedNodeIds = (bindings: AgentProfileNodeBinding[]) =>
  Array.from(new Set(bindings.map(({ node_id }) => node_id).filter(Boolean)));

/** 저장하면 그 칸에 덮어쓰기가 남는 노드 바인딩 수를 칸마다 센다. */
export function overrideCounter(draft: ProfileDraft | null): (field: OverrideField) => number {
  const bindings = draft ? profileBody(draft).node_bindings.filter(({ node_id }) => node_id) : [];
  return (field) => bindings.filter(({ overrides }) => field in overrides).length;
}

export interface PresetUnion<Preset> {
  loading: boolean;
  groups: { backend: string; presets: UnionPreset<Preset>[] }[];
  nodeIds: string[];
  failedNodeIds: string[];
  retry(): void;
}

/** 합집합을 노드 하나의 목록으로 줄인다. 끊긴 노드는 지금 값만 남긴다. */
export function nodeUnion<Preset>(union: PresetUnion<Preset>, nodeId: string, connected: boolean, value: string): PresetUnion<Preset> {
  if (!connected) {
    const known = union.groups.flatMap((group) => group.presets).find((preset) => preset.id === value);
    const backend = known?.backend ?? "";
    const kept = value ? [{ backend, presets: [{ id: value, label: known?.label ?? value, backend, nodes: [] }] }] : [];
    return { ...union, loading: false, nodeIds: [], failedNodeIds: [], groups: kept };
  }
  const loaded = union.nodeIds.includes(nodeId);
  const failed = union.failedNodeIds.includes(nodeId);
  const groups = union.groups.flatMap((group) => {
    const presets = group.presets.flatMap((preset) => {
      const nodes = preset.nodes.filter((node) => node.nodeId === nodeId && node.preset);
      return nodes.length ? [{ ...preset, nodes }] : [];
    });
    return presets.length ? [{ backend: group.backend, presets }] : [];
  });
  return { ...union, loading: !loaded && !failed, nodeIds: loaded ? [nodeId] : [], failedNodeIds: failed ? [nodeId] : [], groups };
}

export function overrideValueText(field: OverrideField, value: unknown, t: (key: string, options?: Record<string, unknown>) => string): string {
  if (value === null || value === undefined) {
    if (field === "default_preset") return t("agents.unassigned");
    return t(field === "max_turns" ? "agents.matrix.unlimited" : "agents.profile.execution.followNode");
  }
  if (typeof value === "boolean") return t(value ? "agents.profile.execution.on" : "agents.profile.execution.off");
  if (Array.isArray(value)) return t("agents.matrix.items", { count: value.length });
  return String(value);
}
