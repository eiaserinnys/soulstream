import type { Logger } from "pino";
import { AgentAtomContextSchema, AgentProfileExecutionFields, type AgentProfile } from "@soulstream/agent-profile-contract";
import type { RuntimeAgentProfile } from "./agent_profile_schema.js";

export function mergeProfiles(
  yamlProfiles: readonly AgentProfile[],
  overlays: readonly RuntimeAgentProfile[],
  logger: Pick<Logger, "info" | "warn">,
  loggedOverrideVersions: Map<string, RuntimeAgentProfile["version"]>,
): { profiles: AgentProfile[]; dbIds: Set<string>; portraits: Map<string, boolean> } {
  const yamlIds = new Set(yamlProfiles.map((profile) => profile.id));
  const overlayById = new Map(overlays.map((profile) => [profile.agent_id, profile]));
  const dbIds = new Set<string>();
  const portraits = new Map<string, boolean>();
  const merge = (profile: AgentProfile, overlay: RuntimeAgentProfile): AgentProfile => {
    dbIds.add(profile.id);
    portraits.set(profile.id, overlay.has_portrait);
    if (loggedOverrideVersions.get(profile.id) !== overlay.version) {
      loggedOverrideVersions.set(profile.id, overlay.version);
      logger.info({ agentId: profile.id, version: overlay.version }, "DB agent profile overrides YAML-owned identity fields");
    }
    const execution = Object.fromEntries(Object.keys(AgentProfileExecutionFields)
      .filter((key) => overlay[key as keyof typeof AgentProfileExecutionFields] != null)
      .map((key) => [key, overlay[key as keyof typeof AgentProfileExecutionFields]]));
    const { default_preset: _yamlDefaultPreset, ...base } = profile;
    return {
      ...base, ...execution,
      name: overlay.name,
      atom_contexts: overlay.atom_contexts.map((context) => AgentAtomContextSchema.parse(context)),
      aliases: overlay.aliases.map((alias) => typeof alias === "string" ? { id: alias } : alias),
      ...(overlay.default_preset === null ? {} : { default_preset: overlay.default_preset }),
      ...(overlay.node_binding ? { workspace_dir: overlay.node_binding.workspace_dir } : {}),
      ...(overlay.allowed_tools != null ? { allowed_tools: overlay.allowed_tools } : {}),
      ...(overlay.disallowed_tools != null ? { disallowed_tools: overlay.disallowed_tools } : {}),
      ...(overlay.claude_permission_mode != null ? { claude_permission_mode: overlay.claude_permission_mode } : {}),
    };
  };
  const profiles = yamlProfiles.map((profile) => {
    const overlay = overlayById.get(profile.id);
    return overlay ? merge(profile, overlay) : profile;
  });
  for (const overlay of overlays) {
    if (yamlIds.has(overlay.agent_id)) continue;
    if (overlay.backend && overlay.node_binding?.workspace_dir) {
      profiles.push(merge({ id: overlay.agent_id, name: overlay.name, backend: overlay.backend,
        workspace_dir: overlay.node_binding.workspace_dir }, overlay));
    } else {
      logger.warn({ agentId: overlay.agent_id }, "DB-only agent profile requires a backend and node binding");
    }
  }
  for (const agentId of loggedOverrideVersions.keys()) {
    if (!dbIds.has(agentId)) loggedOverrideVersions.delete(agentId);
  }
  return { profiles, dbIds, portraits };
}
