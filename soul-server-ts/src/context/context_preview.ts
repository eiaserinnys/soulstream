import { type as getOsType } from "node:os";

import type { Logger } from "pino";

import type { AgentRegistry } from "../agent_registry.js";
import { AgentAtomContextSchema, type AgentProfile } from "@soulstream/agent-profile-contract";
import { isRecord } from "@soulstream/wire-schema/json-record";
import type { NewSessionAgentProfileSource } from "../agent_profile_source.js";
import { formatAtomMarkdown, type AtomFetchConfig, type AtomContextSpec } from "./atom_context.js";
import { extractAgentAtomContextSpecs, prioritizeAtomContextSpecs } from "./context_builder_helpers.js";
import { fetchAtomNodeTitle } from "./compiler/render_modes.js";
import { fetchAtomParentTitle } from "./compiler/parent_title.js";
import { hostOsConditionValue } from "./host_os.js";
import {
  compileContexts,
  type ContextFilterParameters,
} from "./compiler/index.js";

export interface ContextPreviewConfig {
  nodeId: string;
  atom: AtomFetchConfig;
  logger: Pick<Logger, "warn">;
  agentRegistry?: Pick<AgentRegistry, "get">;
  agentProfileSource?: Pick<NewSessionAgentProfileSource, "resolve">;
}

interface PreviewBody {
  atom_contexts?: unknown;
  agent_id?: unknown;
  session?: unknown;
  ignore_conditions?: unknown;
  summary_only?: unknown;
}

export type ContextPreviewErrorCode =
  | "CONTEXT_PREVIEW_INVALID_INPUT"
  | "CONTEXT_PREVIEW_AGENT_NOT_FOUND";

export class ContextPreviewError extends Error {
  constructor(readonly code: ContextPreviewErrorCode, message: string) {
    super(message);
    this.name = "ContextPreviewError";
  }
}

export interface ContextPreviewResult {
  manifest: unknown;
  assembled: string | null;
  sections: unknown[];
  atom_base_url: string | null;
}

export async function buildContextPreview(
  config: ContextPreviewConfig,
  body: unknown,
): Promise<ContextPreviewResult> {
  const parsed = await parsePreviewBody(body as PreviewBody, config);
  if (!parsed.ok) throw new ContextPreviewError(parsed.code, parsed.error);

  const specs = parsed.value.specs;
  const selected = prioritizeAtomContextSpecs({ session: [], pageNodeIds: [], folder: [], agent: specs }).agent;
  const nodeIds = [...new Set(selected.map((spec) => spec.nodeId))];
  const titles = new Map(await Promise.all(nodeIds.map(async (nodeId) => [
    nodeId, await fetchAtomNodeTitle(config.atom, nodeId, config.logger),
  ] as const)));
  const parentTitles = new Map(await Promise.all(nodeIds.map(async (nodeId) => [
    nodeId, await fetchAtomParentTitle(config.atom, nodeId, config.logger),
  ] as const)));
  const compilation = await compileContexts(
    config.atom,
    selected,
    config.logger,
    parsed.value.parameters,
    { ignoreConditions: parsed.value.ignoreConditions },
  );
  const summaryOnly = parsed.value.summaryOnly;
  return {
    manifest: {
      ...compilation.manifest,
      sources: compilation.manifest.sources.map((source, index) => ({
        ...source,
        title: titles.get(source.node_id) ?? null,
        parent_title: parentTitles.get(source.node_id) ?? null,
        documents: compilation.sections[index]?.documents ?? [],
      })),
    },
    assembled: summaryOnly ? "" : compilation.assembled,
    sections: compilation.sections.map((section, index) => ({
      spec_index: specs.indexOf(selected[index]!),
      title: titles.get(section.source.nodeId) ?? null,
      markdown: summaryOnly
        ? ""
        : section.markdown === null ? null : formatAtomMarkdown(section.markdown),
    })),
    atom_base_url: config.atom.enabled && config.atom.serverUrl
      ? config.atom.serverUrl.replace(/\/+$/, "") : null,
  };
}

type PreviewParseResult =
  | {
    ok: true;
    value: {
      specs: AtomContextSpec[];
      parameters: ContextFilterParameters;
      ignoreConditions: boolean;
      summaryOnly: boolean;
    };
  }
  | { ok: false; code: ContextPreviewErrorCode; error: string };

async function parsePreviewBody(body: PreviewBody | undefined, config: ContextPreviewConfig): Promise<PreviewParseResult> {
  if (!body || (body.atom_contexts !== undefined) === (body.agent_id !== undefined)) {
    return { ok: false, code: "CONTEXT_PREVIEW_INVALID_INPUT", error: "provide exactly one of atom_contexts or agent_id" };
  }
  for (const flag of ["ignore_conditions", "summary_only"] as const) {
    if (body[flag] !== undefined && typeof body[flag] !== "boolean") {
      return { ok: false, code: "CONTEXT_PREVIEW_INVALID_INPUT", error: `${flag} must be a boolean` };
    }
  }
  const specs: AtomContextSpec[] = [];
  let profile: AgentProfile | undefined;
  if (body.agent_id !== undefined) {
    if (!nonEmptyString(body.agent_id)) return { ok: false, code: "CONTEXT_PREVIEW_INVALID_INPUT", error: "agent_id must be a non-empty string" };
    profile = config.agentProfileSource
      ? (await config.agentProfileSource.resolve(body.agent_id))?.profile
      : config.agentRegistry?.get(body.agent_id);
    if (!profile) return { ok: false, code: "CONTEXT_PREVIEW_AGENT_NOT_FOUND", error: `Unknown agent profile: ${body.agent_id}` };
    specs.push(...extractAgentAtomContextSpecs(profile));
  } else {
    if (!Array.isArray(body.atom_contexts)) return { ok: false, code: "CONTEXT_PREVIEW_INVALID_INPUT", error: "atom_contexts must be an array" };
    for (const raw of body.atom_contexts) {
      const parsed = AgentAtomContextSchema.safeParse(raw);
      if (!parsed.success) {
        return { ok: false, code: "CONTEXT_PREVIEW_INVALID_INPUT", error: parsed.error.issues[0]?.message ?? "atom_contexts is invalid" };
      }
      specs.push({
        nodeId: parsed.data.node_id,
        depth: parsed.data.depth,
        titlesOnly: parsed.data.titles_only,
        ...(parsed.data.include_ids !== undefined ? { includeIds: parsed.data.include_ids } : {}),
        ...(parsed.data.mode !== undefined ? { mode: parsed.data.mode } : {}),
        ...(parsed.data.applies_when !== undefined ? { appliesWhen: parsed.data.applies_when } : {}),
      });
    }
  }
  const session = isRecord(body.session) ? body.session : {};
  const parameters: ContextFilterParameters = {
    node_id: config.nodeId,
    ...(nonEmptyString(session.source) ? { source: session.source as string } : {}),
    ...(nonEmptyString(session.folder_id)
      ? { folder_id: session.folder_id as string }
      : {}),
    ...(profile ? { agent: profile.id } : nonEmptyString(session.agent) ? { agent: session.agent } : {}),
    ...(nonEmptyString(session.backend) ? { backend: session.backend as string } : {}),
    ...(nonEmptyString(session.card_role) ? { card_role: session.card_role as string } : {}),
    os: hostOsConditionValue(getOsType()),
  };
  return {
    ok: true,
    value: {
      specs,
      parameters,
      ignoreConditions: body.ignore_conditions === true,
      summaryOnly: body.summary_only === true,
    },
  };
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
