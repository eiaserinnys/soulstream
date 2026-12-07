import { retainEqualValue } from "./structural-equal";
import type { MutationErrorInfo, MutationInput, PendingMutation } from "./types";

export type EntityChangeListener = (entityIds: readonly string[]) => void;

export interface ReconcileEngineOptions<TEntity> {
  /** Combines two payloads of one version, such as a list summary and a detail response. */
  mergeSameVersion?: (existing: TEntity, incoming: TEntity) => TEntity;
  now?: () => number;
}

export class OptimisticReconcileEngine<TEntity extends { version: number }> {
  private readonly confirmedById = new Map<string, TEntity>();
  private pendingQueue: PendingMutation<TEntity>[] = [];
  private readonly effectiveById = new Map<string, TEntity | undefined>();
  private readonly listeners = new Set<EntityChangeListener>();

  constructor(private readonly options: ReconcileEngineOptions<TEntity> = {}) {}

  getConfirmed(entityId: string): TEntity | undefined {
    return this.confirmedById.get(entityId);
  }

  getEffective(entityId: string): TEntity | undefined {
    return this.effectiveById.get(entityId);
  }

  getPending(): readonly PendingMutation<TEntity>[] {
    return this.pendingQueue;
  }

  findPending(clientMutationId: string): PendingMutation<TEntity> | undefined {
    return this.pendingQueue.find((item) => item.clientMutationId === clientMutationId);
  }

  subscribe(listener: EntityChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  hydrateConfirmed(entities: readonly { id: string; entity: TEntity }[]): void {
    const changed: string[] = [];
    for (const { id, entity } of entities) {
      if (!this.storeConfirmed(id, entity, false)) continue;
      this.rebase(id);
      changed.push(id);
    }
    this.notify(changed);
  }

  applyConfirmed(entityId: string, entity: TEntity, clientMutationId?: string): void {
    const settled = this.settle(clientMutationId);
    const stored = this.storeConfirmed(entityId, entity, settled);
    if (!settled && !stored) return;
    this.rebase(entityId);
    this.notify([entityId]);
  }

  applyConfirmedDelete(entityId: string, version?: number, clientMutationId?: string): void {
    const settled = this.settle(clientMutationId);
    const existing = this.confirmedById.get(entityId);
    const stale = existing !== undefined && version !== undefined && version < existing.version;
    const removed = !stale && this.confirmedById.delete(entityId);
    if (!settled && !removed) return;
    this.rebase(entityId);
    this.notify([entityId]);
  }

  enqueue(input: MutationInput<TEntity>): void {
    const mutation: PendingMutation<TEntity> = {
      ...input,
      baseVersion: input.baseVersion ?? this.confirmedById.get(input.entityId)?.version ?? 0,
      createdAtMs: input.createdAtMs ?? (this.options.now ?? Date.now)(),
      status: "queued",
      attemptCount: 0,
    };
    const index = this.coalesceTarget(mutation);
    if (index === -1) {
      this.pendingQueue = [...this.pendingQueue, mutation];
    } else {
      const replaced = this.pendingQueue[index]!;
      this.replacePending(index, { ...mutation, baseVersion: replaced.baseVersion });
    }
    this.rebase(mutation.entityId);
    this.notify([mutation.entityId]);
  }

  markInFlight(
    clientMutationId: string,
    sentExpectedVersion: number | undefined,
  ): PendingMutation<TEntity> | undefined {
    return this.update(clientMutationId, (item) => ({
      status: "in_flight",
      attemptCount: item.attemptCount + 1,
      sentExpectedVersion,
    }));
  }

  markRetrying(clientMutationId: string, error: MutationErrorInfo): void {
    this.update(clientMutationId, () => ({ status: "retrying", lastError: error }));
  }

  requeueAfterConflict(clientMutationId: string, error: MutationErrorInfo): void {
    this.update(clientMutationId, (item) => ({
      status: "queued",
      conflictRetryCount: (item.conflictRetryCount ?? 0) + 1,
      lastError: error,
    }));
  }

  markFailed(clientMutationId: string, error: MutationErrorInfo): void {
    this.update(clientMutationId, () => ({ status: "failed", lastError: error }));
  }

  retryFailed(clientMutationId: string): void {
    if (this.findPending(clientMutationId)?.status !== "failed") return;
    this.update(clientMutationId, () => ({
      status: "queued",
      attemptCount: 0,
      conflictRetryCount: 0,
      lastError: undefined,
    }));
  }

  dismissFailed(clientMutationId: string): void {
    const target = this.findPending(clientMutationId);
    if (target?.status !== "failed") return;
    this.settle(clientMutationId);
    this.rebase(target.entityId);
    this.notify([target.entityId]);
  }

  /** Non-chat mutations are not resumed after a restart. */
  discardPendingOnRestart(): number {
    const discarded = this.pendingQueue;
    this.pendingQueue = [];
    const entityIds = [...new Set(discarded.map((item) => item.entityId))];
    for (const entityId of entityIds) this.rebase(entityId);
    this.notify(entityIds);
    return discarded.length;
  }

  private storeConfirmed(entityId: string, incoming: TEntity, settled: boolean): boolean {
    const existing = this.confirmedById.get(entityId);
    let next = incoming;
    if (existing) {
      if (incoming.version < existing.version) return false;
      if (incoming.version === existing.version) {
        const merge = this.options.mergeSameVersion;
        if (merge) next = merge(existing, incoming);
        else if (!settled) return false;
      }
    }
    const shared = retainEqualValue(existing, next);
    if (shared === existing) return false;
    this.confirmedById.set(entityId, shared);
    return true;
  }

  private settle(clientMutationId: string | undefined): boolean {
    if (clientMutationId === undefined || !this.findPending(clientMutationId)) return false;
    this.pendingQueue = this.pendingQueue.filter(
      (item) => item.clientMutationId !== clientMutationId,
    );
    return true;
  }

  private coalesceTarget(mutation: PendingMutation<TEntity>): number {
    if (!mutation.coalesceKey) return -1;
    for (let index = this.pendingQueue.length - 1; index >= 0; index -= 1) {
      const item = this.pendingQueue[index]!;
      if (item.status !== "queued") continue;
      if (item.entityType !== mutation.entityType || item.entityId !== mutation.entityId) continue;
      return item.coalesceKey === mutation.coalesceKey ? index : -1;
    }
    return -1;
  }

  private update(
    clientMutationId: string,
    patch: (item: PendingMutation<TEntity>) => Partial<PendingMutation<TEntity>>,
  ): PendingMutation<TEntity> | undefined {
    const index = this.pendingQueue.findIndex((item) => item.clientMutationId === clientMutationId);
    if (index === -1) return undefined;
    const current = this.pendingQueue[index]!;
    const next = { ...current, ...patch(current) };
    this.replacePending(index, next);
    this.rebase(next.entityId);
    this.notify([next.entityId]);
    return next;
  }

  private replacePending(index: number, next: PendingMutation<TEntity>): void {
    this.pendingQueue = this.pendingQueue.map((item, at) => (at === index ? next : item));
  }

  private rebase(entityId: string): void {
    let value = this.confirmedById.get(entityId);
    for (const mutation of this.pendingQueue) {
      if (mutation.entityId !== entityId || mutation.status === "failed") continue;
      value = mutation.applyOptimistic(value);
    }
    if (value === undefined) this.effectiveById.delete(entityId);
    else this.effectiveById.set(entityId, retainEqualValue(this.effectiveById.get(entityId), value));
  }

  private notify(entityIds: readonly string[]): void {
    if (entityIds.length === 0) return;
    for (const listener of this.listeners) listener(entityIds);
  }
}
