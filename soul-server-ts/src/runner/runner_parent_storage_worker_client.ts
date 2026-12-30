import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";

import type { ClaudeAccountTurnState } from "../engine/claude_account_pool.js";
import type { ClosedRunnerTailState } from "./closed_runner_tail_state.js";
import type { RunnerPhaseObservation } from "./runner_phase_observation.js";
import {
  deserializeRunnerParentStorageError,
  RUNNER_PARENT_STORAGE_IDENTITY_MISMATCH,
  type RunnerParentStorageBatch,
  type RunnerParentStorageBootstrap,
  type RunnerParentStorageLifecycleSummaryNotice,
  type RunnerParentStorageObservation,
  type RunnerParentStorageOperation,
  type RunnerParentStorageOperationMap,
  type RunnerParentStorageOutboxOpenInput,
  type RunnerParentStoragePendingFrame,
  type RunnerParentStorageQuarantineInput,
  type RunnerParentStorageQuarantineResult,
  type RunnerParentStorageReceipt,
  type RunnerParentStorageRecord,
  type RunnerParentStorageRecoveryInput,
  type RunnerParentStorageRequest,
  type RunnerParentStorageResponse,
  type RunnerParentStorageSnapshot,
  type RunnerParentStorageWorkerMessage,
  type RunnerParentStorageMessageEnvelope,
} from "./runner_parent_storage_protocol.js";
import type {
  RunnerDurableInspection,
  RunnerDurableRetentionProbe,
  RunnerRegistration,
} from "./runner_process_registry.js";
import type { RecoveredRunnerIdentity } from "./runner_registration_identity.js";
import type { RunnerSqliteTransactionEvent, RunnerSqliteTransactionObserver } from "./runner_sqlite_connection.js";
import type { RunnerLifecycleRecord } from "./sqlite_runner_lifecycle.js";

export interface RunnerParentStorageWorkerClientOptions {
  databasePath?: string;
  sessionId?: string;
  phaseObservation?: RunnerPhaseObservation;
  transactionObserver?: RunnerSqliteTransactionObserver;
  sharedWorker?: boolean;
  workerFactory?: (workerData: Record<string, unknown>) => Worker;
}

/** Parent-only observation for one request; never sent over the wire. */
export interface RunnerParentStorageRequestObservation {
  phaseObservation?: RunnerPhaseObservation;
  transactionObserver?: RunnerSqliteTransactionObserver;
  databasePath?: string;
  sessionId?: string;
  onSummaryNotice?: (notice: RunnerParentStorageLifecycleSummaryNotice) => void;
}

export interface RunnerParentStorageSnapshotResult<T> {
  value: T;
  snapshot?: RunnerParentStorageSnapshot;
}

type ClientState = "opening" | "open" | "closing" | "closed" | "failed";

interface PendingRequest {
  resolve: (result: { value: unknown; snapshot?: RunnerParentStorageSnapshot }) => void;
  reject: (error: Error) => void;
  observation?: RunnerParentStorageRequestObservation;
  failure?: Error;
  timeout: NodeJS.Timeout;
}

interface OpenPhase {
  requestId: number;
  phase: string;
  settle: (error?: Error) => void;
}

const WORKER_ENTRY_CANDIDATES = [
  "./runner_parent_storage_worker_entry.js",
  "./runner/runner_parent_storage_worker_entry.js",
  "./runner_parent_storage_worker_entry.ts",
];

export class RunnerParentSharedWorkerLostError extends Error {
  constructor(cause: Error) {
    super(cause.message, { cause });
    this.name = "RunnerParentSharedWorkerLostError";
  }
}

