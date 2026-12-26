import { WebSocket } from "ws";
import type { Logger } from "pino";
import type { NodeRegisterAck } from "@soulstream/wire-schema";

import type { CommandDispatcher } from "./dispatcher.js";
import { CommandTransportObserver } from "./command_transport_observer.js";
import { ControlChannelService } from "./control_channel_service.js";
import { ReconnectPolicy } from "./reconnect.js";
import {
  bindRestrictedCodexAuthReannounce,
  buildRegistrationMsg,
  type RestrictedCodexAuthReannounceHandle,
} from "./registration.js";
import { nodeConcurrencyGateFor } from "../task/node_concurrency_gate.js";
import { sendInitialRunnerState } from "./initial_runner_state_sync.js";
import { isConnectionError } from "./adapter_connection_error.js";
import { UPSTREAM_UNAUTHORIZED_HINT, UpstreamStatusTracker, type UpstreamStatus } from "./upstream_status.js";
import { summarizePayloadForLog } from "./log_payload_summary.js";
import { createUpstreamCommandDispatcher } from "./upstream_command_dispatcher.js";
import { createActiveHandlerDrain } from "./active_handler_drain.js";
import type { Task } from "../task/task_models.js";
import { nodeExecutionPhaseOfTask } from "../task/state/node_execution_decision.js";
import type {
  ReconnectPolicyBoundary,
  UpstreamConfig,
  UpstreamDependencies,
} from "./adapter_types.js";

export type {
  ReconnectPolicyBoundary,
  UpstreamConfig,
  UpstreamDependencies,
} from "./adapter_types.js";
export { isConnectionError } from "./adapter_connection_error.js";

const APP_HEARTBEAT_PING = "app_heartbeat_ping";
const APP_HEARTBEAT_PONG = "app_heartbeat_pong";
const APP_HEARTBEAT_INTERVAL_MS = 10_000;
const APP_HEARTBEAT_MAX_MISSED = 2;
const APP_HEARTBEAT_CLOSE_CODE = 1011;
const UPSTREAM_SERVE_DRAIN_TIMEOUT_MS = 10_000;
const UPSTREAM_HANDSHAKE_TIMEOUT_MS = 15_000;

/**
 * orch에 역방향 WebSocket 연결.
 *
 * 책임:
 * 1. 연결 (Bearer auth)
 * 2. node_register 발행
 * 3. 명령 수신 → dispatcher 전달
 * 4. 자동 재연결 (ReconnectPolicy)
 * 명령별 처리 범위는 CommandDispatcher와 command family 모듈이 정본이다.
 */
export class UpstreamAdapter {
  private ws: WebSocket | null = null;
  private running = false;
  private handoverReconnect = false;
  private readonly reconnect: ReconnectPolicyBoundary;
  private readonly dispatcher: CommandDispatcher;
  private readonly commandTransportObserver: CommandTransportObserver;
  private readonly controlChannelService: ControlChannelService | undefined;
  private readonly codexAuthReannounce: RestrictedCodexAuthReannounceHandle | undefined;
  private authWarned = false;
  private readonly status = new UpstreamStatusTracker();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private awaitingHeartbeatPong = false;
  private missedHeartbeatPongs = 0;

  constructor(
    private readonly config: UpstreamConfig,
    private readonly logger: Logger,
    private readonly deps: UpstreamDependencies,
  ) {
    this.reconnect = deps.reconnectPolicy ?? new ReconnectPolicy();
    this.commandTransportObserver = new CommandTransportObserver(logger);
    const createDispatcher = (send: (data: unknown) => Promise<void>) =>
      createUpstreamCommandDispatcher({
        send,
        logger,
        nodeId: config.nodeId,
        dependencies: deps,
        listRunningSessionIds: async () => await this.listRunningSessionIds(),
      });
    this.dispatcher = createDispatcher((data) => this.send(data));
    if (config.runnerStateDir) {
      let controlChannelService!: ControlChannelService;
      const controlDispatcher = createDispatcher(
        async (data) => await controlChannelService.sendActiveResult(
          data as Record<string, unknown>,
        ),
      );
      controlChannelService = new ControlChannelService({
        nodeId: config.nodeId,
        upstreamUrl: config.url,
        authBearerToken: config.authBearerToken,
        runnerStateDir: config.runnerStateDir,
        logger,
        dispatchCommand: async (command) => await controlDispatcher.dispatch(command),
      });
      this.controlChannelService = controlChannelService;
      controlChannelService.start();
    }
    this.codexAuthReannounce = deps.checkRestrictedCodexAuth
      ? bindRestrictedCodexAuthReannounce({
          check: deps.checkRestrictedCodexAuth,
          reannounce: () => {
            if (this.ws?.readyState !== WebSocket.OPEN) return;
            return this.reannounceAgentCatalog();
          },
          onError: (err) => this.logger.warn(
            { err, nodeId: config.nodeId },
            "Restricted Codex auth reannounce check failed",
          ),
        })
      : undefined;
  }

