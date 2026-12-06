import { z } from "zod";

import { AgentProfileSchema, type AgentProfile } from "@soulstream/agent-profile-contract";

export const AgentsConfigSchema = z.object({
  agents: z.array(AgentProfileSchema).default([]),
}).superRefine((config, ctx) => {
  const profileIds = new Set<string>();
  for (const [index, agent] of config.agents.entries()) {
    if (profileIds.has(agent.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["agents", index, "id"],
        message: `Duplicate agent id in registry: ${agent.id}`,
      });
    }
    profileIds.add(agent.id);
  }

  const aliasOwners = new Map<string, string>();
  for (const [agentIndex, agent] of config.agents.entries()) {
    for (const [aliasIndex, alias] of (agent.aliases ?? []).entries()) {
      if (profileIds.has(alias.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["agents", agentIndex, "aliases", aliasIndex, "id"],
          message: `Agent alias conflicts with profile id: ${alias.id}`,
        });
      }
      if (aliasOwners.has(alias.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["agents", agentIndex, "aliases", aliasIndex, "id"],
          message: `Duplicate agent alias in registry: ${alias.id}`,
        });
      } else {
        aliasOwners.set(alias.id, agent.id);
      }
    }
  }
});

export type AgentsConfig = z.infer<typeof AgentsConfigSchema>;

export class AgentRegistry {
  private readonly profiles: Map<string, AgentProfile>;
  private readonly aliases: Map<string, AgentProfile>;
  private portraits = new Map<string, boolean>();

  constructor(profiles: AgentProfile[]) {
    const maps = buildRegistryMaps(profiles);
    this.profiles = maps.profiles;
    this.aliases = maps.aliases;
  }

  get(id: string): AgentProfile | undefined {
    return this.profiles.get(id) ?? this.aliases.get(id);
  }

  list(): AgentProfile[] {
    return Array.from(this.profiles.values());
  }

  has(id: string): boolean {
    return this.get(id) !== undefined;
  }

  hasPortrait(id: string): boolean {
    return this.portraits.get(this.get(id)?.id ?? id) === true;
  }

  replace(profiles: AgentProfile[], portraits: ReadonlyMap<string, boolean> = new Map()): void {
    const next = buildRegistryMaps(profiles);
    this.profiles.clear();
    for (const [id, profile] of next.profiles) this.profiles.set(id, profile);
    this.aliases.clear();
    for (const [id, profile] of next.aliases) this.aliases.set(id, profile);
    this.portraits = new Map(portraits);
  }

  /** 등록된 backend 목록 (중복 제거, registration.supported_backends 산출용). */
  supportedBackends(): string[] {
    const profiles = this.list();
    const set = new Set<string>();
    for (const p of profiles) set.add(p.backend);
    return Array.from(set);
  }
}

function buildRegistryMaps(profiles: AgentProfile[]): {
  profiles: Map<string, AgentProfile>;
  aliases: Map<string, AgentProfile>;
} {
  const canonical = new Map<string, AgentProfile>();
  for (const profile of profiles) {
    if (canonical.has(profile.id)) {
      throw new Error(`Duplicate agent id in registry: ${profile.id}`);
    }
    canonical.set(profile.id, profile);
  }

  const aliases = new Map<string, AgentProfile>();
  for (const profile of profiles) {
    for (const alias of profile.aliases ?? []) {
      const defaultPreset =
        "default_preset" in alias ? alias.default_preset : undefined;
      if (canonical.has(alias.id)) {
        throw new Error(`Agent alias conflicts with profile id: ${alias.id}`);
      }
      if (aliases.has(alias.id)) {
        throw new Error(`Duplicate agent alias in registry: ${alias.id}`);
      }
      aliases.set(
        alias.id,
        defaultPreset === undefined
          ? profile
          : { ...profile, default_preset: defaultPreset },
      );
    }
  }
  return { profiles: canonical, aliases };
}
