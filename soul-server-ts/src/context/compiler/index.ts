/**
 * Context compiler pipeline.
 *
 * The caller resolves profile/session/folder sources into AtomContextSpec. Explicit Phase B modes
 * render and annotate here, while mode-less legacy specs retain their Phase A bytes. Phase C
 * evaluates applies_when here; the remaining budget pass-through stays behind the same consumer API.
 */
import type { Logger } from "pino";
import { createHash } from "node:crypto";

import { AgentBackendSchema } from "@soulstream/model-catalog";
import { CALLER_INFO_SOURCES } from "@soulstream/wire-schema";
import { isRecord } from "@soulstream/wire-schema/json-record";
import {
  fetchAtomMarkdownResult,
  formatAtomMarkdown,
  type AtomContextSpec,
  type AtomFetchConfig,
  type AtomFetchStatus,
} from "../atom_context.js";
import {
  isContextRenderMode,
  renderExplicitAtomSource,
  type ContextRenderMode,
} from "./render_modes.js";
import { assembleContextSectionsWithMaterial } from "../input_material_parts.js";
import { extractContextDocuments, type ContextDocument } from "./context_documents.js";

type ContextCompilerLogger = Pick<Logger, "warn">;

export type ContextFilterField =
  | "source"
  | "node_id"
  | "folder_id"
  | "agent"
  | "backend"
  | "os"
  | "card_role";

export type ContextFilterParameters = Partial<Record<ContextFilterField, string>>;

export type ContextSourceStatus = AtomFetchStatus | "filtered";

export interface ContextSource extends AtomContextSpec {
  id: string;
  label: string;
  instance?: string;
  priority: number;
  neverTruncate: boolean;
}

export interface CompiledContextSection {
  source: ContextSource;
  markdown: string | null;
  status: ContextSourceStatus;
  truncated: boolean;
  anchorCount: number;
  /** 이 소스로 실린 문서. 가져오지 않은 소스는 빈 목록이다. */
  documents?: ContextDocument[];
}

export const CONTEXT_COMPILER_VERSION = "phase-d.v1";

export interface ContextManifestUsage {
  limit: number;
  used: number;
  omitted: number;
}

export interface PageContextTruncation {
  categories: {
    guidance: ContextManifestUsage;
    atom_ref: ContextManifestUsage;
    session_defaults: ContextManifestUsage;
  };
  total: ContextManifestUsage;
}

export interface ContextManifestSource {
  id: string;
  label: string;
  instance: string;
  node_id: string;
  mode: ContextRenderMode;
  depth: number;
  titles_only: boolean;
  include_ids: boolean;
  limit?: number;
  priority: number;
  never_truncate: boolean;
  applies_when?: Record<string, unknown>;
  chars: number;
  token_estimate: number | null;
  status: ContextSourceStatus;
  truncated: boolean;
  anchor_count: number;
}

export interface ContextManifest {
  compiler_version: typeof CONTEXT_COMPILER_VERSION;
  spec_hash: string;
  source_count: number;
  total_chars: number;
  total_token_estimate: number | null;
  sources: ContextManifestSource[];
  page_context?: { truncation: PageContextTruncation };
}

export interface ContextCompilationResult {
  sections: CompiledContextSection[];
  assembled: string | null;
  manifest: ContextManifest;
  materialParts?: import("@soulstream/wire-schema").InputMaterialPartV1[];
}

export function createContextSource(
  spec: AtomContextSpec,
  overrides: Partial<Pick<
    ContextSource,
    "id" | "label" | "instance" | "priority" | "neverTruncate"
  >> = {},
): ContextSource {
  return {
    ...spec,
    id: overrides.id ?? spec.nodeId,
    label: overrides.label ?? `atom node: ${spec.nodeId}`,
    ...(overrides.instance ?? spec.instance ? { instance: overrides.instance ?? spec.instance } : {}),
    priority: overrides.priority ?? 0,
    neverTruncate: overrides.neverTruncate ?? false,
  };
}

