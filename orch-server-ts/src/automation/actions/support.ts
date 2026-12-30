import type { AutomationContext, AutomationSettings, EventRow, RunRow } from "../types.js";
import { automationContextSchema } from "../types.js";
import type { CreateLinkedCardEvent } from "./create_linked_card.js";

export function eventContextFrom(event: EventRow): AutomationContext {
  return {
    rootEventId: event.root_event_id,
    hop: event.hop,
    terminalReached: event.terminal_reached,
    ...(event.causation_run_id ? { causationRunId: event.causation_run_id } : {}),
    ruleLineage: Array.isArray(event.rule_lineage) ? event.rule_lineage : [],
  };
}

export function snapshotContext(run: RunRow): AutomationContext {
  const snapshot = run.input_snapshot ?? {};
  const parsed = automationContextSchema.safeParse(snapshot.context);
  if (parsed.success) return parsed.data;
  return {
    rootEventId: run.root_event_id,
    hop: run.hop,
    terminalReached: false,
    ruleLineage: run.rule_lineage ?? [],
  };
}

export function snapshotEvent(run: RunRow): CreateLinkedCardEvent {
  const snapshot = run.input_snapshot ?? {};
  const event = snapshot.event && typeof snapshot.event === "object"
    ? snapshot.event as Record<string, unknown>
    : {};
  const payload = event.payload && typeof event.payload === "object"
    ? event.payload as Record<string, unknown>
    : {};
  return {
    payload,
    folderId: typeof event.folderId === "string" ? event.folderId : run.folder_id,
    cardId: typeof event.cardId === "string" ? event.cardId : run.card_id,
    subjectId: typeof event.subjectId === "string" ? event.subjectId : run.subject_id,
  };
}

export function distinctKey(accessor: string, event: EventRow, subjectKey: string): string {
  const value = event.payload?.[accessor];
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (accessor === "terminationKey") {
    const session = event.payload?.session_id;
    const termination = event.payload?.termination_event_id;
    if (session !== undefined && termination !== undefined) return `${String(session)}:${String(termination)}`;
  }
  return `${subjectKey}:${event.event_id}`;
}

export function killSwitchActive(settings: AutomationSettings | undefined, folderId: string | null): boolean {
  if (!settings) return false;
  const killSwitch = settings.killSwitch;
  if (killSwitch.global) return true;
  if (!folderId) return false;
  if (killSwitch.folders.includes(folderId)) return true;
  return killSwitch.folderEntries?.[folderId]?.stopped === true;
}
