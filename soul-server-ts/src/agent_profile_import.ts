import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  AGENT_PROFILE_PORTRAIT_MAX_BYTES,
  AgentProfileExecutionFields,
  AgentProfileNodeBindingsSchema,
  type AgentProfile,
} from "@soulstream/agent-profile-contract";
import { pino } from "pino";
import { z } from "zod";

import { mergeProfiles } from "./agent_profile_merge.js";
import { RuntimeAgentProfileSchema, type RuntimeAgentProfile } from "./agent_profile_schema.js";
import { AgentsConfigSchema } from "./agent_registry.js";

const PROFILE_FIELDS = [
  "name", "atom_contexts", "default_preset", "aliases",
  ...Object.keys(AgentProfileExecutionFields),
  "allowed_tools", "disallowed_tools", "claude_permission_mode",
];

export const CentralProfileRowSchema = z.object({
  agent_id: z.string().min(1),
  version: z.number().int().positive(),
  default_preset: z.string().nullable(),
  node_bindings: AgentProfileNodeBindingsSchema,
  has_portrait: z.boolean(),
}).passthrough();
export type CentralProfileRow = z.infer<typeof CentralProfileRowSchema>;

export type CentralProfileState = {
  readonly overlays: readonly RuntimeAgentProfile[];
  readonly rows: ReadonlyMap<string, CentralProfileRow>;
  readonly portraitIds: ReadonlySet<string>;
};

export type ImportPortrait = {
  readonly mime: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  readonly size: number;
  readonly sha256: string;
  readonly dataBase64: string;
};

type NodeBinding = { readonly node_id: string; readonly workspace_dir: string };

export type ImportPlanEntry = {
  readonly agentId: string;
  readonly action: "create" | "update" | "unchanged";
  readonly expectedVersion: number | null;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly addedBinding: NodeBinding | null;
  readonly nodeBindings: readonly NodeBinding[];
  readonly portrait: ImportPortrait | null;
  readonly preserved: Readonly<Record<string, boolean>>;
  readonly mismatches: readonly { field: string; current: unknown; migrated: unknown }[];
};

export type AgentProfileImportPlan = {
  readonly schemaVersion: 1;
  readonly nodeId: string;
  readonly entries: readonly ImportPlanEntry[];
  readonly fingerprint: string;
};

export type ProfileResolver = (profiles: AgentProfile[]) => AgentProfile[];

export async function buildAgentProfileImportPlan(input: {
  readonly nodeId: string;
  readonly profiles: readonly AgentProfile[];
  readonly central: CentralProfileState;
  readonly resolveProfiles?: ProfileResolver;
}): Promise<AgentProfileImportPlan> {
  const { nodeId, central } = input;
  const resolveProfiles = input.resolveProfiles ?? ((profiles) => profiles);
  const profiles = [...input.profiles].sort((left, right) => left.id.localeCompare(right.id));
  const overlayById = new Map(central.overlays.map((overlay) => [overlay.agent_id, overlay]));
  const drafts = await Promise.all(profiles.map(async (profile) => {
    const row = central.rows.get(profile.id);
    const fields = fieldsToFill(profile, row);
    const bound = row?.node_bindings.find((binding) => binding.node_id === nodeId);
    const binding = bound ?? { node_id: nodeId, workspace_dir: profile.workspace_dir };
    const portrait = profile.portrait_path && !central.portraitIds.has(profile.id)
      ? await loadPortrait(profile.portrait_path)
      : null;
    const migrated = RuntimeAgentProfileSchema.parse({
      ...(overlayById.get(profile.id) ?? {
        agent_id: profile.id, has_portrait: false, version: 1, updated_at: "",
      }),
      ...fields,
      node_binding: { workspace_dir: binding.workspace_dir },
    });
    return {
      migrated,
      agentId: profile.id,
      action: !row ? "create" as const
        : Object.keys(fields).length > 0 || !bound || portrait ? "update" as const : "unchanged" as const,
      expectedVersion: row?.version ?? null,
      fields,
      addedBinding: bound ? null : binding,
      nodeBindings: bound ? row!.node_bindings : [...(row?.node_bindings ?? []), binding],
      portrait,
    };
  }));
  const current = effectiveProfiles(profiles, central.overlays, resolveProfiles);
  const after = effectiveProfiles([], drafts.map((draft) => draft.migrated), resolveProfiles);
  const entries = drafts.map(({ migrated: _migrated, ...draft }) => ({
    ...draft,
    ...compareEffective(current.get(draft.agentId), after.get(draft.agentId)),
  }));
  const fingerprint = sha256(stableJson({
    nodeId,
    entries: entries.map(({ portrait, preserved: _preserved, ...entry }) => ({
      ...entry,
      portrait: portrait?.sha256 ?? null,
      central: central.rows.get(entry.agentId) ?? null,
      overlay: overlayById.get(entry.agentId) ?? null,
      centralPortrait: central.portraitIds.has(entry.agentId),
    })),
  }));
  return { schemaVersion: 1, nodeId, entries, fingerprint };
}