export class RunnerParentStorageWorkerClient {
  private static shared: Worker | undefined;
  private static consecutiveLosses = 0;
  private static lastLossAt = 0;
  private static sharedStartedAt = 0;
  private static loseShared?: (error: Error) => void;
  private usingSharedWorker = false;
  private closeTimeout?: NodeJS.Timeout;
  private termination?: Promise<number>;
  private static readonly clients = new Map<string, RunnerParentStorageWorkerClient>();
  private sharedInput?: RunnerParentStorageOutboxOpenInput;
  private reopening?: Promise<void>;
  private reopenRefused = false;
  private readonly clientId = randomUUID();
  private readonly pending = new Map<number, PendingRequest>();
  private readonly transactions = new Map<string, {
    observer: RunnerSqliteTransactionObserver;
    event: RunnerSqliteTransactionEvent;
  }>();
  private readonly openPhases = new Map<number, OpenPhase>();
  private readonly workerPhaseElapsedMs = new Map<string, number>();
  private state: ClientState = "opening";
  private worker: Worker | undefined;
  private nextRequestId = 0;
  private closeRequestId: number | undefined;
  private closeResponseReceived = false;
  private closePromise: Promise<void> | undefined;
  private closeResolve: (() => void) | undefined;
  private closeReject: ((error: Error) => void) | undefined;
  private exitCode: number | undefined;
  private finished = false;
  private terminalError: Error | undefined;

  constructor(private readonly options: RunnerParentStorageWorkerClientOptions) {}

  async open(
    input: RunnerParentStorageOutboxOpenInput,
  ): Promise<RunnerParentStorageSnapshot> {
    if (this.options.sharedWorker && !this.options.workerFactory && input.mode === "normal") {
      this.sharedInput = input;
    }
    await this.startWorker();
    const worker = this.worker;
    const result = await this.request("open", this.sharedInput
      ? { ...input, pinRegistration: true }
      : input);
    const snapshot = this.requireSnapshot(result.snapshot, "open");
    this.finishOpening(worker);
    return snapshot;
  }

  async openRecovery(): Promise<void> {
    await this.startWorker();
    const worker = this.worker;
    await this.request("open", { mode: "recovery" });
    this.finishOpening(worker);
  }

  private finishOpening(worker: Worker | undefined): void {
    if (!worker || this.worker !== worker || this.state !== "opening") {
      throw this.terminalError ?? new Error("runner parent storage worker was lost during open");
    }
    this.state = "open";
  }

  isTerminal(): boolean {
    return this.state === "failed" || this.state === "closed";
  }

  async disposeAfterOpenFailure(): Promise<void> {
    const worker = this.worker;
    if (!worker) {
      await this.termination?.catch(() => {});
      return;
    }
    try {
      if (this.usingSharedWorker) await this.closeWorker();
      else {
        this.state = "closed";
        this.worker = undefined;
        await worker.terminate();
      }
    } catch {
      // The worker may already be gone after a transport failure.
    }
  }

  async readBootstrap(): Promise<
    RunnerParentStorageSnapshotResult<RunnerParentStorageBootstrap | null>
  > {
    return await this.request("readBootstrap", undefined);
  }

  async readBatch(
    maxEvents?: number,
  ): Promise<RunnerParentStorageSnapshotResult<RunnerParentStorageBatch | null>> {
    return await this.request("readBatch", { maxEvents });
  }

  async acknowledge(
    streamId: string,
    acknowledgedThrough: number,
  ): Promise<RunnerParentStorageSnapshot> {
    try {
      const result = await this.request("acknowledge", { streamId, acknowledgedThrough });
      return this.requireSnapshot(result.snapshot, "acknowledge");
    } catch (error) {
      if (this.state !== "failed" || !this.sharedInput?.expectedIdentity || this.closePromise) throw error;
      const { snapshot } = await this.readBootstrap();
      if (snapshot?.bootstrap?.stream_id === streamId
        && snapshot.acknowledgedThrough !== null
        && snapshot.acknowledgedThrough >= acknowledgedThrough) return snapshot;
      throw error;
    }
  }

  async quarantineHead(
    input: RunnerParentStorageQuarantineInput,
  ): Promise<RunnerParentStorageSnapshotResult<RunnerParentStorageQuarantineResult>> {
    const result = await this.request("quarantineHead", input);
    return { value: result.value, snapshot: this.requireSnapshot(result.snapshot, "quarantineHead") };
  }

