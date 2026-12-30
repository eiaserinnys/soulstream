import type { WorkerScope } from "../mcp/worker_scope.js";
import { readPersistentEnabled } from "@soulstream/wire-schema/persistent-session-settings";
import type { InputMaterialPartV1, ContextItem } from "@soulstream/wire-schema";
import { buildPersistentReportContext } from "./persistent_report_context.js";
import { fetchAssignedCardContextItem, type AssignedCardContext, type AssignedCardContextCapture } from "./assigned_card_context.js";
import type { Logger } from "pino";
import type { AgentRegistry } from "../agent_registry.js";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { SessionDB } from "../db/session_db.js";
import type { CallerInfo, Task } from "../task/task_models.js";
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
  extractAgentAtomContextSpecs,
  isMinimalContextScope,
  omitsWorkspaceContextLists,
  prioritizeAtomContextSpecs,
  resolveContextFilterContext,
  resolveProfileRuntimeSettings,
  resolveSessionFolder,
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
import { isAtomRuleNode } from "./atom_rules.js";
import type { AtomContextSpec } from "./atom_context.js";
import { buildPredecessorSummaryContextItem } from "./predecessor_summary_context.js";
import { buildOriginalRequestContextItem } from "./original_request_context.js";
import { fetchCardAssigneeReplacementContextItem } from "./session_folder_context.js";
import { loadSessionStartContext } from "./initial_resume_context.js";
import { assemblePreparedContext, type PreparedContext } from "./prepared_context_assembly.js";
export type { PreparedContext } from "./prepared_context_assembly.js";
import type { PersistentCheckpointStats } from "./persistent_checkpoint.js";
import { loadPersistentCheckpointContext } from "./persistent_checkpoint_material.js";
import type { ClaudeBackendRolloverReason } from "../task/claude_context_recovery.js";
import { BOARD_WORKSPACE_SESSION_LIMIT } from "./board_workspace_item.js";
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
  deliveryIds?: readonly string[];
  inputId?: string | null;
  includeFullContext?: boolean;
  includeClaudeSessionIdUpdate?: boolean;
  previousCallerInfo?: CallerInfo;
  currentCallerInfo?: CallerInfo;
}

export interface FollowupContext {
  folderAccess?: { admin: true } | { admin: false; visible: readonly string[] };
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
  apiKey?: string;
  resolveApiKey?: () => Promise<string>;
  ruleRootIds?: readonly string[];
}

export interface ContextBuilderConfig {
  ownerScope?: (id: string, startup: boolean) => Promise<WorkerScope>;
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
      const ctx = await this.build(taskForContext, agent, options.inputId, options.deliveryIds);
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
    if (task.replyLanguage !== task.lastInjectedReplyLanguage) {
      const item = replyLanguageItem(task);
      if (item) contextItems.push(item);
    }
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

