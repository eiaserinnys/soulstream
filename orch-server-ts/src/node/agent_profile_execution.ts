import {
  AgentProfileExecutionPatchSchema,
  AgentProfileNodeOverridesSchema,
  type AgentProfileExecution,
  type AgentProfileExecutionPatch,
} from "@soulstream/agent-profile-contract";
import { isRecord } from "@soulstream/wire-schema/json-record";
import type { AtomContextsParse } from "./atom_contexts.js";

export function parseNodeOverrides(body: unknown): AtomContextsParse<null> {
  const bindings = isRecord(body) && Array.isArray(body.node_bindings) ? body.node_bindings : [];
  for (const [index, binding] of bindings.entries()) {
    if (!isRecord(binding) || binding.overrides === undefined) continue;
    const parsed = AgentProfileNodeOverridesSchema.safeParse(binding.overrides);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues.map((issue) => `${["node_bindings", index, "overrides", ...issue.path].join(".")}: ${issue.message}`).join(", ") };
    }
  }
  return { ok: true, value: null };
}

export function parseProfileExecution(body: unknown): AtomContextsParse<AgentProfileExecutionPatch> {
  const parsed = AgentProfileExecutionPatchSchema.safeParse(body);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(", ") };
  return { ok: true, value: parsed.data };
}

export function resolveProfileExecution(patch: AgentProfileExecutionPatch, current: Partial<AgentProfileExecution> | null): AgentProfileExecution {
  return {
    allow_host_and_knowledge: patch.allow_host_and_knowledge ?? current?.allow_host_and_knowledge ?? false,
    reasoning_effort: patch.reasoning_effort === undefined ? current?.reasoning_effort ?? null : patch.reasoning_effort,
    backend: patch.backend === undefined ? current?.backend ?? null : patch.backend,
    model: patch.model === undefined ? current?.model ?? null : patch.model,
    max_turns: patch.max_turns === undefined ? current?.max_turns ?? null : patch.max_turns,
    context_scope: patch.context_scope === undefined ? current?.context_scope ?? null : patch.context_scope,
    always_load_tools: patch.always_load_tools === undefined ? current?.always_load_tools ?? null : patch.always_load_tools,
    claude_auto_memory_enabled: patch.claude_auto_memory_enabled === undefined ? current?.claude_auto_memory_enabled ?? null : patch.claude_auto_memory_enabled,
    requires_trusted_execution: patch.requires_trusted_execution === undefined ? current?.requires_trusted_execution ?? null : patch.requires_trusted_execution,
    env: patch.env === undefined ? current?.env ?? null : patch.env,
    mcp_profile: patch.mcp_profile === undefined ? current?.mcp_profile ?? null : patch.mcp_profile,
    agents_sdk: patch.agents_sdk === undefined ? current?.agents_sdk ?? null : patch.agents_sdk,
    node_bindings: resolveNodeBindings(patch.node_bindings, current?.node_bindings ?? []),
  };
}

function resolveNodeBindings(
  patch: AgentProfileExecutionPatch["node_bindings"],
  current: AgentProfileExecution["node_bindings"],
): AgentProfileExecution["node_bindings"] {
  return (patch ?? current)
    .map((binding) => ({ ...binding, overrides: binding.overrides ?? nodeOverrides({ node_bindings: current }, binding.node_id) ?? {} }))
    .sort((a, b) => a.node_id.localeCompare(b.node_id));
}

export function nodeOverrides(profile: Partial<Pick<AgentProfileExecution, "node_bindings">>, nodeId: string | undefined) {
  return profile.node_bindings?.find((entry) => entry.node_id === nodeId)?.overrides;
}

export function nodeDefaultPreset(
  profile: { readonly defaultPreset: string | null } & Partial<Pick<AgentProfileExecution, "node_bindings">>,
  nodeId: string,
): string | undefined {
  return nodeOverrides(profile, nodeId)?.default_preset ?? profile.defaultPreset ?? undefined;
}

export function projectProfileExecution(profile: Partial<AgentProfileExecution>) {
  const { node_bindings, ...fields } = resolveProfileExecution({}, profile);
  return { ...fields, node_bindings };
}

export function projectRuntimeExecution(profile: Partial<AgentProfileExecution>, nodeId: string | undefined) {
  const { node_bindings, ...fields } = resolveProfileExecution({}, profile);
  const binding = node_bindings.find((entry) => entry.node_id === nodeId);
  return { ...fields, ...binding?.overrides, node_binding: binding ? { workspace_dir: binding.workspace_dir } : null };
}
