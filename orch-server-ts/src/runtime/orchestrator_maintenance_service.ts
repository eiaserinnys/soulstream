import type { PerNodeSessionCache } from "../node/session_cache.js";
import type { PushNotifier } from "../push/push_notifier.js";
import type {
  MemoryStatsCollector,
  RuntimeMemorySummary,
} from "../system/memory_stats.js";

export const ORCHESTRATOR_MAINTENANCE_INTERVAL_MS = 60_000;
export const ORCHESTRATOR_MEMORY_LOG_INTERVAL_MS = 5 * 60_000;
export const ORCHESTRATOR_HEAP_PRESSURE_RATIO = 0.5;

export type OrchestratorMaintenanceSweepStats = {
  readonly sweptAtMs: number;
  readonly sessionCacheEntries: number;
  readonly pushNotifierEntries: number;
  readonly sessionCache: ReturnType<PerNodeSessionCache["sweepExpired"]>;
  readonly pushNotifier: ReturnType<PushNotifier["sweepExpired"]>;
};

export type OrchestratorMaintenanceServiceOptions = {
  readonly sessionCache: Pick<PerNodeSessionCache, "sweepExpired">;
  readonly pushNotifier: Pick<PushNotifier, "sweepExpired">;
  readonly memoryStats?: Pick<MemoryStatsCollector, "summary" | "collect">;
  readonly onInfo?: (event: OrchestratorMemoryLogEvent) => void;
  readonly onWarning?: (event: OrchestratorMemoryLogEvent) => void;
  readonly onHeapPressure?: (event: OrchestratorMemoryLogEvent) => void;
  readonly recoverPendingImmediateDeliveries?: () => Promise<void>;
  readonly onDeliveryRecoveryError?: (error: unknown) => void;
  readonly runChildSessionCheck?: () => Promise<void>;
  readonly onChildSessionCheckError?: (error: unknown) => void;
  readonly runSessionStartAbortCheck?: () => Promise<void>;
  readonly onSessionStartAbortCheckError?: (error: unknown) => void;
  readonly runEventIngressReceiptRetention?: () => Promise<void>;
  readonly onEventIngressReceiptRetentionError?: (error: unknown) => void;
  readonly runEventSearchIndexPruning?: () => Promise<void>;
  readonly onEventSearchIndexPruningError?: (error: unknown) => void;
  readonly runArchiveDeletionPurge?: () => Promise<void>;
  readonly onArchiveDeletionPurgeError?: (error: unknown) => void;
  readonly runArchiveSchedule?: () => Promise<void>;
  readonly onArchiveScheduleError?: (error: unknown) => void;
  readonly intervalMs?: number;
  readonly nowMs?: () => number;
};

export type OrchestratorMemoryLogEvent = {
  readonly memory: RuntimeMemorySummary;
  readonly swept: {
    readonly sessionCacheEntries: number;
    readonly pushNotifierEntries: number;
  };
};

export class OrchestratorMaintenanceService {
  private readonly intervalMs: number;
  private readonly nowMs: () => number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastSweepStats: OrchestratorMaintenanceSweepStats | null = null;
  private lastMemoryLogAtMs: number | undefined;
  private heapPressureReported = false;
  private deliveryRecovery: Promise<void> | undefined;
  private childSessionCheck: Promise<void> | undefined;
  private sessionStartAbortCheck: Promise<void> | undefined;
  private eventIngressReceiptRetention: Promise<void> | undefined;
  private eventSearchIndexPruning: Promise<void> | undefined;
  private archiveDeletionPurge: Promise<void> | undefined;
  private archiveSchedule: Promise<void> | undefined;

  constructor(private readonly options: OrchestratorMaintenanceServiceOptions) {
    this.intervalMs = options.intervalMs ?? ORCHESTRATOR_MAINTENANCE_INTERVAL_MS;
    if (!Number.isSafeInteger(this.intervalMs) || this.intervalMs <= 0) {
      throw new Error("Orchestrator maintenance intervalMs must be a positive integer");
    }
    this.nowMs = options.nowMs ?? Date.now;
  }