    const scope = await this.cfg.ownerScope?.(task.agentSessionId, false);
    if (scope?.admin === false && !scope.running) throw new Error("Missing owner follow-up context");
    let runningSessionsMarkerUpdate: RunningSessionsMarkerUpdate | undefined;
    if (!omitsWorkspaceContextLists(agent)) {
      const running = await resolveFollowupRunningSessionsContext(
        this.db, this.logger, task.agentSessionId, task.lastInjectedRunningSessions, scope?.admin === false ? scope.running : undefined,
      );
      if (running.item) contextItems.push(running.item);
      runningSessionsMarkerUpdate = running.markerUpdate;
    }
    const nodeResourcesItem = await resolvePasNodeResourcesContextItem(
      this.db, this.cfg.nodeResources, task, undefined, this.logger,
    );
    if (nodeResourcesItem) contextItems.push(nodeResourcesItem);
    const assignedCardItem = await this.formatAssignedCards(task, options.inputId, scope?.admin === false ? scope.assigned : undefined);
    if (assignedCardItem) contextItems.push(assignedCardItem);
    const cardAssigneeReplacementItem = scope?.admin === false ? null : await fetchCardAssigneeReplacementContextItem(
      this.db,
      this.logger,
      task.agentSessionId,
    );
    if (cardAssigneeReplacementItem) contextItems.push(cardAssigneeReplacementItem);
    return {
      // A restricted steering sender can have an Admin session owner.
      folderAccess: scope?.admin === false ? { admin: false, visible: scope.visible } : scope,
      contextItems,
      ...(runningSessionsMarkerUpdate ? { runningSessionsMarkerUpdate } : {}),
    };
  }

  async buildAssignedCardContext(task: Task, inputId?: string | null) {
    const scope = await this.cfg.ownerScope?.(task.agentSessionId, false);
    if (scope?.admin === false && !scope.running) throw new Error("Missing owner follow-up context");
    return this.formatAssignedCards(task, inputId, scope?.admin === false ? scope.assigned : undefined);
  }

  private formatAssignedCards(task: Task, inputId?: string | null, preloaded?: AssignedCardContext) {
    return fetchAssignedCardContextItem(this.db,this.logger,task.agentSessionId,
      this.cfg.captureAssignedCardContext ? snapshot=>this.cfg.captureAssignedCardContext!({
        source: "prepared_model_input", sessionId: task.agentSessionId,
        registrationId: task.executionRegistration?.registrationId ?? null,
        executionCommandId: task.executionRegistration?.executionCommandId ?? null,
        inputId: inputId ?? null, snapshot,
      }) : undefined, preloaded);
  }

  async buildBackendRolloverContext(
    task: Task,
    agent: AgentProfile,
    reason: ClaudeBackendRolloverReason,
    deliveryIds?: readonly string[],
  ): Promise<BackendRolloverContext> {
    return await buildBestEffortBackendRolloverContext({
      db: this.db,
      logger: this.logger,
      sessionId: task.agentSessionId,
      buildFullContext: async () =>
        await this.buildFollowupContext(task, agent, { includeFullContext: true, deliveryIds }),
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
    followup?: Pick<FollowupContext, "folderAccess">,
  ): Promise<Pick<PreparedContext, "effectiveSystemPrompt" | "claudeSystemPromptBlocks">> {
    // Standalone callers still need the startup bundle. A follow-up already checked access.
    const scope = followup ? undefined : await this.cfg.ownerScope?.(task.agentSessionId, true);
    if (followup && task.explicitTools !== undefined && !followup.folderAccess) {
      throw new Error("Missing owner folder access");
    }
    const member = scope?.admin === false ? scope : undefined;
    if (member && !member.bundle) throw new Error("Missing owner startup bundle");
    const bundle = member?.bundle && { ...member.bundle,
      folders: member.bundle.folders.filter(folder => member.visible.includes(folder.id)),
    };
    const visibleFolderIds = followup?.folderAccess?.admin === false ? followup.folderAccess.visible : undefined;
    const { folderId, folderPrompt, rows } = await resolveSessionFolder({
      db: this.db, logger: this.logger, sessionId: task.agentSessionId,
      preloadedSession: bundle?.resumeContext.session, preloadedFolders: bundle?.folders,
      visibleFolderIds,
    });
    const { filterParameters } = await resolveContextFilterContext({
      db: this.db, logger: this.logger, task, agent, nodeId: this.cfg.nodeId, folderId, bundle,
      restricted: visibleFolderIds ? { rows: rows ?? null, visibleFolderIds } : undefined,
    });
    const agentAtomMarkdown = (await compileAtomContext(
      this.cfg.atom, await this.scopeAtomSpecs(task, extractAgentAtomContextSpecs(agent)), this.logger, filterParameters,
    )).assembled;
    const parts = { agentAtomMarkdown, folderPrompt, taskSystemPrompt: task.systemPrompt };
    return {
      effectiveSystemPrompt: composeEffectiveSystemPrompt(parts),
      claudeSystemPromptBlocks: composeClaudeSystemPromptBlocks(parts),
    };
  }

  async build(task: Task, agent: AgentProfile, inputId?: string | null, deliveryIds?: readonly string[]): Promise<PreparedContext> {
    return await this._buildContext(task, agent, inputId, false, deliveryIds);
  }

  private async scopeAtomSpecs(task: Task, specs: AtomContextSpec[]): Promise<AtomContextSpec[]> {
    if (task.explicitTools === undefined) return specs;
    const scoped = await Promise.all(specs.map(async spec => {
      const permitted = await isAtomRuleNode(this.cfg.atom, spec.nodeId, this.logger).catch(() => false);
      if (!permitted) return [];
      return [{ ...spec, mode: undefined, depth: 0 }];
    }));
    return scoped.flat();
  }

  async buildGenerationContext(
    task: Task,
    agent: AgentProfile,
    inputId?: string | null,
    deliveryIds?: readonly string[],
  ): Promise<GenerationPreparedContext> {
    return await this._buildContext(task, agent, inputId, true, deliveryIds);
  }

  private async _buildContext(
    task: Task,
    agent: AgentProfile,
    inputId: string | null | undefined,
    generation: false,
    deliveryIds?: readonly string[],
  ): Promise<PreparedContext>;
  private async _buildContext(
    task: Task,
    agent: AgentProfile,
    inputId: string | null | undefined,
    generation: true,
    deliveryIds?: readonly string[],
  ): Promise<GenerationPreparedContext>;
  private async _buildContext(
    task: Task,
    agent: AgentProfile,
    inputId: string | null | undefined,
    generation: boolean,
    deliveryIds?: readonly string[],
  ): Promise<PreparedContext | GenerationPreparedContext> {
    const timer = createStageTimer();
    const scope = await this.cfg.ownerScope?.(task.agentSessionId, true);
    const member = scope?.admin === false ? scope : undefined;
    const omitWorkspaceLists = omitsWorkspaceContextLists(agent);
    const startPromise = timer.measure("resumeContextMs", async () => {
      if (!member) return loadSessionStartContext(
        this.db, this.logger, task.agentSessionId, BOARD_WORKSPACE_SESSION_LIMIT,
      );
      if (!member.bundle) throw new Error("Missing owner startup bundle");
      return { bundle: member.bundle, resumeContext: member.bundle.resumeContext };
    });
    const cogitoPromise = timer.measure("cogitoMs", () => omitWorkspaceLists ? null : this._fetchCogitoContext());
    const nodeResourcesFor = (session: Parameters<typeof resolvePasNodeResourcesContextItem>[3]) =>
      resolvePasNodeResourcesContextItem(this.db, this.cfg.nodeResources, task, session, this.logger);
    const nodeResourcesPromise = task.persistent === true
      ? nodeResourcesFor(null)
      : startPromise.then(({ resumeContext }) => nodeResourcesFor(resumeContext.session ?? null), () => null);
    const assignedCardPromise = startPromise.then(({ bundle }) => timer.measure("assignedCardMs",
      () => this.formatAssignedCards(task, inputId, member?.assigned ?? bundle?.assignedCardContext)), () => null);
    const { resumeContext, bundle: rawBundle } = await startPromise;
    const bundle = member && rawBundle ? {
      ...rawBundle,
      folders: rawBundle.folders.filter(f => member.visible.includes(f.id)),
      cardRoleMeta: rawBundle.cardRoleMeta && member.visible.includes(rawBundle.cardRoleMeta.folder_id)
        ? rawBundle.cardRoleMeta : null,
    } : rawBundle;
    const checkpoint = generation
      ? await loadPersistentCheckpointContext(this.db, this.logger, task)
      : null;
    const folder = await timer.measure("folderMs", () => resolveSessionFolder({
      db: this.db, logger: this.logger, sessionId: task.agentSessionId,
      preloadedSession: resumeContext.session, preloadedFolders: bundle?.folders,
    }));
    const sessionAtomSpecs = extractAtomContextSourceSpecs(task.contextItems);
    const minimal = isMinimalContextScope(agent);
    const pageContext = await timer.measure("pageContextMs", async (): Promise<PageContextResolution> => minimal
      ? { kind: "no-page-anchor" }
      : await this.pageContextResolver.resolve(task, agent,
        task.explicitTools === undefined ? this.cfg.atom : undefined, {
          pageIds: folder.projectPageIds,
          deliveryIds,
          ...(member ? { guidanceOnly: true } : {}),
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
        folderId: folder.folderId, bundle: bundle ?? undefined,
      }));
    const [
      [agentAtomCompilation, atomCompilation, taskAtomCompilation],
      boardWorkspaceItem,
      runningSessions,
    ] = await timer.measure("parallelSourcesMs", () => Promise.all([
      timer.measure("atomMs", () => Promise.all([
        this.scopeAtomSpecs(task, atomSources.agent).then(specs => compileAtomContext(this.cfg.atom, specs, this.logger, filterParameters)),
        this.scopeAtomSpecs(task, atomSources.folder).then(specs => compileAtomContext(this.cfg.atom, specs, this.logger, filterParameters)),
        this.scopeAtomSpecs(task, atomSources.session).then(specs => compileAtomContext(this.cfg.atom, specs, this.logger, filterParameters)),
      ])),
      timer.measure("boardMs", () => omitWorkspaceLists
        ? null
        : fetchBoardWorkspaceContextItem(
            this.db, this.logger, folder.folderId, resumeContext.folderSessions, bundle ?? undefined,
          )),
      omitWorkspaceLists
        ? null
        : resolveFullRunningSessionsContext(
            this.db, this.logger, task.agentSessionId, resumeContext.runningSessions,
            bundle?.resumeContext.runningSessions, member?.visible,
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
    const [cogitoContextItem, nodeResourcesItem, assignedCardItem] = await Promise.all([
      cogitoPromise, nodeResourcesPromise, assignedCardPromise,
    ]);
    const { workingDir, maxTurns } = resolveProfileRuntimeSettings(task, this.registry);
    const prepared = assemblePreparedContext({
      ownerRestricted: Boolean(member),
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
import { replyLanguageItem } from "./reply_language.js";
