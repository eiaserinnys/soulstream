import { readCodexIdentity } from "../auth/codex_account_identity.js";
import { sanitizeCodexEnv } from "../engine/codex_env.js";
import type { Logger } from "pino";
import { selectTaskAccount } from "../runner/runner_process_runtime_factory.js";
import { hostMessages } from "../security/host_access.js";
import { fetchOrchResponse } from "../control_plane/persistence_host_transport.js";
import { buildRunnerChildProcessEnv, buildWorkerProcessEnv } from "./worker_process_env.js";
import { readAtomRule } from "../context/atom_rules.js";
import { startupScope } from "../mcp/worker_scope.js";
import path from "node:path";
import { antigravityEnvironment } from "../engine/antigravity_env.js";
import { composeAgentLoginService } from "../agent_login/index.js";
import { FileAttachmentStore } from "../attachments/file_manager.js";
import { codexHomeDir, ProviderUsageService } from "../auth/provider_usage.js";
import { CatalogService } from "../catalog/catalog_service.js";
import { FlatFolderContentHostClient } from "../catalog/flat_folder_content_host_client.js";
import { DEFAULT_COGITO_CONTEXT_LIMITS } from "../context/cogito_context.js";
import { ExecutionContextBuilder } from "../context/context_builder.js";
import { resolveDashboardAuthEnabled } from "../context/dashboard_http_auth.js";
import { createAssignedCardSnapshotRecorder } from "../context/assigned_card_snapshot_recorder.js";
import { createPersistentJevObserver } from "../context/persistent_jev_observer.js";
import { DefaultPageContextAssembler } from "../context/page_context_assembler.js";
import { HostPageContextRepository } from "../context/page_context_repository.js";
import { AncestorPageContextResolver } from "../context/page_context_resolver.js";
import { SessionMutationHostClient } from "../control_plane/persistence_host_clients.js";
import { EventPersistence } from "../db/event_persistence.js";
import { SessionDB } from "../db/session_db.js";
import { composeLlmRoute } from "../llm/compose.js";
import { buildOrchProxyConfig } from "../mcp/orch_proxy.js";
import type { McpRuntime } from "../mcp/runtime.js";
import { subscribeModelCatalogReannounce } from "../model_catalog.js";
import { RealtimeBroker } from "../realtime/realtime_broker.js";
import { FolderService } from "../folder/folder_service.js";
import { FolderHostClient } from "../folder/folder_host_client.js";
import { PageYjsHostClient } from "../page/page_host_client.js";
import { SessionLegacyProjection, SessionPageBindingService } from "../page/session_page_binding_service.js";
import { SoulstreamScheduleService } from "../schedule/schedule_service.js";
import { ScheduleHostClient } from "../schedule/schedule_host_client.js";
import { buildServer } from "../server.js";
import { TaskEngineEventPublisher } from "../task/task_engine_event_publisher.js";
import { redeliverStoredDeliveryContent } from "../task/delivery_row_intervention.js";
import { TransientEventLogAggregator } from "../task/transient_event_log_aggregator.js";
import { TaskManager } from "../task/task_manager.js";
import { bindWorkerConcurrencyLimitReannounce, registerWorkerNodeConcurrencyGate } from "./node_concurrency_wiring.js";
import { SessionBroadcaster } from "../upstream/session_broadcaster.js";
import { UpstreamAdapter } from "../upstream/adapter.js";
import { EventOutbox } from "../upstream/event_outbox.js";
import { EventOutboxPump } from "../upstream/event_outbox_pump.js";
import { EventOutboxPumpMux } from "../upstream/event_outbox_pump_mux.js";
import { RunnerRegistrationScanCache } from "../runner/runner_registration_scan_cache.js";
import { composeTaskRuntime, createWorkerAttachmentRuntime, type TaskRuntimeComposition } from "./task_runtime_composition.js";
import { WORKER_NOTIFICATION_ACCESS_POLICY, WORKER_TURN_START_ACCESS_POLICY, readWorkerTurnAccess } from "./worker_turn_access.js";
import type { SessionDeliveryRow } from "@soulstream/wire-schema/session-delivery";
import { composeClaudeRuntime, composeClaudeAccountServices, composeQueuedDeliveryStartupRecovery, createClaudeForegroundRegistry } from "./claude_runtime_composition.js";
import { composeClaudeLoginService, seedLegacyClaudeAccount } from "./claude_login_runtime_composition.js";
import { createDetachedClaudeEventBridge } from "./detached_claude_event_bridge.js";
import { createEngineFactory } from "./engine_factory.js";
import { backgroundLifecycleObserver, composeRunnerOrphanReaper, composeRunnerProcessRuntime, composeRunnerRecoveryCoordinator } from "./runner_process_composition.js";
import { invalidateEnvMaskScanRoot } from "../runner/session_filesystem_masks.js";
import { composeCentralSessionIsolation } from "./session_isolation_central_composition.js"; import { composeCompletionSettlement } from "./completion_settlement_composition.js";
import { configureWorkerPersistenceHosts } from "./persistence_host_composition.js";
import { resolveNodeServicesObservation } from "../mcp/node_services_observation_config.js";
import type { WorkerComposition, WorkerCompositionParams } from "./worker_composition_types.js";
import { composeWorkerUpstreamAdapter, createBroadcasterSend } from "./worker_upstream_composition.js";
import { buildMcpServerOptions } from "./mcp_server_options.js";
import { composeWorktreeService, composeWorktreeSweeper, resolveWorktreeWorkspace } from "./worktree_runtime_composition.js";
import { listActiveTaskWorkspaceDirs } from "./task_active_workspace_dirs.js";
export type { WorkerComposition, WorkerCompositionParams } from "./worker_composition_types.js";
export function createNotificationScopeResolver(
  config: ReturnType<typeof buildOrchProxyConfig>,
  logger: Pick<Logger, "warn" | "info">,
  identity?: () => Promise<string>,
) {
  return async (sessionId: string, deliveryId: string) => {
    const decision = await readWorkerTurnAccess(
      config, sessionId, [deliveryId], WORKER_NOTIFICATION_ACCESS_POLICY, { logger, readCodexIdentity: identity },
    );
    return decision.scopedSteering === true || decision.deniedDeliveryIds?.includes(deliveryId) === true;
  };
}