  upstreamStatus(): UpstreamStatus {
    return this.status.snapshot();
  }

  async run(): Promise<void> {
    this.running = true;
    while (this.running) {
      try {
        await this.connectAndServe();
      } catch (err) {
        if (!this.running) break;
        if (this.status.markFailed(err)) this.logger.error(UPSTREAM_UNAUTHORIZED_HINT);
        if (isConnectionError(err)) {
          // 예상 연결 오류 — Python adapter.py L122-132 등가
          this.logger.warn({ err }, "Upstream connection failed");
        } else {
          // 예상치 못한 오류 — Python adapter.py L133-136 (logger.exception) 등가
          this.logger.error({ err }, "Unexpected error in upstream connection");
        }
      }
      if (this.running) {
        this.logger.info(
          { attempt: this.reconnect.attempt + 1, delay: this.reconnect.currentDelaySeconds },
          "Reconnecting after delay",
        );
        if (this.handoverReconnect) this.handoverReconnect = false;
        else await this.reconnect.wait();
      }
    }
  }

  async shutdown(): Promise<void> {
    this.running = false;
    this.codexAuthReannounce?.stop();
    this.stopAppHeartbeat();
    this.deps.eventOutboxPump?.disconnect();
    this.deps.resourceCollector?.close();
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      this.ws.close();
    }
    this.ws = null;
    await this.controlChannelService?.shutdown();
  }

  /**
   * 외부(SessionBroadcaster 등)에서 broadcast 메시지를 보낼 때 진입점.
   * WS 연결이 끊겨 있으면 무음 drop — 호출자가 재시도 책임 없음 (orch 재연결 시 catch up).
   */
  async sendBroadcast(data: unknown): Promise<void> {
    await this.send(data);
  }

  /**
   * 중앙 프로필 갱신 후 현재 AgentRegistry 전체를 orch에 다시 광고한다.
   * 별도 wire를 추가하지 않고 초기 등록과 같은 node_register payload를 재사용한다.
   */
  async reannounceAgentCatalog(): Promise<void> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      this.logger.warn(
        { nodeId: this.config.nodeId },
        "Agent catalog reannounce skipped — upstream WebSocket not open",
      );
      return;
    }

    const restrictedCodexAuthAvailable = this.deps.checkRestrictedCodexAuth ? await this.deps.checkRestrictedCodexAuth() : undefined;
    if (restrictedCodexAuthAvailable !== undefined) this.codexAuthReannounce?.observe(restrictedCodexAuthAvailable);
    const msg = buildRegistrationMsg({
      nodeId: this.config.nodeId,
      host: this.config.host,
      port: this.config.port,
      userName: this.config.userName,
      userPortraitPath: this.config.userPortraitPath,
      agentRegistry: this.deps.agentRegistry,
      getMaxConcurrent: () =>
        nodeConcurrencyGateFor(this.deps.taskManager)?.getMaxConcurrent()
        ?? this.deps.agentRegistry.list().length,
      modelCatalog: this.deps.modelCatalog,
      restrictedCodexAuthAvailable,
      controlChannelEnabled: this.controlChannelService !== undefined,
      runnerProcessEnabled: this.config.runnerProcessEnabled,
      nonAdminSandboxEnabled: this.config.nonAdminSandboxEnabled,
      worktreeMcpEnabled: this.config.worktreeMcpEnabled,
      claudeAccountPoolEnabled: this.config.claudeAccountPoolEnabled,
      isPortableNode: this.deps.reflectionRuntime?.mcpConfigService?.isPortableNode(),
      releaseActivationState: this.config.releaseActivationState,
      resources: this.deps.resourceCollector?.collectSync(),
      logger: this.logger,
    });

    try {
      await this.sendOnSocket(ws, msg);
      this.logger.info(
        {
          nodeId: this.config.nodeId,
          agentCount: msg.agents?.length ?? 0,
          supportedBackends: msg.supported_backends ?? [],
        },
        "Agent catalog reannounced to upstream",
      );
    } catch (err) {
      this.logger.warn(
        { err, nodeId: this.config.nodeId },
        "Agent catalog reannounce failed",
      );
    }
  }

  private async connectAndServe(): Promise<void> {
    this.logger.info({ url: this.config.url }, "Connecting to upstream");

    // production 미설정 경고 (1회만)
    if (!this.config.authBearerToken && this.config.isProduction) {
      if (!this.authWarned) {
        this.logger.error(
          "AUTH_BEARER_TOKEN empty in production — orch-server will likely reject this connection",
        );
        this.authWarned = true;
      } else {
        this.logger.debug("AUTH_BEARER_TOKEN still empty (reconnect)");
      }
    }

    const headers: Record<string, string> = {};
    if (this.config.authBearerToken) {
      headers.Authorization = `Bearer ${this.config.authBearerToken}`;
    }

    const ws = new WebSocket(this.config.url, {
      headers,
      handshakeTimeout: this.config.handshakeTimeoutMs ?? UPSTREAM_HANDSHAKE_TIMEOUT_MS,
    });
    this.ws = ws;

    // 연결 대기
    try {
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          ws.off("open", onOpen);
          ws.off("error", onError);
          ws.off("close", onClose);
        };
        const onOpen = () => {
          cleanup();
          resolve();
        };
        const onError = (err: Error) => {
          cleanup();
          reject(err);
        };
        const onClose = (code: number, reason: Buffer) => {
          cleanup();
          const reasonText = reason.toString("utf-8");
          reject(new Error(
            `WebSocket closed before open (code=${code}${reasonText ? `, reason=${reasonText}` : ""})`,
          ));
        };
        ws.once("open", onOpen);
        ws.once("error", onError);
        ws.once("close", onClose);
      });
    } catch (err) {
      ws.on("error", () => undefined);
      if (this.ws === ws) {
        this.ws = null;
      }
      throw err;
    }

    this.logger.info({ nodeId: this.config.nodeId }, "Upstream WebSocket opened");

    // 명령 수신 루프 — node_register 직후 orch heartbeat가 와도 놓치지 않도록
    // registration 발행 전에 listener를 먼저 설치한다.
    let registrationAccepted = false;
    let runnerReconciliation = Promise.resolve();
    let resolveRegistration!: (ack: NodeRegisterAck) => void;
    const registrationPromise = new Promise<NodeRegisterAck>((resolve) => {
      resolveRegistration = resolve;
    });
    const activeHandlerDrain = createActiveHandlerDrain(
      this.logger,
      this.config.serveDrainTimeoutMs ?? UPSTREAM_SERVE_DRAIN_TIMEOUT_MS,
    );
    const servePromise = new Promise<void>((resolve) => {
      let settled = false;
      const handleMessage = async (cmd: unknown) => {
        try {
          if (isNodeRegisterAck(cmd, this.config.nodeId)) {
            if (!registrationAccepted) {
              registrationAccepted = true;
              runnerReconciliation = this.deps.waitForRunnerReconciliation?.()
                ?? Promise.resolve();
              resolveRegistration(cmd);
            }
            return;
          }
          if (await this.handleAppHeartbeatMessage(cmd)) {
            return;
          }
          if (this.deps.eventOutboxPump?.isAck(cmd)) {
            await this.deps.eventOutboxPump.handleAck(cmd);
            return;
          }
          if (this.deps.eventOutboxPump?.isRejection(cmd)) {
            await this.deps.eventOutboxPump.handleRejection(cmd);
            return;
          }
          await runnerReconciliation;
          if (this.config.releaseActivationState?.isReady() === false)
            throw new Error("upstream command before release activation receipt ACK");
          await this.commandTransportObserver.observe(
            cmd,
            () => this.dispatcher.dispatch(cmd),
            this.dispatcher.expectsResponse(cmd),
            ws,
          );
        } catch (err) {
          this.logger.error({ err }, "Dispatcher threw");
        }
      };
      const onMessage = (raw: Buffer | ArrayBuffer | Buffer[]) =>
        activeHandlerDrain.handle(raw, handleMessage);
      const settle = async (
        kind: "close" | "error",
        detail: { code: number; reason: Buffer } | { err: Error },
      ) => {
        if (settled) return;
        settled = true;
        ws.off("message", onMessage);
        ws.off("close", onClose);
        ws.off("error", onError);
        this.stopAppHeartbeat();
        this.deps.eventOutboxPump?.disconnect();
        await activeHandlerDrain.drain();
        if (kind === "close" && "code" in detail) {
          this.logger.info(
            { code: detail.code, reason: detail.reason.toString("utf-8") },
            "Upstream connection closed",
          );
        } else if ("err" in detail) {
          this.logger.warn({ err: detail.err }, "WebSocket error during serve");
        }
        resolve();
      };
      const onClose = (code: number, reason: Buffer) => {
        this.handoverReconnect = code === 1012;
        void settle("close", { code, reason });
      };
      const onError = (err: Error) => {
        void settle("error", { err });
      };
      ws.on("message", onMessage);
      ws.once("close", onClose);
      ws.once("error", onError);
    });

    let established = false;
    try {
      // node_register 발행
      const restrictedCodexAuthAvailable = this.deps.checkRestrictedCodexAuth ? await this.deps.checkRestrictedCodexAuth() : undefined;
      if (restrictedCodexAuthAvailable !== undefined) this.codexAuthReannounce?.observe(restrictedCodexAuthAvailable);
      await this.send(
        buildRegistrationMsg({
          nodeId: this.config.nodeId,
          host: this.config.host,
          port: this.config.port,
          userName: this.config.userName,
          userPortraitPath: this.config.userPortraitPath,
          agentRegistry: this.deps.agentRegistry,
          getMaxConcurrent: () =>
            nodeConcurrencyGateFor(this.deps.taskManager)?.getMaxConcurrent()
            ?? this.deps.agentRegistry.list().length,
          modelCatalog: this.deps.modelCatalog,
          restrictedCodexAuthAvailable,
          controlChannelEnabled: this.controlChannelService !== undefined,
          runnerProcessEnabled: this.config.runnerProcessEnabled,
          nonAdminSandboxEnabled: this.config.nonAdminSandboxEnabled,
          worktreeMcpEnabled: this.config.worktreeMcpEnabled,
          claudeAccountPoolEnabled: this.config.claudeAccountPoolEnabled,
          logger: this.logger,
          isPortableNode: this.deps.reflectionRuntime?.mcpConfigService?.isPortableNode(),
          releaseActivationState: this.config.releaseActivationState,
          resources: this.deps.resourceCollector?.collectSync(),
        }),
      );
      const catchUpReady = this.deps.eventOutboxPump
        ? Promise.resolve(this.deps.eventOutboxPump.connect(async (batch) => {
            await this.sendOnSocket(ws, batch);
          })).then((ready) => ready !== false, () => false)
        : Promise.resolve(true);
      // ACK 협상이나 초기 inventory가 지연되어도 half-open 연결 감지는 즉시 시작한다.
      this.startAppHeartbeat(ws);
      const registrationAck = await Promise.race([
        registrationPromise,
        servePromise.then(() => undefined),
      ]);
      if (!registrationAck) return;
      if (this.config.releaseActivationState) {
        const activationReceipt = (registrationAck as NodeRegisterAck & {
          release_activation_receipt?: import("@soulstream/wire-schema").ReleaseActivationReceipt;
        }).release_activation_receipt;
        if (!activationReceipt) {
          throw new Error("node registration ACK missing release activation receipt");
        }
        this.config.releaseActivationState.acceptReceipt(activationReceipt);
      }
      if (
        this.controlChannelService
        && registrationAck.capabilities?.control_channel_v1 === true
        && typeof registrationAck.connection_id === "string"
      ) {
        this.controlChannelService.activate(registrationAck.connection_id);
      }
      // 등록 마무리(복구 스캔 대기, 초기 러너 상태 전송)가 오래 걸리더라도 연결이
      // 먼저 닫히면 serve를 끝내고 run() 루프의 재연결로 돌아간다. 버려진 대기는
      // 끝까지 돌게 두며, 초기 상태 전송은 isOpen 검사로 닫힌 소켓에 쓰지 않는다.
      const reconciledBeforeClose = await Promise.race([
        runnerReconciliation.then(() => true),
        servePromise.then(() => false),
      ]);
      if (!reconciledBeforeClose) return;
      const initialRunnerStateSent = await Promise.race([
        sendInitialRunnerState({
          ws,
          nodeId: this.config.nodeId,
          supportsRunnerInventory:
            registrationAck.capabilities?.runner_inventory_v1 === true,
          sessionDb: this.deps.sessionDb,
          listRunningSessionIds: async () => await this.listRunningSessionIds(false),
          isCurrentConnection: () => this.ws === ws,
          send: async (data) => await this.sendOnSocket(ws, data),
          logger: this.logger,
        }).then(() => true),
        servePromise.then(() => false),
      ]);
      if (!initialRunnerStateSent) return;
      const catchUpEstablished = await Promise.race([
        catchUpReady,
        servePromise.then(() => false),
      ]);
      if (catchUpEstablished) {
        established = true;
        this.reconnect.reset();
        this.authWarned = false;
        this.status.markConnected();
        this.logger.info({ nodeId: this.config.nodeId }, "Registered with upstream");
        await servePromise;
      }
    } finally {
      this.status.markDisconnected();
      this.stopAppHeartbeat();
      this.deps.eventOutboxPump?.disconnect();
      if (!established && ws.readyState === WebSocket.OPEN) {
        ws.terminate();
      }
      if (this.ws === ws) {
        this.ws = null;
      }
    }
  }

  private startAppHeartbeat(ws: WebSocket): void {
    this.stopAppHeartbeat();
    const intervalMs = this.config.heartbeatIntervalMs ?? APP_HEARTBEAT_INTERVAL_MS;
    const maxMissed = Math.max(1, this.config.heartbeatMaxMissed ?? APP_HEARTBEAT_MAX_MISSED);

    const tick = () => {
      if (ws !== this.ws || ws.readyState !== WebSocket.OPEN) {
        this.stopAppHeartbeat();
        return;
      }

      if (this.awaitingHeartbeatPong) {
        this.missedHeartbeatPongs += 1;
        if (this.missedHeartbeatPongs >= maxMissed) {
          this.logger.warn(
            { missed: this.missedHeartbeatPongs, intervalMs },
            "Upstream app heartbeat timeout",
          );
          ws.close(APP_HEARTBEAT_CLOSE_CODE, "app heartbeat timeout");
          this.stopAppHeartbeat();
          return;
        }
      }

      this.awaitingHeartbeatPong = true;
      void this.sendOnSocket(ws, {
        type: APP_HEARTBEAT_PING,
        sentAt: new Date().toISOString(),
        resources: this.deps.resourceCollector?.collectSync(),
      }).catch((err) => {
        this.logger.warn({ err }, "Failed to send app heartbeat ping");
        if (ws.readyState === WebSocket.OPEN) {
          ws.close(APP_HEARTBEAT_CLOSE_CODE, "app heartbeat send failed");
        }
      });
    };

    tick();
    this.heartbeatTimer = setInterval(tick, intervalMs);
  }

  private stopAppHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.awaitingHeartbeatPong = false;
    this.missedHeartbeatPongs = 0;
  }

  private async handleAppHeartbeatMessage(msg: unknown): Promise<boolean> {
    if (!msg || typeof msg !== "object") {
      return false;
    }
    const data = msg as Record<string, unknown>;
    if (data.type === APP_HEARTBEAT_PING) {
      const ws = this.ws;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          await this.sendOnSocket(ws, {
            type: APP_HEARTBEAT_PONG,
            sentAt: data.sentAt,
          });
        } catch (err) {
          this.logger.warn({ err }, "Failed to send app heartbeat pong");
        }
      }
      if (ws && ws.readyState === WebSocket.OPEN && !this.heartbeatTimer) {
        this.startAppHeartbeat(ws);
      }
      return true;
    }
    if (data.type === APP_HEARTBEAT_PONG) {
      this.awaitingHeartbeatPong = false;
      this.missedHeartbeatPongs = 0;
      return true;
    }
    return false;
  }

  private async listRunningSessionIds(waitForReconciliation = true): Promise<string[]> {
    if (waitForReconciliation) await this.deps.waitForRunnerReconciliation?.();
    const tasks = this.deps.taskManager.listTasks();
    const inMemorySessionIds = tasks
      .filter(isLiveActiveTask)
      .map((task) => task.agentSessionId);
    if (!this.deps.listLiveRunnerSessionIds) return inMemorySessionIds;
    // 엔진이 죽은 task의 러너 등록이 디스크에 아직 살아 있어도 실행 중으로 알리지
    // 않는다. 서버가 목록에 든 세션을 끊김 중단에서 running으로 되돌리기 때문이다.
    const engineDeadSessionIds = new Set(
      tasks.filter(hasClosedEngineFailure).map((task) => task.agentSessionId),
    );
    const liveRunnerSessionIds = (await this.deps.listLiveRunnerSessionIds())
      .filter((sessionId) => !engineDeadSessionIds.has(sessionId));
    return [...new Set([...inMemorySessionIds, ...liveRunnerSessionIds])];
  }

  private async send(data: unknown): Promise<void> {
    const ws = this.commandTransportObserver.responseSocket(data) ?? this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      this.logger.warn(summarizePayloadForLog(data), "Cannot send — WebSocket not open");
      return;
    }
    await this.sendOnSocket(ws, data);
  }

  private async sendOnSocket(ws: WebSocket, data: unknown): Promise<void> {
    await this.commandTransportObserver.send(ws, data);
  }
}