  async readRecord(sourceSeq: number): Promise<RunnerParentStorageRecord | null> {
    return (await this.request("readRecord", { sourceSeq })).value;
  }

  async readLatestPendingRecord(): Promise<
    RunnerParentStorageSnapshotResult<RunnerParentStorageRecord | null>
  > {
    return await this.request("readLatestPendingRecord", undefined);
  }

  async readPendingIpcFrames(): Promise<RunnerParentStoragePendingFrame[]> {
    return (await this.request("readPendingIpcFrames", undefined)).value;
  }

  async hasPendingDurableWork(): Promise<RunnerParentStorageSnapshotResult<boolean>> {
    return await this.request("hasPendingDurableWork", undefined);
  }

  async readHostCallApplied(
    correlationId: string,
  ): Promise<RunnerParentStorageReceipt | null> {
    return (await this.request("readHostCallApplied", { correlationId })).value;
  }

  async recordHostCallApplied(input: {
    correlationId: string;
    service: string;
    operation: string;
    createdAt: string;
  }): Promise<void> {
    await this.request("recordHostCallApplied", input);
  }

  async acknowledgeHostCall(correlationId: string): Promise<void> {
    await this.request("acknowledgeHostCall", { correlationId });
  }

  async readLifecycle(
    input: RunnerParentStorageRecoveryInput,
    observation?: RunnerParentStorageRequestObservation,
  ): Promise<RunnerLifecycleRecord | null> {
    return (await this.request("readLifecycle", input, observation)).value;
  }

  async readAuthoritativeLifecycle(
    input: RunnerParentStorageRecoveryInput,
    observation?: RunnerParentStorageRequestObservation,
  ): Promise<RunnerLifecycleRecord | null> {
    return (await this.request("readAuthoritativeLifecycle", input, observation)).value;
  }

  async readClosedTail(
    input: { databasePath: string; sessionId: string },
    observation?: RunnerParentStorageRequestObservation,
  ): Promise<ClosedRunnerTailState> {
    return (await this.request("readClosedTail", input, observation)).value;
  }

  async readSqliteIdentity(
    input: { databasePath: string },
    observation?: RunnerParentStorageRequestObservation,
  ): Promise<RecoveredRunnerIdentity | null> {
    return (await this.request("readSqliteIdentity", input, observation)).value;
  }

  async inspectDurableState(
    input: { registration: RunnerRegistration },
    observation?: RunnerParentStorageRequestObservation,
  ): Promise<RunnerDurableInspection> {
    return (await this.request("inspectDurableState", input, observation)).value;
  }

  async probeDurableRetention(
    input: { registration: RunnerRegistration },
    observation?: RunnerParentStorageRequestObservation,
  ): Promise<RunnerDurableRetentionProbe> {
    return (await this.request("probeDurableRetention", input, observation)).value;
  }

  async readClaudeAccountTurnState(
    input: { databasePath: string; sessionId: string },
    observation?: RunnerParentStorageRequestObservation,
  ): Promise<ClaudeAccountTurnState | null> {
    return (await this.request("readClaudeAccountTurnState", input, observation)).value;
  }

  async prepareRunnerDatabase(
    input: { databasePath: string },
    observation?: RunnerParentStorageRequestObservation,
  ): Promise<void> {
    await this.request("prepareRunnerDatabase", input, observation);
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closePromise = this.reopening
      ? this.reopening.then(
        () => this.closeWorker(),
        () => this.closeWorker(),
      )
      : this.closeWorker();
    return this.closePromise;
  }