export async function composeWorkerRuntime(params: WorkerCompositionParams): Promise<WorkerComposition> {
  const { env, logger, agentRegistry, mcpConfigService, codexCliPath, antigravityCliPath, agentProfileSource } = params;
  const modelCatalog = params.modelCatalog;
  const identity = () => readCodexIdentity(codexHomeDir(process.env), sanitizeCodexEnv(buildWorkerProcessEnv(env, process.env)), env.CODEX_API_KEY);
  let upstreamAdapter: UpstreamAdapter | null = null;
  subscribeModelCatalogReannounce({ store: modelCatalog.presetSecrets, logger, currentAdapter: () => upstreamAdapter });
  if (params.modelCatalogStore) {
    subscribeModelCatalogReannounce({ store: params.modelCatalogStore, logger, currentAdapter: () => upstreamAdapter });
  }
  const { claudeAuth, claudeAccounts } = composeClaudeAccountServices(env, logger);
  if (claudeAccounts) await seedLegacyClaudeAccount({ env, accounts: claudeAccounts, claudeAuth, logger });
  const claudeLoginService = claudeAccounts ? composeClaudeLoginService({ accounts: claudeAccounts, claudeAuth, logger }) : undefined;
  const agentLoginService = composeAgentLoginService({ logger, codexCliPath: env.CODEX_CLI_PATH, antigravityCliPath: env.AGY_CLI_PATH, fetchUsage: (provider) => providerUsage.fetchProvider(provider) });
  const providerUsage = new ProviderUsageService({
    claudeAuth, claudeAccounts, modelCatalog, logger, enabledBackends: env.SOULSTREAM_BACKENDS, readCodexIdentity: identity, codexHome: codexHomeDir(process.env), opencodeGo: { apiKey: env.opencodeGoApiKey },
    antigravity: {
      cliPath: antigravityCliPath?.path,
      environment: antigravityEnvironment(process.env),
      // In-process workers still need a writable directory for the CLI log.
      stateDirectory: env.SOUL_RUNNER_STATE_DIR ?? env.EVENT_OUTBOX_DIR, loginActivity: agentLoginService.activity,
    },
  });
  const eventOutbox = await EventOutbox.open(env.EVENT_OUTBOX_DIR);
  const eventOutboxPump = new EventOutboxPump(eventOutbox, (error) => {
    logger.error({ err: error }, "Durable event outbox pump failed");
  }, {
    onQuarantine: (result) => {
      logger.warn({
        path: result.path,
        sourceSeq: result.sourceSeq,
        sessionId: result.sessionId,
        code: result.code,
        attempts: result.attempts,
      }, "Durable event outbox head quarantined after repeated rejection");
    },
  });
  const eventOutboxPumpMux = new EventOutboxPumpMux(eventOutboxPump);
  const db = new SessionDB();
  const broadcaster = new SessionBroadcaster(createBroadcasterSend(() => upstreamAdapter, logger), agentRegistry, env.SOULSTREAM_NODE_ID);
  const persistence = new EventPersistence(
    logger,
    eventOutbox,
    eventOutboxPump,
  );
  const transientEventLogAggregator = new TransientEventLogAggregator(logger);
  const realtimeBroker = new RealtimeBroker({
    agentRegistry,
    db,
    persistence,
    broadcaster,
    logger,
    processEnv: buildWorkerProcessEnv(env, process.env),
    modelCatalog,
  });
  const orchProxyConfig = buildOrchProxyConfig(env), attachmentRuntime = createWorkerAttachmentRuntime(env, orchProxyConfig, persistence);
  const orchHostClientDeps = { orch: orchProxyConfig, logger };
  const observePersistentResume = createPersistentJevObserver({
    orch: orchProxyConfig,
    persistence,
    logger,
  });
  const sessionMutations = new SessionMutationHostClient(orchHostClientDeps);
  const sessionDeliveryHost = configureWorkerPersistenceHosts(db, orchHostClientDeps);
  const boardYjsAuth = {
    authBearerToken: env.AUTH_BEARER_TOKEN,
    environment: env.ENVIRONMENT,
    dashboardAuthEnabled: resolveDashboardAuthEnabled(env),
    jwtSecret: env.JWT_SECRET,
  };
  const folderContentHost = new FlatFolderContentHostClient(orchHostClientDeps);
  db.configureFolderContentHost(folderContentHost);
  logger.info(
    { nodeId: env.SOULSTREAM_NODE_ID },
    "Folder content delegated to orchestrator",
  );
  const sessionPageBindingHost = db.sessionPageBindings();
  const pageHost = new PageYjsHostClient(orchHostClientDeps);
  const folderHost = new FolderHostClient(orchHostClientDeps);
  db.configureFolderHost(folderHost);
  const sessionPageBindingService = new SessionPageBindingService({
    nodeId: env.SOULSTREAM_NODE_ID,
    repository: sessionPageBindingHost,
    pageHost,
    legacyProjection: new SessionLegacyProjection(db, folderHost),
    logger,
  });
  sessionPageBindingService.start();
  const pageContextResolver = new AncestorPageContextResolver(
    new HostPageContextRepository(sessionPageBindingHost, pageHost),
    new DefaultPageContextAssembler(),
    logger,
  );
  const nodeContextConfig = { baseUrl: orchProxyConfig.baseUrl, headers: orchProxyConfig.headers, ...DEFAULT_COGITO_CONTEXT_LIMITS };
  const atom = {
    get enabled() {
      return params.workerRuntimeConfigSource?.get()?.atom.enabled ?? Boolean(env.ATOM_ENABLED);
    },
    get serverUrl() {
      return params.workerRuntimeConfigSource?.get()?.atom.serverUrl ?? env.ATOM_SERVER_URL ?? "";
    },
    resolveApiKey: () => params.mcpConfigService.resolveAtomInstructionKey(),
    get ruleRootIds() {
      return params.workerRuntimeConfigSource?.get()?.atom.ruleRootIds ?? env.ATOM_RULE_ROOT_IDS;
    },
  };
  const contextBuilder = new ExecutionContextBuilder(
    db,
    agentRegistry,
    {
      nodeId: env.SOULSTREAM_NODE_ID,
      ownerScope: (id, startup) => startupScope(orchProxyConfig, env.SOULSTREAM_NODE_ID, id, startup),
      captureAssignedCardContext: createAssignedCardSnapshotRecorder(persistence, logger),
      atom,
      cogito: nodeContextConfig,
      nodeResources: nodeContextConfig,
    },
    logger,
    pageContextResolver,
  );
  const detachedClaudeEventPublisher = env.CLAUDE_SESSION_RUNTIME_V2_ENABLED
    ? new TaskEngineEventPublisher({
        broadcaster, logger, persistence, transientEventLogAggregator,
      })
    : undefined;
  let taskRuntime!: TaskRuntimeComposition, taskManager!: TaskManager;
  let worktreeService: ReturnType<typeof composeWorktreeService>;
  const publishDetachedClaudeEvent = createDetachedClaudeEventBridge({
    logger,
    findTask: (sessionId) => taskManager.getTask(sessionId),
    loadTask: (sessionId) => taskManager.hydrateRunnerRecoveryTask(sessionId),
    getPublisher: () => detachedClaudeEventPublisher,
    collectDetached: (task, payload) => taskRuntime.claudeRuntimeTaskFollowup.collectDetached(task, payload),
    terminateAfterFatalEngineError: (task, message) => taskRuntime.taskExecutor.terminateAfterFatalEngineError(task, message).then(() => undefined),
  });
  const queuedRecoveryParams = {
    db, agentRegistry, modelCatalog,
    runnerStateDirectory: env.SOUL_RUNNER_STATE_DIR,
    sourceNode: env.SOULSTREAM_NODE_ID, logger,
    resolveWorktreeWorkspace: (worktreeId: string) => resolveWorktreeWorkspace(worktreeService, worktreeId),
    redeliverContent: (row: SessionDeliveryRow) => redeliverStoredDeliveryContent(row, taskManager, taskRuntime.onResume),
    getTask: (sessionId: string) => taskManager.getTask(sessionId),
  };
  const claudeRuntime = env.CLAUDE_SESSION_RUNTIME_V2_ENABLED
    ? await composeClaudeRuntime({
        enabled: true,
        ...queuedRecoveryParams,
        getModelCatalog: () => modelCatalog.snapshot(),
        idleTtlMs: env.CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS, maxEntries: env.CLAUDE_SESSION_RUNTIME_MAX_ENTRIES,
        turnInactivityTimeoutMs: env.CLAUDE_SESSION_RUNTIME_TURN_TIMEOUT_MS,
        ...(claudeAccounts ? { claudeAccountTurnPort: claudeAccounts } : {}),
        detachedEventSink: async (sessionId, event) => {
          const collectDetached = await publishDetachedClaudeEvent(sessionId, event);
          await collectDetached();
        },
      })
    : {};
  const claudeSessionClientRegistry = claudeRuntime.registry ?? createClaudeForegroundRegistry({
    ...(claudeAccounts ? { claudeAccountTurnPort: claudeAccounts } : {}),
    idleTtlMs: env.CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS,
    maxEntries: env.CLAUDE_SESSION_RUNTIME_MAX_ENTRIES,
    logger,
    getModelCatalog: () => modelCatalog.snapshot(),
  });
  const claudeRuntimeStartupRecovery = claudeRuntime.startupRecovery
    ?? composeQueuedDeliveryStartupRecovery(queuedRecoveryParams);
  taskManager = new TaskManager(
    env.SOULSTREAM_NODE_ID, db, broadcaster, logger,
    persistence,
    contextBuilder,
    agentRegistry,
    folderHost,
    sessionPageBindingService,
    env.CLAUDE_SESSION_RUNTIME_V2_ENABLED,
    claudeSessionClientRegistry,
    modelCatalog,
    sessionMutations,
    observePersistentResume, attachmentRuntime.taskRuntime.prepareAttachmentInput,
    createNotificationScopeResolver(orchProxyConfig, logger, identity),
    () => claudeRuntimeStartupRecovery.isQueuedDeliveryRecoveryComplete(),
  );
  registerWorkerNodeConcurrencyGate(taskManager, agentRegistry, env.MAX_CONCURRENT_SESSIONS, params.workerRuntimeConfigSource);
  worktreeService = composeWorktreeService(env, orchHostClientDeps,
    () => listActiveTaskWorkspaceDirs(taskManager.listTasks(), (profileId) => agentRegistry.get(profileId)?.workspace_dir),
    () => { const projectsRoot = env.WORKTREE_PROJECTS_ROOT; if (projectsRoot) invalidateEnvMaskScanRoot(projectsRoot); });
  const worktreeSweeper = composeWorktreeSweeper(worktreeService, logger, env.WORKTREE_PROJECTS_ROOT,
    () => agentRegistry.list().map(profile => profile.workspace_dir), orchHostClientDeps,
    () => params.workerRuntimeConfigSource?.get()?.node.unitFolderSweepEnabled ?? env.UNIT_FOLDER_SWEEP_ENABLED);
  const sessionIsolation = await composeCentralSessionIsolation({ env, logger, worktreeService, mcpConfigService, codexCliPath, agentRegistry });
  const nodeServicesObservation = resolveNodeServicesObservation(env);
  db.configureScheduleHost(new ScheduleHostClient(orchHostClientDeps));
  const scheduleService = new SoulstreamScheduleService(db.schedules(), broadcaster, persistence, logger);
  const turnAccess = (sessionId: string) =>
    readWorkerTurnAccess(orchProxyConfig, sessionId, [], WORKER_TURN_START_ACCESS_POLICY, { logger });
  const engineFactory = createEngineFactory({
    env,
    logger,
    codexCliPath,
    antigravityCliPath,
    antigravityProcessEnv: buildWorkerProcessEnv(env, process.env),
    codexProcessEnv: buildWorkerProcessEnv(env, process.env),
    buildClaudeProcessEnv: () => claudeAuth.buildProcessEnv(buildWorkerProcessEnv(env, process.env)), hostAuthBearerToken: env.AUTH_BEARER_TOKEN,
    ...(claudeAccounts ? { claudeAccountTurnPort: {
      select: async input => {
        const task = taskManager.getTask(input.session_id);
        if (!task) throw new Error(hostMessages().hostUnavailable);
        return selectTaskAccount(claudeAccounts, task, input, turnAccess, false);
      },
      reject: input => claudeAccounts.reject(input),
      release: input => claudeAccounts.release(input),
      reportAuthFailure: input => claudeAccounts.reportAuthFailure(input),
    } } : {}),
    mcpConfigService,
    getModelCatalog: () => modelCatalog.snapshot(),
    claudeSessionClientRegistry,
  });
  const runnerProcess = await composeRunnerProcessRuntime(env.SOUL_RUNNER_PROCESS_ENABLED, {
    env, logger, mcpConfigService, codexCliPath, antigravityCliPath,
    ...(params.nodeStallMonitor ? { nodeStallMonitor: params.nodeStallMonitor } : {}),
    turnAccess,
    pumpMux: eventOutboxPumpMux,
    claudeAccounts,
    producedAttachments: attachmentRuntime.mcpRuntime.producedAttachments,
    buildChildProcessEnv: () => buildRunnerChildProcessEnv(
      claudeAuth.buildProcessEnv(buildWorkerProcessEnv(env, process.env)),
      env,
    ), publishDetachedClaudeEvent,
    observeClaudeRuntime: backgroundLifecycleObserver(claudeRuntime.backgroundLifecycle),
    releaseManifest: params.releaseActivationState.manifest,
    modelCatalogPath: params.modelCatalogPath,
    isolationHost: sessionIsolation?.host,
  });
  params.releaseActivationState.markPrewarmed({
    host: "verified",
    runner: "verified",
    env: "verified",
    executable: "verified",
  });
  taskRuntime = composeTaskRuntime({
    turnAccessOptions: { readCodexIdentity: identity },
    env,
    db,
    logger,
    agentRegistry,
    taskManager,
    engineFactory,
    modelCatalog,
    contextBuilder,
    persistence,
    broadcaster,
    scheduleService,
    providerUsage, ...attachmentRuntime.taskRuntime,
    orchProxyConfig,
    transientEventLogAggregator,
    ...(claudeRuntime.transcriptReceipt
      ? { claudeTranscriptReceipt: claudeRuntime.transcriptReceipt }
      : {}),
    ...(runnerProcess ? { runnerProcessFactory: runnerProcess.runtimeFactory } : {}),
    ...(worktreeService ? { worktreeResolver: worktreeService } : {}),
    sessionMutations,
    sessionIsolation,
  });
  taskManager.setCompletionNotifier(taskRuntime.completionNotifier);
  const settlement = composeCompletionSettlement({ env, logger, db, eventOutbox, completionNotifier: taskRuntime.completionNotifier, scheduleService });
  const runnerRegistrationScanCache = new RunnerRegistrationScanCache();
  const runnerRecoveryCoordinator = await composeRunnerRecoveryCoordinator({
    scanCache: runnerRegistrationScanCache,
    hasPendingRunnerSettlement: settlement.hasPendingRunnerSettlement,
    env,
    runnerProcessFactory: runnerProcess?.runtimeFactory,
    releaseGarbageCollector: runnerProcess?.releaseGarbageCollector,
    sessionGarbageCollector: runnerProcess?.sessionGarbageCollector,
    closedTailDrainer: runnerProcess?.closedTailDrainer,
    taskManager,
    taskExecutor: taskRuntime.taskExecutor,
    readCentralSession: (sessionId) => db.getSession(sessionId),
    logger,
    ...(params.nodeStallMonitor ? { nodeStallMonitor: params.nodeStallMonitor } : {}),
    ...(claudeRuntime.backgroundLifecycle
      ? {
        terminalizeClaudeBackgroundTasks: (sessionId, execution) =>
          claudeRuntime.backgroundLifecycle!.terminalizeDeadRunner(sessionId, execution),
        terminalizeOrphanedClaudeBackgroundTasks: (params) =>
          claudeRuntime.backgroundLifecycle!.terminalizeOrphanedForNode(params),
        completionNotifier: taskRuntime.completionNotifier,
      }
      : {}),
    ...(runnerProcess ? { recoveryStorage: runnerProcess.recoveryStorage } : {}),
  });
  settlement.wireTerminationCleanup({ owners: [taskManager, taskRuntime.taskExecutor], retireRejectedRegistration: runnerRecoveryCoordinator && (async (task, id) => await runnerRecoveryCoordinator.retireRejectedTerminalRegistration(task, id)), forgetTask: (task) => taskManager.forgetRunnerRecoveryTask(task) });
  db.configureFolderReader(new FolderService(orchHostClientDeps));
  const catalogService = new CatalogService(
    db,
    broadcaster,
    folderContentHost,
  );
  const llm = composeLlmRoute({ env, db, taskManager, persistence, broadcaster, logger });
  const mcpRuntime: McpRuntime = {
    async getSessionOwnerAdmin(sessionId) {
      const path = `/api/agent-profiles/runtime?turn_session=${encodeURIComponent(sessionId)}`;
      const response = await fetchOrchResponse(orchProxyConfig, "GET", path, undefined, { timeoutMs: 2000 });
      if (!response.ok) return undefined;
      const decision = await response.json() as { nonAdminOwner?: boolean; adminOwnerEmail?: unknown };
      if (decision.nonAdminOwner !== false) return undefined;
      return typeof decision.adminOwnerEmail === "string" ? { email: decision.adminOwnerEmail } : {};
    },
    readAtomRule: id => readAtomRule(atom, id, logger),
    ...attachmentRuntime.mcpRuntime,
    nodeId: env.SOULSTREAM_NODE_ID,
    agentsConfigPath: path.resolve(env.AGENTS_CONFIG_PATH),
    effectiveEnv: env,
    db,
    taskManager,
    taskExecutor: taskRuntime.taskExecutor,
    onResume: taskRuntime.onResume,
    ...(claudeRuntime.childCompletionConsumption
      ? { childCompletionConsumption: claudeRuntime.childCompletionConsumption }
      : {}),
    agentRegistry,
    ...(agentProfileSource ? { agentProfileSource } : {}),
    mcpConfigService,
    catalogService,
    modelCatalog,
    logger,
    orch: orchProxyConfig,
    messageOutbox: eventOutbox,
    chatUiPublisher: {
      publish: async (sessionId, event, registrationId) => {
        const { eventId } = await persistence.enqueueEventAndWaitForSessionAck(
          sessionId,
          event,
          undefined,
          registrationId,
        );
        return { eventId };
      },
    },
    ...(worktreeService ? { worktreeService } : {}),
    ...(nodeServicesObservation ? { nodeServicesObservation } : {}),
  };
  const attachmentStore = new FileAttachmentStore(env.INCOMING_FILE_DIR, logger);
  const server = await buildServer({
    host: env.HOST,
    port: env.PORT,
    nodeId: env.SOULSTREAM_NODE_ID,
    logger,
    releaseActivationState: params.releaseActivationState,
    upstreamStatus: () => upstreamAdapter?.upstreamStatus() ?? { connected: false, last_error: null },
    mcp: buildMcpServerOptions(env, mcpRuntime),
    notificationDlq: { notifications: sessionDeliveryHost.notifications },
    cogito: { runtime: mcpRuntime },
    llm,
    boardItem: { service: catalogService, auth: boardYjsAuth },
    markdownDocument: { service: catalogService, auth: boardYjsAuth },
  });
  const createUpstreamAdapter = (): UpstreamAdapter => {
    if (upstreamAdapter) throw new Error("UpstreamAdapter already composed");
    upstreamAdapter = composeWorkerUpstreamAdapter({
      worker: params,
      sessionIsolation,
      taskManager,
      taskExecutor: taskRuntime.taskExecutor,
      providerUsage,
      attachmentStore,
      claudeAuth,
      claudeAccounts,
      claudeLoginService,
      agentLoginService,
      sessionDb: db,
      realtimeBroker,
      reflectionRuntime: mcpRuntime,
      scheduleCommands: scheduleService,
      modelCatalog,
      eventOutboxPump: eventOutboxPumpMux,
      runnerProcess,
      runnerRecoveryCoordinator,
      runnerRegistrationScanCache,
    });
    agentProfileSource?.subscribe?.(() => {
      void upstreamAdapter?.reannounceAgentCatalog().catch((err: unknown) => {
        logger.warn({ err }, "Agent profile catalog reannounce failed");
      });
    });
    bindWorkerConcurrencyLimitReannounce(params.workerRuntimeConfigSource, () => upstreamAdapter?.reannounceAgentCatalog(), (err) => logger.warn({ err }, "Node concurrency limit reannounce failed"));
    // First poll waits for the adapter so reloads reannounce against a live registration.
    params.modelCatalogStore?.start();
    return upstreamAdapter;
  };
  return {
    ...taskRuntime,
    db,
    server,
    taskManager,
    agentRegistry,
    ...(agentProfileSource ? { agentProfileSource } : {}),
    attachmentStore,
    claudeAuth,
    ...(claudeAccounts ? { claudeAccounts } : {}),
    ...(claudeLoginService ? { claudeLoginService } : {}),
    agentLoginService, providerUsage,
    realtimeBroker,
    mcpRuntime,
    scheduleService,
    sessionPageBindingService,
    ...(worktreeSweeper ? { worktreeSweeper } : {}),
    claudeSessionClientRegistry,
    claudeRuntimeStartupRecovery,
    eventOutbox,
    eventOutboxPump,
    eventOutboxPumpMux,
    ...(runnerRecoveryCoordinator ? { runnerRecoveryCoordinator } : {}),
    completionSettlementWorker: settlement.worker,
    ...composeRunnerOrphanReaper({ runnerProcess, logger, intervalMs: env.SOUL_RUNNER_REAPER_INTERVAL_MS }),
    ...(runnerProcess ? { runnerStateHostOwnership: runnerProcess.hostOwnership } : {}),
    ...(runnerProcess ? { runnerRecoveryStorage: runnerProcess.recoveryStorage } : {}),
    upstreamRegistrationReady: params.releaseActivationState.waitUntilReady(),
    createUpstreamAdapter,
  };
}
