import { readPersistentEnabled } from "@soulstream/wire-schema/persistent-session-settings";
import type { InputMaterialPartV1, ContextItem } from "@soulstream/wire-schema";
import { asRecord } from "@soulstream/wire-schema/json-record";
import { buildPersistentReportContext } from "./persistent_report_context.js";
import { fetchAssignedCardContextItem, type AssignedCardContextCapture } from "./assigned_card_context.js";
import type { Logger } from "pino";
import type { AgentRegistry } from "../agent_registry.js";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { SessionDB } from "../db/session_db.js";
import type { SessionRow } from "../db/session_db_types.js";
import type { CallerInfo, Task } from "../task/task_models.js";
import { type AtomContextSpec } from "./atom_context.js";
import { extractPageContextTruncation, mergeContextManifests } from "./compiler/index.js";
import { fetchCogitoContextItem, type CogitoContextConfig } from "./cogito_context.js";
import { resolvePasNodeResourcesContextItem, type NodeResourcesContextConfig } from "./node_resources_context.js";
import {
  buildCallerInfoUpdateContextItem,
  buildClaudeSessionIdUpdateContextItem,
  callerInfoChanged,
  compileAtomContext,
  composeClaudeSystemPromptBlocks,
  composeEffectiveSystemPrompt,
  composeFirstTurnPrompt as composeFirstTurnPromptImpl,
  composeFirstTurnPromptWithMaterial as composeFirstTurnPromptWithMaterialImpl,
  composeFolderPromptChain,
  extractAgentAtomContextSpecs,
  extractFolderAtomContextSpecs,
  extractFolderProjectPageIds,
  isMinimalContextScope,
  omitsWorkspaceContextLists,
  prioritizeAtomContextSpecs,
  resolveContextFilterContext,
  resolveProfileRuntimeSettings,
  type FolderChainEntry,
} from "./context_builder_helpers.js";
import {
  fetchBoardWorkspaceContextItem,
  resolveFollowupRunningSessionsContext,
  resolveFullRunningSessionsContext,
  type RunningSessionsMarkerUpdate,
} from "./session_context_items.js";
import {
  NO_PAGE_ANCHOR_CONTEXT_RESOLVER,
  type PageContextResolution,
  type PageContextResolver,
} from "./page_context_resolver.js";
import { extractAtomContextSourceSpecs } from "./session_context_sources.js";
import { buildPredecessorSummaryContextItem } from "./predecessor_summary_context.js";
import { buildOriginalRequestContextItem } from "./original_request_context.js";
import { fetchCardAssigneeReplacementContextItem } from "./session_folder_context.js";
import { loadInitialResumeContext } from "./initial_resume_context.js";
import { assemblePreparedContext, type PreparedContext } from "./prepared_context_assembly.js";
export type { PreparedContext } from "./prepared_context_assembly.js";
import type { PersistentCheckpointStats } from "./persistent_checkpoint.js";
import { loadPersistentCheckpointContext } from "./persistent_checkpoint_material.js";
import type { ClaudeBackendRolloverReason } from "../task/claude_context_recovery.js";
import { BOARD_WORKSPACE_SESSION_LIMIT } from "./board_workspace_item.js";
import { isSessionDataHostError } from "../control_plane/session_data_host_client.js";
import {
  buildBestEffortBackendRolloverContext,
  type BackendRolloverContext,
} from "./backend_rollover_context.js";
export { CLAUDE_ROLLOVER_HISTORY_MAX_CHARS } from "./backend_rollover_context.js";
export type { BackendRolloverContext } from "./backend_rollover_context.js";

export interface GenerationPreparedContext extends PreparedContext {
  checkpointStats: PersistentCheckpointStats;
}

export interface FollowupContextOptions {
  inputId?: string | null;
  includeFullContext?: boolean;
  includeClaudeSessionIdUpdate?: boolean;
  previousCallerInfo?: CallerInfo;
  currentCallerInfo?: CallerInfo;
}

