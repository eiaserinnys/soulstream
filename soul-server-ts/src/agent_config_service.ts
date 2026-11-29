import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import {
  AgentsConfigSchema,
  type AgentsConfig,
  readAgentsConfig,
  type AgentRegistry,
} from "./agent_registry.js";
import {
  AgentProfileSchema,
  type AgentAtomContext,
  type AgentProfile,
  type AgentProfilePatch,
} from "@soulstream/agent-profile-contract";
import type { NewSessionAgentProfileSource } from "./agent_profile_source.js";
import {
  ConfigStore,
  type ConfigApplyResult,
  type ConfigChangePlan,
  type ConfigSnapshotInfo,
} from "./config_store.js";

type MaybePromise<T> = T | Promise<T>;

export interface AgentConfigServiceOptions {
  configPath: string;
  snapshotRoot?: string;
  agentRegistry: Pick<AgentRegistry, "replace">;
  profileSource?: Pick<NewSessionAgentProfileSource, "rebuild">;
  profileResolver?: (profiles: AgentProfile[]) => AgentProfile[];
  isDbIdentityOwnedProfile?: (profileId: string) => boolean;
  onAfterRegistryReplace?: () => MaybePromise<void>;
}

export interface AgentConfigPlanOptions {
  includeTextDiff?: boolean;
}

export interface AgentConfigApplyOptions extends AgentConfigPlanOptions {
  expectedConfigChecksum?: string | null;
}

export type AgentConfigSemanticChange =
  | {
      op: "add_agent";
      agentId: string;
      before: null;
      after: AgentProfile;
    }
  | {
      op: "replace_agent";
      agentId: string;
      before: AgentProfile;
      after: AgentProfile;
    }
  | {
      op: "update_agent_atom_contexts";
      agentId: string;
      before: AgentAtomContext[];
      after: AgentAtomContext[];
    }
  | {
      op: "update_agent_mcp_profile";
      agentId: string;
      before: string | null;
      after: string | null;
    }
  | {
      op: "no_change";
      agentId: string;
      before: AgentProfile | AgentAtomContext[] | string | null;
      after: AgentProfile | AgentAtomContext[] | string | null;
    };

export interface AgentConfigPlan extends ConfigChangePlan<AgentsConfig> {
  semanticChanges: AgentConfigSemanticChange[];
  textDiffIncluded: boolean;
}

export type AgentConfigSemanticChangeWire = Omit<
  AgentConfigSemanticChange,
  "agentId"
> & {
  agent_id: string;
};

export interface AgentConfigApplyResult extends ConfigApplyResult<AgentsConfig> {
  semanticChanges?: AgentConfigSemanticChange[];
  textDiffIncluded?: boolean;
  reloadOk?: boolean;
}

export type AgentConfigSnapshotInfo = ConfigSnapshotInfo;

export function toAgentConfigSemanticChangeWire(
  changes: AgentConfigSemanticChange[],
): AgentConfigSemanticChangeWire[] {
  return changes.map(({ agentId, ...change }) => ({
    ...change,
    agent_id: agentId,
  } as AgentConfigSemanticChangeWire));
}

export class AgentConfigService {
  private readonly store: ConfigStore<AgentsConfig>;
  private readonly profileResolver?: (profiles: AgentProfile[]) => AgentProfile[];

  constructor(options: AgentConfigServiceOptions) {
    this.profileResolver = options.profileResolver;
    const rebuildProfileRegistry = options.profileSource?.rebuild
      ? options.profileSource.rebuild.bind(options.profileSource)
      : () => options.agentRegistry.replace(
          this.resolveProfiles(readAgentsConfig(options.configPath).agents),
        );
    this.store = new ConfigStore({
      configPath: options.configPath,
      snapshotRoot: options.snapshotRoot,
      parse: parseAgentsConfigRaw,
      stringify: stringifyAgentsConfig,
      assertChange: (current, next) => {
        assertAtomPolicyLinksUnchanged(current, next);
        this.assertDbIdentityFieldsUnchanged(current, next, options.isDbIdentityOwnedProfile);
      },
      onAfterApply: async () => {
        await rebuildProfileRegistry();
        await options.onAfterRegistryReplace?.();
      },
    });
  }

