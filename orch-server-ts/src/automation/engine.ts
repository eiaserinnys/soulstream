import { randomUUID } from "node:crypto";
import {
  actions,
  listDefinitionTriggers,
  type Action,
  type AutomationContext,
  type EventRow,
  type RevisionRow,
  type RuleDefinition,
  type RuleRow,
  type RunRow,
  type Sql,
  type StateRow,
  type Trigger,
} from "./types.js";
import * as repo from "./repository.js";
import { matches } from "./ast.js";
import { advance } from "./threshold.js";
import { nextContext } from "./lineage.js";
import { readSettings } from "./settings.js";
import { eventSubject, factsForEvent, resetCardStateTx } from "./actions/event_support.js";
import type { LinkedCardCreator, CreateLinkedCardEvent } from "./actions/create_linked_card.js";
import { distinctKey, eventContextFrom, killSwitchActive } from "./actions/support.js";
import { processCoalescedStates, processIntervalSchedules } from "./actions/schedule_runner.js";
import { executeAutomationRun, type InterventionSender } from "./actions/run_executor.js";
import {
  definitionUsesLibrarianFacts,
  eventSnapshotFromEvent,
  rateLimitReasonTx,
  recordSuppressedRunTx,
  serializePendingEvent,
} from "./scheduler.js";
import { buildLibrarianShadowResultRef, buildNonLibrarianShadowResultRef, recordShadowRun } from "./librarian_shadow.js";
import { evaluateLibrarianSchedule, type LibrarianScheduleEvaluation } from "../librarian/librarian.js";
import type { Checks } from "../librarian/eligibility.js";

export type AutomationCardActions = LinkedCardCreator;
export type AutomationEngineInterventionSender = InterventionSender;
type SettingsRecord = NonNullable<Awaited<ReturnType<typeof readSettings>>>;
type SettingsValue = SettingsRecord["value"];

export type AutomationEngineOptions = {
  sql: Sql;
  cards: () => Promise<AutomationCardActions>;
  warn?: (message: string) => void;
  eventBatchSize?: number;
  runBatchSize?: number;
  maxBatches?: number;
  sendIntervention?: InterventionSender;
  librarianChecks?: () => Checks;
  defaultPasAgentId?: string | null;
  now?: () => number;
};

const RESET_EVENTS = new Set([
  "card.attempt_succeeded", "card.review_passed", "card.cancelled", "card.reopened", "card.manual_reset",
]);

function terminalAction(action: Action): boolean {
  return Boolean(action.terminal ?? actions[action.type].terminal);
}

function withoutPending(data: Record<string, unknown> | undefined): Record<string, unknown> {
  const copy = { ...(data ?? {}) };
  delete copy.pending;
  return copy;
}

export class AutomationEngine {
  private readonly sql: Sql;
  private readonly cards: AutomationEngineOptions["cards"];
  private readonly sendIntervention?: InterventionSender;
  private readonly warn?: (message: string) => void;
  private readonly librarianChecks?: () => Checks;
  private readonly defaultPasAgentId: string | null;
  private readonly now: () => number;
  private readonly eventBatchSize: number;
  private readonly runBatchSize: number;
  private readonly maxBatches: number;

  constructor(options: AutomationEngineOptions) {
    this.sql = options.sql;
    this.cards = options.cards;
    this.sendIntervention = options.sendIntervention;
    this.warn = options.warn;
    this.librarianChecks = options.librarianChecks;
    this.defaultPasAgentId = options.defaultPasAgentId ?? null;
    this.now = options.now ?? Date.now;
    this.eventBatchSize = options.eventBatchSize ?? 50;
    this.runBatchSize = options.runBatchSize ?? 20;
    this.maxBatches = options.maxBatches ?? 20;
  }

  private transaction<T>(work: (tx: Sql) => Promise<T>): Promise<T> {
    const sql = this.sql as unknown as {
      begin<R>(callback: (tx: unknown) => Promise<R>): Promise<R>;
    };
    return sql.begin((tx) => work(tx as Sql));
  }

  private async evaluateLibrarianRoot(nowMs: number): Promise<LibrarianScheduleEvaluation | null> {
    if (!this.librarianChecks) return null;
    return evaluateLibrarianSchedule(
      this.sql as unknown as Parameters<typeof evaluateLibrarianSchedule>[0],
      this.librarianChecks(),
      nowMs,
    );
  }

