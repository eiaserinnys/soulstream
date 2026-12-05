import { homedir } from "node:os";

import { WorkspaceService, registerWorkspaceService } from "../workspace/workspace_service.js";
import type { Logger } from "pino";

import type { AgentLoginCommandHandler } from "../upstream/agent_login_commands.js";
import { NodeGitService } from "../node_git/node_git_service.js";
import { runBoundedProcess } from "../worktree/worktree_process.js";
import type { AuthorizeOrchestrationWorker } from "../upstream/task_runtime_commands.js";
import type { AgentConfigService } from "../agent_config_service.js";
import type { FileAttachmentStore } from "../attachments/file_manager.js";
import type { ClaudeAuthService } from "../auth/claude_auth.js";
import type { ProviderUsageCommandHandler } from "../auth/provider_usage.js";
import type {
  ClaudeAccountsCommandHandler,
  ClaudeLoginCommandHandler,
} from "../upstream/claude_auth_commands.js";
import type { SessionDB } from "../db/session_db.js";
import type { McpRuntime } from "../mcp/runtime.js";
import type { ModelCatalog } from "../model_catalog.js";
import type { RealtimeBroker } from "../realtime/realtime_broker.js";
import type { RunnerRecoveryCoordinator } from "../runner/runner_recovery_coordinator.js";
import type { RunnerRegistrationScanCache } from "../runner/runner_registration_scan_cache.js";
import type { SoulstreamScheduleService } from "../schedule/schedule_service.js";
import type { TaskExecutor } from "../task/task_executor.js";
import type { TaskManager } from "../task/task_manager.js";
import { UpstreamAdapter } from "../upstream/adapter.js";
import { summarizePayloadForLog } from "../upstream/log_payload_summary.js";
import { NodeResourceCollector } from "../upstream/node_resource_collector.js";
import type { EventOutboxPumpMux } from "../upstream/event_outbox_pump_mux.js";
import {
  composeRunnerReconciliationReporter,
  type RunnerProcessComposition,
} from "./runner_process_composition.js";
import type { WorkerCompositionParams } from "./worker_composition_types.js";
import type { PurposeDecisionRunner } from "../card-orchestration/purpose_runner.js";
import type { SessionIsolationComposition } from "./session_isolation_composition.js";
import { loadBundledIsolationPolicy } from "../security/session_isolation_policy.js";
import { ISOLATION_POLICY_UNAVAILABLE } from "../security/session_execution_policy.js";

/** 중앙 문서가 없는 enforce 노드에서도 미리보기는 번들 일반 규칙으로 답한다. */
function previewLocalMcpPolicy(sessionIsolation: SessionIsolationComposition | undefined) {
  try {
    if (sessionIsolation) return sessionIsolation.runtime.policySource.get().policy.localMcp;
  } catch (error) {
    if ((error as { code?: unknown }).code !== ISOLATION_POLICY_UNAVAILABLE) throw error;
  }
  return loadBundledIsolationPolicy().policy.localMcp;
}

/**
 * Broadcast gate shared by the session broadcaster and outbox pipeline: sends
 * only after the upstream adapter exists, and reports the early drop instead of
 * failing the caller.
 */
export function createBroadcasterSend(
  currentAdapter: () => UpstreamAdapter | null,
  logger: Logger,
): (data: unknown) => Promise<void> {
  return async (data: unknown): Promise<void> => {
    const adapter = currentAdapter();
    if (!adapter) {
      logger.warn(
        summarizePayloadForLog(data),
        "broadcast send called before UpstreamAdapter ready",
      );
      return;
    }
    await adapter.sendBroadcast(data);
  };
}

interface WorkerUpstreamCompositionParams {
  sessionIsolation?: SessionIsolationComposition;
  worker: WorkerCompositionParams;
  taskManager: TaskManager;
  taskExecutor: TaskExecutor;
  attachmentStore: FileAttachmentStore;
  claudeAuth: ClaudeAuthService;
  claudeAccounts?: ClaudeAccountsCommandHandler;
  claudeLoginService?: ClaudeLoginCommandHandler;
  agentLoginService?: AgentLoginCommandHandler;
  providerUsage: ProviderUsageCommandHandler;
  sessionDb: SessionDB;
  realtimeBroker: RealtimeBroker;
  agentConfigService: AgentConfigService;
  reflectionRuntime: McpRuntime;
  scheduleCommands: SoulstreamScheduleService;
  modelCatalog: ModelCatalog;
  eventOutboxPump: EventOutboxPumpMux;
  runnerProcess: RunnerProcessComposition | undefined;
  runnerRecoveryCoordinator: RunnerRecoveryCoordinator | undefined;
  runnerRegistrationScanCache: RunnerRegistrationScanCache;
  decisionRunner?: Pick<PurposeDecisionRunner, "create" | "cancel" | "prepare">;
  authorizeOrchestrationWorker?: AuthorizeOrchestrationWorker;
}

