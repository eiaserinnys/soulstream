import type { AgentProfileNodeOverrides } from "@soulstream/agent-profile-contract";

import type { AgentProfileNodeBinding } from "../AgentProfileNodeBindingsFields";

export type OverrideField = keyof AgentProfileNodeOverrides;

export const EXECUTION_OVERRIDE_FIELDS = [
  "default_preset", "backend", "max_turns", "context_scope", "dedicated_purpose",
  "claude_auto_memory_enabled", "requires_trusted_execution",
] as const satisfies readonly OverrideField[];

export const TOOL_OVERRIDE_FIELDS = [
  "claude_permission_mode", "allowed_tools", "disallowed_tools", "always_load_tools",
] as const satisfies readonly OverrideField[];

export const OVERRIDE_FIELDS: readonly OverrideField[] = [...EXECUTION_OVERRIDE_FIELDS, ...TOOL_OVERRIDE_FIELDS];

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

export const isOverrideField = (key: string): key is OverrideField => (OVERRIDE_FIELDS as readonly string[]).includes(key);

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
