export interface TimerScheduler {
  schedule(callback: () => void, delayMs: number): () => void;
}

interface TimerHost {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const defaultTimerScheduler: TimerScheduler = {
  schedule(callback, delayMs) {
    const host = globalThis as unknown as TimerHost;
    const handle = host.setTimeout(callback, delayMs);
    return () => host.clearTimeout(handle);
  },
};

export const DEFAULT_BACKOFF_MS: readonly number[] = [500, 1500, 4000];
