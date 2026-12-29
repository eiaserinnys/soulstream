import { type as getOsType } from "node:os";

import { SYSTEM_PROMPT_DYNAMIC_BOUNDARY } from "@anthropic-ai/claude-agent-sdk";
import { asRecord } from "@soulstream/wire-schema/json-record";
import type { Logger } from "pino";
import {
  isSessionDataHostError,
  type SessionStartBundle,
} from "../control_plane/session_data_host_client.js";
import type { CallerInfo, Task } from "../task/task_models.js";
import { effectiveTaskBackend } from "../task/task_model_preset.js";
import type { AgentRegistry } from "../agent_registry.js";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { FolderRow, SessionDB } from "../db/session_db.js";
import type { SessionRow } from "../db/session_db_types.js";
import type { InputMaterialPartV1, ContextItem } from "@soulstream/wire-schema";

import {
  atomContextSpecKey,
  type AtomContextSpec,
  type AtomFetchConfig,
} from "./atom_context.js";
import { hostOsConditionValue } from "./host_os.js";
import {
  compileContexts,
  type ContextCompilationResult,
  type ContextFilterParameters,
} from "./compiler/index.js";
import type { PreparedContext } from "./context_builder.js";
import { formatContextItemsWithMaterial } from "./prompt_assembler.js";
import {
  createInputMaterialPart,
  inputMaterialPartsMatchText,
  joinInputMaterialSegments,
  type InputMaterialTextSegment,
} from "./input_material_parts.js";
import { resolvePrimarySessionFolderContext, type PrimarySessionFolderContext, type ResolvedSessionFolderRows, type RestrictedSessionFolderContext } from "./session_folder_context.js";

export interface FolderChainEntry {
  id: string;
  parentFolderId: string | null;
  projectPageId?: string | null;
  settings: Record<string, unknown>;
}

export interface PrioritizedAtomContextSpecs {
  session: AtomContextSpec[];
  folder: AtomContextSpec[];
  agent: AtomContextSpec[];
}

export interface ProfileRuntimeSettings {
  workingDir?: string;
  maxTurns?: number;
}

export function composeFirstTurnPrompt(ctx: PreparedContext): string {
  return composeFirstTurnPromptWithMaterial(ctx).prompt;
}

export function composeFirstTurnPromptWithMaterial(
  ctx: PreparedContext,
  assembledPromptParts?: readonly InputMaterialPartV1[],
): { prompt: string; parts: InputMaterialPartV1[] } {
  const segments: InputMaterialTextSegment[] = [];
  if (ctx.effectiveSystemPrompt) {
    const systemParts = ctx.inputMaterialBreakdown?.systemParts;
    segments.push({
      text: ctx.effectiveSystemPrompt,
      parts: inputMaterialPartsMatchText(systemParts, ctx.effectiveSystemPrompt)
        ? systemParts
        : [createInputMaterialPart(
            "system_prompt",
            "fallback:system_source_breakdown",
            ctx.effectiveSystemPrompt,
          )],
    });
  }
  const context = formatContextItemsWithMaterial(
    ctx.combinedContextItems,
    ctx.inputMaterialBreakdown?.contextParts,
  );
  if (context.text) segments.push({ text: context.text, parts: context.parts });
  segments.push({
    text: ctx.assembledPrompt,
    parts: inputMaterialPartsMatchText(assembledPromptParts, ctx.assembledPrompt)
      ? assembledPromptParts
      : [createInputMaterialPart("user_prompt", "initial/user", ctx.assembledPrompt)],
  });
  const assembled = joinInputMaterialSegments(segments, "\n\n", "first_turn_prompt");
  return { prompt: assembled.text, parts: [...assembled.parts] };
}

/** 프로필 `context_scope`가 "minimal"인지. 최소 주입 판정은 이 함수 한 곳에서만 한다. */
export function isMinimalContextScope(agent: AgentProfile): boolean {
  return agent.context_scope === "minimal";
}

