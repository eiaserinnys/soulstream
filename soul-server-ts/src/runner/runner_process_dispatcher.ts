/**
 * Parent-side runner state machine. Connection, frame consumption, host calls,
 * and pump ordering intentionally remain in one control path so persistence
 * acknowledgements cannot be reordered across shallow wrapper modules.
 */
import { randomUUID } from "node:crypto";

import type { Logger } from "pino";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { TRANSITION_ACK_TIMEOUT_MS } from "../db/event_persistence.js";

import type { EngineExecuteParams } from "../engine/protocol.js";
import { isLogicalTurnCompleteFrame } from "./engine_event_stream.js";
import type { EventOutboxRecord } from "../upstream/event_outbox.js";
import {
  newExecutionCommandId,
  newRunnerExecuteCommandId,
  type RunnerExecutionIdentity,
} from "../task/execution_registration.js";
import { EventOutboxPump } from "../upstream/event_outbox_pump.js";
import type { EventOutboxPumpMux } from "../upstream/event_outbox_pump_mux.js";
import type { NodeStallMonitor } from "../runtime/node_stall_monitor.js";
import type { RunnerPhaseObservation } from "./runner_phase_observation.js";
import {
  closeCommandFrame,
  executeCommandFrame,
  executionStatusCommandFrame,
  hostFrameAppliedControlFrame,
  interruptCommandFrame,
  invokeCommandFrame,
  prepareSessionCommandFrame,
  runnerControlResponseFrame,
  type RunnerCommandFrame,
  type RunnerCommandResultFrame,
  type RunnerControlFrame,
  type RunnerEventFrame,
  type RunnerFrame,
} from "./frame_protocol.js";
import type { RunnerCommandDispatcher } from "./runner_command_dispatcher.js";
import {
  RUNNER_INTERVENTION_RECEIPT_CAPABILITY,
  judgeRunnerInterventionReceipt,
  type RunnerInterventionReceiptVerdict,
} from "./runner_intervention_receipt.js";
import { RunnerHostCallIdempotency } from "./runner_host_call_idempotency.js";
import { releaseRunnerHostResources } from "./runner_host_resource_cleanup.js";
import { RunnerParentOutbox } from "./runner_parent_outbox.js";
import { RunnerParentSharedWorkerLostError } from "./runner_parent_storage_worker_client.js";
import {
  type RunnerIpcConnection,
} from "./runner_ipc_connection.js";
import {
  runnerDroppedFrameLogContext,
  type RunnerDroppedFrame,
} from "./runner_frame_drop.js";
import {
  RunnerProcessSpawner,
  type SpawnedRunnerProcess,
  type SpawnRunnerProcessInput,
} from "./runner_process_spawn.js";
import type { ExactRunnerProcess } from "./runner_process_termination.js";
import { runnerProcessPaths } from "./runner_process_paths.js";
import { ProcessFrameStream } from "./runner_process_frame_stream.js";
import { connectRunnerSocket } from "./runner_socket_endpoint.js";
import { RunnerSqliteEventOutbox } from "./sqlite_event_outbox.js";
import type { RunnerLifecycleRecord } from "./sqlite_runner_lifecycle.js";
import { readRunnerRegistrationIdentity } from "./runner_registration_identity.js";
import {
  inspectRunnerWriterLock,
  RunnerWriterLock,
} from "./runner_writer_lock.js";
import { isClosedClaudeEngineFailure } from "./closed_engine_error.js";

const COMMAND_TIMEOUT_MS = 30_000;
const RECENT_HOST_RESPONSE_LIMIT = 128;
const RUNNER_SOCKET_CONNECT_DEADLINE_MS = 10_000;
const RUNNER_SOCKET_CONNECT_RETRY_MS = 50;
const DEFAULT_RECONNECT_POLICY: RunnerIpcReconnectPolicy = {
  initialDelayMs: 250,
  maxDelayMs: 4_000,
  maxAttempts: 6,
  stableConnectionMs: 30_000,
};

type RunnerCommandTimeoutScope = "command" | "turn";

interface RunnerIpcReconnectPolicy {
  initialDelayMs: number;
  maxDelayMs: number;
  maxAttempts: number;
  stableConnectionMs: number;
}

interface RequestLifetime {
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
  timeoutMs: number;
}

interface ActiveProcessExecution {
  commandId: string | undefined;
  registrationId: string | undefined;
  stream: ProcessFrameStream;
  acceptsInterventions: boolean;
}

export interface RunnerHostCall {
  correlationId: string;
  service:
    | "claude_accounts"
    | "claude_runtime"
    | "detached_event"
    | "event_archive";
  operation: string;
  args: unknown[];
}

export interface RunnerProcessDispatcherOptions {
  spawn: SpawnRunnerProcessInput | Promise<SpawnRunnerProcessInput>;
  runnerProcess: SpawnedRunnerProcess | Promise<SpawnedRunnerProcess> | null;
  spawner?: Partial<Pick<
    RunnerProcessSpawner,
    "terminate" | "retireTerminalRegistration"
  >>;
  offlineExisting?: boolean;
  openParentOutbox?: typeof RunnerParentOutbox.open;
  connectSocket?: typeof connectRunnerSocket;
  inspectWriterLock?: typeof inspectRunnerWriterLock;
  pumpMux: EventOutboxPumpMux;
  logger: Logger;
  reconnectPolicy?: RunnerIpcReconnectPolicy;
  reconnectSleep?(delayMs: number): Promise<void>;
  now?: () => number;
  nodeStallMonitor?: Pick<
    NodeStallMonitor,
    "beginRunnerOperation" | "sqliteTransactionObserver"
  >;
  phaseObservation?: RunnerPhaseObservation;
  handleHostCall(
    call: RunnerHostCall,
    registerPostResponse: (continuation: () => Promise<void>) => void,
  ): Promise<unknown>;
}

export class RunnerOrphanedSpawnError extends Error {
  constructor(
    readonly proof: RunnerExecutionIdentity,
    cause: unknown,
  ) {
    super(`spawned runner rollback failed: ${proof.pid}`, { cause });
  }
}

/**
 * A registered runner reported that it never accepted an execution command.
 * That is the node-restart window: the registration was written, the node went
 * down before the execute frame arrived, and the runner has nothing to recover.
 * The message is shown to the user as the session termination detail.
 */
export const RUNNER_EXECUTION_NOT_STARTED = "execution_not_started" as const;
export const RUNNER_EXECUTION_NOT_STARTED_MESSAGE =
  "노드 서버가 재시작되는 사이에 세션이 시작되지 못했습니다. 같은 지시를 다시 보내 주세요.";

export class RunnerExecutionNotStartedError extends Error {
  readonly code = RUNNER_EXECUTION_NOT_STARTED;

  constructor() {
    super(RUNNER_EXECUTION_NOT_STARTED_MESSAGE);
    this.name = "RunnerExecutionNotStartedError";
  }
}

