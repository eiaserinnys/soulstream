import { AgentProfileExecutionPatchSchema, type AgentProfileExecution, type AgentProfileExecutionPatch } from "@soulstream/agent-profile-contract";
import type { AtomContextsParse } from "./atom_contexts.js";


export function parseProfileExecution(body: unknown): AtomContextsParse<AgentProfileExecutionPatch> {
  const parsed = AgentProfileExecutionPatchSchema.safeParse(body);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(", ") };
  return { ok: true, value: parsed.data };
}

export function resolveProfileExecution(patch: AgentProfileExecutionPatch, current: Partial<AgentProfileExecution> | null): AgentProfileExecution {
  return {
    backend: patch.backend === undefined ? current?.backend ?? null : patch.backend,
    model: patch.model === undefined ? current?.model ?? null : patch.model,
    max_turns: patch.max_turns === undefined ? current?.max_turns ?? null : patch.max_turns,
    context_scope: patch.context_scope === undefined ? current?.context_scope ?? null : patch.context_scope,
    always_load_tools: patch.always_load_tools === undefined ? current?.always_load_tools ?? null : patch.always_load_tools,
    dedicated_purpose: patch.dedicated_purpose === undefined ? current?.dedicated_purpose ?? null : patch.dedicated_purpose,
    claude_auto_memory_enabled: patch.claude_auto_memory_enabled === undefined ? current?.claude_auto_memory_enabled ?? null : patch.claude_auto_memory_enabled,
    requires_trusted_execution: patch.requires_trusted_execution === undefined ? current?.requires_trusted_execution ?? null : patch.requires_trusted_execution,
    env: patch.env === undefined ? current?.env ?? null : patch.env,
    mcp_profile: patch.mcp_profile === undefined ? current?.mcp_profile ?? null : patch.mcp_profile,
    agents_sdk: patch.agents_sdk === undefined ? current?.agents_sdk ?? null : patch.agents_sdk,
    node_bindings: [...(patch.node_bindings ?? current?.node_bindings ?? [])].sort((a, b) => a.node_id.localeCompare(b.node_id)),
  };
}

export function projectProfileExecution(profile: Partial<AgentProfileExecution>) {
  const { node_bindings, ...fields } = resolveProfileExecution({}, profile);
  return { ...fields, node_bindings };
}

export function projectRuntimeExecution(profile: Partial<AgentProfileExecution>, nodeId: string | undefined) {
  const { node_bindings, ...fields } = resolveProfileExecution({}, profile);
  const binding = node_bindings.find((entry) => entry.node_id === nodeId);
  return { ...fields, node_binding: binding ? { workspace_dir: binding.workspace_dir } : null };
}
