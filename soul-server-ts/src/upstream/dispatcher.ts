import { AgentLoginCommands, type AgentLoginCommandHandler } from "./agent_login_commands.js";
import { NodeGitCommands, type NodeGitCommandHandler } from "./node_git_commands.js";
import { createNodeGitCommandFamily } from "./node_git_command_family.js";
import { McpConfigCommands, type PreviewContext } from "./mcp_config_commands.js";
import { createMcpConfigCommandFamily } from "./mcp_config_command_family.js";
import { ContextPreviewCommands } from "./context_preview_commands.js";
import { createContextPreviewCommandFamily } from "./context_preview_command_family.js";
import type { AtomFetchConfig } from "../context/atom_context.js";
import { CentralMcpNotSyncedError } from "../mcp_central/state.js";
import { type AuthorizeOrchestrationWorker, TaskRuntimeCommands } from "./task_runtime_commands.js";
import type { Logger } from "pino";

import type { AgentRegistry } from "../agent_registry.js";
import type { ClaudeAuthCommandHandler } from "../auth/claude_auth.js";
import {
  ProviderUsageService,
  type ProviderUsageCommandHandler,
} from "../auth/provider_usage.js";
import {
  FileAttachmentStore,
  type AttachmentStore,
} from "../attachments/file_manager.js";
import { createAttachmentSourceReader } from "../attachments/source_file_reader.js";
import type { TaskExecutor } from "../task/task_executor.js";
import type { TaskManager } from "../task/task_manager.js";
import type { SessionDB } from "../db/session_db.js";
import type { McpRuntime } from "../mcp/runtime.js";
import type { ModelCatalog } from "../model_catalog.js";
import type { NewSessionAgentProfileSource } from "../agent_profile_source.js";
import type { RealtimeBroker } from "../realtime/realtime_broker.js";
import { AttachmentCommands } from "./attachment_commands.js";
import { workspaceServiceFor } from "../workspace/workspace_service.js";
import { createWorkspaceCommandFamily } from "./workspace_command_family.js";
import { createAttachmentCommandFamily } from "./attachment_command_family.js";
import {
  ClaudeAuthCommands,
  type ClaudeAccountsCommandHandler,
  type ClaudeLoginCommandHandler,
} from "./claude_auth_commands.js";
import { createAuthCommandFamily } from "./auth_command_family.js";
import { createModelPresetSecretCommandFamily } from "./model_preset_secret_command_family.js";
import {
  ClaudeRuntimeCommands,
  type ClaudeRuntimeScheduleCommands,
} from "./claude_runtime_commands.js";
import { createClaudeRuntimeCommandFamily } from "./claude_runtime_command_family.js";
import {
  commandRequestId,
  CommandDispatchError,
  type CommandHandlerMap,
  type CommandLike,
  type SendFn,
} from "./command_family.js";
import { DeliveryCommands } from "./delivery_commands.js";
import { createHealthCommandFamily } from "./health_command_family.js";
import { createInterventionCommandFamily } from "./intervention_command_family.js";
import { ProviderUsageCommands } from "./provider_usage_commands.js";
import {
  buildRealtimeAckError,
  type RealtimeAckType,
} from "./realtime_ack.js";
import { RealtimeCommands } from "./realtime_commands.js";
import {
  RealtimeCommandDispatchError,
  createRealtimeCommandFamily,
} from "./realtime_command_family.js";
import { ReflectionCommands } from "./reflection_commands.js";
import { createReflectionCommandFamily } from "./reflection_command_family.js";
import { SessionListCommands } from "./session_list_commands.js";
import { createSessionCommandFamily } from "./session_command_family.js";
import { summarizePayloadForLog } from "./log_payload_summary.js";
import type { PurposeDecisionRunner } from "../card-orchestration/purpose_runner.js";

export type { SendFn } from "./command_family.js";