export function projectAgentProfileImportDryRun(plan: AgentProfileImportPlan) {
  const count = (action: ImportPlanEntry["action"]) =>
    plan.entries.filter((entry) => entry.action === action).length;
  return {
    mode: "dry-run",
    node_id: plan.nodeId,
    fingerprint: plan.fingerprint,
    summary: {
      create: count("create"),
      update: count("update"),
      unchanged: count("unchanged"),
      mismatched: plan.entries.filter((entry) => entry.mismatches.length > 0).length,
    },
    profiles: plan.entries.map((entry) => ({
      agent_id: entry.agentId,
      action: entry.action,
      expected_version: entry.expectedVersion,
      fill: entry.fields,
      add_node_binding: entry.addedBinding,
      portrait: entry.portrait
        ? { action: "put", mime: entry.portrait.mime, size: entry.portrait.size, sha256: entry.portrait.sha256 }
        : { action: "unchanged" },
      preserved: entry.preserved,
      mismatches: entry.mismatches,
    })),
  };
}

export function assertAgentProfileImportApproval(
  plan: AgentProfileImportPlan,
  approvedFingerprint: string | undefined,
): void {
  if (approvedFingerprint !== plan.fingerprint) {
    throw new Error("approved fingerprint does not match the current dry-run plan");
  }
  const mismatched = plan.entries.flatMap((entry) =>
    entry.mismatches.map((mismatch) => `${entry.agentId}.${mismatch.field}`));
  if (mismatched.length > 0) {
    throw new Error(`migration would change effective profile fields: ${mismatched.join(", ")}`);
  }
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function fieldsToFill(profile: AgentProfile, row: CentralProfileRow | undefined): Record<string, unknown> {
  const configured = Object.fromEntries(PROFILE_FIELDS
    .map((field) => [field, profile[field as keyof AgentProfile]])
    .filter(([, value]) => value != null));
  if (!row) return { atom_contexts: [], default_preset: null, aliases: [], ...configured };
  return Object.fromEntries(Object.entries(configured)
    .filter(([field]) => field !== "default_preset" && row[field] == null));
}

function effectiveProfiles(
  yamlProfiles: readonly AgentProfile[],
  overlays: readonly RuntimeAgentProfile[],
  resolveProfiles: ProfileResolver,
): ReadonlyMap<string, AgentProfile> {
  const merged = mergeProfiles(yamlProfiles, overlays, pino({ level: "silent" }), new Map());
  const validated = AgentsConfigSchema.parse({ agents: resolveProfiles(merged.profiles) });
  return new Map(validated.agents.map((profile) => [profile.id, profile]));
}

function compareEffective(current: AgentProfile | undefined, migrated: AgentProfile | undefined) {
  const left = comparableFields(current);
  const right = comparableFields(migrated);
  const fields = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
  const preserved = Object.fromEntries(fields.map((field) => [field, isDeepStrictEqual(left[field], right[field])]));
  return {
    preserved,
    mismatches: fields.filter((field) => !preserved[field])
      .map((field) => ({ field, current: left[field] ?? null, migrated: right[field] ?? null })),
  };
}

function comparableFields(profile: AgentProfile | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(profile ?? {}).filter(([field, value]) =>
    field !== "id" && field !== "portrait_path" && value != null
    && !((field === "aliases" || field === "atom_contexts") && (value as unknown[]).length === 0)));
}

async function loadPortrait(path: string): Promise<ImportPortrait> {
  const body = await readFile(resolve(path));
  if (body.length > AGENT_PROFILE_PORTRAIT_MAX_BYTES) {
    throw new Error(`Portrait must not exceed 5MiB: ${path}`);
  }
  const mime = portraitMime(body);
  if (!mime) throw new Error(`Unsupported portrait bytes: ${path}`);
  return { mime, size: body.length, sha256: sha256(body), dataBase64: body.toString("base64") };
}

function portraitMime(body: Buffer): ImportPortrait["mime"] | null {
  if (body.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return "image/png";
  if (body.subarray(0, 2).equals(Buffer.from([0xff, 0xd8]))) return "image/jpeg";
  if (body.subarray(0, 4).toString() === "RIFF" && body.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (body.subarray(0, 4).toString() === "GIF8") return "image/gif";
  return null;
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