export interface FollowupContext {
  effectiveSystemPrompt?: string;
  /** Claude 전용 캐시 경계 블록. 전체 문맥 재주입 턴에만 채운다. */
  claudeSystemPromptBlocks?: string[];
  contextItems: ContextItem[];
  inputMaterialBreakdown?: PreparedContext["inputMaterialBreakdown"];
  /** 이번 턴 뒤 모델이 아는 실행 중 세션 집합의 갱신. 없으면 그대로 둔다. */
  runningSessionsMarkerUpdate?: RunningSessionsMarkerUpdate;
}

/** atom 호출 설정 (config.ts env에서 주입). */
export interface AtomConfig {
  enabled: boolean;
  serverUrl: string;
  apiKey: string;
}

export interface ContextBuilderConfig {
  nodeId: string;
  atom: AtomConfig;
  cogito?: CogitoContextConfig;
  nodeResources?: NodeResourcesContextConfig;
  captureAssignedCardContext?: (capture: AssignedCardContextCapture) => Promise<void>;
}

function createStageTimer() {
  const startedAt = performance.now();
  const timings: Record<string, number> = {};
  const elapsedSince = (from: number) => Math.round(performance.now() - from);
  return {
    async measure<T>(stage: string, work: () => T): Promise<Awaited<T>> {
      const stageStartedAt = performance.now();
      const result = await work();
      timings[stage] = elapsedSince(stageStartedAt);
      return result;
    },
    finish: () => ({ ...timings, totalMs: elapsedSince(startedAt) }),
  };
}

export class ExecutionContextBuilder {
  constructor(
    private readonly db: SessionDB,
    private readonly registry: AgentRegistry,
    private readonly cfg: ContextBuilderConfig,
    private readonly logger: Logger,
    private readonly pageContextResolver: PageContextResolver =
      NO_PAGE_ANCHOR_CONTEXT_RESOLVER,
  ) {}

  async buildFollowupContext(
    task: Task,
    agent: AgentProfile,
    options: FollowupContextOptions = {},
  ): Promise<FollowupContext> {
    if (options.includeFullContext) {
      const taskForContext = options.currentCallerInfo
        ? { ...task, callerInfo: options.currentCallerInfo }
        : task;
      const ctx = await this.build(taskForContext, agent, options.inputId);
      return {
        effectiveSystemPrompt: ctx.effectiveSystemPrompt,
        ...(ctx.claudeSystemPromptBlocks
          ? { claudeSystemPromptBlocks: ctx.claudeSystemPromptBlocks }
          : {}),
        contextItems: ctx.combinedContextItems,
        inputMaterialBreakdown: ctx.inputMaterialBreakdown,
        ...(ctx.runningSessionsMarkerUpdate
          ? { runningSessionsMarkerUpdate: ctx.runningSessionsMarkerUpdate }
          : {}),
      };
    }

    const contextItems: ContextItem[] = [];
    if (options.includeClaudeSessionIdUpdate && task.codexThreadId) {
      contextItems.push(buildClaudeSessionIdUpdateContextItem(task));
    }
    if (
      options.currentCallerInfo &&
      callerInfoChanged(options.previousCallerInfo, options.currentCallerInfo)
    ) {
      contextItems.push(
        buildCallerInfoUpdateContextItem(
          options.previousCallerInfo,
          options.currentCallerInfo,
        ),
      );
    }

    let runningSessionsMarkerUpdate: RunningSessionsMarkerUpdate | undefined;
    if (!omitsWorkspaceContextLists(agent)) {
      const running = await resolveFollowupRunningSessionsContext(
        this.db, this.logger, task.agentSessionId, task.lastInjectedRunningSessions,
      );
      if (running.item) contextItems.push(running.item);
      runningSessionsMarkerUpdate = running.markerUpdate;
    }
    const nodeResourcesItem = await resolvePasNodeResourcesContextItem(
      this.db, this.cfg.nodeResources, task, undefined, this.logger,
    );
    if (nodeResourcesItem) contextItems.push(nodeResourcesItem);
    const assignedCardItem = await this.buildAssignedCardContext(task, options.inputId);
    if (assignedCardItem) contextItems.push(assignedCardItem);
    const cardAssigneeReplacementItem = await fetchCardAssigneeReplacementContextItem(
      this.db,
      this.logger,
      task.agentSessionId,
    );
    if (cardAssigneeReplacementItem) contextItems.push(cardAssigneeReplacementItem);
    return {
      contextItems,
      ...(runningSessionsMarkerUpdate ? { runningSessionsMarkerUpdate } : {}),
    };
  }