  readRaw(): { raw: string; parsed: AgentsConfig } {
    const { raw, config } = this.store.read();
    return { raw, parsed: config };
  }

  listSnapshots(): AgentConfigSnapshotInfo[] {
    return this.store.listSnapshots();
  }

  planProfileUpdate(
    profile: AgentProfilePatch,
    createIfMissing = false,
    options: AgentConfigPlanOptions = {},
  ): Promise<AgentConfigPlan> {
    return this.planWithSemanticChanges(
      (current) => profileUpdateSemanticChanges(current, profile, createIfMissing),
      (current) => replaceAgentProfile(current, profile, createIfMissing),
      options,
    );
  }

  replaceProfile(
    profile: AgentProfilePatch,
    createIfMissing = false,
    options: AgentConfigApplyOptions = {},
  ): Promise<AgentConfigApplyResult> {
    const includeTextDiff = options.includeTextDiff ?? true;
    let semanticChanges: AgentConfigSemanticChange[] = [];
    return this.store.apply((current) => {
      semanticChanges = profileUpdateSemanticChanges(current, profile, createIfMissing);
      if (isNoChangeOnly(semanticChanges)) return current;
      return this.prepareConfig(replaceAgentProfile(current, profile, createIfMissing));
    }, {
      includeTextDiff,
      expectedConfigChecksum: options.expectedConfigChecksum,
    }).then((result) => ({
      ...result,
      changed: !isNoChangeOnly(semanticChanges),
      semanticChanges,
      textDiffIncluded: includeTextDiff,
      reloadOk: true,
    }));
  }

  planSetAgentAtomContexts(
    agentId: string,
    atomContexts: AgentAtomContext[],
    options: AgentConfigPlanOptions = {},
  ): Promise<AgentConfigPlan> {
    return this.planWithSemanticChanges(
      (current) => atomContextsSemanticChanges(current, agentId, atomContexts),
      (current) => setAgentAtomContexts(current, agentId, atomContexts),
      options,
    );
  }

  setAgentAtomContexts(
    agentId: string,
    atomContexts: AgentAtomContext[],
  ): Promise<AgentConfigApplyResult> {
    let semanticChanges: AgentConfigSemanticChange[] = [];
    return this.store.apply((current) => {
      semanticChanges = atomContextsSemanticChanges(current, agentId, atomContexts);
      if (isNoChangeOnly(semanticChanges)) return current;
      return this.prepareConfig(setAgentAtomContexts(current, agentId, atomContexts));
    }).then((result) => ({
      ...result,
      changed: !isNoChangeOnly(semanticChanges),
      semanticChanges,
      textDiffIncluded: true,
      reloadOk: true,
    }));
  }

  planSetAgentMcpProfile(
    agentId: string,
    mcpProfile: string | null | undefined,
    options: AgentConfigPlanOptions = {},
  ): Promise<AgentConfigPlan> {
    return this.planWithSemanticChanges(
      (current) => mcpProfileSemanticChanges(current, agentId, mcpProfile),
      (current) => setAgentMcpProfile(current, agentId, mcpProfile),
      options,
    );
  }

  setAgentMcpProfile(
    agentId: string,
    mcpProfile: string | null | undefined,
    options: AgentConfigApplyOptions = {},
  ): Promise<AgentConfigApplyResult> {
    const includeTextDiff = options.includeTextDiff ?? true;
    let semanticChanges: AgentConfigSemanticChange[] = [];
    return this.store.apply((current) => {
      semanticChanges = mcpProfileSemanticChanges(current, agentId, mcpProfile);
      if (isNoChangeOnly(semanticChanges)) return current;
      return this.prepareConfig(setAgentMcpProfile(current, agentId, mcpProfile));
    }, {
      includeTextDiff,
      expectedConfigChecksum: options.expectedConfigChecksum,
    }).then((result) => ({
      ...result,
      changed: !isNoChangeOnly(semanticChanges),
      semanticChanges,
      textDiffIncluded: includeTextDiff,
      reloadOk: true,
    }));
  }

  rollback(
    snapshotPathOrId: string,
    options: AgentConfigPlanOptions = {},
  ): Promise<AgentConfigApplyResult> {
    const includeTextDiff = options.includeTextDiff ?? true;
    return this.store.rollback(snapshotPathOrId, { includeTextDiff }).then((result) => ({
      ...result,
      textDiffIncluded: includeTextDiff,
      reloadOk: true,
    }));
  }

