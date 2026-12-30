import type { Sql } from "./types.js";
import type { AutomationRuntimeHandle } from "./runtime.js";
export type { AutomationRuntimeHandle } from "./runtime.js";

export interface AutomationWiringContext {
  sql: Sql;
  transaction<T>(work: (tx: Sql) => Promise<T>): Promise<T>;
  runtime: AutomationRuntimeHandle;
}

export type CardAutomationContext = import("./types.js").AutomationContext | null;

export * from "./actions/create_linked_card.js";
export * from "./ast.js";
export * from "./catalog.js";
export * from "./engine.js";
export * from "./librarian_shadow.js";
export * from "./lineage.js";
export * from "./review_loop.js";
export * from "./scheduler.js";
export * from "./actions/intervene_session.js";
export * from "./outbox.js";
export * from "./presets.js";
export * from "./process_view.js";
export * from "./proposal_service.js";
export * from "./publish_gate.js";
export * from "./repository.js";
export * from "./runtime.js";
export * from "./settings.js";
export * from "./simulation.js";
export * from "./subject.js";
export * from "./threshold.js";
export * from "./turn_context.js";
export * from "./verdicts.js";
export * from "./work_failure.js";
export { listDefinitionTriggers } from "./types.js";
export type {
  Action,
  AutomationExecutionMode,
  CardHeadRow,
  CardReviewVerdictRow,
  ReviewVerdictKind,
  ReviewVerdictValue,
  RuleDefinition,
  Trigger,
} from "./types.js";