function resolveContextSources(specs: readonly AtomContextSpec[]): ContextSource[] {
  return specs.map((spec) => createContextSource(spec));
}

const CONTEXT_FILTER_FIELDS = new Set<ContextFilterField>([
  "source",
  "node_id",
  "folder_id",
  "agent",
  "backend",
  "os",
  "card_role",
]);

const KNOWN_CALLER_SOURCES = new Set<string>(CALLER_INFO_SOURCES);

const KNOWN_OS_VALUES = new Set(["windows", "linux", "darwin"]);
const KNOWN_CARD_ROLES = new Set(["assignee", "member"]);
const IDENTIFIER_VALUE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

export interface ContextCompileOptions {
  /** true면 applies_when을 따지지 않고 모든 소스를 읽는다. 매니페스트의 applies_when은 그대로다. */
  ignoreConditions?: boolean;
}

interface FilteredContextSources {
  included: ContextSource[];
  filtered: Set<ContextSource>;
}

function filterContextSources(
  specs: readonly ContextSource[],
  parameters: ContextFilterParameters,
  logger: ContextCompilerLogger,
  options: ContextCompileOptions,
): FilteredContextSources {
  const included: ContextSource[] = [];
  const filtered = new Set<ContextSource>();
  for (const source of specs) {
    if (options.ignoreConditions || sourceMatches(source, parameters, logger)) included.push(source);
    else filtered.add(source);
  }
  return { included, filtered };
}

function sourceMatches(
  source: ContextSource,
  parameters: ContextFilterParameters,
  logger: ContextCompilerLogger,
): boolean {
  const conditions = source.appliesWhen;
  if (conditions === undefined) return true;
  for (const [rawField, rawValues] of Object.entries(conditions)) {
    if (!CONTEXT_FILTER_FIELDS.has(rawField as ContextFilterField)) {
      logger.warn(
        { field: rawField, nodeId: source.nodeId },
        "[context compiler] unknown applies_when field — ignoring condition",
      );
      continue;
    }
    const field = rawField as ContextFilterField;
    const values = recognizedConditionValues(field, rawValues, source, logger);
    if (values === undefined) continue;
    const actual = parameters[field];
    if (actual === undefined || !values.includes(actual)) {
      return false;
    }
  }
  return true;
}

function recognizedConditionValues(
  field: ContextFilterField,
  rawValues: unknown,
  source: ContextSource,
  logger: ContextCompilerLogger,
): string[] | undefined {
  if (!Array.isArray(rawValues)) {
    warnUnknownConditionValue(field, rawValues, source, logger);
    return undefined;
  }
  if (rawValues.length === 0) return [];
  const values: string[] = [];
  let hasUnknownValue = false;
  for (const value of rawValues) {
    if (!isKnownConditionValue(field, value)) {
      warnUnknownConditionValue(field, value, source, logger);
      hasUnknownValue = true;
      continue;
    }
    values.push(value);
  }
  return hasUnknownValue || values.length === 0 ? undefined : values;
}

function isKnownConditionValue(field: ContextFilterField, value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  if (field === "source") return KNOWN_CALLER_SOURCES.has(value);
  if (field === "backend") return AgentBackendSchema.safeParse(value).success;
  if (field === "os") return KNOWN_OS_VALUES.has(value);
  if (field === "card_role") return KNOWN_CARD_ROLES.has(value);
  return IDENTIFIER_VALUE.test(value);
}

function warnUnknownConditionValue(
  field: ContextFilterField,
  value: unknown,
  source: ContextSource,
  logger: ContextCompilerLogger,
): void {
  logger.warn(
    { field, value, nodeId: source.nodeId },
    "[context compiler] unknown applies_when value — ignoring condition",
  );
}

async function renderContextSources(
  config: AtomFetchConfig,
  sources: readonly ContextSource[],
  logger: ContextCompilerLogger,
): Promise<CompiledContextSection[]> {
  return await Promise.all(
    sources.map((source) => renderContextSource(config, source, logger)),
  );
}

