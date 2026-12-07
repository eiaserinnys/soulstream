export type OptimisticEntityType = "card" | "folder" | "session";

export type MutationLifecycleStatus = "queued" | "in_flight" | "retrying" | "failed";

export interface MutationErrorInfo {
  kind: "conflict" | "transient" | "permanent";
  message?: string;
  status?: number;
}

export interface PendingMutation<TEntity, TPayload = unknown> {
  clientMutationId: string;
  idempotencyKey: string;
  entityType: OptimisticEntityType;
  entityId: string;
  opKind: string;
  baseVersion: number;
  /** Set only for operations that depend on the state they read, such as queue or checklist order. */
  sendExpectedVersion?: boolean;
  sentExpectedVersion?: number;
  payload: TPayload;
  applyOptimistic: (base: TEntity | undefined) => TEntity | undefined;
  /** Queued mutations of one entity sharing this key collapse into the latest one. */
  coalesceKey?: string;
  autoRetryOnVersionConflict?: boolean;
  status: MutationLifecycleStatus;
  attemptCount: number;
  conflictRetryCount?: number;
  createdAtMs: number;
  lastError?: MutationErrorInfo;
}

export type MutationInput<TEntity, TPayload = unknown> = Pick<
  PendingMutation<TEntity, TPayload>,
  | "clientMutationId"
  | "idempotencyKey"
  | "entityType"
  | "entityId"
  | "opKind"
  | "sendExpectedVersion"
  | "payload"
  | "applyOptimistic"
  | "coalesceKey"
  | "autoRetryOnVersionConflict"
> & { baseVersion?: number; createdAtMs?: number };

export type ServerMutationReceipt<TEntity> =
  | { entity: TEntity }
  | { deleted: true; version?: number };

export type MutationTransportResult<TEntity> =
  | { kind: "success"; receipt: ServerMutationReceipt<TEntity> }
  | { kind: "conflict"; currentEntity?: TEntity; message?: string; status?: number }
  | { kind: "transient"; message?: string; status?: number }
  | { kind: "permanent"; message?: string; status?: number };

export interface OptimisticStorageAdapter {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
  getAllKeys(): readonly string[] | Promise<readonly string[]>;
}

export type ChatOutboxStatus =
  | "queued"
  | "in_flight"
  | "retrying"
  | "sent"
  | "queued_next_turn"
  | "failed";

export interface ChatOutboxItem {
  sessionId: string;
  deliveryId: string;
  text: string;
  attachments?: readonly string[];
  createdAtMs: number;
  status: ChatOutboxStatus;
  attemptCount: number;
  failureReason?: string;
}

export type ChatOutboxInput = Pick<ChatOutboxItem, "deliveryId" | "text" | "attachments"> & {
  createdAtMs?: number;
};

export type ChatTransportResult =
  | { kind: "success"; outcome?: string; consumeWhen?: "next_turn" | null }
  | { kind: "transient"; message?: string }
  | { kind: "permanent"; message?: string };

export interface ChatIncomingEvent {
  deliveryId?: string;
  dedupeKey?: string;
  text?: string;
  timestampMs?: number;
}

export interface CacheAuthScope {
  serverOrigin: string;
  userScopeId: string;
}

export interface SwrCacheConfig {
  schemaVersion: number;
  authScope: CacheAuthScope;
  debounceMs?: number;
}
