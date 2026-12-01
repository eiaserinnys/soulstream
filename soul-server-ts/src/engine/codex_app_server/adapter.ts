import type { Logger } from "pino";

import type { ResolvedMcpServer } from "../../mcp_config_service.js";
import type { ModelCatalogConfig } from "@soulstream/model-catalog";
import type { RunnerIsolationChildConfig } from "../../runner/runner_isolation_config.js";
import { sseEventsFromRunnerFrames } from "../../runner/engine_event_stream.js";
import type { InProcessRunnerFrameChannel } from "../../runner/in_process_frame_channel.js";
import {
  engineEventFrame,
  type RunnerEventFrame,
} from "../../runner/frame_protocol.js";
import { sanitizeCodexEnv } from "../codex_env.js";
import { withScratchWorkspaceEnv } from "../scratch_workspace_env.js";
import type {
  BackendId,
  CodexDetachedCommandRuntimeActivity,
  EngineInterventionResult,
  EngineExecuteParams,
  EnginePort,
  EngineUserInput,
  SSEEventPayload,
} from "../protocol.js";
import { CodexDetachedCommandActivityTracker } from "./detached_command_activity.js";
import { AppServerRpcError, CodexAppServerClient } from "./client.js";
import {
  applyNotificationLifecycle,
  beginNotificationExecution,
  clearNotificationExecution,
  createNotificationLifecycleState,
  recordThreadOpened,
  recordTurnStartResponse,
  type NotificationLifecycleState,
} from "./notification_lifecycle.js";
import {
  createStdioAppServerTransport,
  type AppServerTransportLogger,
} from "./stdio_transport.js";
import {
  type AppServerNotification,
  type AppServerRequestId,
  type AppServerResponseError,
  type AppServerServerRequest,
  type GetAccountRateLimitsResponse,
  type InitializeParams,
  type InitializeResponse,
  type JsonObject,
  type ThreadResumeParams,
  type ThreadResumeResponse,
  type ThreadStartParams,
  type ThreadStartResponse,
  type TurnInterruptParams,
  type TurnInterruptResponse,
  type TurnStartParams,
  type TurnStartResponse,
  type TurnSteerParams,
  type TurnSteerResponse,
  toCodexUserInput,
} from "./protocol.js";
import {
  buildThreadResumeParams,
  buildThreadStartParams,
  buildTurnStartParams,
  selectCodexMcpServers,
} from "./params.js";
import { AsyncPayloadQueue } from "./async_payload_queue.js";
import { codexHookDiscoveryArgs, codexToolPolicyHookCommand, trustedCodexToolPolicyHooks } from "./tool_policy_hook.js";
import { CODEX_USAGE_LIMIT_ERROR_CODE } from "../usage_limit_stop.js";
import {
  buildUsageLimitStopEvents,
  selectUsageLimitReset,
} from "./usage_limit.js";

const CLIENT_INFO: InitializeParams["clientInfo"] = {
  name: "soul-server-ts",
  version: "0.0.1",
};

export interface CodexAppServerClientPort {
  initialize(params: InitializeParams): Promise<InitializeResponse>;
  listHooks?(cwd: string): Promise<unknown>;
  startThread(params: ThreadStartParams): Promise<ThreadStartResponse>;
  resumeThread(params: ThreadResumeParams): Promise<ThreadResumeResponse>;
  startTurn(params: TurnStartParams): Promise<TurnStartResponse>;
  steerTurn(params: TurnSteerParams): Promise<TurnSteerResponse>;
  interruptTurn(params: TurnInterruptParams): Promise<TurnInterruptResponse>;
  readAccountRateLimits(): Promise<GetAccountRateLimitsResponse>;
  onNotification(handler: (notification: AppServerNotification) => void): () => void;
  onServerRequest(handler: (request: AppServerServerRequest) => void): () => void;
  resolveServerRequest(id: AppServerRequestId, result: unknown): Promise<void>;
  rejectServerRequest(id: AppServerRequestId, error: AppServerResponseError): Promise<void>;
  onError(handler: (error: Error) => void): () => void;
  onClose(handler: (error?: Error) => void): () => void;
  close(): Promise<void>;
}