  buildAssignedCardContext(task: Task, inputId?: string | null) {
    return fetchAssignedCardContextItem(this.db,this.logger,task.agentSessionId,
      this.cfg.captureAssignedCardContext ? snapshot=>this.cfg.captureAssignedCardContext!({
        source: "prepared_model_input", sessionId: task.agentSessionId,
        registrationId: task.executionRegistration?.registrationId ?? null,
        executionCommandId: task.executionRegistration?.executionCommandId ?? null,
        inputId: inputId ?? null, snapshot,
      }) : undefined);
  }

  async buildBackendRolloverContext(
    task: Task,
    agent: AgentProfile,
    reason: ClaudeBackendRolloverReason,
  ): Promise<BackendRolloverContext> {
    return await buildBestEffortBackendRolloverContext({
      db: this.db,
      logger: this.logger,
      sessionId: task.agentSessionId,
      buildFullContext: async () =>
        await this.buildFollowupContext(task, agent, { includeFullContext: true }),
      loadSessionStory: reason === "transcript_missing"
        ? async () => (await loadPersistentCheckpointContext(this.db, this.logger, task)).item.content
        : undefined,
    });
  }

  async buildResumeContextItems(task: Task, agent: AgentProfile): Promise<ContextItem[]> {
    const ctx = await this.buildFollowupContext(task, agent, {
      includeClaudeSessionIdUpdate: Boolean(task.codexThreadId),
      currentCallerInfo: task.callerInfo,
    });
    return ctx.contextItems;
  }

  async buildSystemPrompt(
    task: Task,
    agent: AgentProfile,
  ): Promise<Pick<PreparedContext, "effectiveSystemPrompt" | "claudeSystemPromptBlocks">> {
    const { folderId, folderPrompt } = await this._resolveFolder(task);
    const { filterParameters } = await resolveContextFilterContext({
      db: this.db, logger: this.logger, task, agent, nodeId: this.cfg.nodeId, folderId,
    });
    const agentAtomMarkdown = (await compileAtomContext(
      this.cfg.atom, extractAgentAtomContextSpecs(agent), this.logger, filterParameters,
    )).assembled;
    const parts = { agentAtomMarkdown, folderPrompt, taskSystemPrompt: task.systemPrompt };
    return {
      effectiveSystemPrompt: composeEffectiveSystemPrompt(parts),
      claudeSystemPromptBlocks: composeClaudeSystemPromptBlocks(parts),
    };
  }

  async build(task: Task, agent: AgentProfile, inputId?: string | null): Promise<PreparedContext> {
    return await this._buildContext(task, agent, inputId, false);
  }

  async buildGenerationContext(
    task: Task,
    agent: AgentProfile,
    inputId?: string | null,
  ): Promise<GenerationPreparedContext> {
    return await this._buildContext(task, agent, inputId, true);
  }

