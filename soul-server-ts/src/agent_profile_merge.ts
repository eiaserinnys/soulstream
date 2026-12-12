import type { Logger } from "pino";
import { AgentAtomContextSchema, AgentProfileExecutionFields, type AgentProfile } from "@soulstream/agent-profile-contract";
import type { RuntimeAgentProfile } from "./agent_profile_schema.js";

export function profilesFromCentral(
  rows: readonly RuntimeAgentProfile[],
  logger: Pick<Logger, "warn">,
): { profiles: AgentProfile[]; portraits: Map<string, boolean> } {
  const profiles: AgentProfile[] = [];
  const portraits = new Map<string, boolean>();
  for (const row of rows) {
    if (!row.node_binding) continue;
    if (!row.backend) {
      logger.warn({ agentId: row.agent_id }, "Agent profile bound to this node requires a backend");
      continue;
    }
    const execution = Object.fromEntries(Object.keys(AgentProfileExecutionFields)
      .filter((key) => row[key as keyof typeof AgentProfileExecutionFields] != null)
      .map((key) => [key, row[key as keyof typeof AgentProfileExecutionFields]]));
    profiles.push({
      ...execution,
      id: row.agent_id,
      name: row.name,
      backend: row.backend,
      workspace_dir: row.node_binding.workspace_dir,
      atom_contexts: row.atom_contexts.map((context) => AgentAtomContextSchema.parse(context)),
      aliases: row.aliases.map((alias) => typeof alias === "string" ? { id: alias } : alias),
      ...(row.default_preset === null ? {} : { default_preset: row.default_preset }),
      ...(row.allowed_tools == null ? {} : { allowed_tools: row.allowed_tools }),
      ...(row.disallowed_tools == null ? {} : { disallowed_tools: row.disallowed_tools }),
      ...(row.claude_permission_mode == null ? {} : { claude_permission_mode: row.claude_permission_mode }),
    });
    portraits.set(row.agent_id, row.has_portrait);
  }
  return { profiles, portraits };
}