  private async planWithSemanticChanges(
    computeSemanticChanges: (current: AgentsConfig) => AgentConfigSemanticChange[],
    mutate: (current: AgentsConfig) => AgentsConfig,
    options: AgentConfigPlanOptions,
  ): Promise<AgentConfigPlan> {
    const includeTextDiff = options.includeTextDiff ?? false;
    let semanticChanges: AgentConfigSemanticChange[] = [];
    const plan = await this.store.plan((current) => {
      semanticChanges = computeSemanticChanges(current);
      if (isNoChangeOnly(semanticChanges)) return this.prepareConfig(current);
      return this.prepareConfig(mutate(current));
    }, { includeTextDiff });
    return {
      ...plan,
      changed: !isNoChangeOnly(semanticChanges),
      semanticChanges,
      textDiffIncluded: includeTextDiff,
    };
  }

  private prepareConfig(config: AgentsConfig): AgentsConfig {
    this.resolveProfiles(config.agents);
    return config;
  }

  private resolveProfiles(profiles: AgentProfile[]): AgentProfile[] {
    return this.profileResolver ? this.profileResolver(profiles) : profiles;
  }

  private assertDbIdentityFieldsUnchanged(
    current: AgentsConfig,
    next: AgentsConfig,
    isDbIdentityOwnedProfile: AgentConfigServiceOptions["isDbIdentityOwnedProfile"],
  ): void {
    if (!isDbIdentityOwnedProfile) return;
    const nextById = new Map(next.agents.map((profile) => [profile.id, profile]));
    for (const before of current.agents) {
      if (!isDbIdentityOwnedProfile(before.id)) continue;
      const after = nextById.get(before.id);
      if (!after) continue;
      const changed = ([
        "name",
        "atom_contexts",
        "aliases",
        "default_preset",
      ] as const).filter((key) => {
        // 중앙 프로필이 소유한 칸을 YAML에서 지우는 것은 허용한다(행이 정본이라는 뜻).
        // name은 스키마 필수라 지워질 수 없으므로 값 비교로 간다.
        if (after[key] === undefined) return false;
        return JSON.stringify(before[key]) !== JSON.stringify(after[key]);
      });
      if (changed.length > 0) {
        throw new Error(
          `Agent profile "${before.id}" identity fields are owned by the central profile: ${changed.join(", ")}. Use update_central_agent_profile to change them.`,
        );
      }
    }
  }
}

function assertAtomPolicyLinksUnchanged(current: AgentsConfig, next: AgentsConfig): void {
  const links = (config: AgentsConfig) => new Map(
    config.agents
      .filter(profile => profile.tool_policy_atom_node_id !== undefined)
      .map(profile => [profile.id, profile.tool_policy_atom_node_id]),
  );
  const before = links(current);
  const after = links(next);
  if (before.size !== after.size || [...before].some(([id, nodeId]) => after.get(id) !== nodeId)) {
    throw new Error("Atom tool policy links can only be changed by editing agents.yaml on the node");
  }
}

function parseAgentsConfigRaw(raw: string): AgentsConfig {
  const parsed: unknown = parseYaml(raw) ?? {};
  return AgentsConfigSchema.parse(parsed);
}

function stringifyAgentsConfig(config: AgentsConfig): string {
  return stringifyYaml(AgentsConfigSchema.parse(config));
}

function replaceAgentProfile(
  current: AgentsConfig,
  profile: AgentProfilePatch,
  createIfMissing: boolean,
): AgentsConfig {
  const nextAgents = [...current.agents];
  const idx = nextAgents.findIndex((p) => p.id === profile.id);
  if (idx === -1 && !createIfMissing) {
    throw new Error(`agent not found: ${profile.id}`);
  }
  const merged: Record<string, unknown> = { ...(idx === -1 ? {} : nextAgents[idx]) };
  for (const [key, value] of Object.entries(profile)) {
    if (value === null) delete merged[key];
    else if (value !== undefined) merged[key] = value;
  }
  const nextProfile = AgentProfileSchema.parse(merged);
  if (idx === -1) {
    nextAgents.push(nextProfile);
  } else if (semanticEqual(nextAgents[idx], nextProfile)) {
    return current;
  } else {
    nextAgents[idx] = nextProfile;
  }
  return { ...current, agents: nextAgents };
}

