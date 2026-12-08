import {
  TOOL_OVERRIDE_FIELDS, type AgentProfileNodeBinding, type AgentProfileNodeOverrides, type OverrideField,
} from "../../../../packages/wire-schema/src/agent_profile";

export { EXECUTION_OVERRIDE_FIELDS, OVERRIDE_FIELDS, TOOL_OVERRIDE_FIELDS, type OverrideField } from "../../../../packages/wire-schema/src/agent_profile";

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