export function omitsWorkspaceContextLists(agent: AgentProfile): boolean {
  return isMinimalContextScope(agent) || agent.context_scope === "focused";
}

export function composeEffectiveSystemPrompt(args: {
  agentAtomMarkdown: string | null;
  folderPrompt?: string;
  taskSystemPrompt?: string;
}): string | undefined {
  return [args.agentAtomMarkdown, args.folderPrompt, args.taskSystemPrompt]
    .filter((part): part is string => Boolean(part))
    .join("\n\n") || undefined;
}

/**
 * Claude SDK에 넘길 시스템 프롬프트 블록. 에이전트 atom 텍스트만 정적 접두로 두고
 * 폴더 안내문과 task systemPrompt는 동적 경계 뒤로 보내 세션 사이 캐시를 나눠 쓴다.
 * 빈 조각은 빼고, 모두 비면 블록 자체를 만들지 않는다.
 */
export function composeClaudeSystemPromptBlocks(args: {
  agentAtomMarkdown: string | null;
  folderPrompt?: string;
  taskSystemPrompt?: string;
}): string[] | undefined {
  const staticPrefix = args.agentAtomMarkdown;
  const dynamicParts = [args.folderPrompt, args.taskSystemPrompt]
    .filter((part): part is string => Boolean(part));
  if (!staticPrefix && dynamicParts.length === 0) return undefined;
  return [
    ...(staticPrefix ? [staticPrefix] : []),
    SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
    ...dynamicParts,
  ];
}

export function resolveProfileRuntimeSettings(
  task: Task,
  registry: AgentRegistry,
): ProfileRuntimeSettings {
  if (!task.profileId) return {};
  const profile = registry.get(task.profileId);
  if (!profile) return {};
  return {
    workingDir: task.resolvedWorkspaceDir ?? profile.workspace_dir,
    maxTurns: profile.max_turns,
  };
}

export function buildClaudeSessionIdUpdateContextItem(task: Task): ContextItem {
  return {
    key: "claude_session_id_update",
    label: "Claude session id update",
    content: {
      agent_session_id: task.agentSessionId,
      claude_session_id: task.codexThreadId,
    },
  };
}

export function buildCallerInfoUpdateContextItem(
  previousCallerInfo: CallerInfo | undefined,
  currentCallerInfo: CallerInfo,
): ContextItem {
  return {
    key: "caller_info_update",
    label: "Caller info update",
    content: {
      previous_caller_info: previousCallerInfo ?? null,
      current_caller_info: currentCallerInfo,
    },
  };
}

export function callerInfoChanged(
  previousCallerInfo: CallerInfo | undefined,
  currentCallerInfo: CallerInfo,
): boolean {
  return stableJson(previousCallerInfo ?? null) !== stableJson(currentCallerInfo);
}

export function composeFolderPromptChain(chain: FolderChainEntry[]): string | undefined {
  const prompts: string[] = [];
  const seenPrompts = new Set<string>();
  for (const folder of chain) {
    const prompt = extractFolderPrompt(folder.settings);
    if (!prompt || seenPrompts.has(prompt)) continue;
    seenPrompts.add(prompt);
    prompts.push(prompt);
  }
  return prompts.length > 0 ? prompts.join("\n\n") : undefined;
}

export function extractFolderAtomContextSpecs(chain: FolderChainEntry[]): AtomContextSpec[] {
  const specsByKey = new Map<string, AtomContextSpec>();
  for (const folder of chain) {
    const spec = extractAtomContextSpec(folder.settings);
    if (!spec) continue;
    const key = atomContextSpecKey(spec);
    specsByKey.delete(key);
    specsByKey.set(key, spec);
  }
  return [...specsByKey.values()];
}

export function extractFolderProjectPageIds(chain: FolderChainEntry[]): string[] {
  const seen = new Set<string>();
  return chain.flatMap((folder) => {
    const pageId = folder.projectPageId?.trim();
    if (!pageId || seen.has(pageId)) return [];
    seen.add(pageId);
    return [pageId];
  });
}

