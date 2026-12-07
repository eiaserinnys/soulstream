import { defaultTimerScheduler, type TimerScheduler } from "./timer-scheduler";
import type { CacheAuthScope, OptimisticStorageAdapter, SwrCacheConfig } from "./types";

const OWNED_KEY = /^ss:v\d+:/;
const DEFAULT_DEBOUNCE_MS = 1000;

export interface SwrCacheStoreOptions {
  storage: OptimisticStorageAdapter;
  config: SwrCacheConfig;
  /** Receives failures of background writes; the cache is optional and never blocks the app. */
  onStorageError: (error: unknown) => void;
  timer?: TimerScheduler;
}

type PendingWrite = { remove: true } | { remove: false; value: unknown };

export class SwrCacheStore {
  private authScope: CacheAuthScope;
  private disabled = false;
  private readonly pending = new Map<string, PendingWrite>();
  private readonly lruOrders = new Map<string, string[]>();
  private cancelFlush: (() => void) | undefined;
  private io: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: SwrCacheStoreOptions) {
    this.authScope = options.config.authScope;
  }

  /** Removes entries left by an earlier schema version or auth scope. */
  init(): Promise<void> {
    return this.purge(this.prefix());
  }

  async get<T>(key: string): Promise<T | undefined> {
    if (this.disabled) return undefined;
    const fullKey = this.prefix() + key;
    const write = this.pending.get(fullKey);
    if (write) return write.remove ? undefined : (write.value as T);
    const raw = await this.serializeStorageAccess(() => this.options.storage.getItem(fullKey));
    if (raw === null || this.disabled || fullKey !== this.prefix() + key) return undefined;
    try {
      return JSON.parse(raw) as T;
    } catch (error) {
      this.options.onStorageError(error);
      return undefined;
    }
  }

  set(key: string, value: unknown): void {
    this.write(this.prefix() + key, { remove: false, value });
  }

  remove(key: string): void {
    this.write(this.prefix() + key, { remove: true });
  }

  getLru<T>(group: string, id: string): Promise<T | undefined> {
    return this.get<T>(`${group}:${id}`);
  }

  async setLru(group: string, id: string, value: unknown, maxEntries: number): Promise<void> {
    const prefix = this.prefix();
    const indexKey = `lru:${group}`;
    if (!this.lruOrders.has(group)) {
      const stored = await this.get<unknown>(indexKey);
      if (prefix !== this.prefix()) return;
      if (!this.lruOrders.has(group)) {
        this.lruOrders.set(group, Array.isArray(stored) ? (stored as string[]) : []);
      }
    }
    const order = this.lruOrders.get(group)!.filter((entry) => entry !== id);
    order.push(id);
    for (const evicted of order.splice(0, Math.max(0, order.length - maxEntries))) {
      this.remove(`${group}:${evicted}`);
    }
    this.lruOrders.set(group, order);
    this.set(indexKey, order);
    this.set(`${group}:${id}`, value);
  }

  setAuthScope(authScope: CacheAuthScope): Promise<void> {
    const previous = this.prefix();
    this.authScope = authScope;
    if (previous === this.prefix()) return Promise.resolve();
    this.dropMemory();
    return this.purge(this.prefix());
  }

  /** Server-side kill switch: a client older than the minimum stops using its cache. */
  applyMinCacheSchemaVersion(minCacheSchemaVersion: number): Promise<void> {
    if (minCacheSchemaVersion <= this.options.config.schemaVersion) return Promise.resolve();
    this.disabled = true;
    this.dropMemory();
    return this.purge(undefined);
  }

  flushNow(): Promise<void> {
    this.cancelFlush?.();
    this.cancelFlush = undefined;
    const writes = [...this.pending];
    return this.serializeStorageAccess(async () => {
      for (const [key, write] of writes) {
        if (this.pending.get(key) !== write) continue;
        if (write.remove) await this.options.storage.removeItem(key);
        else await this.options.storage.setItem(key, JSON.stringify(write.value));
        if (this.pending.get(key) === write) this.pending.delete(key);
      }
    });
  }

  private write(fullKey: string, write: PendingWrite): void {
    if (this.disabled) return;
    this.pending.set(fullKey, write);
    this.cancelFlush?.();
    const timer = this.options.timer ?? defaultTimerScheduler;
    this.cancelFlush = timer.schedule(() => {
      this.flushNow().catch(this.options.onStorageError);
    }, this.options.config.debounceMs ?? DEFAULT_DEBOUNCE_MS);
  }

  private dropMemory(): void {
    this.cancelFlush?.();
    this.cancelFlush = undefined;
    this.pending.clear();
    this.lruOrders.clear();
  }

  private purge(keepPrefix: string | undefined): Promise<void> {
    return this.serializeStorageAccess(async () => {
      for (const key of await this.options.storage.getAllKeys()) {
        if (!OWNED_KEY.test(key)) continue;
        if (keepPrefix !== undefined && key.startsWith(keepPrefix)) continue;
        await this.options.storage.removeItem(key);
      }
    });
  }

  private serializeStorageAccess<T>(operation: () => T | Promise<T>): Promise<T> {
    const result = this.io.then(operation);
    this.io = result.catch(() => undefined);
    return result;
  }

  private prefix(): string {
    const { serverOrigin, userScopeId } = this.authScope;
    return `ss:v${this.options.config.schemaVersion}:${serverOrigin}:${userScopeId}:`;
  }
}