function setAgentAtomContexts(
  current: AgentsConfig,
  agentId: string,
  atomContexts: AgentAtomContext[],
): AgentsConfig {
  let found = false;
  const nextAgents = current.agents.map((profile) => {
    if (profile.id !== agentId) return profile;
    found = true;
    if (semanticEqual(profile.atom_contexts ?? [], atomContexts)) return profile;
    return { ...profile, atom_contexts: atomContexts };
  });
  if (!found) {
    throw new Error(`agent not found: ${agentId}`);
  }
  return { ...current, agents: nextAgents };
}

function setAgentMcpProfile(
  current: AgentsConfig,
  agentId: string,
  mcpProfile: string | null | undefined,
): AgentsConfig {
  let found = false;
  const nextValue = normalizeOptionalString(mcpProfile);
  const nextAgents = current.agents.map((profile) => {
    if (profile.id !== agentId) return profile;
    found = true;
    if ((profile.mcp_profile ?? undefined) === nextValue) return profile;
    if (nextValue === undefined) {
      const { mcp_profile: _removed, ...rest } = profile;
      void _removed;
      return rest;
    }
    return { ...profile, mcp_profile: nextValue };
  });
  if (!found) {
    throw new Error(`agent not found: ${agentId}`);
  }
  return { ...current, agents: nextAgents };
}

function profileUpdateSemanticChanges(
  current: AgentsConfig,
  profile: AgentProfilePatch,
  createIfMissing: boolean,
): AgentConfigSemanticChange[] {
  const existing = current.agents.find((p) => p.id === profile.id);
  const next = replaceAgentProfile(current, profile, createIfMissing).agents.find((p) => p.id === profile.id)!;
  if (!existing) {
    return [{
      op: "add_agent",
      agentId: profile.id,
      before: null,
      after: next,
    }];
  }
  if (semanticEqual(existing, next)) {
    return [{
      op: "no_change",
      agentId: profile.id,
      before: existing,
      after: existing,
    }];
  }
  return [{
    op: "replace_agent",
    agentId: profile.id,
    before: existing,
    after: next,
  }];
}

function atomContextsSemanticChanges(
  current: AgentsConfig,
  agentId: string,
  atomContexts: AgentAtomContext[],
): AgentConfigSemanticChange[] {
  const existing = current.agents.find((p) => p.id === agentId);
  if (!existing) {
    throw new Error(`agent not found: ${agentId}`);
  }
  const currentContexts = existing.atom_contexts ?? [];
  if (semanticEqual(currentContexts, atomContexts)) {
    return [{
      op: "no_change",
      agentId,
      before: currentContexts,
      after: currentContexts,
    }];
  }
  return [{
    op: "update_agent_atom_contexts",
    agentId,
    before: currentContexts,
    after: atomContexts,
  }];
}

function mcpProfileSemanticChanges(
  current: AgentsConfig,
  agentId: string,
  mcpProfile: string | null | undefined,
): AgentConfigSemanticChange[] {
  const existing = current.agents.find((p) => p.id === agentId);
  if (!existing) {
    throw new Error(`agent not found: ${agentId}`);
  }
  const before = existing.mcp_profile ?? null;
  const after = normalizeOptionalString(mcpProfile) ?? null;
  if (before === after) {
    return [{
      op: "no_change",
      agentId,
      before,
      after,
    }];
  }
  return [{
    op: "update_agent_mcp_profile",
    agentId,
    before,
    after,
  }];
}

export function normalizeOptionalString(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isNoChangeOnly(changes: AgentConfigSemanticChange[]): boolean {
  return changes.length === 0 || changes.every((change) => change.op === "no_change");
}

function semanticEqual(left: unknown, right: unknown): boolean {
  return stableStringify(left) === stableStringify(right);
}

function stableStringify(value: unknown): string {
  return JSON.stringify(sortJson(value));
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => sortJson(entry));
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, sortJson(record[key])]),
    );
  }
  return value;
}