  private closeWorker(): Promise<void> {
    if (this.state === "failed") {
      if (!this.sharedInput) return Promise.reject(this.terminalError);
      this.state = "closed";
      return Promise.resolve();
    }
    if (this.state === "closed") {
      return Promise.resolve();
    }
    this.state = "closing";
    const completion = new Promise<void>((resolve, reject) => {
      this.closeResolve = resolve;
      this.closeReject = reject;
    });
    const worker = this.worker;
    if (!worker) {
      this.state = "closed";
      this.settleClose(new Error("runner parent storage worker is not started"));
      return completion;
    }
    const requestId = ++this.nextRequestId;
    this.closeRequestId = requestId;
    this.closeTimeout = this.requestTimeout(worker, "close");
    try {
      worker.postMessage({
        ...(this.usingSharedWorker && { clientId: this.clientId }),
        type: "request",
        requestId,
        operation: "close",
        input: undefined,
      } satisfies RunnerParentStorageRequest);
    } catch (error) {
      this.transportFailed(worker, new Error("runner parent storage worker postMessage failed", { cause: error }));
    }
    return completion;
  }

  workerPhaseDurationsMs(): Record<string, number> {
    return Object.fromEntries(this.workerPhaseElapsedMs);
  }

  private async startWorker(): Promise<void> {
    this.state = "opening";
    this.exitCode = undefined;
    this.closeRequestId = undefined;
    this.closeResponseReceived = false;
    if (this.options.workerFactory) {
      this.worker = this.options.workerFactory({});
      this.attachWorker(this.worker);
      return;
    }
    const url = await resolveWorkerEntryUrl();
    if (!this.sharedInput) {
      this.worker = this.createWorker(url);
      this.attachWorker(this.worker);
      return;
    }
    const pool = RunnerParentStorageWorkerClient;
    // Recovery may open the same session before an earlier dispatcher detaches.
    if (!pool.shared && Date.now() - pool.lastLossAt < 60_000) {
      if (pool.consecutiveLosses >= 3) {
        this.usingSharedWorker = false;
        this.worker = this.createWorker(url);
        this.attachWorker(this.worker);
        return;
      }
      const remaining = pool.lastLossAt + 100 * 2 ** (pool.consecutiveLosses - 1) - Date.now();
      if (remaining > 0) await delay(remaining);
    }
    if (!pool.shared) {
      if (Date.now() - pool.lastLossAt >= 60_000) pool.consecutiveLosses = 0;
      const worker = this.createWorker(url);
      pool.shared = worker;
      pool.sharedStartedAt = Date.now();
      worker.on("message", (message: RunnerParentStorageMessageEnvelope) => {
        if (pool.shared !== worker) return;
        const client = message.clientId === undefined ? undefined : pool.clients.get(message.clientId);
        if (client) client.handleMessage(message);
        else console.warn("Undelivered runner parent storage message", message.type, message.requestId);
      });
      const lost = (error: Error) => {
        if (pool.shared !== worker) return;
        pool.shared = undefined;
        pool.lastLossAt = Date.now();
        pool.consecutiveLosses = pool.lastLossAt - pool.sharedStartedAt >= 60_000
          ? 1
          : pool.consecutiveLosses + 1;
        void worker.terminate().catch(() => {});
        const clients = [...pool.clients.values()];
        pool.clients.clear();
        const loss = new RunnerParentSharedWorkerLostError(error);
        for (const client of clients) client.fail(loss);
      };
      pool.loseShared = lost;
      worker.on("error", error => lost(new Error("runner parent storage worker failed", { cause: error })));
      worker.on("exit", code => lost(new Error(`runner parent storage worker exited with code ${code}`)));
    }
    this.usingSharedWorker = true;
    this.worker = pool.shared;
    pool.clients.set(this.clientId, this);
  }

  private releaseClient(worker: Worker): void {
    const pool = RunnerParentStorageWorkerClient;
    if (pool.shared !== worker || !this.usingSharedWorker) return;
    pool.clients.delete(this.clientId);
    if (!pool.clients.size) {
      pool.shared = undefined;
      void worker.terminate().catch(() => {});
    }
  }