export function isLiveActiveTask(task: Task): boolean {
  return (task.status === "initializing" || task.status === "running")
    && !isBarrierlessHydratedInitializing(task)
    && !isRunnerlessHydratedRunning(task)
    && !hasClosedEngineFailure(task);
}

/**
 * A task restored from the DB as initializing that has neither a durable
 * execution registration nor the in-memory startup barrier cannot have a live
 * runner: the restart dropped the barrier. Reporting it as running keeps the
 * orchestrator from closing it as interrupted, so it stays out of the live
 * list until an intervention closes it. In-memory initializing tasks are left
 * alone; their barrier is created moments after the task row while the
 * worktree is resolved, and that startup is still alive.
 */
function isBarrierlessHydratedInitializing(task: Task): boolean {
  return task.status === "initializing"
    && task.hydratedFromDb === true
    && task.executionRegistration === undefined
    && task.executionActivation === undefined;
}

/**
 * A running task restored from the DB with no runner, no durable execution
 * registration and no startup barrier has nothing that can continue it: a
 * runner that startup recovery will still adopt shows up through its on-disk
 * registration (the live runner list) or the restored registration. Reporting
 * it as running would make the orchestrator revert its interrupted close.
 */
function isRunnerlessHydratedRunning(task: Task): boolean {
  return task.status === "running"
    && nodeExecutionPhaseOfTask(task) === "hydrated_active";
}

function hasClosedEngineFailure(task: Task): boolean {
  return task.runner?.dispatcher.hasClosedEngineFailureForFinalization?.() === true;
}

function isNodeRegisterAck(value: unknown, nodeId: string): value is NodeRegisterAck {
  return Boolean(value && typeof value === "object"
    && (value as Record<string, unknown>).type === "node_register_ack"
    && (value as Record<string, unknown>).node_id === nodeId);
}