export function composeWorkerUpstreamAdapter({
  sessionIsolation,
  worker,
  taskManager,
  taskExecutor,
  attachmentStore,
  claudeAuth,
  claudeAccounts,
  claudeLoginService,
  agentLoginService,
  providerUsage,
  sessionDb,
  realtimeBroker,
  agentConfigService,
  reflectionRuntime,
  scheduleCommands,
  modelCatalog,
  eventOutboxPump,
  runnerProcess,
  runnerRecoveryCoordinator,
  runnerRegistrationScanCache,
  decisionRunner,
  authorizeOrchestrationWorker,
}: WorkerUpstreamCompositionParams): UpstreamAdapter {
  const { env, logger, agentRegistry, agentProfileSource } = worker;
  registerWorkspaceService(reflectionRuntime, new WorkspaceService(agentRegistry, reflectionRuntime.worktreeService));
  return new UpstreamAdapter(
    {
      url: env.SOULSTREAM_UPSTREAM_URL,
      nodeId: env.SOULSTREAM_NODE_ID,
      host: env.HOST,
      port: env.PORT,
      authBearerToken: env.AUTH_BEARER_TOKEN,
      userName: env.DASH_USER_NAME,
      userPortraitPath: env.DASH_USER_PORTRAIT,
      isProduction: env.ENVIRONMENT === "production",
      runnerProcessEnabled: env.SOUL_RUNNER_PROCESS_ENABLED,
      worktreeMcpEnabled: env.WORKTREE_MCP_ENABLED,
      claudeAccountPoolEnabled: env.CLAUDE_ACCOUNT_POOL_ENABLED,
      ...(env.SOUL_RUNNER_STATE_DIR
        ? { runnerStateDir: env.SOUL_RUNNER_STATE_DIR }
        : {}),
      releaseActivationState: worker.releaseActivationState,
    },
    logger,
    {
      agentRegistry,
      resourceCollector: new NodeResourceCollector({ diskPath: process.cwd() }),
      taskManager,
      taskExecutor,
      attachmentStore,
      claudeAuth,
      ...(claudeAccounts ? { claudeAccounts } : {}),
      ...(claudeLoginService ? { claudeLoginService } : {}),
      ...(agentLoginService ? { agentLoginService } : {}),
      nodeGitService: new NodeGitService({
        nodeId: env.SOULSTREAM_NODE_ID,
        homeDir: homedir(),
        projectsRoot: env.WORKTREE_PROJECTS_ROOT ?? null,
        env: process.env,
        processRunner: runBoundedProcess,
      }),
      claudeAccountPoolEnabled: env.CLAUDE_ACCOUNT_POOL_ENABLED,
      providerUsage,
      sessionDb,
      realtimeBroker,
      agentConfigService,
      reflectionRuntime,
      mcpPreviewContext: { nodeId: env.SOULSTREAM_NODE_ID, codexMode: env.CODEX_ADAPTER_MODE,
        isolationEnabled: sessionIsolation !== undefined,
        localMcpPolicy: () => previewLocalMcpPolicy(sessionIsolation) },
      scheduleCommands,
      modelCatalog,
      eventOutboxPump,
      ...composeRunnerReconciliationReporter(
        env,
        runnerProcess?.runtimeFactory,
        runnerRecoveryCoordinator,
        logger,
        worker.nodeStallMonitor,
        runnerProcess?.recoveryStorage,
        runnerRegistrationScanCache,
      ),
      ...(agentProfileSource ? { agentProfileSource } : {}),
      ...(decisionRunner ? { decisionRunner } : {}),
      ...(authorizeOrchestrationWorker ? { authorizeOrchestrationWorker } : {}),
    },
  );
}
