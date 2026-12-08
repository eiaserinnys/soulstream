import type { AgentAtomContext } from "../AgentAtomContextFields";
import type { AgentProfileAlias } from "../AgentProfileAliasFields";
import { executionFrom, type AgentProfileExecution } from "../AgentProfileExecutionFields";
import type { AgentProfileNodeBinding } from "../AgentProfileNodeBindingsFields";
import { toolLimitsBody, toolLimitsFrom, type AgentProfileToolLimits } from "../AgentProfileToolLimitFields";
import { EXECUTION_OVERRIDE_FIELDS, TOOL_OVERRIDE_FIELDS, isOverrideField, overridesBody } from "./node-overrides";

export type AgentAlias = string | { id: string; default_preset?: string };

export interface AgentProfile extends AgentProfileToolLimits, AgentProfileExecution {
  node_bindings: AgentProfileNodeBinding[];
  agent_id: string;
  name: string;
  context_bundles: string[];
  atom_contexts: AgentAtomContext[];
  effective_atom_contexts: AgentAtomContext[];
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

export interface NodeAgent {
  id: string;
  name: string;
  backend?: string;
  portraitUrl?: string;
  source?: "db" | "yaml";
}

export const AGENT_TABS = ["overview", "execution", "instructions", "tools", "mcp", "nodes"] as const;
export type AgentTab = (typeof AGENT_TABS)[number];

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

const TAB_FIELDS: Record<Exclude<AgentTab, "mcp">, BodyKey[]> = {
  overview: ["name", "aliases"],
  execution: [...EXECUTION_OVERRIDE_FIELDS],
  instructions: ["context_bundles", "atom_contexts"],
  tools: [...TOOL_OVERRIDE_FIELDS],
  nodes: ["node_bindings"],
};

export type TabChanges = Partial<Record<AgentTab, number>>;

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