export interface CommandDispatcherOptions {
  mcpPreviewContext?: PreviewContext;
  contextPreviewAtom?: AtomFetchConfig;
  send: SendFn;
  logger: Logger;
  nodeId: string;
  agentRegistry: AgentRegistry;
  taskManager: TaskManager;
  taskExecutor: TaskExecutor;
  attachmentStore?: AttachmentStore;
  claudeAuth?: ClaudeAuthCommandHandler;
  claudeAccounts?: ClaudeAccountsCommandHandler;
  claudeLoginService?: ClaudeLoginCommandHandler;
  agentLoginService?: AgentLoginCommandHandler;
  nodeGitService?: NodeGitCommandHandler;
  claudeAccountPoolEnabled?: boolean;
  /** Missing wiring becomes an explicit command error instead of a silent fallback. */
  sessionDb?: SessionDB;
  realtimeBroker?: RealtimeBroker;
  providerUsage?: ProviderUsageCommandHandler;
  reflectionRuntime?: McpRuntime;
  scheduleCommands?: ClaudeRuntimeScheduleCommands;
  modelCatalog?: Pick<ModelCatalog, "resolve" | "list"> & Partial<Pick<ModelCatalog, "presetSecrets">>;
  agentProfileSource?: NewSessionAgentProfileSource;
  listRunningSessionIds?: () => Promise<string[]>;
  decisionRunner?: Pick<PurposeDecisionRunner, "create" | "cancel" | "prepare">;
  authorizeOrchestrationWorker?: AuthorizeOrchestrationWorker;
}

/**
 * orch → 노드 명령 디스패처.
 *
 * `handlers` is the command inventory. Command-specific adaptation lives in
 * family modules; this class owns raw command routing and error envelopes.
 *
 * Cross-runtime parity to preserve here:
 * - command ACK correlation uses `requestId`, not `request_id`
 * - Claude runtime commands require requestId before side effects; legacy
 *   fire-and-forget families retain their command-specific correlation policy
 * - `subscribe_events` is accepted without ACK; TS already broadcasts task
 *   events through `broadcaster.emitEventEnvelope`, while Python starts a
 *   relay loop for its different event-channel shape
 */
export class CommandDispatcher {
  private readonly handlers: CommandHandlerMap;
  private readonly send: SendFn;
  private readonly logger: Logger;

  constructor(options: CommandDispatcherOptions) {
    const {
      send,
      logger,
      nodeId,
      agentRegistry,
      taskManager,
      taskExecutor,
      attachmentStore = new FileAttachmentStore(".local/incoming", logger),
      claudeAuth,
      claudeAccounts,
      claudeLoginService,
      agentLoginService,
      nodeGitService,
      claudeAccountPoolEnabled,
      sessionDb,
      realtimeBroker,
      providerUsage,
      reflectionRuntime,
      scheduleCommands,
      modelCatalog,
      agentProfileSource,
      mcpPreviewContext,
      contextPreviewAtom,
      listRunningSessionIds,
      decisionRunner,
      authorizeOrchestrationWorker,
    } = options;
    this.send = send;
    this.logger = logger;
    const taskRuntimeCommands = new TaskRuntimeCommands({
      agentRegistry,
      taskManager,
      taskExecutor,
      logger,
      modelCatalog,
      agentProfileSource,
      mcpConfigService: reflectionRuntime?.mcpConfigService,
      decisionRunner,
      authorizeOrchestrationWorker,
    });
    const attachmentCommands = new AttachmentCommands(
      attachmentStore,
      createAttachmentSourceReader({
        allowedRoots: () => agentRegistry.list().map((profile) => profile.workspace_dir),
      }),
    );
    const sessionListCommands = new SessionListCommands(sessionDb, nodeId);
    const claudeAuthCommands = new ClaudeAuthCommands({
      agentRegistry,
      claudeAuth,
      claudeAccounts,
      claudeLoginService,
      claudeAccountPoolEnabled,
    });
    const providerUsageCommands = new ProviderUsageCommands({
      providerUsage:
        providerUsage
        ?? new ProviderUsageService({ claudeAuth, modelCatalog, logger }),
    });
    const deliveryCommands = new DeliveryCommands({
      agentRegistry,
      taskManager,
      taskExecutor,
      logger,
    });
    const claudeRuntimeCommands = new ClaudeRuntimeCommands(
      taskManager,
      scheduleCommands,
    );
    const realtimeCommands = new RealtimeCommands(realtimeBroker);
    const reflectionCommands = new ReflectionCommands(reflectionRuntime);

    this.handlers = {
      ...createHealthCommandFamily({ send, nodeId, agentRegistry, taskManager }),
      ...createSessionCommandFamily({
        send,
        logger,
        taskManager,
        taskRuntimeCommands,
        sessionListCommands,
        listRunningSessionIds,
      }),
      ...createInterventionCommandFamily({
        send,
        deliveryCommands,
        taskRuntimeCommands,
      }),
      ...createClaudeRuntimeCommandFamily({ send, logger, claudeRuntimeCommands }),
      ...createRealtimeCommandFamily({ send, realtimeCommands }),
      ...createAttachmentCommandFamily({ send, attachmentCommands }),
      ...createWorkspaceCommandFamily({ send, workspace: workspaceServiceFor(reflectionRuntime, agentRegistry, reflectionRuntime?.worktreeService) }),
      ...createAuthCommandFamily({
        send,
        claudeAuthCommands,
        agentLoginCommands: new AgentLoginCommands({ agentLoginService }),
        providerUsageCommands,
      }),
      ...createModelPresetSecretCommandFamily({ send, store: modelCatalog?.presetSecrets }),
      ...createNodeGitCommandFamily({ send, nodeGitCommands: new NodeGitCommands({ nodeGitService }) }),
      ...createMcpConfigCommandFamily({ send, commands: new McpConfigCommands(
        reflectionRuntime?.mcpConfigService,
        agentProfileSource?.rebuild?.bind(agentProfileSource),
        reflectionRuntime?.mcpConfigService?.isPortableNode(),
        mcpPreviewContext ? { tasks: taskRuntimeCommands, catalog: modelCatalog, context: mcpPreviewContext } : undefined,
      ) }),
      ...createContextPreviewCommandFamily({ send, commands: new ContextPreviewCommands(
        contextPreviewAtom
          ? { nodeId, atom: contextPreviewAtom, logger, agentRegistry, ...(agentProfileSource ? { agentProfileSource } : {}) }
          : undefined,
      ) }),
      ...createReflectionCommandFamily({ send, reflectionCommands }),
    };
  }

