import type { AgentLoginService } from "../agent_login/service.js";
import type { AgentRegistry } from "../agent_registry.js";
import type { NewSessionAgentProfileSource } from "../agent_profile_source.js";
import type { FileAttachmentStore } from "../attachments/file_manager.js";
import type { ClaudeAuthService } from "../auth/claude_auth.js";
import type { ProviderUsageService } from "../auth/provider_usage.js";
import type { ClaudeAccountService } from "../claude_accounts/index.js";
import type { ClaudeLoginService } from "../claude_accounts/login_service.js";
import type { EffectiveWorkerEnv } from "./worker_runtime_config_merge.js";
import type { WorkerRuntimeConfigSource } from "./worker_runtime_config_source.js";
import type { ClaudeSessionClientRegistry } from "../engine/claude_session_client_registry.js";
import type { AntigravityCliPathResolution, CodexCliPathResolution } from "@soulstream/executable-path";
import type { McpRuntime } from "../mcp/runtime.js";
import type { McpConfigService } from "../mcp_config_service.js";
import type { ModelCatalog } from "../model_catalog.js";
import type { ModelCatalogFileStore } from "@soulstream/model-catalog/file-loader";
import type { SessionPageBindingService } from "../page/session_page_binding_service.js";
import type { RealtimeBroker } from "../realtime/realtime_broker.js";
import type { RunnerRecoveryCoordinator } from "../runner/runner_recovery_coordinator.js";
import type { RunnerRecoveryStorage } from "../runner/runner_recovery_storage.js";
import type { RunnerOrphanReaper } from "../runner/runner_orphan_reaper.js";
import type { CompletionSettlementWorker } from "../task/completion_settlement_worker.js";
import type { RunnerStateHostLock } from "../runner/runner_state_host_lock.js";
import type { SoulstreamScheduleService } from "../schedule/schedule_service.js";
import type { ServerInstance } from "../server.js";
import type { TaskManager } from "../task/task_manager.js";
import type { EventOutbox } from "../upstream/event_outbox.js";
import type { EventOutboxPump } from "../upstream/event_outbox_pump.js";
import type { EventOutboxPumpMux } from "../upstream/event_outbox_pump_mux.js";
import type { UpstreamAdapter } from "../upstream/adapter.js";
import type { SessionDB } from "../db/session_db.js";
import type { ClaudeRuntimeStartupRecovery } from "./claude_runtime_startup_recovery.js";
import type { TaskRuntimeComposition } from "./task_runtime_composition.js";
import type { NodeStallMonitor } from "./node_stall_monitor.js";
import type { ReleaseActivationState } from "../release/release_activation_state.js";
import type { WorktreeSweeper } from "../worktree/worktree_sweeper.js";

export interface WorkerCompositionParams {
  env: EffectiveWorkerEnv;
  logger: import("pino").Logger;
  /** 중앙 DB 런타임 설정 최신값. main이 띄운 조회 루프를 읽는다. */
  workerRuntimeConfigSource?: Pick<WorkerRuntimeConfigSource, "get"> & Partial<Pick<WorkerRuntimeConfigSource, "onUpdate">>;
  agentRegistry: AgentRegistry;
  mcpConfigService: McpConfigService;
  codexCliPath?: CodexCliPathResolution;
  antigravityCliPath?: AntigravityCliPathResolution;
  modelCatalog: ModelCatalog;
  /** Repo canonical catalogue store opened by main. Absent in test compositions only. */
  modelCatalogStore?: ModelCatalogFileStore;
  /** Absolute catalogue path this host advertises to runner children. */
  modelCatalogPath: string;
  agentProfileSource?: NewSessionAgentProfileSource;
  nodeStallMonitor?: Pick<
    NodeStallMonitor,
    "beginRunnerOperation" | "sqliteTransactionObserver"
  >;
  releaseActivationState: ReleaseActivationState;
}

export interface WorkerComposition extends TaskRuntimeComposition {
  db: SessionDB;
  server: ServerInstance;
  taskManager: TaskManager;
  agentRegistry: AgentRegistry;
  agentProfileSource?: NewSessionAgentProfileSource;
  attachmentStore: FileAttachmentStore;
  claudeAuth: ClaudeAuthService;
  claudeAccounts?: ClaudeAccountService;
  claudeLoginService?: ClaudeLoginService;
  agentLoginService?: AgentLoginService;
  providerUsage: ProviderUsageService;
  realtimeBroker: RealtimeBroker;
  mcpRuntime: McpRuntime;
  scheduleService: SoulstreamScheduleService;
  sessionPageBindingService: SessionPageBindingService;
  worktreeSweeper?: WorktreeSweeper;
  claudeSessionClientRegistry?: ClaudeSessionClientRegistry;
  claudeRuntimeStartupRecovery?: ClaudeRuntimeStartupRecovery;
  eventOutbox: EventOutbox;
  eventOutboxPump: EventOutboxPump;
  eventOutboxPumpMux: EventOutboxPumpMux;
  runnerRecoveryCoordinator?: RunnerRecoveryCoordinator;
  /** 완료 정산 미결 훑기. 완료 전달 v2 플래그와 무관하게 항상 있다. */
  completionSettlementWorker: CompletionSettlementWorker;
  runnerRecoveryStorage?: RunnerRecoveryStorage;
  runnerOrphanReaper?: RunnerOrphanReaper;
  runnerStateHostOwnership?: RunnerStateHostLock;
  upstreamRegistrationReady: Promise<void>;
  createUpstreamAdapter(): UpstreamAdapter;
}