export function extractAgentAtomContextSpecs(agent: AgentProfile): AtomContextSpec[] {
  return (agent.atom_contexts ?? []).map((context) => ({
    nodeId: context.node_id,
    depth: context.depth,
    titlesOnly: context.titles_only,
    ...(context.mode !== undefined ? { mode: context.mode } : {}),
    ...(context.include_ids !== undefined
      ? { includeIds: context.include_ids }
      : {}),
    ...(context.applies_when !== undefined
      ? { appliesWhen: context.applies_when }
      : {}),
  }));
}

export function buildContextFilterParameters(
  args: {
    task: Task;
    agent: AgentProfile;
    nodeId: string;
    primaryFolder: PrimarySessionFolderContext | null;
  },
  osType = getOsType(),
): ContextFilterParameters {
  const source = args.task.callerInfo?.source;
  return {
    ...(typeof source === "string" && source.length > 0 ? { source } : {}),
    node_id: args.nodeId,
    ...(args.primaryFolder ? { folder_id: args.primaryFolder.folder.id } : {}),
    agent: args.agent.id,
    backend: effectiveTaskBackend(args.task, args.agent),
    os: hostOsConditionValue(osType),
    ...(args.primaryFolder?.card ? { card_role: args.primaryFolder.card.role } : {}),
  };
}

export async function resolveContextFilterContext(args: {
  db: SessionDB;
  logger: Logger;
  task: Task;
  agent: AgentProfile;
  nodeId: string;
  folderId?: string;
  bundle?: SessionStartBundle;
  restricted?: RestrictedSessionFolderContext;
}): Promise<{
  primaryFolder: PrimarySessionFolderContext | null;
  filterParameters: ContextFilterParameters;
}> {
  const primaryFolder = await resolvePrimarySessionFolderContext(
    args.db,
    args.logger,
    args.task.agentSessionId,
    args.folderId,
    args.bundle,
    args.restricted,
  );
  return {
    primaryFolder,
    filterParameters: buildContextFilterParameters({ ...args, primaryFolder }),
  };
}

export interface ResolvedSessionFolder {
  rows?: ResolvedSessionFolderRows;
  folderId?: string;
  folderName?: string;
  folderPrompt?: string;
  atomContextSpecs?: AtomContextSpec[];
  projectPageIds?: string[];
}

export async function resolveSessionFolder(args: {
  db: SessionDB;
  logger: Logger;
  sessionId: string;
  preloadedSession?: SessionRow | null;
  preloadedFolders?: readonly FolderRow[];
  visibleFolderIds?: readonly string[];
}): Promise<ResolvedSessionFolder> {
  const { db, logger, sessionId, preloadedSession, preloadedFolders } = args;
  let sessionRow = preloadedSession;
  if (preloadedSession === undefined) {
    try {
      sessionRow = await db.getSession(sessionId);
    } catch (err) {
      if (isSessionDataHostError(err)) throw err;
      logger.warn({ err, sessionId }, "resolveSessionFolder: getSession failed");
      return {};
    }
  }
  if (!sessionRow || !sessionRow.folder_id) return {};
  const folderId = sessionRow.folder_id;
  if (args.visibleFolderIds && !args.visibleFolderIds.includes(folderId)) return {};

  let folderRow;
  try {
    folderRow = preloadedFolders
      ? preloadedFolders.find((folder) => folder.id === folderId) ?? null
      : await db.getFolderById(folderId);
  } catch (err) {
    logger.warn({ err, folderId }, "resolveSessionFolder: getFolderById failed");
    return {};
  }
  if (!folderRow) return {};

  const chain = await resolveFolderChain(
    db, logger, folderRow, preloadedFolders?.filter((folder) => !folder.archived),
    args.visibleFolderIds,
  );
  return {
    rows: { session: sessionRow, folder: folderRow },
    folderId: folderRow.id,
    folderName: folderRow.name,
    folderPrompt: composeFolderPromptChain(chain),
    atomContextSpecs: extractFolderAtomContextSpecs(chain),
    projectPageIds: extractFolderProjectPageIds(chain),
  };
}