export interface CodexAppServerAdapterConfig {
  workspaceDir: string;
  internalMcpUrl: string;
  agentId?: string;
  apiKey?: string;
  codexPathOverride?: string;
  processEnv?: NodeJS.ProcessEnv;
  client?: CodexAppServerClientPort;
  resolvedMcpServers?: ResolvedMcpServer[];
  codexDetachedResultRetentionMs?: number;
  requestTimeoutMs?: number;
  startupRequestTimeoutMs?: number;
  isolation?: RunnerIsolationChildConfig;
  toolPolicyAtomNodeId?: string;
  /** Latest catalogue snapshot; read once per terminal event. */
  getModelCatalog?: () => ModelCatalogConfig;
}

export class CodexAppServerEngineAdapter implements EnginePort {
  public readonly backendId: BackendId = "codex";
  public readonly workspaceDir: string;

  private readonly logger: Logger;
  private readonly client: CodexAppServerClientPort;
  private readonly resolvedMcpServers?: ResolvedMcpServer[];
  private readonly internalMcpUrl: string;
  private readonly toolPolicyAtomNodeId?: string;
  private readonly policyHookCommand?: string;
  private toolPolicyHooks?: JsonObject;
  private initialized = false;
  private executing = false;
  private closed = false;
  private pendingInterrupt = false;
  private notificationLifecycle: NotificationLifecycleState =
    createNotificationLifecycleState();
  private activeQueue: AsyncPayloadQueue<SSEEventPayload> | null = null;
  private usageLimitStopEmitted = false;
  private readonly getModelCatalog?: () => ModelCatalogConfig;
  private readonly detachedCommandActivity: CodexDetachedCommandActivityTracker;
  private readonly unsubscribeDetachedCommandNotifications: () => void;
  private readonly unsubscribeDetachedCommandClose: () => void;

  constructor(config: CodexAppServerAdapterConfig, logger: Logger) {
    this.workspaceDir = config.workspaceDir;
    this.internalMcpUrl = config.internalMcpUrl;
    this.logger = logger;
    this.getModelCatalog = config.getModelCatalog;
    this.toolPolicyAtomNodeId = config.toolPolicyAtomNodeId;
    if (config.toolPolicyAtomNodeId) {
      this.policyHookCommand = codexToolPolicyHookCommand(config.toolPolicyAtomNodeId);
    }
    this.client = config.client ?? this.createClient(config, logger);
    this.detachedCommandActivity = new CodexDetachedCommandActivityTracker({
      terminalResultRetentionMs: config.codexDetachedResultRetentionMs ?? 1_800_000,
      onTerminalResultExpired: (event) => this.logger.info(
        { agentId: config.agentId ?? "unknown", ...event },
        "Codex detached command terminal-result retention expired",
      ),
      onDetachedCommandExpired: ({ threadId, turnId, itemId }) => this.logger.warn(
        { threadId, turnId, itemId },
        "Codex detached command retention expired while running",
      ),
    });
    this.unsubscribeDetachedCommandNotifications = this.client.onNotification(
      (notification) => this.detachedCommandActivity.observe(notification),
    );
    this.unsubscribeDetachedCommandClose = this.client.onClose(
      () => this.detachedCommandActivity.clear(),
    );
    const { supportedServers, skippedSseServers } = selectCodexMcpServers(
      config.resolvedMcpServers,
    );
    this.resolvedMcpServers = supportedServers;
    for (const server of skippedSseServers) {
      this.logger.warn(
        {
          agentId: config.agentId ?? "unknown",
          serverName: server.name?.trim() || "unknown",
          transport: server.type,
          reason:
            "Codex app-server supports stdio and streamable_http MCP transports only",
        },
        "Skipping unsupported MCP server for Codex backend",
      );
    }
  }