  private async reopen(input: RunnerParentStorageOutboxOpenInput): Promise<void> {
    this.finished = false;
    try {
      await this.open(input);
    } catch (error) {
      this.reopenRefused = (error as NodeJS.ErrnoException).code === RUNNER_PARENT_STORAGE_IDENTITY_MISMATCH;
      await this.disposeAfterOpenFailure();
      this.finished = false;
      this.fail(error as Error);
      throw error;
    } finally {
      this.reopening = undefined;
    }
  }

  private createWorker(entryUrl: URL): Worker {
    const workerData = {};
    if (entryUrl.pathname.endsWith(".js")) {
      return new Worker(entryUrl, { workerData });
    }
    const source = `
      const { pathToFileURL } = require("node:url");
      import("tsx/esm/api").then(({ tsImport }) =>
        tsImport(${JSON.stringify(entryUrl.href)}, pathToFileURL(process.cwd() + "/").href)
      ).catch((error) => {
        console.error(error);
        process.exit(1);
      });
    `;
    return new Worker(source, { eval: true, workerData });
  }

  private attachWorker(worker: Worker): void {
    worker.on("message", (message: RunnerParentStorageWorkerMessage) => {
      if (this.worker === worker) this.handleMessage(message);
    });
    worker.on("error", (error: Error) => {
      if (this.worker === worker) this.handleError(error);
    });
    worker.on("exit", (code: number) => {
      if (this.worker === worker) this.handleExit(code);
    });
  }

  private async request<K extends RunnerParentStorageOperation>(
    operation: K,
    input: RunnerParentStorageOperationMap[K]["input"],
    observation?: RunnerParentStorageRequestObservation,
  ): Promise<RunnerParentStorageSnapshotResult<RunnerParentStorageOperationMap[K]["output"]>> {
    if (operation !== "open" && this.sharedInput && !this.closePromise) {
      if (this.state === "failed" && this.sharedInput.expectedIdentity && !this.reopenRefused) {
        this.reopening ??= this.reopen(this.sharedInput);
      }
      if (this.reopening) await this.reopening;
    }
    if (operation !== "open" && this.closePromise && (this.reopening || this.state !== "failed")) {
      return Promise.reject(new Error(
        `runner parent storage worker is ${this.state === "closed" ? "closed" : "closing"}`,
      ));
    }
    if (this.state === "failed") {
      return Promise.reject(this.terminalError);
    }
    if (this.state === "closing" || this.state === "closed") {
      return Promise.reject(new Error(`runner parent storage worker is ${this.state}`));
    }
    const worker = this.worker;
    if (!worker) {
      return Promise.reject(new Error("runner parent storage worker is not started"));
    }
    const requestId = ++this.nextRequestId;
    const inner = new Promise<{ value: unknown; snapshot?: RunnerParentStorageSnapshot }>(
      (resolve, reject) => {
        this.pending.set(requestId, {
          resolve: resolve as PendingRequest["resolve"],
          reject,
          timeout: this.requestTimeout(worker, operation),
          ...(observation ? { observation } : {}),
        });
      },
    );
    const phaseObservation = observation?.phaseObservation ?? this.options.phaseObservation;
    const sessionId = observation?.sessionId ?? this.options.sessionId;
    const databasePath = observation?.databasePath ?? this.options.databasePath;
    const wait = phaseObservation
      ? phaseObservation.runAsync("dbWorkerWait", {
        ...(sessionId ? { sessionId } : {}),
        ...(databasePath ? { databasePath } : {}),
        label: `runner parent storage ${operation}`,
      }, async () => await inner)
      : inner;
    try {
      // The generic call site keeps `operation` and `input` correlated; the
      // request union cannot express that correlation through a type parameter.
      const request = {
        type: "request",
        requestId,
        operation,
        input,
      } as unknown as RunnerParentStorageRequest;
      worker.postMessage(this.usingSharedWorker ? { ...request, clientId: this.clientId } : request);
    } catch (error) {
      this.transportFailed(worker, new Error("runner parent storage worker postMessage failed", { cause: error }));
    }
    return await (wait as Promise<
      RunnerParentStorageSnapshotResult<RunnerParentStorageOperationMap[K]["output"]>
    >);
  }

