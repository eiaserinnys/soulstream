import type { OptimisticReconcileEngine } from "./reconcile-engine";
import { DEFAULT_BACKOFF_MS, defaultTimerScheduler, type TimerScheduler } from "./timer-scheduler";
import type { MutationTransportResult, PendingMutation } from "./types";

export interface EntityLaneSchedulerOptions<TEntity extends { version: number }> {
  engine: OptimisticReconcileEngine<TEntity>;
  transport: (mutation: PendingMutation<TEntity>) => Promise<MutationTransportResult<TEntity>>;
  backoffMs?: readonly number[];
  timer?: TimerScheduler;
}

interface Lane {
  clientMutationId: string;
  cancelRetry?: () => void;
}

export class EntityLaneScheduler<TEntity extends { version: number }> {
  private readonly lanes = new Map<string, Lane>();
  private readonly unsubscribe: () => void;
  private pumpScheduled = false;
  private disposed = false;

  constructor(private readonly options: EntityLaneSchedulerOptions<TEntity>) {
    this.unsubscribe = options.engine.subscribe(() => {
      this.cancelSettledRetries();
      this.schedulePumpAfterCurrentTick();
    });
    this.schedulePumpAfterCurrentTick();
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    for (const lane of this.lanes.values()) lane.cancelRetry?.();
    this.lanes.clear();
  }

  private schedulePumpAfterCurrentTick(): void {
    if (this.pumpScheduled) return;
    this.pumpScheduled = true;
    void Promise.resolve().then(() => {
      this.pumpScheduled = false;
      this.pump();
    });
  }

  private pump(): void {
    if (this.disposed) return;
    const { engine } = this.options;
    for (const mutation of engine.getPending()) {
      if (mutation.status !== "queued") continue;
      const key = `${mutation.entityType}:${mutation.entityId}`;
      if (this.lanes.has(key)) continue;
      const expectedVersion = mutation.sendExpectedVersion
        ? engine.getConfirmed(mutation.entityId)?.version
        : undefined;
      void this.send(key, mutation.clientMutationId, expectedVersion);
    }
  }

  private async send(
    key: string,
    clientMutationId: string,
    expectedVersion: number | undefined,
  ): Promise<void> {
    this.lanes.set(key, { clientMutationId });
    const mutation = this.options.engine.markInFlight(clientMutationId, expectedVersion);
    if (!mutation) return this.release(key);
    let result: MutationTransportResult<TEntity>;
    try {
      result = await this.options.transport(mutation);
    } catch (error) {
      result = { kind: "transient", message: String(error) };
    }
    if (!this.disposed) this.handle(key, mutation, result);
  }

  private handle(
    key: string,
    sent: PendingMutation<TEntity>,
    result: MutationTransportResult<TEntity>,
  ): void {
    const { engine } = this.options;
    const { clientMutationId, entityId } = sent;
    if (result.kind === "success") {
      const { receipt } = result;
      if ("entity" in receipt) engine.applyConfirmed(entityId, receipt.entity, clientMutationId);
      else engine.applyConfirmedDelete(entityId, receipt.version, clientMutationId);
      return this.release(key);
    }

    if (result.kind === "conflict" && result.currentEntity) {
      engine.applyConfirmed(entityId, result.currentEntity);
    }
    const current = engine.findPending(clientMutationId);
    if (!current) return this.release(key);
    const error = { kind: result.kind, message: result.message, status: result.status };

    if (result.kind === "transient") {
      const delayMs = (this.options.backoffMs ?? DEFAULT_BACKOFF_MS)[current.attemptCount - 1];
      if (delayMs !== undefined) return this.resendSameRequestLater(key, sent, delayMs, error);
    }
    if (
      result.kind === "conflict"
      && current.autoRetryOnVersionConflict
      && (current.conflictRetryCount ?? 0) < 1
    ) {
      engine.requeueAfterConflict(clientMutationId, error);
    } else {
      engine.markFailed(clientMutationId, error);
    }
    this.release(key);
  }

  private resendSameRequestLater(
    key: string,
    sent: PendingMutation<TEntity>,
    delayMs: number,
    error: NonNullable<PendingMutation<TEntity>["lastError"]>,
  ): void {
    this.options.engine.markRetrying(sent.clientMutationId, error);
    const timer = this.options.timer ?? defaultTimerScheduler;
    this.lanes.set(key, {
      clientMutationId: sent.clientMutationId,
      cancelRetry: timer.schedule(() => {
        void this.send(key, sent.clientMutationId, sent.sentExpectedVersion);
      }, delayMs),
    });
  }

  private cancelSettledRetries(): void {
    for (const [key, lane] of this.lanes) {
      if (!lane.cancelRetry || this.options.engine.findPending(lane.clientMutationId)) continue;
      lane.cancelRetry();
      this.lanes.delete(key);
    }
  }

  private release(key: string): void {
    this.lanes.delete(key);
    this.schedulePumpAfterCurrentTick();
  }
}
