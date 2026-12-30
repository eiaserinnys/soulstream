import type { Sql } from "./types.js";
import * as repo from "./repository.js";
import type { AutomationEngine } from "./engine.js";

export interface AutomationRuntimeHandle {
  wake(): void;
  tick(): Promise<void>;
  stop(): Promise<void>;
}

export function createAutomationRuntime(options: {
  sql: Sql;
  engine: AutomationEngine;
  warn?: (message: string) => void;
  cleanupIntervalMs?: number;
  now?: () => number;
}): AutomationRuntimeHandle {
  const cleanupIntervalMs = options.cleanupIntervalMs ?? 3_600_000;
  const now = options.now ?? Date.now;
  let stopped = false;
  let inFlight: Promise<void> | null = null;
  let pending = false;
  let lastCleanup = now();

  const runLoop = async () => {
    do {
      pending = false;
      await options.engine.tick();
      if (now() - lastCleanup >= cleanupIntervalMs) {
        lastCleanup = now();
        try {
          await repo.cleanupHistory(options.sql);
        } catch (error) {
          options.warn?.(`automation history cleanup failed: ${String(error)}`);
        }
      }
    } while (pending && !stopped);
  };

  const tick = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (inFlight) {
      pending = true;
      return inFlight;
    }
    const current = runLoop()
      .catch((error) => {
        options.warn?.(`automation runtime tick failed: ${String(error)}`);
      })
      .finally(() => {
        if (inFlight === current) inFlight = null;
      });
    inFlight = current;
    return current;
  };

  return {
    wake() {
      if (stopped) return;
      if (inFlight) {
        pending = true;
        return;
      }
      void tick();
    },
    tick,
    async stop() {
      stopped = true;
      if (inFlight) await inFlight;
    },
  };
}