  async dispatch(rawCmd: unknown): Promise<void> {
    const cmd = (rawCmd ?? {}) as CommandLike;
    if (!cmd.type) {
      this.logger.warn(summarizePayloadForLog(cmd), "Upstream command without type — ignoring");
      return;
    }
    const handler = this.handlers[cmd.type];
    if (handler) {
      try {
        await handler(cmd);
      } catch (err) {
        if (err instanceof CentralMcpNotSyncedError) {
          await this.sendError(cmd, err.message, err.code);
          return;
        }
        if (err instanceof CommandDispatchError) {
          await this.sendError(cmd, err.message, err.code, err.details);
          return;
        }
        if (err instanceof RealtimeCommandDispatchError) {
          await this.sendRealtimeAckError(
            err.ackType,
            err.requestId,
            err.agentSessionId,
            err.message,
          );
          return;
        }
        this.logger.error({ err, cmdType: cmd.type }, "Handler threw");
        await this.sendError(cmd, `Handler error: ${stringifyError(err)}`);
      }
    } else {
      await this.sendError(
        cmd,
        `Not implemented in soul-server-ts: ${cmd.type}`,
      );
    }
  }

  expectsResponse(rawCmd: unknown): boolean {
    const cmd = (rawCmd ?? {}) as CommandLike;
    // subscribe_events is the sole wire-level fire-and-forget command and may
    // carry a requestId even though both runtimes intentionally emit no ACK.
    return commandRequestId(cmd).length > 0 && cmd.type !== "subscribe_events";
  }

  private async sendError(
    cmd: CommandLike,
    message: string,
    code?: string,
    details?: Record<string, unknown>,
  ): Promise<void> {
    await this.send({
      type: "error",
      message,
      requestId: cmd.requestId ?? cmd.request_id ?? "",
      command_type: cmd.type ?? "",
      ...(code ? { code } : {}),
      ...(details ? { details } : {}),
    });
    this.logger.warn(
      { ...summarizePayloadForLog(cmd), message },
      "Sent error to upstream",
    );
  }

  private async sendRealtimeAckError(
    type: RealtimeAckType,
    requestId: string,
    agentSessionId: string,
    message: string,
  ): Promise<void> {
    if (!requestId) return;
    await this.send(
      buildRealtimeAckError({
        type,
        requestId,
        agentSessionId,
        message,
      }),
    );
  }
}

function stringifyError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
