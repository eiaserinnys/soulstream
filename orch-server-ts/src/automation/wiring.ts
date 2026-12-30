import type { Sql } from "./types.js";
export interface AutomationRuntimeHandle {
  wake(): void;
  stop(): Promise<void>;
}
export interface AutomationWiringContext {
  sql: Sql;
  transaction<T>(work: (tx: Sql) => Promise<T>): Promise<T>;
  runtime: AutomationRuntimeHandle;
}

export type CardAutomationContext = Record<string, unknown> | null;

export * from "./ast.js";
export * from "./catalog.js";
export * from "./lineage.js";
export * from "./outbox.js";
export * from "./presets.js";
export * from "./repository.js";
export * from "./settings.js";
export * from "./threshold.js";