async function resolveFolderChain(
  db: SessionDB,
  logger: Logger,
  folderRow: {
    id: string;
    parent_folder_id?: string | null;
    project_page_id?: string | null;
    settings?: Record<string, unknown>;
  },
  preloadedFolders?: readonly FolderRow[],
  visibleFolderIds?: readonly string[],
): Promise<FolderChainEntry[]> {
  const fallback: FolderChainEntry[] = [
    {
      id: folderRow.id,
      parentFolderId: folderRow.parent_folder_id ?? null,
      projectPageId: folderRow.project_page_id ?? null,
      settings: asRecord(folderRow.settings) ?? {},
    },
  ];
  const getAllFolders = (db as unknown as {
    getAllFolders?: SessionDB["getAllFolders"];
  }).getAllFolders;
  if (!preloadedFolders && typeof getAllFolders !== "function") return fallback;

  try {
    const folders = preloadedFolders ?? await getAllFolders!.call(db);
    const byId = new Map(
      folders.map((folder) => [
        folder.id,
        {
          id: folder.id,
          parentFolderId: folder.parent_folder_id,
          projectPageId: folder.project_page_id ?? null,
          settings: asRecord(folder.settings) ?? {},
        },
      ]),
    );
    const path: FolderChainEntry[] = [];
    const seen = new Set<string>();
    let current = byId.get(folderRow.id) ?? fallback[0];
    while (current && !seen.has(current.id)) {
      if (visibleFolderIds && !visibleFolderIds.includes(current.id)) break;
      path.push(current);
      seen.add(current.id);
      current = current.parentFolderId ? byId.get(current.parentFolderId) : undefined;
    }
    return path.length > 0 ? path.reverse() : fallback;
  } catch (err) {
    logger.warn({ err, folderId: folderRow.id }, "resolveFolderChain: getAllFolders failed");
    return fallback;
  }
}

export async function compileAtomContext(
  config: AtomFetchConfig,
  specs: readonly AtomContextSpec[],
  logger: Pick<Logger, "warn">,
  filterParameters?: ContextFilterParameters,
): Promise<ContextCompilationResult> {
  return await compileContexts(config, specs, logger, filterParameters);
}

export function prioritizeAtomContextSpecs(args: {
  session: AtomContextSpec[];
  pageNodeIds: readonly string[];
  folder: AtomContextSpec[];
  agent: AtomContextSpec[];
}): PrioritizedAtomContextSpecs {
  const seenSpecs = new Set<string>();
  const blockedNodeIds = new Set<string>();
  const take = (specs: AtomContextSpec[]): AtomContextSpec[] => specs.filter((spec) => {
    const key = atomContextSpecKey(spec);
    if (blockedNodeIds.has(spec.nodeId) || seenSpecs.has(key)) return false;
    seenSpecs.add(key);
    return true;
  });
  const session = take(args.session);
  for (const nodeId of args.pageNodeIds) blockedNodeIds.add(nodeId);
  return { session, folder: take(args.folder), agent: take(args.agent) };
}

function stableJson(value: unknown): string {
  return JSON.stringify(sortObjectKeys(value));
}

function sortObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sortObjectKeys(item));
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, sortObjectKeys(record[key])]),
  );
}

function extractFolderPrompt(settings: Record<string, unknown>): string | undefined {
  const value = settings.folderPrompt;
  return typeof value === "string" && value.trim() ? value : undefined;
}

function extractAtomContextSpec(settings: Record<string, unknown>): AtomContextSpec | null {
  const cfg = settings.atomContextNode;
  if (!cfg || typeof cfg !== "object") return null;
  const record = cfg as Record<string, unknown>;
  const nodeId = record.nodeId;
  if (typeof nodeId !== "string" || !nodeId) return null;
  return {
    nodeId,
    depth: typeof record.depth === "number" ? record.depth : 3,
    titlesOnly: Boolean(record.titlesOnly),
    ...(typeof record.mode === "string" ? { mode: record.mode } : {}),
  };
}