  private async librarianEvaluationNeeded(nowMs: number): Promise<boolean> {
    const [row] = await this.sql<{ needed: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM automation_rules r
        JOIN automation_revisions rev ON rev.revision_id=r.active_revision_id
        WHERE r.plane='automation' AND r.enabled=TRUE AND r.archived_at IS NULL
          AND r.health_state='healthy' AND r.active_revision_id IS NOT NULL
          AND (
            r.preset_id='librarian@1'
            OR rev.definition::text LIKE '%capability.librarian.eligible%'
            OR rev.definition::text LIKE '%librarian.has_pending_reply%'
          )
          AND (
            EXISTS (SELECT 1 FROM automation_events e WHERE e.processed_at IS NULL)
            OR EXISTS (SELECT 1 FROM automation_state s WHERE s.rule_id=r.rule_id
              AND s.coalesced_fire_at IS NOT NULL AND s.coalesced_fire_at <= ${new Date(nowMs)})
            OR (
              (rev.definition->'trigger'->>'type'='interval'
                OR (rev.definition->'additionalTriggers' IS NOT NULL
                  AND (rev.definition->'additionalTriggers')::text LIKE '%"type":"interval"%'))
              AND (
                NOT EXISTS (SELECT 1 FROM automation_state s WHERE s.rule_id=r.rule_id)
                OR EXISTS (SELECT 1 FROM automation_state s WHERE s.rule_id=r.rule_id
                  AND (s.next_run_at IS NULL OR s.next_run_at <= ${new Date(nowMs)}))
              )
            )
          )
      ) AS needed`;
    return row?.needed === true;
  }

  async tick(): Promise<void> {
    const nowMs = this.now();
    let cachedEvaluation: LibrarianScheduleEvaluation | null | undefined;
    const evaluator = async (_sql: Sql, timeMs: number): Promise<LibrarianScheduleEvaluation | null> => {
      if (cachedEvaluation === undefined) cachedEvaluation = await this.evaluateLibrarianRoot(timeMs);
      return cachedEvaluation;
    };
    if (this.librarianChecks && await this.librarianEvaluationNeeded(nowMs)) {
      cachedEvaluation = await this.evaluateLibrarianRoot(nowMs);
    }
    for (let index = 0; index < this.maxBatches; index += 1) {
      const processed = await this.processEventsOnce(evaluator);
      if (processed < this.eventBatchSize) break;
    }
    await this.transaction(async (tx) => {
      const settings = await readSettings(tx);
      const options = {
        nowMs,
        maxHop: settings?.value?.maxHop ?? 3,
        settingsValue: settings?.value,
        evaluateLibrarian: (sql: Sql, timeMs: number) => evaluator(sql, timeMs),
      };
      await processCoalescedStates(tx, options);
      await processIntervalSchedules(tx, options);
    });
    for (let index = 0; index < this.maxBatches; index += 1) {
      const processed = await this.processRunsOnce();
      if (processed < this.runBatchSize) break;
    }
  }

  private async processEventsOnce(
    evaluator: (sql: Sql, nowMs: number) => Promise<LibrarianScheduleEvaluation | null>,
  ): Promise<number> {
    return this.transaction(async (tx) => {
      const events = await repo.lockEvents(tx, this.eventBatchSize);
      if (events.length === 0) return 0;
      const settings = await readSettings(tx);
      for (const event of events) {
        await this.processEvent(tx, event, settings, evaluator);
        await tx`UPDATE automation_events SET processed_at=now(), attempts=attempts+1 WHERE event_id=${event.event_id}`;
      }
      return events.length;
    });
  }

  private async processEvent(
    tx: Sql,
    event: EventRow,
    settings: SettingsRecord | null,
    evaluator: (sql: Sql, nowMs: number) => Promise<LibrarianScheduleEvaluation | null>,
  ): Promise<void> {
    if (event.event_type === "automation.run_suppressed") return;
    if (RESET_EVENTS.has(event.event_type)) {
      await resetCardStateTx(tx, event);
    }
    const rules = await this.activeRulesForEvent(tx, event);
    if (rules.length === 0) return;
    const facts = await factsForEvent(tx, event);
    const eventContext = eventContextFrom(event);
    const { cardId, unitKey, subjectKey } = eventSubject(event);
    const eventSnapshot = eventSnapshotFromEvent(event) as CreateLinkedCardEvent;
    const settingsValue = settings?.value;
    const nowMs = this.now();
    let librarianEvaluation: LibrarianScheduleEvaluation | null | undefined;
    const getLibrarianEvaluation = async () => {
      if (librarianEvaluation === undefined) librarianEvaluation = await evaluator(tx, nowMs);
      return librarianEvaluation;
    };
    for (const rule of rules) {
      const revisionId = rule.active_revision_id;
      if (!revisionId) continue;
      const [revision] = await tx<RevisionRow[]>`SELECT * FROM automation_revisions WHERE revision_id=${revisionId}`;
      if (!revision) continue;
      const definition = revision.definition;
      const needsLibrarian = definitionUsesLibrarianFacts(definition)
        || (rule.preset_id === "librarian@1" && rule.preset_version === 1);
      let librarianFacts: Record<string, unknown> | null = null;
      if (needsLibrarian) {
        const evaluated = await getLibrarianEvaluation();
        librarianFacts = evaluated
          ? {
            "capability.librarian.eligible": evaluated.eligible,
            "librarian.has_pending_reply": evaluated.hasPendingReply,
          }
          : { "capability.librarian.eligible": false, "librarian.has_pending_reply": false };
      }
      for (const trigger of listDefinitionTriggers(definition)) {
        if (!this.triggerMatchesEvent(rule, trigger, event)) continue;
        const triggerFacts = { ...facts, ...(librarianFacts ?? {}), "trigger.id": trigger.id };
        if (!matches(definition.when, triggerFacts)) continue;
        if ((definition.mode ?? "live") === "shadow") {
          await this.recordEventShadowRun(tx, {
            rule, revisionId, definition, trigger, event, eventContext, eventSnapshot,
            subjectKey, unitKey, maxHop: settingsValue?.maxHop ?? 3, nowMs,
            getEvaluation: getLibrarianEvaluation,
          });
          continue;
        }
        await this.processLiveTrigger(tx, {
          rule, revisionId, definition, trigger, action: definition.then[0]!, event,
          eventContext, eventSnapshot, cardId, unitKey, subjectKey, settingsValue, nowMs,
        });
      }
    }
  }

  private triggerMatchesEvent(rule: RuleRow, trigger: Trigger, event: EventRow): boolean {
    if (trigger.type === "interval") return false;
    if (trigger.type === "event" || trigger.type === "threshold") {
      return trigger.event === event.event_type;
    }
    const payload = event.payload ?? {};
    const targetMatches = payload.targetRuleId === rule.rule_id
      && payload.targetTriggerId === trigger.id;
    if (trigger.condition === "threshold_exceeded") {
      return event.event_type === "node.resource_threshold_exceeded" && targetMatches;
    }
    if (trigger.condition === "low_load") {
      return event.event_type === "node.resource_low_load" && targetMatches;
    }
    const metric = trigger.metric ?? "any";
    if (metric === "any") {
      return event.event_type === "node.resource_recovered"
        && payload.triggerCondition === "threshold_exceeded";
    }
    return event.event_type === "node.resource_recovered" && targetMatches;
  }

  private async processLiveTrigger(
    tx: Sql,
    input: {
      rule: RuleRow;
      revisionId: string;
      definition: RuleDefinition;
      trigger: Trigger;
      action: Action;
      event: EventRow;
      eventContext: AutomationContext;
      eventSnapshot: CreateLinkedCardEvent;
      cardId: string | null;
      unitKey: string;
      subjectKey: string;
      settingsValue: SettingsValue | undefined;
      nowMs: number;
    },
  ): Promise<void> {
    const { rule, revisionId, definition, trigger, action, event, eventContext, eventSnapshot } = input;
    if (trigger.type === "interval") return;
    const cooldown = trigger.type === "event" || trigger.type === "node_resource"
      ? trigger.cooldownSeconds ?? definition.cooldownSeconds
      : definition.cooldownSeconds;
    const coalesce = trigger.type === "event" && trigger.onSuppressed === "coalesce";
    let stateRow: StateRow | null = null;
    let generation = 1;
    let fire = true;
    if (trigger.type === "threshold") {
      const currentRow = await repo.lockState(tx, rule.rule_id, trigger.id, input.subjectKey);
      const current = { generation: Number(currentRow.generation), attempts: currentRow.attempts ?? [] };
      const distinctBy = distinctKey(trigger.distinctBy, event, input.subjectKey);
      const advanced = advance(current, distinctBy, new Date(event.occurred_at).getTime(), {
        threshold: trigger.threshold,
        windowDays: trigger.windowDays,
      });
      generation = advanced.state.generation;
      fire = advanced.fire;
      stateRow = {
        ...currentRow,
        generation: String(generation),
        attempts: advanced.state.attempts,
        last_event_id: event.event_id,
      };
    } else if (cooldown > 0 || coalesce) {
      stateRow = await repo.lockState(tx, rule.rule_id, trigger.id, input.subjectKey);
      const lastFiredMs = stateRow.last_fired_at ? new Date(stateRow.last_fired_at).getTime() : null;
      if (lastFiredMs !== null && input.nowMs - lastFiredMs < cooldown * 1000) {
        if (coalesce) {
          await repo.updateState(tx, {
            ...stateRow,
            data: {
              ...(stateRow.data ?? {}),
              pending: { event: serializePendingEvent(event), triggerId: trigger.id },
            },
            pending_since: stateRow.pending_since ?? new Date(input.nowMs),
            coalesced_fire_at: new Date(lastFiredMs + cooldown * 1000),
            last_event_id: event.event_id,
          });
        } else {
          await recordSuppressedRunTx(tx, {
            rule, revisionId, triggerId: trigger.id, eventType: event.event_type,
            dedupeKey: `event:${event.event_id}:${trigger.id}`, eventId: event.event_id,
            folderId: event.folder_id, cardId: event.card_id, unitKey: input.unitKey || null,
            subjectKind: event.subject_kind, subjectId: event.subject_id, subjectKey: input.subjectKey,
            generation, reason: "rate_limited", context: eventContext,
            eventSnapshot: eventSnapshot as unknown as Record<string, unknown>, sessionId: event.session_id,
          });
        }
        return;
      }
    }
    if (!fire) {
      if (stateRow) await repo.updateState(tx, stateRow);
      return;
    }
    const maxHop = input.settingsValue?.maxHop ?? 3;
    const entry = { ruleId: rule.rule_id, subjectKey: input.subjectKey, generation };
    let suppressReason: string | null = null;
    let derivedContext: AutomationContext | null = null;
    if (killSwitchActive(input.settingsValue, event.folder_id)) suppressReason = "kill_switch";
    if (!suppressReason) {
      derivedContext = nextContext(eventContext, entry, maxHop, terminalAction(action));
      if (!derivedContext) suppressReason = "hop_limit";
    }
    if (!suppressReason) {
      suppressReason = await rateLimitReasonTx(tx, rule.rule_id, definition, stateRow, input.settingsValue, {
        cooldownSeconds: cooldown,
        nowMs: input.nowMs,
      });
    }
    if (suppressReason) {
      if (stateRow) await repo.updateState(tx, stateRow);
      await recordSuppressedRunTx(tx, {
        rule, revisionId, triggerId: trigger.id, eventType: event.event_type,
        dedupeKey: `event:${event.event_id}:${trigger.id}`, eventId: event.event_id,
        folderId: event.folder_id, cardId: event.card_id, unitKey: input.unitKey || null,
        subjectKind: event.subject_kind, subjectId: event.subject_id, subjectKey: input.subjectKey,
        generation, reason: suppressReason, context: derivedContext ?? eventContext,
        eventSnapshot: eventSnapshot as unknown as Record<string, unknown>, sessionId: event.session_id,
      });
      return;
    }
    if (stateRow) {
      stateRow = {
        ...stateRow,
        last_fired_at: new Date(input.nowMs),
        pending_since: null,
        coalesced_fire_at: null,
        data: withoutPending(stateRow.data),
        last_event_id: event.event_id,
      };
      await repo.updateState(tx, stateRow);
    }
    await repo.createRun(tx, {
      runId: randomUUID(),
      ruleId: rule.rule_id,
      revisionId,
      triggerId: trigger.id,
      eventId: event.event_id,
      dedupeKey: `event:${event.event_id}:${trigger.id}`,
      folderId: event.folder_id ?? undefined,
      cardId: event.card_id ?? undefined,
      unitKey: input.unitKey || undefined,
      subjectKind: event.subject_kind,
      subjectId: event.subject_id,
      subjectKey: input.subjectKey,
      generation,
      state: "queued",
      inputSnapshot: {
        context: derivedContext!,
        event: eventSnapshot as unknown as Record<string, unknown>,
      },
      rootEventId: derivedContext!.rootEventId,
      hop: derivedContext!.hop,
      ruleLineage: derivedContext!.ruleLineage,
    });
  }

  private async recordEventShadowRun(
    tx: Sql,
    input: {
      rule: RuleRow;
      revisionId: string;
      definition: RuleDefinition;
      trigger: Trigger;
      event: EventRow;
      eventContext: AutomationContext;
      eventSnapshot: CreateLinkedCardEvent;
      subjectKey: string;
      unitKey: string;
      maxHop: number;
      nowMs: number;
      getEvaluation: () => Promise<LibrarianScheduleEvaluation | null>;
    },
  ): Promise<void> {
    const action = input.definition.then[0]!;
    const entry = { ruleId: input.rule.rule_id, subjectKey: input.subjectKey, generation: 1 };
    const derived = nextContext(input.eventContext, entry, input.maxHop, terminalAction(action)) ?? input.eventContext;
    const evaluatedAt = new Date(input.nowMs).toISOString();
    const isLibrarian = input.rule.preset_id === "librarian@1" && input.rule.preset_version === 1;
    let resultRef;
    if (isLibrarian) {
      const evaluated = await input.getEvaluation();
      resultRef = evaluated
        ? buildLibrarianShadowResultRef({
          presetId: "librarian@1",
          evaluatedAt,
          automationDecision: {
            triggerId: input.trigger.id,
            wouldFire: true,
            reason: null,
            targetSessionId: evaluated.sessionId ?? null,
            nextRunAt: null,
          },
          evaluation: evaluated,
        })
        : buildNonLibrarianShadowResultRef({
          presetId: input.rule.preset_id ?? null,
          evaluatedAt,
          automationDecision: { triggerId: input.trigger.id, wouldFire: true, reason: null },
        });
    } else {
      resultRef = buildNonLibrarianShadowResultRef({
        presetId: input.rule.preset_id ?? null,
        evaluatedAt,
        automationDecision: { triggerId: input.trigger.id, wouldFire: true, reason: null },
      });
    }
    await recordShadowRun(tx, {
      rule: input.rule,
      revisionId: input.revisionId,
      triggerId: input.trigger.id,
      eventId: input.event.event_id,
      dedupeKey: `shadow:event:${input.event.event_id}:${input.trigger.id}`,
      folderId: input.event.folder_id,
      cardId: input.event.card_id,
      unitKey: input.unitKey || null,
      subjectKind: input.event.subject_kind,
      subjectId: input.event.subject_id,
      subjectKey: input.subjectKey,
      generation: 1,
      context: derived,
      eventSnapshot: input.eventSnapshot as unknown as Record<string, unknown>,
      resultRef,
    });
  }

  private async activeRulesForEvent(tx: Sql, event: EventRow): Promise<RuleRow[]> {
    const rules = await tx<RuleRow[]>`
      SELECT * FROM automation_rules
      WHERE plane='automation' AND enabled=TRUE AND archived_at IS NULL
        AND health_state='healthy' AND active_revision_id IS NOT NULL
        AND scope_kind IN ('system','folder')`;
    const ancestors = new Set<string>();
    if (event.folder_id) {
      const rows = await tx<{ id: string }[]>`
        WITH RECURSIVE ancestors AS (
          SELECT id,parent_folder_id FROM folders WHERE id=${event.folder_id}
          UNION ALL
          SELECT f.id,f.parent_folder_id FROM folders f JOIN ancestors a ON f.id=a.parent_folder_id
        ) SELECT id FROM ancestors`;
      for (const row of rows) ancestors.add(row.id);
    }
    return rules.filter((rule) => {
      if (rule.scope_kind === "system") return true;
      if (rule.scope_kind !== "folder" || !rule.scope_target_id) return false;
      if (rule.scope_target_id === event.folder_id) return true;
      return rule.inherit_to_children && ancestors.has(rule.scope_target_id);
    });
  }

  private async processRunsOnce(): Promise<number> {
    const claimed = await this.transaction(async (tx) => {
      const runs = await repo.lockRuns(tx, this.runBatchSize);
      if (runs.length === 0) return [] as RunRow[];
      const updated: RunRow[] = [];
      for (const run of runs) {
        const [row] = await tx<RunRow[]>`
          UPDATE automation_runs SET state='running', attempts=attempts+1,
            started_at=COALESCE(started_at,now()), updated_at=now()
          WHERE run_id=${run.run_id} RETURNING *`;
        if (row) updated.push(row);
      }
      return updated;
    });
    for (const run of claimed) {
      await executeAutomationRun({
        sql: this.sql,
        run,
        cards: this.cards,
        now: this.now,
        sendIntervention: this.sendIntervention,
        warn: this.warn,
        defaultPasAgentId: this.defaultPasAgentId,
      });
    }
    return claimed.length;
  }
}