async function renderContextSource(
  config: AtomFetchConfig,
  source: ContextSource,
  logger: ContextCompilerLogger,
): Promise<CompiledContextSection> {
  const requestedMode = source.mode;
  if (requestedMode !== undefined && !isContextRenderMode(requestedMode)) {
    logger.warn(
      { mode: requestedMode, nodeId: source.nodeId },
      "[context compiler] unknown atom render mode — using legacy rendering",
    );
  }
  if (isContextRenderMode(requestedMode)) {
    const rendered = await renderExplicitAtomSource(
      config,
      source,
      requestedMode,
      logger,
    );
    return {
      source,
      markdown: rendered.markdown,
      status: rendered.status,
      truncated: rendered.truncated,
      anchorCount: rendered.anchorCount,
      documents: rendered.documents,
    };
  }
  const result = await fetchAtomMarkdownResult(config, source, logger);
  return {
    source,
    markdown: result.markdown,
    status: result.status,
    truncated: false,
    anchorCount: 0,
    documents: extractContextDocuments(result.markdown),
  };
}

/** Phase B renderers annotate their own cut surfaces before this shared hook. */
function annotateContextSections(
  sections: readonly CompiledContextSection[],
): CompiledContextSection[] {
  return [...sections];
}

function desiredSpec(source: ContextSource | ContextManifestSource): Record<string, unknown> {
  if ("nodeId" in source) {
    return {
      id: source.id,
      label: source.label,
      instance: source.instance,
      node_id: source.nodeId,
      mode: effectiveMode(source),
      depth: source.depth,
      titles_only: source.titlesOnly,
      include_ids: source.includeIds ?? true,
      ...(source.limit !== undefined ? { limit: source.limit } : {}),
      priority: source.priority,
      never_truncate: source.neverTruncate,
      ...(source.appliesWhen !== undefined ? { applies_when: source.appliesWhen } : {}),
    };
  }
  return {
    id: source.id,
    label: source.label,
    instance: source.instance,
    node_id: source.node_id,
    mode: source.mode,
    depth: source.depth,
    titles_only: source.titles_only,
    include_ids: source.include_ids,
    ...(source.limit !== undefined ? { limit: source.limit } : {}),
    priority: source.priority,
    never_truncate: source.never_truncate,
    ...(source.applies_when !== undefined ? { applies_when: source.applies_when } : {}),
  };
}

function hashDesiredSpec(sources: readonly (ContextSource | ContextManifestSource)[]): string {
  return createHash("sha256")
    .update(JSON.stringify(sources.map(desiredSpec)))
    .digest("hex");
}

function buildContextManifest(
  sections: readonly CompiledContextSection[],
  assembled: string | null,
): ContextManifest {
  const sources = sections.map(({
    source,
    markdown,
    status,
    truncated,
    anchorCount,
  }): ContextManifestSource => {
    const chars = markdown === null ? 0 : formatAtomMarkdown(markdown).length;
    return {
      ...desiredSpec(source),
      chars,
      token_estimate: null,
      status,
      truncated,
      anchor_count: anchorCount,
    } as ContextManifestSource;
  });
  const totalChars = assembled?.length ?? 0;
  return {
    compiler_version: CONTEXT_COMPILER_VERSION,
    spec_hash: hashDesiredSpec(sections.map(({ source }) => source)),
    source_count: sources.length,
    total_chars: totalChars,
    total_token_estimate: null,
    sources,
  };
}

export function contextManifestFromSources(
  sources: readonly ContextManifestSource[],
): ContextManifest {
  const copied = sources.map((source) => ({ ...source }));
  const totalChars = copied.reduce((sum, source) => sum + source.chars, 0);
  return {
    compiler_version: CONTEXT_COMPILER_VERSION,
    spec_hash: hashDesiredSpec(copied),
    source_count: copied.length,
    total_chars: totalChars,
    total_token_estimate: null,
    sources: copied,
  };
}