export class RunnerProcessDispatcher implements RunnerCommandDispatcher {
  private droppedFrameCount = 0;
  private readonly ready: Promise<void>;
  private initializationError: Error | undefined;
  private spawnInput!: SpawnRunnerProcessInput;
  private connection: RunnerIpcConnection | undefined;
  private socketPath: string | undefined;
  private outbox!: RunnerParentOutbox;
  private stoppedRunnerWriter: RunnerSqliteEventOutbox | undefined;
  private stoppedRunnerWriterLock: RunnerWriterLock | undefined;
  private pump: EventOutboxPump | undefined;
  private pumpInitialization: Promise<void> | undefined;
  private unregisterPump: (() => void) | undefined;
  /** Set once this host has given the session's event stream back. */
  private eventStreamReleased = false;
  /**
   * Distinguishes this host-side dispatcher from every other one for the same
   * session. A session can have more than one at a time -- a rejected adoption
   * leaves its own behind while a replacement turn builds another -- and
   * without a name the logs cannot say which of them a decision was about.
   */
  private readonly instanceId = randomUUID().slice(0, 8);
  private connecting: Promise<RunnerIpcConnection> | undefined;
  private reconnectInFlight: Promise<void> | undefined;
  private reconnectRequested = false;
  private reconnectAttempts = 0;
  private reconnectCause: Error | undefined;
  private runnerLost = false;
  /** One host admission owns the exact runner registration, command and stream. */
  private activeExecution: ActiveProcessExecution | undefined;
  private spawnedProcess: SpawnedRunnerProcess | undefined;
  private latestPendingRecord: EventOutboxRecord | undefined;
  private latestConsumedFrameSeq: number | undefined;
  private readonly requestLifetimes = new Map<string, RequestLifetime>();
  private readonly recentHostResponses = new Map<string, RunnerControlFrame>();
  private readonly inFlightFrameHandlers = new Set<Promise<void>>();
  private readonly inFlightClaudeRuntimeObservations = new Set<Promise<void>>();
  private hostCallIdempotency!: RunnerHostCallIdempotency;
  private finishActiveRunnerObservation: (() => void) | undefined;
  private closed = false;
  private detached = false;
  private closeCommandInFlight = false;
  private closedEngineFailureRegistrationId: string | undefined;
  private readonly reconnectPolicy: RunnerIpcReconnectPolicy;

  constructor(private readonly options: RunnerProcessDispatcherOptions) {
    this.reconnectPolicy = validateReconnectPolicy(
      options.reconnectPolicy ?? DEFAULT_RECONNECT_POLICY,
    );
    // 초기화는 생성자에서 한 번뿐이라 한 번 거절되면 영구히 거절 상태다. 나중에
    // 다시 await하지 않고도 그 상태를 읽을 수 있게 같은 거절을 붙잡아 둔다.
    this.ready = this.initialize().catch((error: unknown) => {
      this.initializationError = error instanceof Error ? error : new Error(String(error));
      throw error;
    });
    // 보유 판정이 일찍 끝나면 아무도 await하지 않은 채 detachHost()가 불린다.
    // 그때 처리기 없는 거절이 unhandledRejection 로그로 새지 않게 한 번 처리됨으로
    // 표시한다. this.ready는 거절 상태 그대로라 이후 await하는 쪽은 같은 오류를 받는다.
    void this.ready.catch(() => undefined);
  }

  hasLostRunner(): boolean {
    return this.runnerLost;
  }

  /**
   * Synchronous read of whether construction-time initialization settled as a
   * failure. A dispatcher in that state can never serve a command, so a runner
   * retained with it must be thrown away instead of reused on the next turn
   * (card #1380).
   */
  initializationFailed(): boolean {
    return this.initializationError !== undefined;
  }

  async dispatch(
    frame: unknown,
    timeoutScope: RunnerCommandTimeoutScope = "command",
  ): Promise<RunnerCommandResultFrame> {
    await this.ready;
    const command = frame as RunnerCommandFrame;
    const timeoutMs = timeoutScope === "turn"
      ? this.spawnInput.claudeRuntimeTurnTimeoutMs
      : COMMAND_TIMEOUT_MS;
    const finishObservation = this.options.nodeStallMonitor?.beginRunnerOperation({
      sessionId: this.spawnInput.sessionId,
      commandId: command.commandId,
      operation: `command:${command.kind}`,
    });
    try {
      const connection = await this.ensureConnection();
      const response = await connection.request(command, { timeoutMs });
      if (response.kind !== "command_result") {
        throw new Error("Runner command received a non-command result");
      }
      return response;
    } finally {
      finishObservation?.();
    }
  }

  executeFrames(params: EngineExecuteParams, registeredCommandId?: string): AsyncIterable<RunnerEventFrame> {
    this.closedEngineFailureRegistrationId = undefined;
    const commandId = newRunnerExecuteCommandId(registeredCommandId);
    const stream = this.installFrameStream(commandId);
    void this.startExecute(commandId, params, stream);
    return stream;
  }

  recoverFrames(
    commandId?: string,
    onPendingFramesReplayed?: () => void,
  ): AsyncIterable<RunnerEventFrame> {
    const stream = this.installFrameStream(commandId);
    void this.startRecovery(commandId, stream, onPendingFramesReplayed);
    return stream;
  }

  private installFrameStream(commandId: string | undefined): ProcessFrameStream {
    const stream = new ProcessFrameStream(async (frameSeq) => {
      await this.acknowledgeConsumedFrame(frameSeq);
    });
    this.installActiveExecution(commandId, stream);
    return stream;
  }

  async prepareSession(agentSessionId: string): Promise<void> {
    assertCommandAccepted(await this.dispatch(
      prepareSessionCommandFrame(`prepare:${agentSessionId}`, agentSessionId),
    ));
  }

  async prepareExecutionIdentity(ownerToken?: string): Promise<RunnerExecutionIdentity> {
    await this.ready;
    await Promise.allSettled([...this.inFlightClaudeRuntimeObservations]);
    const spawned = this.spawnedProcess;
    if (!spawned) throw new Error("runner process identity unavailable");
    return await this.readSpawnedIdentity(spawned, ownerToken);
  }