  start(): void {
    if (this.timer !== undefined) return;
    this.runMaintenanceOnce();
    this.timer = setInterval(() => {
      this.runMaintenanceOnce();
    }, this.intervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    await this.waitForSettled();
  }

  async waitForSettled(): Promise<void> {
    await Promise.all([
      this.deliveryRecovery,
      this.childSessionCheck,
      this.sessionStartAbortCheck,
      this.eventIngressReceiptRetention,
      this.eventSearchIndexPruning,
      this.archiveDeletionPurge,
      this.archiveSchedule,
    ]);
  }

  sweepOnce(): OrchestratorMaintenanceSweepStats {
    const sweptAtMs = this.nowMs();
    const sessionCache = this.options.sessionCache.sweepExpired(sweptAtMs);
    const pushNotifier = this.options.pushNotifier.sweepExpired(sweptAtMs);
    const stats = {
      sweptAtMs,
      sessionCacheEntries: sessionCache.total,
      pushNotifierEntries: pushNotifier.total,
      sessionCache,
      pushNotifier,
    };
    this.lastSweepStats = stats;
    this.logMemoryIfDue(stats);
    return stats;
  }

  getLastSweepStats(): OrchestratorMaintenanceSweepStats | null {
    return this.lastSweepStats;
  }

  private runMaintenanceOnce(): void {
    this.sweepOnce();
    this.runDeliveryRecoveryOnce();
    this.runChildSessionCheckOnce();
    this.runSessionStartAbortCheckOnce();
    this.runEventIngressReceiptRetentionOnce();
    this.runEventSearchIndexPruningOnce();
    this.runArchiveDeletionPurgeOnce();
    this.runArchiveScheduleOnce();
  }

  private runDeliveryRecoveryOnce(): void {
    const recover = this.options.recoverPendingImmediateDeliveries;
    if (!recover || this.deliveryRecovery) return;
    const recovery = recover()
      .catch((error: unknown) => this.options.onDeliveryRecoveryError?.(error))
      .finally(() => {
        if (this.deliveryRecovery === recovery) this.deliveryRecovery = undefined;
      });
    this.deliveryRecovery = recovery;
  }

  /** 하위 세션 무응답 확인은 즉시 전달 복구와 별개로 매 주기 돈다. 진행 중이면 다음 주기에 이어간다. */
  private runChildSessionCheckOnce(): void {
    const check = this.options.runChildSessionCheck;
    if (!check || this.childSessionCheck) return;
    const running = check()
      .catch((error: unknown) => this.options.onChildSessionCheckError?.(error))
      .finally(() => {
        if (this.childSessionCheck === running) this.childSessionCheck = undefined;
      });
    this.childSessionCheck = running;
  }

  /** 첫 지시 없이 멈춘 세션 확인도 매 주기 돈다. 진행 중이면 다음 주기에 이어간다. */
  private runSessionStartAbortCheckOnce(): void {
    const check = this.options.runSessionStartAbortCheck;
    if (!check || this.sessionStartAbortCheck) return;
    const running = check()
      .catch((error: unknown) => this.options.onSessionStartAbortCheckError?.(error))
      .finally(() => {
        if (this.sessionStartAbortCheck === running) this.sessionStartAbortCheck = undefined;
      });
    this.sessionStartAbortCheck = running;
  }

  private runEventIngressReceiptRetentionOnce(): void {
    const run = this.options.runEventIngressReceiptRetention;
    if (!run || this.eventIngressReceiptRetention) return;
    const running = run()
      .catch((error: unknown) => this.options.onEventIngressReceiptRetentionError?.(error))
      .finally(() => {
        if (this.eventIngressReceiptRetention === running) this.eventIngressReceiptRetention = undefined;
      });
    this.eventIngressReceiptRetention = running;
  }

  private runEventSearchIndexPruningOnce(): void {
    const run = this.options.runEventSearchIndexPruning;
    if (!run || this.eventSearchIndexPruning) return;
    const running = run()
      .catch((error: unknown) => this.options.onEventSearchIndexPruningError?.(error))
      .finally(() => {
        if (this.eventSearchIndexPruning === running) this.eventSearchIndexPruning = undefined;
      });
    this.eventSearchIndexPruning = running;
  }

  private runArchiveDeletionPurgeOnce(): void {
    const run = this.options.runArchiveDeletionPurge;
    if (!run || this.archiveDeletionPurge) return;
    const running = run()
      .catch((error: unknown) => this.options.onArchiveDeletionPurgeError?.(error))
      .finally(() => {
        if (this.archiveDeletionPurge === running) this.archiveDeletionPurge = undefined;
      });
    this.archiveDeletionPurge = running;
  }

  private runArchiveScheduleOnce(): void {
    const run = this.options.runArchiveSchedule;
    if (!run || this.archiveSchedule) return;
    const running = run()
      .catch((error: unknown) => this.options.onArchiveScheduleError?.(error))
      .finally(() => {
        if (this.archiveSchedule === running) this.archiveSchedule = undefined;
      });
    this.archiveSchedule = running;
  }

  private logMemoryIfDue(stats: OrchestratorMaintenanceSweepStats): void {
    if (this.options.memoryStats === undefined) return;
    if (
      this.lastMemoryLogAtMs !== undefined &&
      stats.sweptAtMs - this.lastMemoryLogAtMs <
        ORCHESTRATOR_MEMORY_LOG_INTERVAL_MS
    ) {
      return;
    }
    this.lastMemoryLogAtMs = stats.sweptAtMs;
    const event = {
      memory: this.options.memoryStats.summary(),
      swept: {
        sessionCacheEntries: stats.sessionCacheEntries,
        pushNotifierEntries: stats.pushNotifierEntries,
      },
    };
    this.options.onInfo?.(event);
    if (event.memory.heapUsed / event.memory.heapSizeLimit >= ORCHESTRATOR_HEAP_PRESSURE_RATIO) {
      this.options.onWarning?.(event);
      if (!this.heapPressureReported) {
        this.heapPressureReported = true;
        this.options.onHeapPressure?.(event);
      }
    }
  }
}