function effectiveMode(spec: AtomContextSpec): ContextRenderMode {
  return isContextRenderMode(spec.mode)
    ? spec.mode
    : spec.titlesOnly ? "titles" : "full";
}

export function mergeContextManifests(
  manifests: readonly ContextManifest[],
  pageTruncation?: PageContextTruncation,
): ContextManifest {
  const sources = manifests.flatMap((manifest) => manifest.sources);
  const totalChars = manifests.reduce((sum, manifest) => sum + manifest.total_chars, 0);
  return {
    compiler_version: CONTEXT_COMPILER_VERSION,
    spec_hash: hashDesiredSpec(sources),
    source_count: sources.length,
    total_chars: totalChars,
    total_token_estimate: null,
    sources,
    ...(pageTruncation ? { page_context: { truncation: pageTruncation } } : {}),
  };
}

export function extractPageContextTruncation(
  pageContextItem: { key: string; content: unknown } | null,
): PageContextTruncation | undefined {
  if (!pageContextItem || pageContextItem.key !== "page_context") return undefined;
  const content = pageContextItem.content;
  if (!isRecord(content) || !isRecord(content.metadata)) return undefined;
  const truncation = content.metadata.truncation;
  if (!isRecord(truncation) || !isRecord(truncation.categories)) return undefined;
  const guidance = toManifestUsage(truncation.categories.guidance);
  const atomRef = toManifestUsage(truncation.categories.atom_ref);
  const sessionDefaults = toManifestUsage(truncation.categories.session_defaults);
  const total = toManifestUsage(truncation.total);
  if (!guidance || !atomRef || !sessionDefaults || !total) return undefined;
  return {
    categories: {
      guidance,
      atom_ref: atomRef,
      session_defaults: sessionDefaults,
    },
    total,
  };
}

function toManifestUsage(value: unknown): ContextManifestUsage | undefined {
  if (!isRecord(value)) return undefined;
  if (
    typeof value.limit !== "number" ||
    typeof value.used !== "number" ||
    typeof value.omitted !== "number"
  ) {
    return undefined;
  }
  return { limit: value.limit, used: value.used, omitted: value.omitted };
}

export async function compileContextSources(
  config: AtomFetchConfig,
  sources: readonly ContextSource[],
  logger: ContextCompilerLogger,
  parameters: ContextFilterParameters = {},
  options: ContextCompileOptions = {},
): Promise<ContextCompilationResult> {
  if (config.instances && !config.defaultId) sources = sources.filter(source => source.instance !== undefined);
  sources = sources.map(source => ({ ...source, ...(source.instance ?? config.defaultId ? { instance: source.instance ?? config.defaultId! } : {}) }));
  const decisions = filterContextSources(sources, parameters, logger, options);
  const rendered = await renderContextSources(config, decisions.included, logger);
  const renderedBySource = new Map(rendered.map((section) => [section.source, section]));
  const observed = sources.map((source): CompiledContextSection => (
    decisions.filtered.has(source)
      ? {
          source,
          markdown: null,
          status: "filtered",
          truncated: false,
          anchorCount: 0,
          documents: [],
        }
      : renderedBySource.get(source)!
  ));
  const annotated = annotateContextSections(observed);
  const assembly = assembleContextSectionsWithMaterial(annotated, config);
  const assembled = assembly.text || null;
  return {
    sections: annotated,
    assembled,
    manifest: buildContextManifest(annotated, assembled),
    materialParts: [...assembly.parts],
  };
}

export async function compileContexts(
  config: AtomFetchConfig,
  specs: readonly AtomContextSpec[],
  logger: ContextCompilerLogger,
  parameters: ContextFilterParameters = {},
  options: ContextCompileOptions = {},
): Promise<ContextCompilationResult> {
  return await compileContextSources(config, resolveContextSources(specs), logger, parameters, options);
}
