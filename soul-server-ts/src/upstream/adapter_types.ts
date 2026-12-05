import type { AgentLoginCommandHandler } from "./agent_login_commands.js";
import type { NodeGitCommandHandler } from "./node_git_commands.js";
import type { AuthorizeOrchestrationWorker } from "./task_runtime_commands.js";
import type { AgentConfigService } from "../agent_config_service.js";
import type { NewSessionAgentProfileSource } from "../agent_profile_source.js";
import type { AgentRegistry } from "../agent_registry.js";
import type { AttachmentStore } from "../attachments/file_manager.js";
import type { ClaudeAuthCommandHandler } from "../auth/claude_auth.js";
import type { ProviderUsageCommandHandler } from "../auth/provider_usage.js";
import type {
  ClaudeAccountsCommandHandler,
  ClaudeLoginCommandHandler,
} from "./claude_auth_commands.js";
import type { SessionDB } from "../db/session_db.js";
import type { McpRuntime } from "../mcp/runtime.js";
import type { ModelCatalog } from "../model_catalog.js";
import type { RealtimeBroker } from "../realtime/realtime_broker.js";
import type { TaskExecutor } from "../task/task_executor.js";
import type { TaskManager } from "../task/task_manager.js";
import type { ClaudeRuntimeScheduleCommands } from "./claude_runtime_commands.js";
import type { EventOutboxPumpTransport } from "./event_outbox_pump.js";
import type { ReleaseActivationState } from "../release/release_activation_state.js";
import type { PurposeDecisionRunner } from "../card-orchestration/purpose_runner.js";
import type { NodeResourceCollector } from "./node_resource_collector.js";
import type { PreviewContext } from "./mcp_config_commands.js";

export interface UpstreamConfig {
  url: string;
  nodeId: string;
  host: string;
  port: number;
  authBearerToken: string;
  userName: string;
  userPortraitPath: string;
  isProduction: boolean;
  runnerProcessEnabled?: boolean;
  worktreeMcpEnabled?: boolean;
  claudeAccountPoolEnabled?: boolean;
  runnerStateDir?: string;
  heartbeatIntervalMs?: number;
  heartbeatMaxMissed?: number;
  serveDrainTimeoutMs?: number;
  releaseActivationState?: ReleaseActivationState;
}

export interface UpstreamDependencies {
  mcpPreviewContext?: PreviewContext;
  agentRegistry: AgentRegistry;
  taskManager: TaskManager;
  taskExecutor: TaskExecutor;
  providerUsage: ProviderUsageCommandHandler;
  attachmentStore?: AttachmentStore;
  claudeAuth?: ClaudeAuthCommandHandler;
  claudeAccounts?: ClaudeAccountsCommandHandler;
  claudeLoginService?: ClaudeLoginCommandHandler;
  agentLoginService?: AgentLoginCommandHandler;
  nodeGitService?: NodeGitCommandHandler;
  claudeAccountPoolEnabled?: boolean;
  sessionDb?: SessionDB;
  realtimeBroker?: RealtimeBroker;
  agentConfigService?: AgentConfigService;
  reflectionRuntime?: McpRuntime;
  scheduleCommands?: ClaudeRuntimeScheduleCommands;
  modelCatalog?: Pick<ModelCatalog, "resolve" | "advertise" | "list"> & Partial<Pick<ModelCatalog, "presetSecrets">>;
  eventOutboxPump?: EventOutboxPumpTransport;
  agentProfileSource?: NewSessionAgentProfileSource;
  listLiveRunnerSessionIds?: () => Promise<string[]>;
  waitForRunnerReconciliation?: () => Promise<void>;
  reconnectPolicy?: ReconnectPolicyBoundary;
  decisionRunner?: Pick<PurposeDecisionRunner, "create" | "cancel" | "prepare">;
  authorizeOrchestrationWorker?: AuthorizeOrchestrationWorker;
  resourceCollector?: Pick<NodeResourceCollector, "collectSync" | "close">;
}

export interface ReconnectPolicyBoundary {
  readonly attempt: number;
  readonly currentDelaySeconds: number;
  reset(): void;
  wait(): Promise<void>;
}