  private handleMessage(message: RunnerParentStorageWorkerMessage): void {
    if (this.finished) return;
    switch (message.type) {
      case "result":
        this.handleResult(message);
        break;
      case "phase_begin":
        this.handlePhaseBegin(message);
        break;
      case "phase_end":
        this.handlePhaseEnd(message);
        break;
      case "transaction":
        this.handleTransaction(message);
        break;
      case "summary_notice":
        this.handleSummaryNotice(message);
        break;
    }
  }

  private handleResult(message: RunnerParentStorageResponse): void {
    if (message.requestId === this.closeRequestId) {
      this.handleCloseResult(message);
      return;
    }
    const pending = this.pending.get(message.requestId);
    if (!pending) return;
    clearTimeout(pending.timeout);
    this.pending.delete(message.requestId);
    if (message.ok) {
      const streamId = message.snapshot?.bootstrap?.stream_id;
      const registrationId = message.snapshot?.registrationId;
      if (this.sharedInput && registrationId) {
        const expected = this.sharedInput.expectedIdentity;
        if (!expected || (expected.streamId === undefined && streamId !== undefined)) {
          this.sharedInput = {
            ...this.sharedInput,
            expectedIdentity: { registrationId: expected?.registrationId ?? registrationId, streamId },
          };
        }
      }
      pending.resolve({
        value: message.value,
        ...(message.snapshot ? { snapshot: message.snapshot } : {}),
      });
      return;
    }
    pending.reject(
      pending.failure ?? deserializeRunnerParentStorageError(message.error),
    );
  }

  private handleCloseResult(message: RunnerParentStorageResponse): void {
    if (this.usingSharedWorker && this.worker) {
      this.releaseClient(this.worker);
      this.exitCode = 0;
    }
    if (!message.ok) {
      this.finished = true;
      this.state = "closed";
      this.settleClose(deserializeRunnerParentStorageError(message.error));
      return;
    }
    this.closeResponseReceived = true;
    if (this.exitCode !== undefined) {
      this.finishCloseWithExit(this.exitCode);
    }
  }

  private handlePhaseBegin(
    message: Extract<RunnerParentStorageObservation, { type: "phase_begin" }>,
  ): void {
    let settle: (error?: Error) => void = () => {};
    const phaseObservation = this.pending.get(message.requestId)?.observation?.phaseObservation
      ?? this.options.phaseObservation;
    if (phaseObservation) {
      let settlePhase!: (error?: Error) => void;
      const settled = new Promise<void>((resolve, reject) => {
        settlePhase = (error?: Error) => {
          if (error) reject(error);
          else resolve();
        };
      });
      const run = phaseObservation.runAsync(
        message.phase,
        message.context,
        async () => await settled,
      );
      run.catch(() => {});
      settle = settlePhase;
    }
    this.openPhases.set(message.phaseId, {
      requestId: message.requestId,
      phase: message.phase,
      settle,
    });
  }

  private handlePhaseEnd(
    message: Extract<RunnerParentStorageObservation, { type: "phase_end" }>,
  ): void {
    const phase = this.openPhases.get(message.phaseId);
    if (!phase) return;
    this.openPhases.delete(message.phaseId);
    this.workerPhaseElapsedMs.set(
      phase.phase,
      (this.workerPhaseElapsedMs.get(phase.phase) ?? 0) + message.elapsedMs,
    );
    if (!message.error) {
      phase.settle();
      return;
    }
    const pending = this.pending.get(phase.requestId);
    if (pending?.failure) {
      phase.settle(pending.failure);
      return;
    }
    const error = deserializeRunnerParentStorageError(message.error);
    if (pending) pending.failure = error;
    phase.settle(error);
  }