  async *execute(params: EngineExecuteParams): AsyncIterable<SSEEventPayload> {
    yield* sseEventsFromRunnerFrames(this.executeFrames(params));
  }
  async executeToFrameChannel(
    params: EngineExecuteParams,
    channel: InProcessRunnerFrameChannel,
  ): Promise<void> {
    for await (const frame of this.executeFrames(params)) await channel.emit(frame);
  }
  async *executeFrames(params: EngineExecuteParams): AsyncIterable<RunnerEventFrame> {
    if (this.closed) {
      throw new Error("CodexAppServerEngineAdapter.execute called after close()");
    }
    if (this.executing) {
      throw new Error("CodexAppServerEngineAdapter.execute: concurrent turn not supported");
    }

    this.executing = true;
    this.pendingInterrupt = false;
    this.usageLimitStopEmitted = false;
    this.notificationLifecycle = clearNotificationExecution(this.notificationLifecycle);
    const queue = new AsyncPayloadQueue<SSEEventPayload>();
    this.activeQueue = queue;
    const unsubscribe = [
      this.client.onNotification((notification) => {
        this.handleNotification(notification, queue, Boolean(params.resumeSessionId), params.model);
      }),
      this.client.onServerRequest((request) => {
        this.handleServerRequest(request, queue);
      }),
      this.client.onError((error) => {
        queue.push(fatalErrorPayload(error));
        queue.close();
      }),
      this.client.onClose((error) => {
        queue.push(fatalErrorPayload(error ?? new Error("Codex app-server transport closed")));
        queue.close();
      }),
    ];

    try {
      try {
        if (params.toolPolicyAtomNodeId !== this.toolPolicyAtomNodeId) {
          throw new Error("Codex tool policy does not match this session's runner");
        }
        await this.ensureInitialized();
        if (!this.closed) {
          const threadId = await this.openThread(params, queue);
          if (!this.closed && threadId) {
            this.detachedCommandActivity.beginForeground(threadId);
            const turnResponse = await this.client.startTurn(
              buildTurnStartParams(threadId, params, this.workspaceDir),
            );
            if (!this.closed) {
              this.detachedCommandActivity.bindForegroundTurn(
                threadId,
                turnResponse.turn.id,
              );
              const turnStart = recordTurnStartResponse(
                this.notificationLifecycle,
                threadId,
                turnResponse.turn,
              );
              this.notificationLifecycle = turnStart.state;
              if (this.pendingInterrupt && turnStart.state.activeTurn) {
                this.pendingInterrupt = false;
                await this.client.interruptTurn({
                  threadId: turnStart.state.activeTurn.threadId,
                  turnId: turnStart.state.activeTurn.turnId,
                });
              }
              if (turnStart.closeQueue) {
                queue.close();
              }
            }
          }
        }
      } catch (error) {
        if (this.closed) {
          for await (const payload of queue) {
            yield engineEventFrame(payload as Record<string, unknown>);
          }
          return;
        }
        queue.push(
          fatalErrorPayload(error instanceof Error ? error : new Error(String(error))),
        );
        queue.close();
      }

      for await (const payload of queue) {
        yield engineEventFrame(payload as Record<string, unknown>);
        const event = payload as { type?: unknown; fatal?: unknown; message?: unknown };
        if (event.type === "error" && event.fatal !== false) {
          throw new Error(
            typeof event.message === "string" ? event.message : "Codex app-server fatal error",
          );
        }
      }
    } finally {
      for (const off of unsubscribe) off();
      this.notificationLifecycle = clearNotificationExecution(this.notificationLifecycle);
      this.pendingInterrupt = false;
      this.detachedCommandActivity.endForegroundExecution();
      this.activeQueue = null;
      this.executing = false;
    }
  }

  async intervene(input: EngineUserInput): Promise<EngineInterventionResult> {
    const activeTurn = this.notificationLifecycle.activeTurn;
    if (!activeTurn) {
      return {
        status: "not_delivered",
        mechanism: "active_turn",
        reason: "no_active_turn",
        message: "No active Codex app-server turn",
      };
    }

    try {
      const result = await this.client.steerTurn({
        threadId: activeTurn.threadId,
        expectedTurnId: activeTurn.turnId,
        input: toCodexUserInput(input),
      });
      if (result.turnId !== activeTurn.turnId) {
        return {
          status: "not_delivered",
          mechanism: "active_turn",
          reason: "turn_mismatch",
          message: `Codex app-server steered turn ${result.turnId}, expected ${activeTurn.turnId}`,
        };
      }
      return { status: "delivered", mechanism: "active_turn" };
    } catch (error) {
      return mapSteerError(error);
    }
  }