  async rollbackExecutionIdentity(proof: RunnerExecutionIdentity): Promise<void> {
    await this.ready;
    const spawned = this.spawnedProcess;
    if (!spawned) throw new Error("runner process identity unavailable for rollback");
    if (spawned.pid !== proof.pid) {
      throw new Error("runner rollback proof does not match the spawned process");
    }
    if (spawned.adopted) {
      await this.detachHost();
      return;
    }

    this.closed = true;
    this.abortRequestLifetimes(new Error("Runner execution generation record rejected"));
    const cleanupErrors = await this.releaseAndTerminateSpawn({
      reason: "rollback_execution",
      spawner: this.options.spawner ?? new RunnerProcessSpawner(),
      spawned,
      proof,
      causes: [],
      liveChildMessage: "execution generation rollback left the spawned child live",
    });
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        cleanupErrors,
        "execution generation rollback cleanup failed after child termination",
      );
    }
  }

  async interrupt(): Promise<boolean> {
    this.abortRequestLifetimes(new Error("Runner interrupted"));
    const result = await this.dispatch(interruptCommandFrame(`interrupt:${randomUUID()}`));
    assertCommandAccepted(result);
    return result.result.status === "ok"
      && isRecord(result.result.data)
      && result.result.data.interrupted === true;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.abortRequestLifetimes(new Error("Runner closed"));
    if (this.options.offlineExisting) {
      await Promise.allSettled([this.ready]);
      await this.releaseHostResources("close");
      return;
    }
    let retirement: {
      spawned: SpawnedRunnerProcess;
      proof: ExactRunnerProcess;
    } | undefined;
    try {
      let prepared = true;
      try {
        await this.ready;
      } catch (error) {
        // Preparation (e.g. restricted isolation) can reject before any child
        // exists. There is nothing to terminate or dispatch then, and the
        // finally below still releases host state; a failure after a spawn must
        // propagate because ownership of the child is unproven.
        if (this.spawnedProcess) throw error;
        prepared = false;
      }
      if (prepared) {
        const spawned = this.spawnedProcess;
        const identity = spawned
          ? await readRunnerRegistrationIdentity(spawned.paths.sessionDirectory)
          : null;
        // The child acknowledges close before its queued shutdown releases the
        // writer lock, so capture the exact owner while that identity still exists.
        if (spawned && identity?.registrationId === spawned.registrationId) {
          if (identity.pid !== spawned.pid || identity.startIdentity === null) {
            throw new Error(
              `runner registration identity incomplete before close: ${this.spawnInput.sessionId}`,
            );
          }
          retirement = {
            spawned,
            proof: {
              registrationId: identity.registrationId,
              pid: identity.pid,
              startIdentity: identity.startIdentity,
            },
          };
        }
        this.closeCommandInFlight = true;
        try {
          assertCommandAccepted(await this.dispatch(closeCommandFrame(`close:${randomUUID()}`)));
        } finally {
          this.closeCommandInFlight = false;
        }
      }
    } finally {
      const closeRetirement = retirement;
      try {
        await this.releaseHostResources("close");
      } finally {
        if (closeRetirement) {
          const spawner = this.options.spawner ?? new RunnerProcessSpawner();
          if (!spawner.terminate) throw new Error("runner close terminator unavailable");
          await spawner.terminate(closeRetirement.spawned.paths, closeRetirement.proof);
        }
      }
    }
  }

  async retireTerminalRegistration(
    beforeRegistrationRetired?: () => Promise<void>,
  ): Promise<void> {
    try {
      await this.ready;
    } catch (error) {
      if (this.spawnedProcess) throw error;
      // Preparation failed before spawn, so no child registration exists.
      // Completing the foreign retire would delete a registration this host
      // never created; only this host's own resources are ours to release.
      this.closed = true;
      this.abortRequestLifetimes(new Error("Runner terminal registration retired"));
      await this.releaseHostResources("retire");
      return;
    }
    const spawned = this.spawnedProcess;
    if (!spawned) {
      throw new Error(
        `runner registration unavailable for terminal retirement: ${this.spawnInput.sessionId}`,
      );
    }
    const spawner = this.options.spawner ?? new RunnerProcessSpawner();
    if (!spawner.retireTerminalRegistration) {
      throw new Error("runner terminal registration retirement is unavailable");
    }
    await this.replayPendingFrames();
    const settled = await this.reconcileActiveLifecycleTerminal();
    if (!settled) {
      this.failActiveExecution("runner registration retired before terminal frame replay");
    }
    await beforeRegistrationRetired?.();
    this.closed = true;
    this.abortRequestLifetimes(new Error("Runner terminal registration retired"));
    try {
      await this.releaseHostResources("retire");
    } finally {
      await spawner.retireTerminalRegistration(
        spawned.paths,
        spawned.registrationId,
      );
    }
  }

  /**
   * Releases only this host's durable event stream registration.
   *
   * A rejected adoption must give the shared mux its stream back, but nothing
   * else. `detachHost` additionally aborts in-flight host requests and closes
   * the IPC connection, and a detached runner mid-tool is *waiting on* one of
   * those requests: tearing them down leaves its tool without a result, so the
   * turn never finishes and its output never reaches the user. Releasing this
   * registration alone is what a rejected adoption actually owns.
   */
  isClosed(): boolean {
    return this.closed;
  }

  hasClosedEngineFailureForFinalization(): boolean {
    return this.closedEngineFailureRegistrationId !== undefined
      && this.closedEngineFailureRegistrationId === this.spawnedProcess?.registrationId;
  }

  hasActiveExecution(): boolean {
    return this.activeExecution?.acceptsInterventions === true;
  }

  activeExecutionCommandId(): string | undefined {
    return this.activeExecution?.commandId;
  }

  dispatcherId(): string {
    return this.instanceId;
  }

  registrationId(): string | undefined {
    return this.spawnedProcess?.registrationId;
  }

  async releaseEventStreamRegistration(): Promise<void> {
    // The flag has to be set before the await. An adoption can be rejected
    // before the pump has even started registering, and then there is nothing
    // to release yet: the registration lands afterwards and outlives the
    // attempt, so the next turn cannot register at all. `detachHost` never had
    // this hole only because it also marks the dispatcher closed.
    this.eventStreamReleased = true;
    if (this.pumpInitialization) {
      await Promise.allSettled([this.pumpInitialization]);
    }
    const unregisterPump = this.unregisterPump;
    this.unregisterPump = undefined;
    unregisterPump?.();
  }

  /**
   * Hands a recovery handle back to this process when no task adopted it.
   *
   * An offline recovery dispatcher takes the session's writer lock while it
   * initializes, before anything has decided the adoption is allowed. Giving
   * back only the event stream left that lock owned by this server pid, and
   * the next spawn for the same session treated the lock owner as the previous
   * runner and sent it SIGTERM -- terminating soul-server itself (card #1265).
   *
   * `initialize()` is what takes the lock, so it has to settle first; releasing
   * earlier would hand back resources that do not exist yet.
   *
   * Offline recovery is the only path that takes the writer lock, so it is the
   * only path that goes through `releaseHostResources`; that closes this
   * dispatcher's IPC connection along with the parent outbox, the stopped
   * writer and the writer lock. There is no live child to protect: an offline
   * dispatcher adopted no spawned process.
   *
   * The non-offline path gives back only the event stream registration and
   * leaves the IPC connection open exactly as `releaseEventStreamRegistration`
   * does. A live child mid-tool is waiting on a host request over that
   * connection, and closing it would leave the tool without a result.
   */
  async releaseUnadoptedRecovery(): Promise<void> {
    this.eventStreamReleased = true;
    if (!this.options.offlineExisting) {
      await this.releaseEventStreamRegistration();
      return;
    }
    await Promise.allSettled([this.ready]);
    await this.releaseHostResources("unadopted_recovery");
  }

  async detachHost(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.detached = true;
    this.abortRequestLifetimes(new Error("Runner host detached"));
    if (this.options.offlineExisting) await Promise.allSettled([this.ready]);
    await this.releaseHostResources("detach");
  }

  async sendControlFrame(frame: RunnerControlFrame): Promise<boolean> {
    if (frame.kind === "response") this.finishRequestLifetime(frame.correlationId);
    await (await this.ensureConnection()).send(frame);
    return true;
  }

  requestContext(correlationId: string): { signal: AbortSignal; timeoutMs: number } | undefined {
    const lifetime = this.requestLifetimes.get(correlationId);
    return lifetime
      ? { signal: lifetime.controller.signal, timeoutMs: lifetime.timeoutMs }
      : undefined;
  }

  async waitForSessionAck(): Promise<number | null> {
    const record = this.latestPendingRecord;
    if (!record || !this.pump) return null;
    if (record.source_seq <= this.outbox.ackedSeq) {
      this.latestPendingRecord = undefined;
      return null;
    }
    const eventId = await this.pump.waitForAcknowledgement(record, { timeoutMs: TRANSITION_ACK_TIMEOUT_MS });
    if (this.latestPendingRecord?.source_seq === record.source_seq) {
      this.latestPendingRecord = undefined;
    }
    return eventId;
  }

  async invoke(
    capability: string,
    args: unknown[],
    timeoutScope: RunnerCommandTimeoutScope = "command",
  ): Promise<unknown> {
    const result = await this.dispatch(invokeCommandFrame(
      `invoke:${capability}:${randomUUID()}`,
      capability,
      args,
    ), timeoutScope);
    assertCommandAccepted(result);
    return result.result.status === "ok" ? result.result.data : undefined;
  }

  /**
   * Asks the runner that should have received this intervention number whether
   * it did. The expected registration is the one the node handed the
   * intervention to; an answer from any other runner registration proves
   * nothing about that handoff.
   *
   * 모름은 자동으로 다시 보내지 않는다. 적용됨은 엔진이 입력을 받았다는 뜻이지
   * 맡긴 일이 끝났다는 뜻이 아니다.
   */
  async lookupInterventionReceipt(
    interventionId: string,
    expectedRegistrationId: string,
  ): Promise<RunnerInterventionReceiptVerdict> {
    let answer: unknown;
    try {
      answer = await this.invoke(RUNNER_INTERVENTION_RECEIPT_CAPABILITY, [interventionId]);
    } catch {
      // not_supported (a runner that predates the capability), timeout,
      // disconnect, missing storage, or a failed lookup all mean unknown.
      return "unknown";
    }
    return judgeRunnerInterventionReceipt(answer, expectedRegistrationId);
  }

  private async initialize(): Promise<void> {
    this.spawnInput = await this.options.spawn;
    if (this.options.offlineExisting) {
      if (this.detached) return;
      const paths = runnerProcessPaths(
        this.spawnInput.stateDirectory,
        this.spawnInput.sessionId,
      );
      this.socketPath = paths.socketPath;
      this.stoppedRunnerWriterLock = await RunnerWriterLock.acquire(paths.lockPath);
      try {
        if (this.detached) return await this.releaseHostResources("detach");
        this.stoppedRunnerWriter = await RunnerSqliteEventOutbox.open(paths.databasePath, {
          sessionId: this.spawnInput.sessionId,
          ...this.phaseObservationOption(),
        });
        if (this.detached) return await this.releaseHostResources("detach");
        this.outbox = await RunnerParentOutbox.open(
          paths.databasePath,
          this.spawnInput.sessionId,
          this.parentOutboxOptions(),
        );
      } catch (error) {
        try {
          await this.releaseHostResources("offline_init_failed");
        } catch (cleanupError) {
          throw new AggregateError(
            [asError(error), asError(cleanupError)],
            "offline runner initialization and cleanup failed",
          );
        }
        throw error;
      }
      if (this.detached) return await this.releaseHostResources("detach");
      this.hostCallIdempotency = new RunnerHostCallIdempotency(this.outbox);
      return;
    }
    const spawned = await this.options.runnerProcess!;
    if (this.detached) return;
    this.spawnedProcess = spawned;
    this.socketPath = spawned.paths.socketPath;
    const spawnedProof = spawned.adopted
      ? undefined
      : await this.readSpawnedIdentity(spawned);
    if (this.detached) return;
    try {
      this.outbox = await (this.options.openParentOutbox ?? RunnerParentOutbox.open)(
        spawned.paths.databasePath,
        this.spawnInput.sessionId,
        {
          ...this.parentOutboxOptions(),
          sharedWorker: true,
          expectedRegistrationId: spawned.registrationId,
        },
      );
      if (this.detached) return await this.releaseHostResources("detach");
      this.hostCallIdempotency = new RunnerHostCallIdempotency(this.outbox);
      await this.connect(spawned.paths.socketPath, !spawned.adopted, true);
    } catch (error) {
      if (this.detached || !spawnedProof) throw error;
      await this.rollbackSpawnAfterParentInitializationFailure(
        this.options.spawner ?? new RunnerProcessSpawner(),
        spawned,
        spawnedProof,
        error,
      );
    }
  }

  private phaseObservationOption(): { phaseObservation?: RunnerPhaseObservation } {
    return this.options.phaseObservation
      ? { phaseObservation: this.options.phaseObservation }
      : {};
  }

  private parentOutboxOptions(): NonNullable<Parameters<typeof RunnerParentOutbox.open>[2]> {
    return {
      onCheckpointAdvanced: async (ack) => await this.synchronizeChildCheckpoint(ack),
      ...this.phaseObservationOption(),
      ...(this.options.nodeStallMonitor
        ? { transactionObserver: this.options.nodeStallMonitor.sqliteTransactionObserver }
        : {}),
    };
  }

  private async readSpawnedIdentity(
    spawned: SpawnedRunnerProcess,
    ownerToken?: string,
  ): Promise<RunnerExecutionIdentity> {
    const identity = await readRunnerRegistrationIdentity(spawned.paths.sessionDirectory);
    if (
      !identity
      || identity.pid !== spawned.pid
      || identity.startIdentity === null
    ) {
      throw new Error(`runner registration identity incomplete: ${this.spawnInput.sessionId}`);
    }
    return {
      registrationId: identity.registrationId,
      pid: identity.pid,
      startIdentity: identity.startIdentity,
      executionCommandId: ownerToken ?? newExecutionCommandId(),
    };
  }

  private async rollbackSpawnAfterParentInitializationFailure(
    spawner: RunnerProcessDispatcherOptions["spawner"] | RunnerProcessSpawner,
    spawned: SpawnedRunnerProcess,
    proof: RunnerExecutionIdentity,
    initializationError: unknown,
  ): Promise<never> {
    const cleanupErrors = await this.releaseAndTerminateSpawn({
      reason: "rollback_spawn",
      spawner,
      spawned,
      proof,
      causes: [initializationError],
      liveChildMessage: "runner parent initialization failed and spawned child remained live",
    });
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [initializationError, ...cleanupErrors],
        `runner parent initialization cleanup failed: ${asError(initializationError).message}`,
      );
    }
    throw initializationError;
  }

  /**
   * 호스트 자원을 놓고 띄운 아이를 종료한다. 종료에 실패하면 살아 남은 아이를 알리는
   * 오류를 던지고, 종료했으면 자원 해제에서 모인 오류를 돌려준다.
   */
  private async releaseAndTerminateSpawn(rollback: {
    reason: "rollback_execution" | "rollback_spawn";
    spawner: RunnerProcessDispatcherOptions["spawner"];
    spawned: SpawnedRunnerProcess;
    proof: RunnerExecutionIdentity;
    causes: unknown[];
    liveChildMessage: string;
  }): Promise<unknown[]> {
    const { spawner, spawned, proof } = rollback;
    const cleanupErrors: unknown[] = [];
    try {
      await this.releaseHostResources(rollback.reason);
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      if (!spawner?.terminate) throw new Error("spawn rollback terminator unavailable");
      await spawner.terminate(spawned.paths, {
        pid: proof.pid,
        startIdentity: proof.startIdentity,
      });
    } catch (error) {
      throw new RunnerOrphanedSpawnError(
        proof,
        new AggregateError(
          [...rollback.causes, ...cleanupErrors, error],
          rollback.liveChildMessage,
        ),
      );
    }
    return cleanupErrors;
  }

  private async startRecovery(
    requestedCommandId: string | undefined,
    stream: ProcessFrameStream,
    onPendingFramesReplayed?: () => void,
  ): Promise<void> {
    let commandId = requestedCommandId;
    try {
      await this.ready;
      if (this.activeExecution?.stream !== stream) return;
      if (!commandId) {
        commandId = readActiveExecutionCommandId(assertCommandAccepted(
          await this.dispatch(executionStatusCommandFrame(`status:${randomUUID()}`)),
        ));
        if (this.activeExecution?.stream === stream) {
          this.activeExecution.commandId = commandId;
        }
      }
      if (this.activeExecution?.stream !== stream) return;
      this.bindActiveExecution(stream);
      this.observeActiveExecution(commandId, "recover");
      await this.replayPendingFrames();
      onPendingFramesReplayed?.();
      await this.reconcileActiveLifecycleTerminal(commandId);
    } catch (error) {
      this.failExecutionStart(error, commandId, stream);
      if (this.activeExecution?.stream === stream) {
        this.clearActiveExecution(commandId);
      }
    }
  }

  private async startExecute(
    commandId: string,
    params: EngineExecuteParams,
    stream: ProcessFrameStream,
  ): Promise<void> {
    try {
      await this.ready;
      if (this.activeExecution?.stream !== stream) return;
      await this.ensurePump();
      if (this.activeExecution?.stream !== stream) return;
      this.bindActiveExecution(stream);
      this.observeActiveExecution(commandId, "execute");
      const recoverAcceptedExecution = await this.acceptExecuteCommand(commandId, params);
      if (recoverAcceptedExecution) {
        if (this.activeExecution?.commandId === commandId) {
          await this.startRecovery(commandId, stream);
        }
        return;
      }
      await this.replayPendingFrames();
    } catch (error) {
      this.failExecutionStart(error, commandId, stream);
      this.clearActiveExecution(commandId);
    }
  }

  private failExecutionStart(
    error: unknown,
    commandId: string | undefined,
    stream: ProcessFrameStream,
  ): void {
    this.options.logger.warn({
      err: error,
      ...this.diagnosticContext(),
      commandId,
    }, "Runner execution start failed");
    stream.fail(asError(error));
  }

  private async acceptExecuteCommand(
    commandId: string,
    params: EngineExecuteParams,
  ): Promise<boolean> {
    const command = executeCommandFrame(commandId, params);
    for (;;) {
      let response: RunnerCommandResultFrame;
      try {
        response = await this.dispatch(command);
      } catch (error) {
        const recovery = await this.recoverAmbiguousExecuteAcceptance(
          commandId,
          asError(error),
        );
        if (recovery === "active") return false;
        if (recovery === "lifecycle") return true;
        continue;
      }
      assertCommandAccepted(response);
      return false;
    }
  }

  private async recoverAmbiguousExecuteAcceptance(
    commandId: string,
    transportError: Error,
  ): Promise<"active" | "lifecycle" | "missing"> {
    for (;;) {
      let status: RunnerCommandResultFrame;
      try {
        status = await this.dispatch(executionStatusCommandFrame(`status:${randomUUID()}`));
      } catch (error) {
        this.options.logger.warn(
          {
            err: error,
            executeTransportError: transportError,
            sessionId: this.spawnInput.sessionId,
            commandId,
          },
          "Runner execute acceptance status unavailable; retrying",
        );
        continue;
      }
      const activeCommandId = readExecutionCommandId(assertCommandAccepted(status));
      if (activeCommandId === commandId) return "active";
      if (activeCommandId !== null) {
        throw new Error(
          `Runner execute acceptance conflicts with active command ${activeCommandId}`,
          { cause: transportError },
        );
      }
      const lifecycle = await this.outbox.readLifecycle();
      if (lifecycle?.execution_command_id === commandId) return "lifecycle";
      this.options.logger.warn(
        {
          err: transportError,
          sessionId: this.spawnInput.sessionId,
          commandId,
        },
        "Runner child did not accept ambiguous execute; resubmitting same command",
      );
      return "missing";
    }
  }

  private async connect(
    socketPath: string,
    retryOnMissingSocket = false,
    initializing = false,
  ): Promise<RunnerIpcConnection> {
    const connection = await (this.options.connectSocket ?? connectRunnerSocket)(socketPath, {
      timeoutMs: 500,
      deadlineMs: RUNNER_SOCKET_CONNECT_DEADLINE_MS,
      retryDelayMs: RUNNER_SOCKET_CONNECT_RETRY_MS,
      retryOnMissingSocket,
      onAttemptFailed: ({ attempt, code, message, remainingMs }) => {
        if (code === "ENOENT") return;
        this.warnRunner(
          socketPath,
          { attempt, code, remainingMs, errorMessage: message },
          "Runner socket connect attempt failed",
        );
      },
      onFrameDropped: (drop) => this.logDroppedFrame(drop),
    });
    if (this.detached || (this.closed && !initializing && !this.closeCommandInFlight)) {
      connection.close();
      throw new Error("Runner host closed during IPC connection");
    }
    this.attachConnection(connection, socketPath);
    return connection;
  }

  private logDroppedFrame(drop: RunnerDroppedFrame): void {
    this.droppedFrameCount += 1;
    this.options.logger.error(
      runnerDroppedFrameLogContext(drop, this.droppedFrameCount),
      "Invalid observational runner frame dropped",
    );
  }

  private attachConnection(connection: RunnerIpcConnection, socketPath: string): void {
    if (this.connection) {
      this.options.logger.info(
        { ...this.runnerIdentityContext(socketPath) },
        "Runner host IPC connection replaced",
      );
      this.connection.close();
    }
    this.connection = connection;
    const connectedAtMs = (this.options.now ?? Date.now)();
    connection.onFrame(async (frame) => await this.trackFrameHandler(frame));
    connection.onFailure((error) => {
      if (this.connection !== connection || this.closed) return;
      this.connection = undefined;
      const connectedForMs = Math.max(
        0,
        (this.options.now ?? Date.now)() - connectedAtMs,
      );
      if (connectedForMs >= this.reconnectPolicy.stableConnectionMs) {
        this.reconnectAttempts = 0;
      }
      this.requestReconnect(socketPath, error, connectedForMs);
    });
    void this.replayPendingFrames().then(async () => {
      this.pump?.notifyAvailable();
      await this.reconcileActiveLifecycleTerminal();
    }).catch((error) => {
      this.options.logger.error({ err: error }, "Runner IPC replay failed");
      this.activeExecution?.stream.fail(asError(error));
    });
  }

  private requestReconnect(
    socketPath: string,
    error: Error,
    connectedForMs: number,
  ): void {
    if (this.closed) return;
    this.reconnectRequested = true;
    this.reconnectCause = error;
    if (this.reconnectInFlight) return;
    const reconnect = this.runReconnectLoop(socketPath, connectedForMs).finally(() => {
      if (this.reconnectInFlight === reconnect) this.reconnectInFlight = undefined;
      if (this.reconnectRequested && !this.closed) {
        this.requestReconnect(
          socketPath,
          this.reconnectCause ?? error,
          0,
        );
      }
    });
    this.reconnectInFlight = reconnect;
  }

  private async runReconnectLoop(
    socketPath: string,
    firstConnectedForMs: number,
  ): Promise<void> {
    let connectedForMs = firstConnectedForMs;
    while (this.reconnectRequested && !this.closed) {
      this.reconnectRequested = false;
      const reconnectAttempt = this.reconnectAttempts + 1;
      this.reconnectAttempts = reconnectAttempt;
      const reconnectBackoffStep = Math.min(
        reconnectAttempt,
        this.reconnectPolicy.maxAttempts,
      );
      const reconnectDelayMs = Math.min(
        this.reconnectPolicy.maxDelayMs,
        this.reconnectPolicy.initialDelayMs * 2 ** (reconnectBackoffStep - 1),
      );
      this.warnRunner(
        socketPath,
        {
          err: this.reconnectCause,
          connectedForMs,
          reconnectAttempt,
          reconnectBackoffStep,
          reconnectDelayMs,
          reconnectBackoffMaxStep: this.reconnectPolicy.maxAttempts,
        },
        "Runner IPC disconnected; reconnecting",
      );
      await (this.options.reconnectSleep ?? sleep)(reconnectDelayMs);
      if (this.closed) return;
      const spawned = this.spawnedProcess;
      if (spawned) {
        let identity: Awaited<ReturnType<typeof readRunnerRegistrationIdentity>> | undefined;
        try {
          identity = await readRunnerRegistrationIdentity(spawned.paths.sessionDirectory);
        } catch (error) {
          this.warnRunner(
            socketPath,
            { err: error, expectedRegistrationId: spawned.registrationId },
            "Runner registration identity could not be read; host continues reconnecting",
          );
          identity = undefined;
        }
        if (
          identity !== undefined
          && (
            !identity
            || identity.registrationId !== spawned.registrationId
            || identity.retiredAt !== undefined
            || identity.pid === null
          )
        ) {
          this.runnerLost = true;
          this.warnRunner(
            socketPath,
            {
              expectedRegistrationId: spawned.registrationId,
              currentRegistrationId: identity?.registrationId ?? null,
            },
            "Runner registration lost; host stops reconnecting",
          );
          this.failActiveExecution(
            "runner registration replaced or removed while the host was reconnecting",
          );
          await this.detachHost();
          return;
        }
        try {
          const writerLock = await (this.options.inspectWriterLock ?? inspectRunnerWriterLock)(
            spawned.paths.lockPath,
          );
          if (writerLock.kind === "free") {
            this.runnerLost = true;
            this.warnRunner(
              socketPath,
              { registrationId: spawned.registrationId },
              "Runner process is gone; host stops reconnecting",
            );
            return;
          }
        } catch (error) {
          this.warnRunner(
            socketPath,
            { err: error, registrationId: spawned.registrationId },
            "Runner writer lock could not be inspected; host continues reconnecting",
          );
        }
      }
      try {
        await this.connect(socketPath);
      } catch (error) {
        if (this.closed) return;
        this.reconnectCause = asError(error);
        this.reconnectRequested = true;
        connectedForMs = 0;
      }
    }
  }

  private warnRunner(socketPath: string, details: object, message: string): void {
    this.options.logger.warn({ ...this.runnerIdentityContext(socketPath), ...details }, message);
  }

  private runnerIdentityContext(socketPath: string): {
    sessionId: string;
    runnerDirectory: string;
    socketPath: string;
    dispatcherId: string;
  } {
    return {
      dispatcherId: this.instanceId,
      sessionId: this.spawnInput.sessionId,
      runnerDirectory: runnerProcessPaths(
        this.spawnInput.stateDirectory,
        this.spawnInput.sessionId,
      ).sessionDirectory,
      socketPath,
    };
  }

  private diagnosticContext(): {
    dispatcherId: string;
    sessionId: string | undefined;
    socketPath: string | undefined;
  } {
    return {
      dispatcherId: this.instanceId,
      sessionId: this.spawnInput?.sessionId,
      socketPath: this.socketPath,
    };
  }

  private async ensureConnection(): Promise<RunnerIpcConnection> {
    if (this.connection) return this.connection;
    if (this.reconnectInFlight) {
      await this.reconnectInFlight;
      if (this.connection) return this.connection;
    }
    if (this.runnerLost) {
      throw new Error(`Runner process is unavailable: ${this.spawnInput.sessionId}`);
    }
    if (!this.connecting) {
      this.connecting = this.ready.then(async () => {
        if (this.connection) return this.connection;
        if (!this.socketPath) throw new Error("Runner socket path unavailable");
        return await this.connect(this.socketPath);
      }).finally(() => {
        this.connecting = undefined;
      });
    }
    return await this.connecting;
  }

  private async handleFrame(
    frame: RunnerFrame,
  ): Promise<(() => Promise<void>) | undefined> {
    if (frame.channel === "event") {
      if (frame.kind === "request" && frame.request.kind === "host_call") {
        return await this.handleHostRequest(frame);
      }
      if (frame.kind === "request") this.startRequestLifetime(frame);
      this.pushActiveFrame(frame);
      return;
    }
    if (frame.channel !== "control") {
      throw new Error("Runner host received a command frame from child");
    }
    if (frame.kind === "outbox_available") {
      await this.ensurePump();
      await this.replayPendingFrames();
      this.pump?.notifyAvailable();
      return;
    }
    if (frame.kind === "host_call_applied") {
      await this.hostCallIdempotency.acknowledge(frame.correlationId).catch((error) => {
        this.options.logger.error({
          err: error,
          correlationId: frame.correlationId,
        }, "Runner host-call receipt cleanup deferred; durable owner remains authoritative");
      });
      this.recentHostResponses.delete(frame.correlationId);
      return;
    }
    if (frame.kind === "execution_ended") {
      await this.replayPendingFrames();
      const active = this.activeExecution;
      if (!active) return;
      if (active.commandId !== undefined && active.commandId !== frame.commandId) {
        this.options.logger.warn({
          sessionId: this.spawnInput.sessionId,
          activeCommandId: active.commandId,
          terminalCommandId: frame.commandId,
        }, "Runner terminal frame did not own the active execution");
        return;
      }
      active.commandId = frame.commandId;
      if (frame.error) {
        this.recordClosedEngineFailure(frame.commandId, frame.error);
        active.stream.fail(new Error(frame.error.message));
      } else active.stream.finish();
      this.clearActiveExecution(frame.commandId);
      return;
    }
  }

  private async trackFrameHandler(frame: RunnerFrame): Promise<void> {
    const hostCall = frame.channel === "event" && frame.kind === "request"
      && frame.request.kind === "host_call"
      ? frame.request
      : undefined;
    if (this.closed && !(this.closeCommandInFlight && hostCall)) return;
    let postResponse: (() => Promise<void>) | undefined;
    const handler = this.handleFrame(frame).then((continuation) => {
      postResponse = continuation;
    });
    const tracksClaudeRuntimeObservation = hostCall?.service === "claude_runtime"
      && hostCall.operation === "observe";
    this.inFlightFrameHandlers.add(handler);
    if (tracksClaudeRuntimeObservation) this.inFlightClaudeRuntimeObservations.add(handler);
    try {
      await handler;
    } finally {
      this.inFlightFrameHandlers.delete(handler);
      if (tracksClaudeRuntimeObservation) this.inFlightClaudeRuntimeObservations.delete(handler);
    }
    await postResponse?.();
  }

  private async handleHostRequest(
    frame: Extract<RunnerEventFrame, { kind: "request" }>,
  ): Promise<(() => Promise<void>) | undefined> {
    if (frame.request.kind !== "host_call") return;
    const cached = this.recentHostResponses.get(frame.correlationId);
    if (cached) {
      await this.sendBestEffort(cached);
      return;
    }
    let response: RunnerControlFrame;
    let postResponse = async (): Promise<void> => undefined;
    try {
      const call = {
        correlationId: frame.correlationId,
        service: frame.request.service,
        operation: frame.request.operation,
        args: frame.request.args,
      } satisfies RunnerHostCall;
      const { data } = await this.hostCallIdempotency.execute(
        call,
        async (idempotencyKey) => {
          if (idempotencyKey !== call.correlationId) {
            throw new Error("runner host-call idempotency key mismatch");
          }
          return await this.options.handleHostCall(call, (continuation) => {
            postResponse = continuation;
          });
        },
      );
      response = runnerControlResponseFrame(frame.correlationId, {
        status: "ok",
        ...(data !== undefined ? { data } : {}),
      });
    } catch (error) {
      response = runnerControlResponseFrame(frame.correlationId, {
        status: "error",
        error: { code: "host_call_failed", message: asError(error).message },
      });
    }
    this.recentHostResponses.set(frame.correlationId, response);
    while (this.recentHostResponses.size > RECENT_HOST_RESPONSE_LIMIT) {
      const oldest = this.recentHostResponses.keys().next().value;
      if (oldest === undefined) break;
      this.recentHostResponses.delete(oldest);
    }
    await this.sendBestEffort(response);
    return async () => {
      await postResponse().catch((error) => {
        this.options.logger.warn({
          err: error,
          correlationId: frame.correlationId,
        }, "Runner host post-response continuation failed; durable delivery remains pending");
      });
    };
  }

  private async ensurePump(): Promise<void> {
    if (this.pump) return;
    if (this.eventStreamReleased) return;
    // Socket attachment and recovery both replay immediately; publish one
    // initialization before the bootstrap read yields so they cannot double-register.
    if (!this.pumpInitialization) {
      this.pumpInitialization = this.initializePump().finally(() => {
        this.pumpInitialization = undefined;
      });
    }
    await this.pumpInitialization;
  }

  private async initializePump(): Promise<void> {
    if (this.pump) return;
    const bootstrap = await this.outbox.readBootstrap();
    if (!bootstrap) return;
    const pump = new EventOutboxPump(this.outbox, (error) => {
      this.options.logger.error({ err: error }, "Runner event outbox pump failed");
    }, {
      beforePublish: async () => await this.replayPendingFrames(),
      watchdog: {
        intervalMs: 15_000,
        retryAfterMs: 30_000,
        onSend: (details) => this.options.logger.warn(details, "Runner event outbox watchdog sent pending events"),
      },
      onQuarantine: (result) => {
        this.options.logger.warn({
          path: result.path,
          sourceSeq: result.sourceSeq,
          sessionId: result.sessionId,
          code: result.code,
          attempts: result.attempts,
        }, "Runner event outbox head quarantined after repeated rejection");
      },
    });
    const unregisterPump = this.options.pumpMux.register(pump);
    if (this.eventStreamReleased) {
      // Released while this initialization was in flight. Hand the stream back
      // immediately rather than leaving it registered to a dispatcher nobody
      // owns any more.
      unregisterPump();
      return;
    }
    this.pump = pump;
    this.unregisterPump = unregisterPump;
  }

  private async replayPendingFrames(): Promise<void> {
    const execution = this.activeExecution;
    if (!this.outbox || !execution) return;
    const outbox = this.outbox;
    await this.retryReplayRead(() => this.ensurePump());
    if (this.activeExecution !== execution || this.outbox !== outbox) return;
    const pending = await this.retryReplayRead(() => outbox.readPendingIpcFrames());
    let lastPushed: number | undefined;
    for (const entry of pending) {
      // The storage worker answers a message round trip later, so this read can
      // land after the next execution is installed and describe rows the host
      // has acknowledged since. Rows that are still pending stay in the journal
      // and the new execution's own replay reads them fresh.
      if (this.activeExecution !== execution) return;
      if (!this.pushActiveFrame(entry.frame, entry.frame_seq)) continue;
      lastPushed = entry.outbox_source_seq;
    }
    // Only the final accepted frame determines the pending record.
    if (lastPushed !== undefined) {
      const record = await this.retryReplayRead(() => outbox.readRecord(lastPushed));
      if (record && this.activeExecution === execution) this.latestPendingRecord = record;
    }
  }

  private async retryReplayRead<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof RunnerParentSharedWorkerLostError)) throw error;
      // The client verifies the pinned registration and stream when it reopens.
      return await read();
    }
  }

  private pushActiveFrame(frame: RunnerEventFrame, frameSeq?: number): boolean {
    const stream = this.activeExecution?.stream;
    if (!stream) return false;
    const pushed = stream.push(frame, frameSeq);
    if (!pushed || !isLogicalTurnCompleteFrame(frame)) return pushed;
    const commandId = this.activeExecution?.commandId;
    if (commandId) this.releaseActiveExecution(commandId);
    return true;
  }

  private releaseActiveExecution(commandId: string): void {
    const active = this.activeExecution;
    if (active?.commandId !== commandId) return;
    this.finishActiveRunnerObservation?.();
    this.finishActiveRunnerObservation = undefined;
    active.acceptsInterventions = false;
    this.abortRequestLifetimes(new Error("Runner execution completed"));
  }

  private startRequestLifetime(frame: Extract<RunnerEventFrame, { kind: "request" }>): void {
    this.finishRequestLifetime(frame.correlationId);
    const controller = new AbortController();
    const timeoutMs = frame.timeoutMs ?? COMMAND_TIMEOUT_MS;
    const timer = setTimeout(() => {
      const lifetime = this.requestLifetimes.get(frame.correlationId);
      if (!lifetime || lifetime.controller !== controller) return;
      this.requestLifetimes.delete(frame.correlationId);
      controller.abort(new Error(`Runner request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    this.requestLifetimes.set(frame.correlationId, { controller, timer, timeoutMs });
  }

  private finishRequestLifetime(correlationId: string): void {
    const lifetime = this.requestLifetimes.get(correlationId);
    if (!lifetime) return;
    clearTimeout(lifetime.timer);
    this.requestLifetimes.delete(correlationId);
  }

  private abortRequestLifetimes(reason: Error): void {
    for (const lifetime of this.requestLifetimes.values()) {
      clearTimeout(lifetime.timer);
      lifetime.controller.abort(reason);
    }
    this.requestLifetimes.clear();
  }

  private clearActiveExecution(commandId: string | undefined): void {
    if (this.activeExecution?.commandId !== commandId) return;
    this.finishActiveRunnerObservation?.();
    this.finishActiveRunnerObservation = undefined;
    this.activeExecution = undefined;
    this.abortRequestLifetimes(new Error("Runner execution ended"));
  }

  private failActiveExecution(message: string): void {
    const active = this.activeExecution;
    if (!active) return;
    active.stream.fail(new Error(message));
    this.clearActiveExecution(active.commandId);
  }

  private installActiveExecution(
    commandId: string | undefined,
    stream: ProcessFrameStream,
  ): void {
    const previous = this.activeExecution;
    if (previous?.stream.isSettled()) {
      this.clearActiveExecution(previous.commandId);
    }
    if (this.activeExecution) {
      throw new Error(
        `Runner execute command already active: ${this.activeExecution.commandId ?? "unknown"}`,
      );
    }
    this.activeExecution = {
      commandId,
      registrationId: this.spawnedProcess?.registrationId,
      stream,
      acceptsInterventions: true,
    };
  }

  private bindActiveExecution(stream: ProcessFrameStream): void {
    const active = this.activeExecution;
    if (!active || active.stream !== stream) return;
    active.registrationId = this.spawnedProcess?.registrationId;
  }

  private async reconcileActiveLifecycleTerminal(
    requiredCommandId?: string,
  ): Promise<boolean> {
    const active = this.activeExecution;
    if (!active) return false;
    const outbox = this.outbox;
    const lifecycle = await this.retryReplayRead(() => outbox.readLifecycle());
    if (this.activeExecution !== active) return false;
    if (!lifecycle) return false;
    const commandId = active.commandId ?? lifecycle.execution_command_id;
    if (requiredCommandId !== undefined && lifecycle.execution_command_id !== requiredCommandId) {
      throw new Error(`runner recovery command unavailable: ${requiredCommandId}`);
    }
    if (lifecycle.execution_command_id !== commandId) return false;
    if (active.registrationId !== undefined) {
      const spawned = this.spawnedProcess;
      if (!spawned || spawned.registrationId !== active.registrationId) return false;
    }
    active.commandId = commandId;
    if (lifecycle.execution_state === "running") return false;
    if (isClosedClaudeEngineFailure(this.spawnInput.backend, lifecycle.terminal_error)) {
      this.recordClosedEngineFailure(commandId, lifecycle.terminal_error);
    }
    this.settleActiveExecution(active, lifecycle);
    return true;
  }

  private settleActiveExecution(
    active: ActiveProcessExecution,
    lifecycle: RunnerLifecycleRecord,
  ): void {
    if (this.activeExecution !== active) return;
    if (lifecycle.execution_state === "completed" || lifecycle.execution_state === "closed") {
      active.stream.finish();
    } else {
      active.stream.fail(new Error(
        lifecycle.terminal_error?.message ?? `runner ${lifecycle.execution_state}`,
      ));
    }
    this.clearActiveExecution(lifecycle.execution_command_id);
  }

  private recordClosedEngineFailure(commandId: string, failure: unknown): void {
    const active = this.activeExecution;
    const spawned = this.spawnedProcess;
    if (
      !active
      || active.commandId !== commandId
      || !spawned
      || (active.registrationId !== undefined && active.registrationId !== spawned.registrationId)
      || !isClosedClaudeEngineFailure(this.spawnInput.backend, failure)
    ) return;
    this.closedEngineFailureRegistrationId = spawned.registrationId;
  }

  private async sendBestEffort(frame: RunnerFrame): Promise<void> {
    const connection = this.connection;
    if (!connection) return;
    await connection.send(frame).catch((error) => {
      this.options.logger.warn({ err: error }, "Runner host response dropped during reconnect");
    });
  }

  private async acknowledgeConsumedFrame(frameSeq: number): Promise<void> {
    this.latestConsumedFrameSeq = Math.max(this.latestConsumedFrameSeq ?? 0, frameSeq);
    if (this.stoppedRunnerWriter) {
      await this.stoppedRunnerWriter.acknowledgeHostFrame(frameSeq);
      return;
    }
    if (!this.closed && !this.closeCommandInFlight) {
      await this.sendBestEffort(hostFrameAppliedControlFrame(frameSeq));
    }
  }

  private async synchronizeChildCheckpoint(acknowledgedThrough: number): Promise<void> {
    if (this.stoppedRunnerWriter) {
      await this.stoppedRunnerWriter.acknowledge(
        this.outbox.streamId,
        acknowledgedThrough,
      );
      return;
    }
    if (!this.closed && !this.closeCommandInFlight && this.latestConsumedFrameSeq !== undefined) {
      await this.sendBestEffort(hostFrameAppliedControlFrame(this.latestConsumedFrameSeq));
    }
  }

  private async releaseHostResources(
    reason:
      | "close"
      | "detach"
      | "retire"
      | "rollback_execution"
      | "rollback_spawn"
      | "unadopted_recovery"
      | "offline_init_failed",
  ): Promise<void> {
    this.options.logger.info({
      ...this.diagnosticContext(),
      reason,
      hadConnection: this.connection !== undefined,
    }, "Runner host IPC connection released");
    // A socket attach can start pump initialization concurrently with terminal
    // cleanup. Let that single initializer settle before taking ownership of
    // its unregister handle, otherwise it could register after cleanup.
    if (this.pumpInitialization) {
      await Promise.allSettled([this.pumpInitialization]);
    }
    const finishActiveRunnerObservation = this.finishActiveRunnerObservation;
    this.finishActiveRunnerObservation = undefined;
    const connection = this.connection;
    this.connection = undefined;
    const unregisterPump = this.unregisterPump;
    this.unregisterPump = undefined;
    const outbox = this.outbox;
    this.outbox = undefined as never;
    const stoppedRunnerWriter = this.stoppedRunnerWriter;
    this.stoppedRunnerWriter = undefined;
    const stoppedRunnerWriterLock = this.stoppedRunnerWriterLock;
    this.stoppedRunnerWriterLock = undefined;
    await releaseRunnerHostResources([
      { name: "runner observation", run: () => finishActiveRunnerObservation?.() },
      { name: "IPC connection", run: () => connection?.close() },
      {
        name: "in-flight runner frames",
        run: async () => {
          await Promise.allSettled([...this.inFlightFrameHandlers]);
        },
      },
      { name: "event pump registration", run: () => unregisterPump?.() },
      { name: "parent outbox", run: async () => await outbox?.close() },
      { name: "offline writer", run: () => stoppedRunnerWriter?.close() },
      { name: "offline writer lock", run: async () => await stoppedRunnerWriterLock?.release() },
    ]);
  }

  private observeActiveExecution(commandId: string, operation: "execute" | "recover"): void {
    this.finishActiveRunnerObservation?.();
    this.finishActiveRunnerObservation = this.options.nodeStallMonitor?.beginRunnerOperation({
      sessionId: this.spawnInput.sessionId,
      commandId,
      operation: `execution:${operation}`,
    });
  }

}

function assertCommandAccepted(frame: RunnerCommandResultFrame): RunnerCommandResultFrame {
  if (frame.result.status === "ok") return frame;
  throw new Error(
    `Runner command ${frame.commandId} failed (${frame.result.error.code}): ${frame.result.error.message}`,
  );
}

function readActiveExecutionCommandId(frame: RunnerCommandResultFrame): string {
  if (frame.result.status === "ok" && isRecord(frame.result.data)) {
    const commandId = frame.result.data.executionCommandId;
    if (typeof commandId === "string" && commandId.length > 0) return commandId;
    if (commandId === null) throw new RunnerExecutionNotStartedError();
  }
  throw new Error("registered runner has no active execution command");
}

function readExecutionCommandId(frame: RunnerCommandResultFrame): string | null {
  if (frame.result.status === "ok" && isRecord(frame.result.data)) {
    const commandId = frame.result.data.executionCommandId;
    if (commandId === null) return null;
    if (typeof commandId === "string" && commandId.length > 0) return commandId;
  }
  throw new Error("registered runner returned invalid execution status");
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function validateReconnectPolicy(policy: RunnerIpcReconnectPolicy): RunnerIpcReconnectPolicy {
  for (const [name, value] of Object.entries(policy)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`runner reconnect ${name} must be a positive integer`);
    }
  }
  if (policy.initialDelayMs > policy.maxDelayMs) {
    throw new Error("runner reconnect initialDelayMs cannot exceed maxDelayMs");
  }
  return { ...policy };
}

async function sleep(delayMs: number): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, delayMs);
    timer.unref?.();
  });
}