  private handleTransaction(
    message: Extract<RunnerParentStorageObservation, { type: "transaction" }>,
  ): void {
    const observer = this.pending.get(message.requestId)?.observation?.transactionObserver
      ?? this.options.transactionObserver;
    if (!observer) return;
    const event = {
      ...message.event,
      transactionId: `${this.clientId}:${message.event.transactionId}`,
    };
    if (event.stage === "completed" || event.stage === "failed") {
      this.transactions.delete(event.transactionId);
    } else {
      this.transactions.set(event.transactionId, { observer, event });
    }
    try {
      observer(event);
    } catch {
      // Observation failures never change storage results.
    }
  }

  private handleSummaryNotice(message: RunnerParentStorageLifecycleSummaryNotice): void {
    const notify = this.pending.get(message.requestId)?.observation?.onSummaryNotice;
    if (!notify) return;
    try {
      notify(message);
    } catch {
      // Observation failures never change storage results.
    }
  }

  private handleError(error: Error): void {
    if (this.finished) return;
    this.fail(new Error("runner parent storage worker failed", { cause: error }));
  }

  private handleExit(code: number): void {
    this.exitCode = code;
    if (this.finished) return;
    if (this.state === "closing") {
      if (this.closeResponseReceived) {
        this.finishCloseWithExit(code);
        return;
      }
      this.fail(
        new Error("runner parent storage worker exited before completing the close request"),
      );
      return;
    }
    this.fail(
      new Error("runner parent storage worker exited before completing the request"),
    );
  }

  private finishCloseWithExit(code: number): void {
    if (code === 0) {
      this.finished = true;
      this.state = "closed";
      this.settleClose();
      return;
    }
    this.fail(
      new Error(`runner parent storage worker exited with code ${code} before completing close`),
    );
  }

  private fail(error: Error): void {
    if (this.finished) return;
    this.finished = true;
    this.terminalError = error;
    this.state = "failed";
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
    for (const phase of this.openPhases.values()) phase.settle(error);
    this.openPhases.clear();
    const observedAtMonoMs = performance.now();
    for (const { observer, event } of this.transactions.values()) {
      try {
        observer({
          ...event,
          stage: "failed",
          errorCode: "WORKER_LOST",
          observedAtMonoMs,
          elapsedMs: observedAtMonoMs - event.startedAtMonoMs,
          attemptElapsedMs: observedAtMonoMs - event.attemptStartedAtMonoMs,
        });
      } catch {
        // Observation failures never change storage results.
      }
    }
    this.transactions.clear();
    this.settleClose(error);
    const worker = this.worker;
    this.worker = undefined;
    if (worker && this.usingSharedWorker) {
      this.releaseClient(worker);
    } else if (worker) {
      this.termination = worker.terminate();
      void this.termination.catch(() => {});
    }
  }

  private requestTimeout(worker: Worker, operation: string): NodeJS.Timeout {
    return setTimeout(() => {
      if (this.worker !== worker) return;
      const error = new Error(`runner parent storage worker timed out during ${operation}`);
      this.transportFailed(worker, error);
    }, 30_000).unref();
  }

  private transportFailed(worker: Worker, error: Error): void {
    const pool = RunnerParentStorageWorkerClient;
    if (pool.shared === worker && pool.loseShared) pool.loseShared(error);
    else this.fail(error);
  }

  private settleClose(error?: Error): void {
    clearTimeout(this.closeTimeout);
    const resolve = this.closeResolve;
    const reject = this.closeReject;
    this.closeResolve = undefined;
    this.closeReject = undefined;
    if (error) reject?.(error);
    else resolve?.();
  }

  private requireSnapshot(
    snapshot: RunnerParentStorageSnapshot | undefined,
    operation: string,
  ): RunnerParentStorageSnapshot {
    if (!snapshot) {
      throw new Error(`runner parent storage worker did not report a snapshot for ${operation}`);
    }
    return snapshot;
  }
}

async function resolveWorkerEntryUrl(): Promise<URL> {
  const candidates = WORKER_ENTRY_CANDIDATES.map(
    (candidate) => new URL(candidate, import.meta.url),
  );
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the next layout.
    }
  }
  throw new Error("runner parent storage worker entry is missing");
}