  async interrupt(): Promise<boolean> {
    const activeTurn = this.notificationLifecycle.activeTurn;
    if (!activeTurn) {
      if (this.executing) {
        this.pendingInterrupt = true;
        return true;
      }
      this.logger.debug("Codex app-server interrupt called with no active turn");
      return false;
    }
    try {
      await this.client.interruptTurn({
        threadId: activeTurn.threadId,
        turnId: activeTurn.turnId,
      });
      return true;
    } catch (error) {
      this.logger.warn({ err: error }, "Codex app-server interrupt failed");
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.pendingInterrupt = false;
    this.notificationLifecycle = clearNotificationExecution(this.notificationLifecycle);
    this.unsubscribeDetachedCommandNotifications();
    this.unsubscribeDetachedCommandClose();
    this.detachedCommandActivity.clear();
    this.activeQueue?.close();
    await this.client.close();
  }

  async codexDetachedCommandActivity(): Promise<CodexDetachedCommandRuntimeActivity> {
    return this.detachedCommandActivity.snapshot();
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    await this.client.initialize({
      clientInfo: CLIENT_INFO,
      capabilities: { experimentalApi: true },
    });
    if (this.policyHookCommand) {
      // Ask Codex for the hashes so approval is limited to our own two hooks.
      this.toolPolicyHooks = trustedCodexToolPolicyHooks(
        this.policyHookCommand, await this.client.listHooks?.(this.workspaceDir),
      );
    }
    this.initialized = true;
  }

  private async openThread(
    params: EngineExecuteParams,
    queue: AsyncPayloadQueue<SSEEventPayload>,
  ): Promise<string | null> {
    if (params.resumeSessionId) {
      let response: ThreadResumeResponse;
      try {
        response = await this.client.resumeThread(
          buildThreadResumeParams(
            params,
            this.workspaceDir,
            this.resolvedMcpServers,
            this.internalMcpUrl,
            this.toolPolicyHooks,
          ),
        );
      } catch (error) {
        if (isNoRolloutFoundResumeError(error)) {
          this.logger.warn(
            { err: error, threadId: params.resumeSessionId },
            "Codex app-server resume skipped: rollout not found",
          );
          queue.close();
          return null;
        }
        throw error;
      }
      if (this.closed) return null;
      const threadId = response.thread.id;
      this.notificationLifecycle = beginNotificationExecution(
        this.notificationLifecycle,
        threadId,
      );
      return threadId;
    }

    const response = await this.client.startThread(
      buildThreadStartParams(
        params,
        this.workspaceDir,
        this.resolvedMcpServers,
        this.internalMcpUrl,
        this.toolPolicyHooks,
      ),
    );
    if (this.closed) return null;
    const threadId = response.thread.id;
    const opened = recordThreadOpened(this.notificationLifecycle, threadId);
    this.notificationLifecycle = beginNotificationExecution(opened.state, threadId);
    if (opened.emitSession) {
      const payload = { type: "session", session_id: threadId } as SSEEventPayload;
      queue.push(payload);
    }
    return threadId;
  }

  private handleNotification(
    notification: AppServerNotification,
    queue: AsyncPayloadQueue<SSEEventPayload>,
    suppressThreadStartedSession: boolean,
    model: string | null | undefined,
  ): void {
    const result = applyNotificationLifecycle(this.notificationLifecycle, notification, {
      suppressThreadStartedSession,
      model,
      ...(this.getModelCatalog ? { getModelCatalog: this.getModelCatalog } : {}),
      onUnknownNotification: (method) => this.logger.warn(
        { method },
        "Ignoring unknown Codex app-server notification",
      ),
    });
    this.notificationLifecycle = result.state;

    for (const payload of result.payloads) {
      const event = payload as unknown as { error_code?: unknown };
      if (event.error_code === CODEX_USAGE_LIMIT_ERROR_CODE) {
        if (this.usageLimitStopEmitted) return;
        this.usageLimitStopEmitted = true;
        void this.emitUsageLimitStop(payload, queue);
        return;
      }
      queue.push(payload);
    }
    if (result.closeQueue) {
      queue.close();
    }
  }

  private async emitUsageLimitStop(
    errorPayload: SSEEventPayload,
    queue: AsyncPayloadQueue<SSEEventPayload>,
  ): Promise<void> {
    let info = {};
    try {
      const response = await this.client.readAccountRateLimits();
      info = selectUsageLimitReset(response, Date.now() / 1000);
      this.logger.info(
        { ...info },
        "Codex usage-limit reset metadata read",
      );
    } catch (error) {
      info = {};
      this.logger.warn(
        { err: error },
        "Codex usage-limit reset metadata read failed",
      );
    }

    for (const payload of buildUsageLimitStopEvents(errorPayload, info)) {
      queue.push(payload);
    }
    queue.close();
  }

  private handleServerRequest(
    request: AppServerServerRequest,
    queue: AsyncPayloadQueue<SSEEventPayload>,
  ): void {
    const message = `Unsupported Codex app-server server request: ${request.method}`;
    this.logger.warn(
      { requestId: request.id, method: request.method },
      "Codex app-server server request received; rejecting by default",
    );
    void this.client
      .rejectServerRequest(request.id, {
        code: -32000,
        message,
      })
      .then(() => {
        this.logger.warn(
          { requestId: request.id, method: request.method, code: -32000 },
          "Codex app-server server request rejection sent",
        );
        queue.push({
          type: "debug",
          message: `Rejected Codex app-server server request: ${request.method}`,
          timestamp: Date.now() / 1000,
          raw_event_type: request.method,
        } as SSEEventPayload);
      })
      .catch((error: unknown) => {
        const rejectionError =
          error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          { err: rejectionError, requestId: request.id, method: request.method },
          "Codex app-server server request rejection failed",
        );
        queue.push(fatalErrorPayload(rejectionError));
        queue.close();
      });
  }
  private createClient(
    config: CodexAppServerAdapterConfig,
    logger: Logger,
  ): CodexAppServerClientPort {
    const env = withScratchWorkspaceEnv(
      sanitizeCodexEnv(config.processEnv ?? process.env),
      { workspaceDir: config.workspaceDir, agentId: config.agentId },
    );
    if (config.apiKey && config.apiKey.trim()) {
      env.CODEX_API_KEY = config.apiKey;
    }
    const transport = createStdioAppServerTransport({
      command: config.codexPathOverride,
      cwd: config.workspaceDir,
      env,
      logger: logger as AppServerTransportLogger,
      ...(config.isolation ? { isolation: config.isolation } : {}),
      ...(this.policyHookCommand ? { configArgs: codexHookDiscoveryArgs(this.policyHookCommand) } : {}),
    });
    return new CodexAppServerClient(transport, {
      requestTimeoutMs: config.requestTimeoutMs,
      startupRequestTimeoutMs: config.startupRequestTimeoutMs,
    });
  }
}

function fatalErrorPayload(error: Error): SSEEventPayload {
  return {
    type: "error",
    message: error.message,
    fatal: true,
    timestamp: Date.now() / 1000,
  } as SSEEventPayload;
}
function isNoRolloutFoundResumeError(error: unknown): boolean {
  if (!(error instanceof AppServerRpcError)) return false;
  if (error.code !== -32600) return false;
  return error.message.toLowerCase().includes("no rollout found");
}
function mapSteerError(error: unknown): EngineInterventionResult {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof AppServerRpcError && error.code === -32601) {
    return {
      status: "not_delivered",
      mechanism: "unsupported",
      reason: "not_supported",
      message,
    };
  }
  const lower = message.toLowerCase();
  if (lower.includes("no active") || lower.includes("active turn")) {
    return {
      status: "not_delivered",
      mechanism: "active_turn",
      reason: "no_active_turn",
      message,
    };
  }
  if (lower.includes("expected") || lower.includes("mismatch")) {
    return {
      status: "not_delivered",
      mechanism: "active_turn",
      reason: "turn_mismatch",
      message,
    };
  }
  return {
    status: "not_delivered",
    mechanism: "active_turn",
    reason: "failed",
    message,
  };
}
