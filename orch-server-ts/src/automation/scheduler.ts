import { randomUUID } from "node:crypto";
import {
  events,
  type AutomationContext,
  type AutomationSettings,
  type EventRow,
  type RuleDefinition,
  type RuleRow,
  type StateRow,
  type Sql,
} from "./types.js";
import * as repo from "./repository.js";
import { emitAutomationEventTx } from "./outbox.js";
import type { CreateLinkedCardEvent } from "./actions/create_linked_card.js";
import type { LibrarianScheduleEvaluation } from "../librarian/librarian.js";

export type IntervalTrigger = Extract<RuleDefinition["trigger"], { type: "interval" }>;

export type SchedulerOptions = {
  nowMs: number;
  maxHop: number;
  settingsValue: AutomationSettings | undefined;
  evaluateLibrarian?: (sql: Sql, nowMs: number) => Promise<LibrarianScheduleEvaluation | null>;
};

export function intervalDurationMs(trigger: IntervalTrigger): number {
  if (trigger.everySeconds !== undefined) return trigger.everySeconds * 1000;
  return (trigger.everyDays ?? 1) * 86400000;
}

export function initialIntervalNextRunAt(
  trigger: IntervalTrigger,
  nowMs: number,
  input: { lastFiredAtMs: number | null; anchorIso: string | null },
): number {
  const duration = intervalDurationMs(trigger);
  if (trigger.anchor === "last_regular_claim") {
    if (input.anchorIso) {
      const anchorMs = Date.parse(input.anchorIso);
      if (Number.isFinite(anchorMs)) return anchorMs + duration;
    }
    return trigger.first === "immediate" ? nowMs : nowMs + duration;
  }
  if (input.lastFiredAtMs !== null) return input.lastFiredAtMs + duration;
  return trigger.first === "immediate" ? nowMs : nowMs + duration;
}

export function definitionUsesLibrarianFacts(definition: RuleDefinition): boolean {
  const serialized = JSON.stringify(definition.when);
  return serialized.includes('"capability.librarian.eligible"')
    || serialized.includes('"librarian.has_pending_reply"');
}

export function serializePendingEvent(event: EventRow): Record<string, unknown> {
  return {
    event_id: event.event_id,
    event_uuid: event.event_uuid,
    source_dedupe_key: event.source_dedupe_key,
    event_type: event.event_type,
    source: event.source,
    payload_version: event.payload_version,
    folder_id: event.folder_id,
    subject_kind: event.subject_kind,
    subject_id: event.subject_id,
    card_id: event.card_id,
    session_id: event.session_id,
    unit_key: event.unit_key,
    actor_kind: event.actor_kind,
    actor_id: event.actor_id,
    actor_user_id: event.actor_user_id,
    actor_session_id: event.actor_session_id,
    root_event_id: event.root_event_id,
    causation_run_id: event.causation_run_id,
    hop: event.hop,
    terminal_reached: event.terminal_reached,
    rule_lineage: event.rule_lineage,
    payload: event.payload ?? {},
    occurred_at: new Date(event.occurred_at).toISOString(),
    processed_at: null,
    attempts: 0,
    last_error: null,
  };
}

export function reconstructPendingEvent(raw: unknown): EventRow | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.event_id !== "string" || typeof value.event_type !== "string") return null;
  if (!(value.event_type in events)) return null;
  const occurred = typeof value.occurred_at === "string" || value.occurred_at instanceof Date
    ? new Date(value.occurred_at)
    : new Date();
  return {
    ...(value as unknown as EventRow),
    occurred_at: occurred,
    payload: value.payload && typeof value.payload === "object"
      ? value.payload as Record<string, unknown>
      : {},
    rule_lineage: Array.isArray(value.rule_lineage)
      ? value.rule_lineage as EventRow["rule_lineage"]
      : [],
  };
}

export function eventSnapshotFromEvent(event: EventRow): CreateLinkedCardEvent {
  return {
    payload: event.payload ?? {},
    folderId: event.folder_id,
    cardId: event.card_id,
    subjectId: event.subject_id,
  };
}