  private async _buildContext(
    task: Task,
    agent: AgentProfile,
    inputId: string | null | undefined,
    generation: false,
  ): Promise<PreparedContext>;
  private async _buildContext(
    task: Task,
    agent: AgentProfile,
    inputId: string | null | undefined,
    generation: true,
  ): Promise<GenerationPreparedContext>;
  private async _buildContext(
    task: Task,
    agent: AgentProfile,
    inputId: string | null | undefined,
    generation: boolean,
  ): Promise<PreparedContext | GenerationPreparedContext> {
    const timer = createStageTimer();
    const resumeContext = await timer.measure("resumeContextMs", () => loadInitialResumeContext(
      this.db, this.logger, task.agentSessionId, BOARD_WORKSPACE_SESSION_LIMIT,
    ));
    const checkpoint = generation
      ? await loadPersistentCheckpointContext(this.db, this.logger, task)
      : null;
    const folder = await timer.measure("folderMs", () => this._resolveFolder(task, resumeContext.session));
    const sessionAtomSpecs = extractAtomContextSourceSpecs(task.contextItems);
    const minimal = isMinimalContextScope(agent);
    const omitWorkspaceLists = omitsWorkspaceContextLists(agent);
    const pageContext = await timer.measure("pageContextMs", async (): Promise<PageContextResolution> => minimal
      ? { kind: "no-page-anchor" }
      : await this.pageContextResolver.resolve(task, agent, this.cfg.atom, {
          pageIds: folder.projectPageIds,
          excludedAtomNodeIds: sessionAtomSpecs.map((spec) => spec.nodeId),
        }));
    const pageContextItem = pageContext.kind === "page-context" ? pageContext.contextItem : null;
    const atomSources = prioritizeAtomContextSpecs({
      session: sessionAtomSpecs,
      pageNodeIds: pageContext.kind === "page-context" ? pageContext.atomNodeIds : [],
      folder: minimal ? [] : folder.atomContextSpecs ?? [],
      agent: extractAgentAtomContextSpecs(agent),
    });
    const { primaryFolder, filterParameters } = await timer.measure("filterContextMs", () =>
      resolveContextFilterContext({
        db: this.db, logger: this.logger, task, agent, nodeId: this.cfg.nodeId,
        folderId: folder.folderId,
      }));
    const [
      [agentAtomCompilation, atomCompilation, taskAtomCompilation],
      boardWorkspaceItem,
      runningSessions,
    ] = await timer.measure("parallelSourcesMs", () => Promise.all([
      timer.measure("atomMs", () => Promise.all([
        compileAtomContext(this.cfg.atom, atomSources.agent, this.logger, filterParameters),
        compileAtomContext(this.cfg.atom, atomSources.folder, this.logger, filterParameters),
        compileAtomContext(this.cfg.atom, atomSources.session, this.logger, filterParameters),
      ])),
      timer.measure("boardMs", () => omitWorkspaceLists
        ? null
        : fetchBoardWorkspaceContextItem(this.db, this.logger, folder.folderId, resumeContext.folderSessions)),
      omitWorkspaceLists
        ? null
        : resolveFullRunningSessionsContext(
            this.db, this.logger, task.agentSessionId, resumeContext.runningSessions,
          ),
    ]));
    const contextManifest = mergeContextManifests(
      [
        agentAtomCompilation.manifest,
        atomCompilation.manifest,
        taskAtomCompilation.manifest,
        ...(pageContext.kind === "page-context" ? [pageContext.contextManifest] : []),
      ],
      extractPageContextTruncation(pageContextItem),
    );
    const predecessorSummaryItem = await timer.measure("predecessorMs", () => generation
      ? null
      : buildPredecessorSummaryContextItem(
          this.db, this.logger, task.agentSessionId, resumeContext.predecessor,
        ));
    const [cogitoContextItem, nodeResourcesItem] = await Promise.all([
      timer.measure("cogitoMs", () => omitWorkspaceLists ? null : this._fetchCogitoContext()),
      resolvePasNodeResourcesContextItem(
        this.db, this.cfg.nodeResources, task, resumeContext.session ?? null, this.logger,
      ),
    ]);
    const { workingDir, maxTurns } = resolveProfileRuntimeSettings(task, this.registry);
    const assignedCardItem = await timer.measure("assignedCardMs", () => this.buildAssignedCardContext(task, inputId));
    const prepared = assemblePreparedContext({
      nodeId: this.cfg.nodeId,
      task,
      agent,
      folderName: folder.folderName,
      folderPrompt: folder.folderPrompt,
      agentAtomMarkdown: agentAtomCompilation.assembled,
      agentAtomMaterialParts: agentAtomCompilation.materialParts,
      atomMarkdown: atomCompilation.assembled,
      atomMaterialParts: atomCompilation.materialParts,
      taskAtomMarkdown: taskAtomCompilation.assembled,
      taskAtomMaterialParts: taskAtomCompilation.materialParts,
      contextManifest,
      primaryFolder,
      pageContextItem,
      boardWorkspaceItem,
      runningSessions,
      assignedCardItem,
      predecessorSummaryItem,
      generationCheckpointItem: checkpoint?.item ?? null,
      // 일반 세션의 대체 모델 세대는 원 요청을 다시 받는다(재개 때 task.prompt는 깨우기 입력이다).
      originalRequestItem: generation && task.persistent !== true
        ? await buildOriginalRequestContextItem(this.db, this.logger, task.agentSessionId, resumeContext.session?.prompt) : null,
      persistentReportItem: task.persistent || readPersistentEnabled(resumeContext.session?.metadata)
        ? buildPersistentReportContext(resumeContext.session?.metadata ?? task.metadata) : null,
      nodeResourcesItem,
      nativeSessionId: generation ? null : task.codexThreadId ?? null,
      cogitoContextItem,
      workingDir,
      maxTurns,
    });
    this.logger.info(
      { sessionId: task.agentSessionId, generation, timings: timer.finish() },
      "context build stage timing",
    );
    return checkpoint ? { ...prepared, checkpointStats: checkpoint.stats } : prepared;
  }