export async function rateLimitReasonTx(
  sql: Sql,
  ruleId: string,
  definition: RuleDefinition,
  state: StateRow | null,
  settings: AutomationSettings | undefined,
  options: { cooldownSeconds: number; nowMs: number },
): Promise<string | null> {
  if (options.cooldownSeconds > 0 && state?.last_fired_at) {
    const lastFired = new Date(state.last_fired_at).getTime();
    if (options.nowMs - lastFired < options.cooldownSeconds * 1000) return "rate_limited";
  }
  const [ruleCount] = await sql<{ count: number }[]>`
    SELECT count(*)::int AS count FROM automation_runs
    WHERE rule_id=${ruleId} AND state<>'suppressed' AND created_at > now() - interval '24 hours'`;
  if ((ruleCount?.count ?? 0) >= definition.maxPerDay) return "rate_limited";
  const globalLimit = settings?.globalMaxPerDay ?? 1_000_000;
  const [globalCount] = await sql<{ count: number }[]>`
    SELECT count(*)::int AS count FROM automation_runs
    WHERE state<>'suppressed' AND created_at > now() - interval '24 hours'`;
  if ((globalCount?.count ?? 0) >= globalLimit) return "rate_limited";
  return null;
}

export async function emitRunSuppressedEventTx(
  sql: Sql,
  input: {
    runId: string;
    ruleId: string;
    triggerId: string;
    reason: string;
    eventId: string | null;
    eventType: string;
    subjectKey: string;
    context: AutomationContext;
    subjectKind: string;
    subjectId: string;
    folderId: string | null;
    cardId: string | null;
    sessionId?: string | null;
  },
): Promise<void> {
  await emitAutomationEventTx(sql, {
    sourceDedupeKey: `run_suppressed:${input.runId}`,
    eventType: "automation.run_suppressed",
    source: "engine",
    subjectKind: input.subjectKind,
    subjectId: input.subjectId,
    folderId: input.folderId,
    cardId: input.cardId,
    sessionId: input.sessionId ?? null,
    actorKind: "rule",
    actorId: input.ruleId,
    context: input.context,
    payload: {
      runId: input.runId,
      ruleId: input.ruleId,
      triggerId: input.triggerId,
      suppressReason: input.reason,
      eventId: input.eventId,
      eventType: input.eventType,
      subjectKey: input.subjectKey,
    },
  });
}

export async function recordSuppressedRunTx(
  sql: Sql,
  input: {
    rule: Pick<RuleRow, "rule_id" | "folder_id">;
    revisionId: string;
    triggerId: string;
    eventType: string;
    dedupeKey: string;
    eventId?: string | null;
    folderId?: string | null;
    cardId?: string | null;
    unitKey?: string | null;
    subjectKind: string;
    subjectId: string;
    subjectKey: string;
    generation?: number;
    reason: string;
    context: AutomationContext;
    eventSnapshot: Record<string, unknown>;
    sessionId?: string | null;
  },
): Promise<string> {
  const runId = randomUUID();
  await repo.createRun(sql, {
    runId,
    ruleId: input.rule.rule_id,
    revisionId: input.revisionId,
    triggerId: input.triggerId,
    ...(input.eventId ? { eventId: input.eventId } : {}),
    dedupeKey: input.dedupeKey,
    folderId: input.folderId ?? undefined,
    cardId: input.cardId ?? undefined,
    unitKey: input.unitKey ?? undefined,
    subjectKind: input.subjectKind,
    subjectId: input.subjectId,
    subjectKey: input.subjectKey,
    generation: input.generation ?? 1,
    state: "suppressed",
    suppressReason: input.reason,
    inputSnapshot: { context: input.context, event: input.eventSnapshot },
    rootEventId: input.context.rootEventId,
    hop: input.context.hop,
    ruleLineage: input.context.ruleLineage,
  });
  await emitRunSuppressedEventTx(sql, {
    runId,
    ruleId: input.rule.rule_id,
    triggerId: input.triggerId,
    reason: input.reason,
    eventId: input.eventId ?? null,
    eventType: input.eventType,
    subjectKey: input.subjectKey,
    context: input.context,
    subjectKind: input.subjectKind,
    subjectId: input.subjectId,
    folderId: input.folderId ?? null,
    cardId: input.cardId ?? null,
    sessionId: input.sessionId ?? null,
  });
  return runId;
}