  private async _resolveFolder(
    task: Task,
    preloadedSession?: SessionRow | null,
  ): Promise<{
    folderId?: string;
    folderName?: string;
    folderPrompt?: string;
    atomContextSpecs?: AtomContextSpec[];
    projectPageIds?: string[];
  }> {
    let sessionRow = preloadedSession;
    if (preloadedSession === undefined) {
      try {
        sessionRow = await this.db.getSession(task.agentSessionId);
      } catch (err) {
        if (isSessionDataHostError(err)) throw err;
        this.logger.warn(
          { err, sessionId: task.agentSessionId },
          "_resolveFolder: getSession failed",
        );
        return {};
      }
    }
    if (!sessionRow || !sessionRow.folder_id) return {};

    let folderRow;
    try {
      folderRow = await this.db.getFolderById(sessionRow.folder_id);
    } catch (err) {
      this.logger.warn(
        { err, folderId: sessionRow.folder_id },
        "_resolveFolder: getFolderById failed",
      );
      return {};
    }
    if (!folderRow) return {};

    const folderName = folderRow.name;
    const chain = await this._resolveFolderChain(folderRow);
    const folderPrompt = composeFolderPromptChain(chain);
    const atomContextSpecs = extractFolderAtomContextSpecs(chain);
    const projectPageIds = extractFolderProjectPageIds(chain);
    return { folderId: folderRow.id, folderName, folderPrompt, atomContextSpecs, projectPageIds };
  }

  private async _resolveFolderChain(folderRow: {
    id: string;
    parent_folder_id?: string | null;
    project_page_id?: string | null;
    settings?: Record<string, unknown>;
  }): Promise<FolderChainEntry[]> {
    const fallback: FolderChainEntry[] = [
      {
        id: folderRow.id,
        parentFolderId: folderRow.parent_folder_id ?? null,
        projectPageId: folderRow.project_page_id ?? null,
        settings: asRecord(folderRow.settings) ?? {},
      },
    ];
    const getAllFolders = (this.db as unknown as {
      getAllFolders?: SessionDB["getAllFolders"];
    }).getAllFolders;
    if (typeof getAllFolders !== "function") return fallback;

    try {
      const folders = await getAllFolders.call(this.db);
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
        path.push(current);
        seen.add(current.id);
        current = current.parentFolderId ? byId.get(current.parentFolderId) : undefined;
      }
      return path.length > 0 ? path.reverse() : fallback;
    } catch (err) {
      this.logger.warn({ err, folderId: folderRow.id }, "_resolveFolderChain: getAllFolders failed");
      return fallback;
    }
  }

  private async _fetchCogitoContext(): Promise<ContextItem | null> {
    if (!this.cfg.cogito) return null;
    try {
      return await fetchCogitoContextItem(this.cfg.cogito, this.logger);
    } catch (err) {
      this.logger.warn({ err }, "_fetchCogitoContext: unexpected failure");
      return null;
    }
  }

}

/** Keeps the public and cogito-reflected context composition entrypoint stable. */
export function composeFirstTurnPrompt(ctx: PreparedContext): string {
  return composeFirstTurnPromptImpl(ctx);
}

export function composeFirstTurnPromptWithMaterial(
  ctx: PreparedContext,
  assembledPromptParts?: readonly InputMaterialPartV1[],
): { prompt: string; parts: InputMaterialPartV1[] } {
  return composeFirstTurnPromptWithMaterialImpl(ctx, assembledPromptParts);
}
